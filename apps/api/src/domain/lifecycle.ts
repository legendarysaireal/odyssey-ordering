import type { orderAction, orderStatus } from "../db/schema.ts";

export type OrderStatus = (typeof orderStatus.enumValues)[number];
export type OrderAction = (typeof orderAction.enumValues)[number];

/** The only definition of what may happen to an order. States without actions are terminal. */
const TRANSITIONS: Record<OrderStatus, Partial<Record<OrderAction, OrderStatus>>> = {
  pending: { accept: "accepted", reject: "rejected", cancel: "cancelled" },
  accepted: { start_preparing: "preparing", cancel: "cancelled" },
  preparing: { mark_ready: "ready", cancel: "cancelled" },
  ready: { complete: "completed", cancel: "cancelled" },
  completed: {},
  rejected: {},
  cancelled: {},
};

export function nextStatus(status: OrderStatus, action: OrderAction): OrderStatus | null {
  return TRANSITIONS[status][action] ?? null;
}

export function allowedActions(status: OrderStatus): OrderAction[] {
  return Object.keys(TRANSITIONS[status]) as OrderAction[];
}

export const initialStatus = (autoAccept: boolean): OrderStatus => (autoAccept ? "accepted" : "pending");
