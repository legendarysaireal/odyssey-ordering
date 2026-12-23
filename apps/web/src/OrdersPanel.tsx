import { useEffect, useState } from "react";
import {
  applyOrderAction,
  getOrder,
  listOrders,
  type Order,
  type OrderActionInputAction,
  type OrderSummary,
} from "./api/generated/client.ts";
import { ErrorNotice, isConflict } from "./ErrorNotice.tsx";
import { money, time } from "./format.ts";

export function OrdersPanel() {
  const [orders, setOrders] = useState<OrderSummary[]>();
  const [selected, setSelected] = useState<Order>();
  const [error, setError] = useState<unknown>();

  const refresh = () => listOrders().then(setOrders, setError);
  useEffect(() => void refresh(), []);

  const open = (id: string) => {
    setError(undefined);
    getOrder(id).then(setSelected, setError);
  };

  async function act(order: Order, action: OrderActionInputAction) {
    setError(undefined);
    const reason =
      action === "cancel" || action === "reject" ? window.prompt(`Reason to ${action} (optional)`) : "";
    if (reason === null) return;
    try {
      setSelected(
        await applyOrderAction(order.id, {
          action,
          expectedVersion: order.version,
          ...(reason.trim() ? { reason } : {}),
        }),
      );
    } catch (failure) {
      setError(failure);
      if (isConflict(failure)) setSelected(failure.error.details.current as Order);
    }
    await refresh();
  }

  if (!orders) return error ? <ErrorNotice error={error} /> : <p>Loading…</p>;
  return (
    <section>
      <h2>Orders</h2>
      {error ? <ErrorNotice error={error} /> : null}
      {selected && (
        <div className="notice">
          <h3>Order …{selected.id.slice(-4)}, {selected.customerName}: {selected.status}</h3>
          <ul>
            {selected.items.map((item) => (
              <li key={item.menuItemId}>{item.quantity} × {item.name} at {money(item.unitPriceCents)}</li>
            ))}
          </ul>
          <p>
            Subtotal {money(selected.subtotalCents)}, fee {money(selected.deliveryFeeCents)}, total {money(selected.totalCents)}.
            {selected.note && ` Note: “${selected.note}”`}
          </p>
          <ol>
            {selected.history.map((event) => (
              <li key={event.version}>
                {time(event.createdAt)}: {event.type.replace("_", " ")} → {event.toStatus} by {event.actor}
                {event.proposalId && ", through a confirmed proposal"}
                {event.reason && ` (“${event.reason}”)`}
              </li>
            ))}
          </ol>
          <div className="row">
            {selected.allowedActions.map((action) => (
              <button key={action} onClick={() => act(selected, action)}>{action.replace("_", " ")}</button>
            ))}
            <button onClick={() => setSelected(undefined)}>Close</button>
          </div>
        </div>
      )}
      <table>
        <thead>
          <tr><th>Placed</th><th>Order</th><th>Customer</th><th>Type</th><th>Status</th><th>Total</th><th /></tr>
        </thead>
        <tbody>
          {orders.map((order) => (
            <tr key={order.id}>
              <td>{time(order.createdAt)}</td>
              <td>…{order.id.slice(-4)}</td>
              <td>{order.customerName}</td>
              <td>{order.fulfillmentType}</td>
              <td>{order.status}</td>
              <td>{money(order.totalCents)}</td>
              <td><button onClick={() => open(order.id)}>Open</button></td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
