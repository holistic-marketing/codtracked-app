/**
 * What a Shopify order event does to the stored payment and status: the COD
 * lifecycle rules of cod-lifecycle.ts plus the locks of map-payment.ts. Pure:
 * the job handlers read the order, call these, then write the result.
 *
 * The Shopify-derived lifecycle (collected, delivered, returned) only applies
 * to stores where Shopify alone tells the COD story (`shopifyOwnsCodLifecycle`);
 * a courier, payment processor or reconciliation keeps control everywhere else.
 */

import {
  isShopifyFullyPaid,
  shopifyCollectedAmount,
  shopifyPaidTimingAtWebhook,
  type ShopifyPaidTiming,
} from "@/lib/integrations/shopify/cod-lifecycle";
import {
  SHOPIFY_COD_COLLECTED_AMOUNT_KEY,
  SHOPIFY_COD_COLLECTED_AT_KEY,
  SHOPIFY_PAID_AT_CREATE_KEY,
  shopifyOwnsCollection,
  shouldApplyShopifyPaymentUpdate,
  type ShopifyMappedPaymentStatus,
  type ShopifyPaymentKind,
} from "@/lib/integrations/shopify/map-payment";
import { shouldApplyShopifyOrderStatus } from "@/lib/orders/status-precedence";
import type { OrderStatus } from "@/types/orders";

/** Order metadata key set when Shopify's data (not a courier) marked the order delivered. */
export const SHOPIFY_DELIVERED_AT_KEY = "shopify_delivered_at";

/** Order metadata key: Shopify's updated_at of the newest snapshot applied to the row. */
export const SHOPIFY_SOURCE_UPDATED_AT_KEY = "shopify_source_updated_at";

/**
 * True when the payload is an older Shopify snapshot than the one the row
 * already reflects (a queued sync job running after a newer webhook).
 */
export function isStaleShopifyPayload(
  payloadUpdatedAt: string | null | undefined,
  metadata: Record<string, unknown>,
): boolean {
  const stored = metadata[SHOPIFY_SOURCE_UPDATED_AT_KEY];
  if (!payloadUpdatedAt || typeof stored !== "string") return false;
  const incoming = Date.parse(payloadUpdatedAt);
  const applied = Date.parse(stored);
  return Number.isFinite(incoming) && Number.isFinite(applied) && incoming < applied;
}

export type ShopifyPaymentPayload = {
  payment_kind?: ShopifyPaymentKind;
  payment_status?: ShopifyMappedPaymentStatus;
  expected_cod_amount?: number | null;
  collected_cod_amount?: number | null;
  total_amount?: number;
  source_created_at?: string;
  order_status?: string;
  shopify_base_order_status?: string;
  shopify_financial_status?: string;
  shopify_paid_timing?: ShopifyPaidTiming;
  shopify_received_amount?: number | null;
  shopify_cod_collected_at?: string;
  shopify_shipped?: boolean;
  shopify_updated_at?: string;
  shopify_cod_collection_eligible?: boolean;
  shopify_cod_signal?: boolean;
  shopify_fulfillment_delivered?: boolean;
};

function isCollection(status: string | null | undefined): boolean {
  return status === "cash_collected" || status === "partially_collected";
}

/**
 * For stores a courier or reconciliation drives, keep the mapping from before
 * the Shopify-derived lifecycle: a collection Shopify inferred becomes cash
 * still expected for an order with a COD cue, and a prepaid payment for an
 * order without one; the status comes from fulfillment alone.
 */
export function withoutShopifyLifecycle(payload: ShopifyPaymentPayload): ShopifyPaymentPayload {
  const next: ShopifyPaymentPayload = { ...payload };
  if (isCollection(next.payment_status)) {
    if (next.shopify_cod_signal === false) {
      next.payment_kind = "prepaid";
      next.payment_status = "unpaid";
      next.expected_cod_amount = null;
    } else {
      next.payment_status = "cash_expected";
      next.expected_cod_amount =
        typeof next.total_amount === "number" ? next.total_amount : next.expected_cod_amount;
    }
    next.collected_cod_amount = undefined;
    next.shopify_cod_collected_at = undefined;
  }
  if (next.shopify_base_order_status !== undefined) next.order_status = next.shopify_base_order_status;
  else if (next.order_status === "delivered" || next.order_status === "returned") next.order_status = undefined;
  return next;
}

