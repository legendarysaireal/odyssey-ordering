import { useEffect, useState } from "react";
import { getRestaurant, type Restaurant } from "./api/generated/client.ts";
import { setToken } from "./api/http.ts";
import { AssistantPanel } from "./AssistantPanel.tsx";
import { ErrorNotice } from "./ErrorNotice.tsx";
import { OrdersPanel } from "./OrdersPanel.tsx";
import { SettingsPanel } from "./SettingsPanel.tsx";

/** The published demo tokens. There is no login flow. */
const OPERATORS = [
  { token: "demo-ithaki-anna", label: "Anna, Taverna Ithaki" },
  { token: "demo-ithaki-nikos", label: "Nikos, Taverna Ithaki" },
  { token: "demo-penelope-petra", label: "Petra, Penelopes Küche" },
];
const TABS = ["Settings", "Orders", "Assistant"] as const;

export function App() {
  const [token, choose] = useState(OPERATORS[0]!.token);
  const [tab, setTab] = useState<(typeof TABS)[number]>("Settings");
  setToken(token);

  return (
    <>
      <header>
        <h1>Odyssey operations</h1>
        <label>
          Signed in as{" "}
          <select value={token} onChange={(e) => choose(e.target.value)}>
            {OPERATORS.map((o) => (
              <option key={o.token} value={o.token}>{o.label}</option>
            ))}
          </select>
        </label>
      </header>
      {/* The key discards all state, so nothing carries over between operators. */}
      <main key={token}>
        <Status />
        <nav>
          {TABS.map((name) => (
            <button key={name} aria-current={tab === name ? "page" : undefined} onClick={() => setTab(name)}>
              {name}
            </button>
          ))}
        </nav>
        {tab === "Settings" && <SettingsPanel />}
        {tab === "Orders" && <OrdersPanel />}
        {/* Stays mounted so the conversation survives switching tabs. */}
        <div hidden={tab !== "Assistant"}>
          <AssistantPanel />
        </div>
      </main>
    </>
  );
}

function Status() {
  const [restaurant, setRestaurant] = useState<Restaurant>();
  const [error, setError] = useState<unknown>();
  const refresh = () => getRestaurant().then(setRestaurant, setError);
  useEffect(() => void refresh(), []);
  if (error) return <ErrorNotice error={error} />;
  if (!restaurant) return <p>Loading…</p>;
  const line = (name: string, a: Restaurant["pickup"]) =>
    `${name}: ${a.canOrder ? "open for orders." : a.blockers.map((b) => b.message).join(" ")}`;
  return (
    <p>
      <strong>{restaurant.name}</strong>. {line("Pickup", restaurant.pickup)} {line("Delivery", restaurant.delivery)}{" "}
      <button onClick={refresh}>Refresh</button>
    </p>
  );
}
