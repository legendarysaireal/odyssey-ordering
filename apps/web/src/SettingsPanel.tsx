import { useEffect, useState } from "react";
import { getSettings, updateSettings, type Settings, type SettingsUpdateChanges } from "./api/generated/client.ts";
import { ErrorNotice, isConflict } from "./ErrorNotice.tsx";
import { money, toCents } from "./format.ts";

const DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"] as const;
const SWITCHES = {
  acceptingOrders: "Accepting orders",
  pickupEnabled: "Pickup",
  deliveryEnabled: "Delivery",
  autoAccept: "Auto-accept new orders",
} as const;
const AMOUNTS = {
  pickupMinimumCents: "Pickup minimum (€)",
  deliveryMinimumCents: "Delivery minimum (€)",
  deliveryFeeCents: "Delivery fee (€)",
} as const;

/** Form text by field. Hours look like "18:00-02:00", or are empty when closed. */
type Draft = Record<string, string | boolean>;

function toDraft(s: Settings): Draft {
  return {
    ...Object.fromEntries(Object.keys(SWITCHES).map((k) => [k, s[k as keyof typeof SWITCHES]])),
    ...Object.fromEntries(Object.keys(AMOUNTS).map((k) => [k, money(s[k as keyof typeof AMOUNTS]).slice(1)])),
    timezone: s.timezone,
    preparationMinutes: String(s.preparationMinutes),
    ...Object.fromEntries(DAYS.map((d) => [d, s.weeklyHours[d] ? `${s.weeklyHours[d].opens}-${s.weeklyHours[d].closes}` : ""])),
  };
}

/** Only fields the operator edited, so a save never resends values they did not touch. */
function toChanges(draft: Draft, base: Draft): SettingsUpdateChanges {
  const changes: Record<string, unknown> = {};
  const weeklyHours: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(draft)) {
    if (value === base[field]) continue;
    if (field in AMOUNTS) {
      const cents = toCents(String(value));
      if (cents === null) throw new Error(`${AMOUNTS[field as keyof typeof AMOUNTS]} must look like 3.50`);
      changes[field] = cents;
    } else if ((DAYS as readonly string[]).includes(field)) {
      const [opens = "", closes = ""] = String(value).split("-").map((part) => part.trim());
      weeklyHours[field] = value === "" ? null : { opens, closes };
    } else if (field === "preparationMinutes") {
      changes[field] = value === "" ? null : Number(value);
    } else {
      changes[field] = value;
    }
  }
  if (Object.keys(weeklyHours).length > 0) changes.weeklyHours = weeklyHours;
  return changes as SettingsUpdateChanges;
}

export function SettingsPanel() {
  const [settings, setSettings] = useState<Settings>();
  const [draft, setDraft] = useState<Draft>({});
  const [error, setError] = useState<unknown>();
  const [notice, setNotice] = useState("");

  const show = (next: Settings) => {
    setSettings(next);
    setDraft(toDraft(next));
  };
  useEffect(() => void getSettings().then(show, setError), []);
  if (!settings) return error ? <ErrorNotice error={error} /> : <p>Loading…</p>;

  const base = toDraft(settings);
  const edited = Object.keys(draft).filter((field) => draft[field] !== base[field]);
  const set = (field: string, value: string | boolean) => setDraft({ ...draft, [field]: value });

  async function save() {
    setError(undefined);
    setNotice("");
    try {
      const changes = toChanges(draft, base);
      show(await updateSettings({ expectedVersion: settings!.version, changes }));
      setNotice("Saved.");
    } catch (failure) {
      if (isConflict(failure)) {
        // Load the other operator's values, but keep this operator's own edits on top.
        const current = failure.error.details.current as Settings;
        const mine = Object.fromEntries(edited.map((field) => [field, draft[field]!]));
        setSettings(current);
        setDraft({ ...toDraft(current), ...mine });
        const who = (failure.error.details.changesSince as { actor: string; changes: object }[])
          .map((c) => `${c.actor} changed ${Object.keys(c.changes).join(", ")}`)
          .join("; ");
        setNotice(`Not saved. ${who}. The form now shows the current values with your edits kept. Review them and save again.`);
      } else if (failure instanceof Error && failure.constructor === Error) {
        setNotice(failure.message);
      } else {
        setError(failure);
      }
    }
  }

  const label = (field: string, text: string) => (
    <label htmlFor={field}>{text}{edited.includes(field) ? ` (now ${String(base[field] || "closed")})` : ""}</label>
  );
  const input = (field: string, text: string, placeholder = "") => [
    <span key={`${field}-label`}>{label(field, text)}</span>,
    <input key={field} id={field} value={String(draft[field])} placeholder={placeholder} onChange={(e) => set(field, e.target.value)} />,
  ];

  return (
    <section>
      <h2>Settings</h2>
      <p className="quiet">Version {settings.version}. Fields you edited show the current value in brackets.</p>
      {error ? <ErrorNotice error={error} /> : null}
      {notice && <div className="notice" role="status">{notice}</div>}
      <div className="fields">
        {Object.entries(SWITCHES).flatMap(([field, text]) => [
          <label key={`${field}-label`} htmlFor={field}>{text}</label>,
          <span key={field}>
            <input id={field} type="checkbox" checked={Boolean(draft[field])} onChange={(e) => set(field, e.target.checked)} />
            {edited.includes(field) ? ` now ${base[field] ? "on" : "off"}` : ""}
          </span>,
        ])}
        {Object.entries(AMOUNTS).flatMap(([field, text]) => input(field, text))}
        {input("preparationMinutes", "Preparation (minutes)")}
        {input("timezone", "Timezone")}
        {DAYS.flatMap((day) => input(day, day[0]!.toUpperCase() + day.slice(1), "closed, or 18:00-02:00"))}
      </div>
      <p className="row">
        <button onClick={save} disabled={edited.length === 0}>Save changes</button>
        <button onClick={() => setDraft(base)} disabled={edited.length === 0}>Discard</button>
      </p>
    </section>
  );
}