/** Metadata and columns the create job adds to a new row. */
export function shopifyCreatedLifecycleFields(input: {
  payload: ShopifyPaymentPayload;
  now: string;
}): { metadata: Record<string, unknown>; cash_collected_at?: string } {
  const { payload } = input;
  const metadata: Record<string, unknown> = {};
  switch (payload.shopify_paid_timing) {
    case "at_create":
      metadata[SHOPIFY_PAID_AT_CREATE_KEY] = true;
      break;
    case "after_create":
    case "unpaid":
      metadata[SHOPIFY_PAID_AT_CREATE_KEY] = false;
      break;
    default:
      break;
  }
  if (payload.order_status === "delivered") metadata[SHOPIFY_DELIVERED_AT_KEY] = input.now;
  if (payload.shopify_updated_at) metadata[SHOPIFY_SOURCE_UPDATED_AT_KEY] = payload.shopify_updated_at;
  if (payload.payment_status === "cash_collected") {
    const at = payload.shopify_cod_collected_at ?? input.now;
    metadata[SHOPIFY_COD_COLLECTED_AT_KEY] = at;
    metadata[SHOPIFY_COD_COLLECTED_AMOUNT_KEY] =
      payload.collected_cod_amount ?? payload.total_amount ?? null;
    return { metadata, cash_collected_at: at };
  }
  return { metadata };
}

export type ShopifyPaymentUpdateInput = {
  payload: ShopifyPaymentPayload;
  existing: {
    payment_status: string | null;
    expected_cod_amount: number | string | null;
    collected_cod_amount: number | string | null;
    cash_collected_at: string | null;
    metadata: Record<string, unknown>;
  };
  /** Shopify alone tells this store's COD story (no courier, payment processor or reconciliation). */
  shopifyOwnsLifecycle: boolean;
  now: Date;
};

export type ShopifyPaymentUpdatePlan = {
  payment_status?: ShopifyMappedPaymentStatus;
  expected_cod_amount?: number | null;
  collected_cod_amount?: number | null;
  cash_collected_at?: string | null;
  /** Keys to merge into the order metadata. */
  metadata: Record<string, unknown>;
  /** The COD cash is collected: the order counts as delivered. */
  collected: boolean;
  /**
   * The sync inferred a collection for an order paid in full at checkout (an
   * extra payment later is not COD cash): its status must ignore it too.
   */
  rejectedCollection: boolean;
};

function storedKind(metadata: Record<string, unknown>): ShopifyPaymentKind | null {
  const kind = metadata.shopify_payment_kind;
  return kind === "cod" || kind === "prepaid" ? kind : null;
}

/**
 * Webhook updates say only "paid", not when. Compare with the order at
 * creation, dated by the webhook's updated_at; rows stored before the
 * creation flag existed wait for the scheduled GraphQL sync, which reads the
 * transactions.
 */
function resolvedTiming(input: ShopifyPaymentUpdateInput): ShopifyPaidTiming | undefined {
  const timing = input.payload.shopify_paid_timing;
  if (timing !== "unknown") return timing;
  const stored = input.existing.metadata[SHOPIFY_PAID_AT_CREATE_KEY];
  if (stored === true) return "at_create";
  if (stored === false) {
    const updatedAt = input.payload.shopify_updated_at ? new Date(input.payload.shopify_updated_at) : null;
    return shopifyPaidTimingAtWebhook({
      orderCreatedAt: input.payload.source_created_at,
      observedAt: updatedAt && Number.isFinite(updatedAt.getTime()) ? updatedAt : input.now,
      shipped: input.payload.shopify_shipped === true,
    });
  }
  return "unknown";
}

