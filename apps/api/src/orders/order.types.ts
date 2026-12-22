import type { OrderStatus, OrderKind, OrderItemKind } from '../generated/prisma/client.js';

/** Valid transitions in the Order state machine. */
export const ORDER_TRANSITIONS: Partial<Record<OrderStatus, Set<OrderStatus>>> = {
  AWAITING_PAYMENT: new Set(['PAID', 'CANCELLED', 'EXPIRED']),
  PAID: new Set(['PROVISIONING', 'FULFILLED', 'FAILED', 'REFUNDED']),
  PROVISIONING: new Set(['FULFILLED', 'FAILED']),
  FULFILLED: new Set(['REFUNDED']),
  FAILED: new Set(['REFUNDED']),
  CANCELLED: new Set(),
  EXPIRED: new Set(),
  REFUNDED: new Set(),
};

/** Terminal statuses — no further transitions allowed. */
export const TERMINAL_STATUSES: Set<OrderStatus> = new Set([
  'CANCELLED', 'EXPIRED', 'REFUNDED',
]);

export function canTransition(from: OrderStatus, to: OrderStatus): boolean {
  return ORDER_TRANSITIONS[from]?.has(to) ?? false;
}

export interface OrderSnapshot {
  id: string;
  orderNumber: string;
  customerId: string;
  kind: OrderKind;
  status: OrderStatus;
  currency: string;
  subtotal: string;
  tax: string;
  total: string;
  provider: string | null;
  providerReference: string | null;
  expiresAt: string | null;
  paidAt: string | null;
  fulfilledAt: string | null;
  createdAt: string;
  updatedAt: string;
  items: OrderItemSnapshot[];
  timeline: OrderTimelineEntry[];
}

export interface OrderTimelineEntry {
  fromStatus: OrderStatus | null;
  toStatus: OrderStatus;
  detail: unknown;
  createdAt: string;
}

export interface OrderItemSnapshot {
  id: string;
  kind: OrderItemKind;
  description: string;
  quantity: number;
  unitAmount: string;
  totalAmount: string;
  currency: string;
}
