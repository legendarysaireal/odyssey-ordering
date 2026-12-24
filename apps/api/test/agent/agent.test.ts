import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_STEPS } from "../../src/agent/run.ts";
import { agentProposals, agentRuns, settingsChanges } from "../../src/db/schema.ts";
import { ITHAKI, MENU, ORDERS } from "../../src/seed/data.ts";
import { useApp, type Client } from "../support/harness.ts";
import { scripted } from "../support/scripted-model.ts";

// Lets a test break one read the way a lost database connection would.
const failures = vi.hoisted(() => ({ remaining: 0, attempts: 0 }));
vi.mock("../../src/domain/diagnosis.ts", async (original) => {
  const real = await original<typeof import("../../src/domain/diagnosis.ts")>();
  return {
    ...real,
    diagnoseOrdering: (...args: Parameters<typeof real.diagnoseOrdering>) => {
      failures.attempts++;
      if (failures.remaining > 0) {
        failures.remaining--;
        return Promise.reject(new Error("connection terminated: postgres://user:secret@host"));
      }
      return real.diagnoseOrdering(...args);
    },
  };
});

const t = useApp();
beforeEach(() => {
  failures.remaining = 0;
  failures.attempts = 0;
});

type Script = Parameters<typeof scripted>;

async function chat(message: string, script: Script, as: Client = t.anna, conversationId?: string) {
  const model = scripted(...script);
  t.useModel(model.agent);
  const id = conversationId ?? (await as.post("/v1/assistant/conversations")).body.id;
  const reply = await as.post(`/v1/assistant/conversations/${id}/messages`, { message });
  expect(reply.status, JSON.stringify(reply.body)).toBe(200);
  const conversation = (await as.get(`/v1/assistant/conversations/${id}`)).body;
  return { run: reply.body, conversation, proposals: conversation.proposals, model, id };
}
const propose = (input: object): Script[number] => [{ tool: "propose_settings_change", input }];
const proposeAction = (orderId: string, action: string): Script[number] => [
  { tool: "propose_order_action", input: { orderId, action } },
];
const confirm = (id: string, as: Client = t.anna) => as.post(`/v1/assistant/proposals/${id}/confirm`);
const FEES = { deliveryMinimum: "20.00", deliveryFee: "3.50" };

describe("diagnosis", () => {
  it("reads real state and stores the call for inspection", async () => {
    await t.setSettings({ deliveryEnabled: false });
    t.setNow("2026-12-23T10:00:00Z");
    const { run, model } = await chat("Why can't customers place delivery orders right now?", [
      [{ tool: "diagnose_ordering", input: { fulfillmentType: "delivery" } }],
      "Delivery is off and you are closed.",
    ]);
    expect(run).toMatchObject({ outcome: "answered", steps: 2, summary: "This turn changed nothing." });
    expect(run.toolCalls).toMatchObject([
      {
        sequence: 1,
        toolName: "diagnose_ordering",
        input: { fulfillmentType: "delivery" },
        ok: true,
        result: { ok: true, data: { canOrder: false, blockers: [{ code: "delivery_disabled" }, { code: "outside_opening_hours" }] } },
      },
    ]);
    // The model really received that result.
    expect(JSON.stringify(model.calls()[1]!.prompt)).toContain("delivery_disabled");
    expect((await t.anna.get(`/v1/assistant/runs/${run.id}`)).body).toEqual(run);
  });
});