export function planShopifyPaymentUpdate(input: ShopifyPaymentUpdateInput): ShopifyPaymentUpdatePlan {
  const { existing, now } = input;
  const payload = input.shopifyOwnsLifecycle ? input.payload : withoutShopifyLifecycle(input.payload);
  const meta = existing.metadata;
  const kindChanged = payload.payment_kind !== input.payload.payment_kind;
  const stored = meta[SHOPIFY_PAID_AT_CREATE_KEY];
  const timing = resolvedTiming({ ...input, payload });

  const metadata: Record<string, unknown> = {};
  if (kindChanged && payload.payment_kind) metadata.shopify_payment_kind = payload.payment_kind;
  if (timing === "at_create") metadata[SHOPIFY_PAID_AT_CREATE_KEY] = true;
  // A later extra payment does not undo "paid in full at checkout".
  else if (timing === "after_create" && stored !== true) metadata[SHOPIFY_PAID_AT_CREATE_KEY] = false;
  else if (timing === "unpaid" && typeof stored !== "boolean") metadata[SHOPIFY_PAID_AT_CREATE_KEY] = false;

  let incoming = payload.payment_status;
  let collectedAmount = payload.collected_cod_amount;
  let collectedAt = payload.shopify_cod_collected_at;
  let expectedOverride: { value: number | null } | null = null;
  let rejectedCollection = false;
  const kind = payload.payment_kind ?? storedKind(meta);
  const financial = (payload.shopify_financial_status ?? "").toUpperCase();
  const fullyPaid = isShopifyFullyPaid(financial);

  // The sync dated a payment after checkout, but the order was paid in full at
  // checkout: a later extra payment is not COD cash. Keep the payment as stored.
  if (incoming === "cash_collected" && payload.shopify_paid_timing === "after_create" && stored === true) {
    rejectedCollection = true;
    const keep = storedKind(meta);
    if (keep) metadata.shopify_payment_kind = keep;
    return { metadata, collected: false, rejectedCollection };
  }

  // Update jobs drop the payment fields of an order with no COD or online cue
  // whose payment Shopify's data cannot date (see map-order.ts forUpdateJob).
  const stripped =
    payload.payment_status === undefined &&
    payload.payment_kind === undefined &&
    payload.shopify_paid_timing !== undefined;
  if (stripped && (fullyPaid || financial === "PARTIALLY_PAID")) {
    // Paid at checkout, or a store whose COD lifecycle is not Shopify's: an online/prepaid payment.
    if (!input.shopifyOwnsLifecycle || (fullyPaid && timing === "at_create")) {
      incoming = "unpaid";
      expectedOverride = { value: null };
      metadata.shopify_payment_kind = "prepaid";
    }
  }

  if (
    input.shopifyOwnsLifecycle &&
    payload.shopify_paid_timing === "unknown" &&
    timing === "after_create" &&
    kind === "cod" &&
    fullyPaid &&
    payload.shopify_cod_collection_eligible === true
  ) {
    const total =
      typeof payload.total_amount === "number"
        ? payload.total_amount
        : Number(existing.expected_cod_amount ?? 0);
    incoming = "cash_collected";
    collectedAmount = shopifyCollectedAmount({ totalAmount: total, receivedAmount: payload.shopify_received_amount });
    collectedAt = payload.shopify_updated_at ?? now.toISOString();
  }

  if (
    !shouldApplyShopifyPaymentUpdate({
      current: existing.payment_status,
      incoming,
      collectedAmount: existing.collected_cod_amount,
      metadata: meta,
    })
  ) {
    return { metadata, collected: false, rejectedCollection };
  }

  const plan: ShopifyPaymentUpdatePlan = { metadata, collected: false, rejectedCollection };
  if (incoming) plan.payment_status = incoming;
  if (expectedOverride) {
    plan.expected_cod_amount = expectedOverride.value;
    return plan;
  }

  if (incoming === "cash_collected") {
    const total = typeof payload.total_amount === "number" ? payload.total_amount : null;
    if (total !== null) plan.expected_cod_amount = total;
    const amount = collectedAmount ?? total;
    plan.collected_cod_amount = amount;
    const at = typeof meta[SHOPIFY_COD_COLLECTED_AT_KEY] === "string"
      ? (meta[SHOPIFY_COD_COLLECTED_AT_KEY] as string)
      : (collectedAt ?? now.toISOString());
    metadata[SHOPIFY_COD_COLLECTED_AT_KEY] = at;
    metadata[SHOPIFY_COD_COLLECTED_AMOUNT_KEY] = amount;
    if (!existing.cash_collected_at) plan.cash_collected_at = at;
    plan.collected = true;
    return plan;
  }

  if (
    incoming === "refunded" &&
    shopifyOwnsCollection({
      current: existing.payment_status,
      collectedAmount: existing.collected_cod_amount,
      metadata: meta,
    })
  ) {
    plan.collected_cod_amount = null;
    plan.cash_collected_at = null;
    metadata[SHOPIFY_COD_COLLECTED_AMOUNT_KEY] = null;
  }

  if (payload.expected_cod_amount !== undefined) {
    plan.expected_cod_amount = payload.expected_cod_amount;
  } else if (typeof payload.total_amount === "number") {
    // Only refresh the COD amount while the payment is still Shopify's and the order is COD.
    const treatsAsCod =
      kind === "cod" ||
      (!kind &&
        (existing.payment_status === "cash_expected" ||
          (existing.expected_cod_amount != null && Number(existing.expected_cod_amount) > 0)));
    plan.expected_cod_amount = treatsAsCod ? payload.total_amount : null;
  }
  return plan;
}

