import { useState, type FormEvent } from "react";
import {
  confirmProposal,
  createConversation,
  getConversation,
  rejectProposal,
  sendMessage,
  type Conversation,
} from "./api/generated/client.ts";
import { ErrorNotice } from "./ErrorNotice.tsx";

export function AssistantPanel() {
  const [conversation, setConversation] = useState<Conversation>();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();

  /** Runs one step, then always shows what the server has recorded. */
  async function run(step: (id: string) => Promise<unknown>) {
    setBusy(true);
    setError(undefined);
    let id = conversation?.id;
    try {
      id ??= (await createConversation()).id;
      await step(id);
    } catch (failure) {
      setError(failure);
    }
    if (id) await getConversation(id).then(setConversation, setError);
    setBusy(false);
  }

  function send(event: FormEvent) {
    event.preventDefault();
    const text = message.trim();
    if (!text) return;
    void run(async (id) => {
      await sendMessage(id, { message: text });
      setMessage("");
    });
  }

  return (
    <section>
      <h2>Assistant</h2>
      <p className="quiet">It can look things up and propose changes. Nothing changes until you press Confirm.</p>
      {conversation?.runs.map((turn) => (
        <div className="turn" key={turn.id}>
          <p><strong>You:</strong> {turn.userMessage}</p>
          <p><strong>Assistant:</strong> {turn.assistantMessage ?? "(no answer)"}</p>
          {conversation.proposals.filter((p) => p.runId === turn.id).map((proposal) => (
            <div className="proposal" key={proposal.id}>
              <strong>Proposed change: {proposal.status}</strong>
              <table>
                <thead><tr><th>What</th><th>Before</th><th>After</th></tr></thead>
                <tbody>
                  {proposal.preview.map((line) => (
                    <tr key={line.field}><td>{line.field}</td><td>{line.before}</td><td>{line.after}</td></tr>
                  ))}
                </tbody>
              </table>
              {proposal.outcomeMessage && <p>{proposal.outcomeMessage}</p>}
              {proposal.status === "pending" && (
                <p className="row">
                  <button disabled={busy} onClick={() => run(() => confirmProposal(proposal.id))}>Confirm</button>
                  <button disabled={busy} onClick={() => run(() => rejectProposal(proposal.id))}>Reject</button>
                </p>
              )}
            </div>
          ))}
          <details>
            <summary className="quiet">
              Server record: {turn.outcome?.replace("_", " ") ?? "running"}. {turn.summary} Tool calls: {turn.toolCalls.length}.
            </summary>
            {turn.toolCalls.map((call) => (
              <pre key={call.sequence}>
                {call.toolName} {JSON.stringify(call.input)} {call.ok ? "succeeded" : "failed"} in {call.durationMs} ms{"\n"}
                {JSON.stringify(call.result, null, 2)}
              </pre>
            ))}
          </details>
        </div>
      ))}
      {error ? <ErrorNotice error={error} /> : null}
      <form className="row" onSubmit={send}>
        <input
          aria-label="Message"
          style={{ flex: 1 }}
          value={message}
          maxLength={2000}
          placeholder="Why can't customers place delivery orders right now?"
          onChange={(e) => setMessage(e.target.value)}
        />
        <button disabled={busy}>{busy ? "Working…" : "Send"}</button>
      </form>
    </section>
  );
}