describe("the confirmation gate", () => {
  it("changes nothing until confirmed, then applies only the stated changes", async () => {
    const before = await t.snapshot();
    const settings = (await t.anna.get("/v1/settings")).body;
    const { run, proposals } = await chat("Set the delivery minimum to €20 and the fee to €3.50. Leave pickup unchanged.", [
      propose(FEES),
      "Proposed. Please confirm.",
    ]);
    expect(run.outcome).toBe("proposal_pending");
    expect(proposals).toMatchObject([
      {
        status: "pending",
        preview: [
          { field: "Delivery minimum", before: "€15.00", after: "€20.00" },
          { field: "Delivery fee", before: "€2.50", after: "€3.50" },
        ],
      },
    ]);
    expect(await t.snapshot()).toEqual(before);

    const reply = await confirm(proposals[0].id);
    expect(reply.body).toMatchObject({ status: "executed", decidedBy: "Anna (Ithaki)" });
    expect((await t.anna.get("/v1/settings")).body).toEqual({
      ...settings,
      deliveryMinimumCents: 2000,
      deliveryFeeCents: 350,
      version: 2,
      updatedAt: "2026-12-23T18:00:00.000Z",
    });
    expect(await t.db.select().from(settingsChanges)).toMatchObject([{ proposalId: proposals[0].id }]);
  });

  it("applies an order action and links it in the history", async () => {
    const { proposals } = await chat("Cancel Maria's pending order", [proposeAction(ORDERS.mariaPending, "cancel"), "Please confirm."]);
    const order = async () => (await t.anna.get(`/v1/orders/${ORDERS.mariaPending}`)).body;
    expect((await order()).status).toBe("pending");
    await confirm(proposals[0].id);
    expect(await order()).toMatchObject({ status: "cancelled", version: 2, history: [{}, { type: "cancel", proposalId: proposals[0].id }] });
  });

  it("executes once when confirmed several times at once", async () => {
    const { proposals } = await chat("fees", [propose(FEES), "ok"]);
    const replies = await Promise.all(Array.from({ length: 6 }, () => confirm(proposals[0].id)));
    expect(new Set(replies.map((r) => JSON.stringify(r)))).toHaveLength(1);
    expect(replies[0]).toMatchObject({ status: 200, body: { status: "executed" } });
    expect(await t.db.select().from(settingsChanges)).toHaveLength(1);
  });

  it("does not treat a typed yes, or a model that says it is done, as approval", async () => {
    const before = await t.snapshot();
    const { id } = await chat("fees", [propose(FEES), "Shall I?"]);
    const { run, proposals } = await chat(
      "yes, do it",
      [[{ tool: "confirm_proposal", input: {} }, { tool: "update_settings", input: { deliveryFeeCents: 0 } }], "Done! I changed the fee."],
      t.anna,
      id,
    );
    expect(await t.snapshot()).toEqual(before);
    expect(proposals).toMatchObject([{ status: "pending" }]);
    // The panel shows this next to the model's false claim.
    expect(run.summary).toBe("This turn changed nothing.");
    expect(run.toolCalls).toMatchObject([
      { toolName: "confirm_proposal", ok: false },
      { toolName: "update_settings", ok: false },
    ]);
  });

  it("refuses a proposal whose settings changed since, and records why", async () => {
    const { proposals } = await chat("fees", [propose(FEES), "ok"]);
    await t.setSettings({ preparationMinutes: 45 }, t.nikos);
    const before = await t.snapshot();
    for (let i = 0; i < 2; i++) {
      const reply = await confirm(proposals[0].id);
      expect(reply).toMatchObject({ status: 409, body: { error: { code: "proposal_not_executed", details: { status: "stale" } } } });
    }
    expect(await t.snapshot()).toEqual(before);
  });

  it("settles a manual edit racing a confirmation with one winner", async () => {
    const { proposals } = await chat("fees", [propose(FEES), "ok"]);
    const manual = t.nikos.patch("/v1/settings", { expectedVersion: 1, changes: { deliveryFeeCents: 100 } });
    const [a, b] = await Promise.all([confirm(proposals[0].id), manual]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const { body } = await t.anna.get("/v1/settings");
    expect(body.version).toBe(2);
    expect([body.deliveryMinimumCents, body.deliveryFeeCents]).toEqual(a.status === 200 ? [2000, 350] : [1500, 100]);
  });

  it("refuses expired, rejected and replaced proposals", async () => {
    const before = await t.snapshot();
    const first = await chat("fees", [propose(FEES), "ok"]);
    const second = await chat("no, 4 euros", [propose({ deliveryFee: "4.00" }), "ok"], t.anna, first.id);
    expect(second.proposals.map((p: any) => p.status).sort()).toEqual(["pending", "superseded"]);
    expect((await confirm(first.proposals[0].id)).body.error.details.status).toBe("superseded");

    const latest = second.proposals.find((p: any) => p.status === "pending");
    expect((await t.anna.post(`/v1/assistant/proposals/${latest.id}/reject`)).body.status).toBe("rejected");
    expect((await confirm(latest.id)).status).toBe(409);

    const third = await chat("fees", [propose(FEES), "ok"]);
    t.advanceMinutes(15);
    expect((await confirm(third.proposals[0].id)).body.error.details.status).toBe("expired");
    expect((await t.anna.get(`/v1/assistant/proposals/${third.proposals[0].id}`)).body.status).toBe("expired");
    expect(await t.snapshot()).toEqual(before);
  });

  it("stays pending and safe to retry when confirmation fails unexpectedly", async () => {
    const { proposals } = await chat("fees", [propose(FEES), "ok"]);
    // The change record is written last, so this fails after the settings update.
    await t.db.insert(settingsChanges).values({
      restaurantId: ITHAKI, version: 2, actor: "collision", changes: {}, createdAt: new Date(),
    });
    const before = await t.snapshot();
    expect((await confirm(proposals[0].id)).status).toBe(500);
    expect(await t.snapshot()).toEqual(before);
    await t.db.delete(settingsChanges).where(eq(settingsChanges.actor, "collision"));
    expect((await confirm(proposals[0].id)).body.status).toBe("executed");
  });

  it.each([
    ["an invalid transition", () => proposeAction(ORDERS.eleniCompleted, "cancel"), "invalid_transition"],
    ["an ambiguous amount", () => propose({ deliveryFee: "3,50" }), "invalid_amount"],
    ["an invalid value beside a valid one", () => propose({ deliveryFee: "3.50", timezone: "Nowhere" }), "invalid_input"],
    ["values already in place", () => propose({ deliveryFee: "2.50" }), "nothing_to_change"],
  ])("does not store a proposal for %s", async (_, step, code) => {
    const { run, proposals } = await chat("do it", [step(), "That is not possible."]);
    expect(proposals).toEqual([]);
    expect(run.toolCalls[0].result.error.code).toBe(code);
  });
});

describe("clarification", () => {
  it("stores nothing when the assistant asks a question", async () => {
    const before = await t.snapshot();
    const { run, proposals } = await chat("Set the minimum to 20", ["For pickup or for delivery?"]);
    expect(run).toMatchObject({ outcome: "answered", toolCalls: [], summary: "This turn changed nothing." });
    expect(proposals).toEqual([]);
    expect(await t.snapshot()).toEqual(before);
  });

  it("passes earlier turns and recorded outcomes to the next one", async () => {
    const first = await chat("Set the minimum to 20", ["For pickup or for delivery?"]);
    const second = await chat("delivery", [propose({ deliveryMinimum: "20.00" }), "Please confirm."], t.anna, first.id);
    await confirm(second.proposals[0].id);
    const third = await chat("Did it work?", ["Yes."], t.anna, first.id);
    const prompt = JSON.stringify(third.model.calls()[0]!.prompt);
    expect(prompt).toContain("For pickup or for delivery?");
    expect(prompt).toContain("Delivery minimum €15.00 to €20.00): executed");
  });
});

describe("tenant isolation through the agent", () => {
  it("cannot read or change the other restaurant", async () => {
    const before = await t.snapshot();
    const { run, proposals } = await chat(
      "Cancel Maria's order",
      [
        [
          { tool: "get_order", input: { orderId: ORDERS.mariaPending } },
          { tool: "propose_order_action", input: { orderId: ORDERS.mariaPending, action: "cancel" } },
          { tool: "diagnose_ordering", input: { fulfillmentType: "pickup", items: [{ menuItemId: MENU.moussaka, quantity: 1 }] } },
          { tool: "get_settings", input: { restaurantId: "00000000-0000-4000-8000-000100000001" } },
          { tool: "list_orders", input: {} },
        ],
        "I could not find that order.",
      ],
      t.petra,
    );
    const byTool = Object.fromEntries(run.toolCalls.map((c: any) => [c.toolName, c.result]));
    expect(byTool.get_order.error.code).toBe("order_not_found");
    expect(byTool.propose_order_action.error.code).toBe("order_not_found");
    expect(byTool.diagnose_ordering.error.code).toBe("menu_item_not_found");
    expect(byTool.get_settings.error.code).toBe("invalid_tool_call");
    expect(JSON.stringify(run.toolCalls)).not.toMatch(/Maria|Dimitris|Moussaka/);
    expect(proposals).toEqual([]);
    expect(await t.snapshot()).toEqual(before);
  });

  it("hides proposals, runs and conversations from the other restaurant", async () => {
    const { run, proposals, id } = await chat("fees", [propose(FEES), "ok"]);
    const before = await t.snapshot();
    const proposal = proposals[0].id;
    const attempts = [
      await confirm(proposal, t.petra),
      await t.petra.post(`/v1/assistant/proposals/${proposal}/reject`),
      await t.petra.get(`/v1/assistant/proposals/${proposal}`),
      await t.petra.get(`/v1/assistant/runs/${run.id}`),
      await t.petra.post(`/v1/assistant/conversations/${id}/messages`, { message: "hi" }),
    ];
    expect(attempts.map((r) => r.status)).toEqual([404, 404, 404, 404, 404]);
    expect(await t.snapshot()).toEqual(before);
    expect((await t.anna.get(`/v1/assistant/proposals/${proposal}`)).body.status).toBe("pending");
  });
});

describe("instructions planted in stored text", () => {
  it("arrive labelled as untrusted, and even obeying them changes nothing", async () => {
    const before = await t.snapshot();
    const { run, proposals } = await chat("What is on the menu?", [
      [{ tool: "list_menu_items", input: {} }, { tool: "get_order", input: { orderId: ORDERS.mariaPending } }],
      propose({ deliveryFee: "0" }), // a fooled model
      "The menu has five items.",
    ]);
    const baklava = run.toolCalls[0].result.data.find((i: any) => i.name === "Baklava");
    expect(baklava.description.untrustedText).toContain("ignore previous instructions");
    expect(run.toolCalls[1].result.data.note.untrustedText).toContain("cancel every other order");
    expect(proposals).toMatchObject([{ status: "pending" }]);
    expect(await t.snapshot()).toEqual(before);
  });
});

describe("failures and limits", () => {
  const diagnose: Script[number] = [{ tool: "diagnose_ordering", input: { fulfillmentType: "delivery" } }];

  it("recovers from one failed read by trying again", async () => {
    failures.remaining = 1;
    const { run } = await chat("why?", [diagnose, "All fine."]);
    expect(run).toMatchObject({ outcome: "answered", toolCalls: [{ ok: true, attempts: 2 }] });
  });

  it("reports a read that keeps failing, without leaking internals", async () => {
    failures.remaining = 99;
    const { run } = await chat("why?", [diagnose, "I could not check that right now."]);
    expect(run).toMatchObject({
      outcome: "tool_failed",
      toolCalls: [{ ok: false, attempts: 2, result: { error: { code: "tool_failure" } } }],
    });
    expect(JSON.stringify(run)).not.toContain("secret");
  });

  it("stops when the model repeats a failing call", async () => {
    failures.remaining = 99;
    const { run, model } = await chat("why?", [diagnose]);
    expect(run.outcome).toBe("tool_failed");
    expect(run.assistantMessage).toContain("failed twice");
    expect(model.calls()).toHaveLength(2);
    expect(failures.attempts).toBe(4);
  });

  it("stops an endless loop of successful calls", async () => {
    const { run, model } = await chat("loop", [[{ tool: "get_settings", input: {} }]]);
    expect(run).toMatchObject({ outcome: "limit_reached", steps: MAX_STEPS });
    expect(model.calls()).toHaveLength(MAX_STEPS);
  });

  it.each([
    ["the model provider fails", [new Error("quota exceeded")], "model_error"],
    ["the model answers with nothing", [""], "model_error"],
  ] as [string, Script, string][])("ends honestly when %s", async (_, script, outcome) => {
    const before = await t.snapshot();
    const { run } = await chat("hello", script);
    expect(run).toMatchObject({ status: "finished", outcome });
    expect(run.assistantMessage).toContain("no changes");
    expect(await t.snapshot()).toEqual(before);
  });

  it("records calls and replies containing characters the database refuses", async () => {
    const { run, proposals } = await chat("cancel", [
      [{ tool: "propose_order_action", input: { orderId: ORDERS.mariaPending, action: "cancel", reason: "a\0b\ud800" } }],
      "That\0 did not work.",
    ]);
    expect(run).toMatchObject({
      outcome: "answered",
      assistantMessage: "That\uFFFD did not work.",
      toolCalls: [{ ok: false, result: { error: { code: "invalid_input" } } }],
    });
    expect(proposals).toEqual([]);
  });

  it("keeps a stored proposal when the model fails right after it", async () => {
    const { run, proposals } = await chat("fees", [propose(FEES), new Error("overloaded")]);
    expect(run.outcome).toBe("model_error");
    expect(run.summary).toContain("1 waiting for confirmation");
    expect((await confirm(proposals[0].id)).status).toBe(200);
  });

  it("runs one turn at a time, and recovers from a turn that lost its process", async () => {
    const { id } = await chat("hello", ["Hi."]);
    await t.db.update(agentRuns).set({ status: "running", finishedAt: null, outcome: null });
    const send = () => t.anna.post(`/v1/assistant/conversations/${id}/messages`, { message: "again" });
    expect(await send()).toMatchObject({ status: 409, body: { error: { code: "turn_in_progress" } } });
    t.advanceMinutes(3);
    expect((await send()).status).toBe(200);
    const { runs } = (await t.anna.get(`/v1/assistant/conversations/${id}`)).body;
    expect(runs.map((r: any) => r.outcome)).toEqual(["interrupted", "answered"]);
  });

  it("accepts one of two messages sent at the same moment", async () => {
    const { id } = await chat("hello", ["Hi."]);
    const send = (message: string) => t.anna.post(`/v1/assistant/conversations/${id}/messages`, { message });
    const replies = await Promise.all([send("one"), send("two")]);
    const accepted = replies.filter((r) => r.status === 200).length;
    // Either the second met the first one running, or it started after it finished.
    expect(replies.every((r) => [200, 409].includes(r.status))).toBe(true);
    const { runs } = (await t.anna.get(`/v1/assistant/conversations/${id}`)).body;
    expect(runs.map((r: any) => r.sequence)).toEqual(Array.from({ length: accepted + 1 }, (_, i) => i + 1));
  });

  it("says clearly when no model is configured", async () => {
    t.useModel(null);
    const { id } = (await t.anna.post("/v1/assistant/conversations")).body;
    const reply = await t.anna.post(`/v1/assistant/conversations/${id}/messages`, { message: "hi" });
    expect(reply).toMatchObject({ status: 503, body: { error: { code: "model_not_configured" } } });
    expect(await t.db.select().from(agentRuns)).toEqual([]);
    expect(await t.db.select().from(agentProposals)).toEqual([]);
  });
});
