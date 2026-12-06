/**
 * Cash-on-delivery lifecycle read from Shopify alone, so a store without a
 * courier, payment processor or reconciliation (every App Store install) still
 * sees delivered, returned and collected orders:
 *
 * - collected: a COD order paid in full after it shipped, or later than the
 *   checkout window. Only with COD evidence (a COD cue, or no method other
 *   than Shopify's "manual"); transfers, wallets, cards authorized at checkout,
 *   deposits and payments at checkout are not collections (see map-payment.ts);
 * - delivered: a fulfillment Shopify reports as delivered, or a collected COD
 *   order (the cash came in at the door);
 * - returned: an order that had shipped and is then cancelled or refunded.
 *
 * Stores a courier or reconciliation drives keep their data
 * (cod-ownership.ts, payment-update.ts). Pure helpers: no I/O, unit-tested.
 */

/** A payment recorded this soon after the order was placed counts as paid at checkout. */
export const SHOPIFY_PAID_AT_CREATE_WINDOW_MS = 10 * 60 * 1000;

/** When the order's payment was recorded, relative to the moment it was placed. */
export type ShopifyPaidTiming = "at_create" | "after_create" | "unpaid" | "unknown";

export const SHOPIFY_PAID_TIMINGS: readonly ShopifyPaidTiming[] = [
  "at_create",
  "after_create",
  "unpaid",
  "unknown",
];

/** One fulfillment, from GraphQL (`status`, `displayStatus`, `deliveredAt`, `createdAt`) or REST (`status`, `shipment_status`). */
export type ShopifyFulfillmentSignal = {
  status?: string | null;
  shipmentStatus?: string | null;
  deliveredAt?: string | null;
  createdAt?: string | null;
};

/** One order transaction from GraphQL `Order.transactions`. */
export type ShopifyTransactionSignal = {
  kind?: string | null;
  status?: string | null;
  processedAt?: string | null;
  createdAt?: string | null;
};

function upper(value: string | null | undefined): string {
  return (value ?? "").trim().toUpperCase().replace(/[\s-]+/g, "_");
}

function parseTime(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const at = Date.parse(raw);
  return Number.isFinite(at) ? at : null;
}

/** Financial statuses that mean money came in (GraphQL `PAID`, REST `paid`). */
export function isShopifyFinanciallyPaid(financialStatus: string | null | undefined): boolean {
  const financial = upper(financialStatus);
  return financial === "PAID" || financial === "PARTIALLY_PAID";
}

/**
 * Paid in full at some point: PAID, or PARTIALLY_REFUNDED (paid, then part of it
 * refunded). A partial payment (a deposit) is not a COD collection.
 */
export function isShopifyFullyPaid(financialStatus: string | null | undefined): boolean {
  const financial = upper(financialStatus);
  return financial === "PAID" || financial === "PARTIALLY_REFUNDED";
}

/** Fulfillments that never left the store: cancelled, failed or voided labels. */
function isVoidFulfillment(fulfillment: ShopifyFulfillmentSignal): boolean {
  const status = upper(fulfillment.status);
  const shipment = upper(fulfillment.shipmentStatus);
  return (
    status === "CANCELLED" ||
    status === "CANCELED" ||
    status === "ERROR" ||
    status === "FAILURE" ||
    shipment === "CANCELED" ||
    shipment === "CANCELLED" ||
    shipment === "LABEL_VOIDED"
  );
}

/** True once any fulfillment of the order is reported delivered. */
export function shopifyFulfillmentDelivered(
  fulfillments: readonly ShopifyFulfillmentSignal[] | null | undefined,
): boolean {
  return (fulfillments ?? []).some(
    (fulfillment) =>
      !isVoidFulfillment(fulfillment) &&
      (upper(fulfillment.shipmentStatus) === "DELIVERED" || parseTime(fulfillment.deliveredAt) !== null),
  );
}

/** True when the order left the store: fulfilled, partly fulfilled, or a live fulfillment exists. */
export function shopifyOrderShipped(input: {
  fulfillmentStatus?: string | null;
  fulfillments?: readonly ShopifyFulfillmentSignal[] | null;
}): boolean {
  const status = upper(input.fulfillmentStatus);
  if (status === "FULFILLED" || status === "PARTIAL" || status === "PARTIALLY_FULFILLED") return true;
  return (input.fulfillments ?? []).some((fulfillment) => !isVoidFulfillment(fulfillment));
}