/**
 * The order status an update writes, or undefined. A collection means the
 * order was delivered; a delivery Shopify's own data recorded can still turn
 * into a return or cancellation (a courier's delivery cannot).
 */
export function planShopifyOrderStatus(input: {
  current: OrderStatus;
  payload: ShopifyPaymentPayload;
  collected: boolean;
  shopifyOwnsLifecycle: boolean;
  metadata: Record<string, unknown>;
  now: string;
  /** The payment plan refused a collection the sync inferred: ignore its "delivered" too. */
  rejectedCollection?: boolean;
}): { status?: OrderStatus; metadata: Record<string, unknown> } {
  const metadata: Record<string, unknown> = {};
  const payload =
    input.shopifyOwnsLifecycle && !input.rejectedCollection
      ? input.payload
      : withoutShopifyLifecycle(input.payload);
  // A refused collection drops its "delivered", but not one Shopify's fulfillment reported.
  if (
    input.shopifyOwnsLifecycle &&
    input.rejectedCollection &&
    input.payload.shopify_fulfillment_delivered === true &&
    payload.order_status !== "cancelled" &&
    payload.order_status !== "returned"
  ) {
    payload.order_status = "delivered";
  }
  const fromPayload = payload.order_status as OrderStatus | undefined;
  const incoming: OrderStatus | undefined =
    input.collected && input.shopifyOwnsLifecycle && fromPayload !== "cancelled" && fromPayload !== "returned"
      ? "delivered"
      : fromPayload;
  if (!incoming) return { metadata };

  const deliveredByShopify =
    input.current === "delivered" && typeof input.metadata[SHOPIFY_DELIVERED_AT_KEY] === "string";
  const allowed =
    shouldApplyShopifyOrderStatus(input.current, incoming) ||
    (input.shopifyOwnsLifecycle && deliveredByShopify && (incoming === "returned" || incoming === "cancelled"));
  if (!allowed) return { metadata };

  if (incoming === "delivered" && input.current !== "delivered" && input.shopifyOwnsLifecycle) {
    metadata[SHOPIFY_DELIVERED_AT_KEY] = input.now;
  }
  return { status: incoming, metadata };
}