/** When the order first left the store (earliest live fulfillment), or null. */
export function shopifyShippedAt(
  fulfillments: readonly ShopifyFulfillmentSignal[] | null | undefined,
): number | null {
  let earliest: number | null = null;
  for (const fulfillment of fulfillments ?? []) {
    if (isVoidFulfillment(fulfillment)) continue;
    const at = parseTime(fulfillment.createdAt);
    if (at !== null && (earliest === null || at < earliest)) earliest = at;
  }
  return earliest;
}

/**
 * A payment is cash collected when it was recorded after the order shipped,
 * or later than the checkout window; otherwise it was paid at checkout.
 */
function timingFor(paidAt: number, createdAt: number, shippedAt: number | null): "at_create" | "after_create" {
  if (shippedAt !== null && paidAt >= shippedAt) return "after_create";
  return paidAt - createdAt <= SHOPIFY_PAID_AT_CREATE_WINDOW_MS ? "at_create" : "after_create";
}

/**
 * When the payment was recorded, from GraphQL transactions. "after_create"
 * when a successful sale or capture came after the order shipped or after
 * the checkout window (a COD balance paid at the door counts even after a
 * deposit at checkout); "at_create" when everything was paid at checkout or a
 * card was authorized online at checkout; "unpaid" until paid in full.
 */
export function shopifyPaidTimingFromTransactions(input: {
  orderCreatedAt: string | null | undefined;
  financialStatus: string | null | undefined;
  transactions: readonly ShopifyTransactionSignal[] | null | undefined;
  fulfillments?: readonly ShopifyFulfillmentSignal[] | null;
}): { timing: ShopifyPaidTiming; paidAt: string | null } {
  if (!isShopifyFullyPaid(input.financialStatus)) return { timing: "unpaid", paidAt: null };
  const created = parseTime(input.orderCreatedAt);
  if (created === null) return { timing: "unknown", paidAt: null };
  const shippedAt = shopifyShippedAt(input.fulfillments);

  let earliestPaid: number | null = null;
  let earliestLate: number | null = null;
  let authorizedAtCheckout: number | null = null;
  for (const transaction of input.transactions ?? []) {
    if (upper(transaction.status) !== "SUCCESS") continue;
    const at = parseTime(transaction.processedAt) ?? parseTime(transaction.createdAt);
    if (at === null) continue;
    const kind = upper(transaction.kind);
    if (kind === "AUTHORIZATION" || kind === "EMV_AUTHORIZATION") {
      if (timingFor(at, created, null) === "at_create") {
        authorizedAtCheckout = authorizedAtCheckout === null ? at : Math.min(authorizedAtCheckout, at);
      }
      continue;
    }
    if (kind !== "SALE" && kind !== "CAPTURE") continue;
    earliestPaid = earliestPaid === null ? at : Math.min(earliestPaid, at);
    if (timingFor(at, created, shippedAt) === "after_create") {
      earliestLate = earliestLate === null ? at : Math.min(earliestLate, at);
    }
  }

  // A card authorized online at checkout is an online payment, whenever it is captured.
  if (authorizedAtCheckout !== null) {
    return { timing: "at_create", paidAt: new Date(authorizedAtCheckout).toISOString() };
  }
  if (earliestLate !== null) return { timing: "after_create", paidAt: new Date(earliestLate).toISOString() };
  if (earliestPaid !== null) return { timing: "at_create", paidAt: new Date(earliestPaid).toISOString() };
  return { timing: "unknown", paidAt: null };
}

/**
 * Webhook bodies carry no transactions: date the payment by when the update
 * arrived. Paid once the order already shipped means cash collected; paid
 * this close to the order's creation means the checkout itself.
 */
export function shopifyPaidTimingAtWebhook(input: {
  orderCreatedAt: string | null | undefined;
  observedAt: Date;
  /** The order had shipped when this update was sent. */
  shipped?: boolean;
}): "at_create" | "after_create" | "unknown" {
  if (input.shipped) return "after_create";
  const created = parseTime(input.orderCreatedAt);
  if (created === null) return "unknown";
  return timingFor(input.observedAt.getTime(), created, null);
}

/**
 * Cash collected for a COD order Shopify shows as paid: what Shopify received,
 * net of refunds when known, never above the order total; the total otherwise.
 */
export function shopifyCollectedAmount(input: {
  totalAmount: number;
  receivedAmount?: number | null;
}): number {
  const total = Number.isFinite(input.totalAmount) ? Math.max(0, input.totalAmount) : 0;
  const received =
    typeof input.receivedAmount === "number" && Number.isFinite(input.receivedAmount)
      ? Math.max(0, input.receivedAmount)
      : null;
  return received !== null && received > 0 ? Math.min(total, received) : total;
}
