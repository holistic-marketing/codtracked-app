import type { ProviderSyncEnqueueItem } from "@/lib/integrations/contracts/common";
import {
  mapGraphqlCustomerFields,
  mapRestCustomerFields,
  type ShopifyGraphqlCustomer,
  type ShopifyGraphqlMailingAddress,
  type ShopifyMappedCustomer,
  type ShopifyMappedShipping,
  type ShopifyRestCustomer,
  type ShopifyRestShippingAddress,
} from "@/lib/integrations/shopify/map-customer";
import {
  mapGraphqlLineItems,
  mapRestLineItems,
  type ShopifyGraphqlLineItemNode,
  type ShopifyMappedLineItem,
  type ShopifyRestLineItem,
} from "@/lib/integrations/shopify/map-line-items";
import {
  mapRestOrderAttribution,
  type ShopifyGraphqlCustomerVisit,
  type ShopifyMappedAttribution,
} from "@/lib/integrations/shopify/map-attribution";
import {
  mapShopifyPayment,
  shopifyPaymentSignals,
  type ShopifyMappedPayment,
} from "@/lib/integrations/shopify/map-payment";
import {
  isShopifyFullyPaid,
  shopifyFulfillmentDelivered,
  shopifyOrderShipped,
  shopifyPaidTimingFromTransactions,
  type ShopifyFulfillmentSignal,
  type ShopifyPaidTiming,
} from "@/lib/integrations/shopify/cod-lifecycle";

/** Extract numeric id from `gid://shopify/Order/123` or pass through digits. */
export function shopifyGidToExternalId(gidOrId: string): string {
  const trimmed = gidOrId.trim();
  const match = /\/(\d+)\s*$/.exec(trimmed);
  if (match?.[1]) return match[1];
  if (/^\d+$/.test(trimmed)) return trimmed;
  return trimmed;
}

export type ShopifyOrderJobPayload = {
  external_order_id: string;
  order_number?: string;
  /** Shopify's order date (UTC ISO). */
  source_created_at?: string;
  currency_code: string;
  total_amount: number;
  subtotal_amount?: number;
  shipping_amount?: number;
  order_status?: string;
  mode: "live";
  customer?: ShopifyMappedCustomer;
  shipping?: ShopifyMappedShipping;
  line_items?: ShopifyMappedLineItem[];
  shipping_lines?: Array<{ title?: string; code?: string }>;
  note_attributes?: Array<{ name?: string | null; value?: string | null }>;
  payment_kind?: ShopifyMappedPayment["payment_kind"];
  payment_status?: ShopifyMappedPayment["payment_status"];
  expected_cod_amount?: number | null;
  /** Set when Shopify shows a COD order as paid after checkout (cash collected). */
  collected_cod_amount?: number | null;
  /** Shopify's financial status, upper-cased (PAID, PENDING…). */
  shopify_financial_status?: string;
  /** When Shopify recorded the payment relative to checkout; "unknown" in webhook updates. */
  shopify_paid_timing?: ShopifyPaidTiming;
  /** When Shopify recorded the COD collection (GraphQL transactions only). */
  shopify_cod_collected_at?: string;
  /** What Shopify shows as received (webhook: total − outstanding), when known. */
  shopify_received_amount?: number;
  /** The order had shipped when Shopify sent the webhook. */
  shopify_shipped?: boolean;
  /** When Shopify last changed the order (`updated_at`): dates a webhook payment and spots stale snapshots. */
  shopify_updated_at?: string;
  /** A later payment may count as COD cash: a COD cue, or no method but "manual", and no online cue. */
  shopify_cod_collection_eligible?: boolean;
  /** The order carries an explicit COD cue (tag or payment method). */
  shopify_cod_signal?: boolean;
  /** A fulfillment Shopify reports as delivered (not inferred from a payment). */
  shopify_fulfillment_delivered?: boolean;
  /**
   * Status from Shopify's fulfillment and cancellation alone, without the COD
   * lifecycle (delivered/returned/collected). Used for stores a courier or
   * reconciliation drives.
   */
  shopify_base_order_status?: string;
  attribution?: ShopifyMappedAttribution;
};

/** REST webhook Order resource (orders/create | orders/updated). */
export type ShopifyRestOrder = {
  id?: number | string;
  admin_graphql_api_id?: string;
  name?: string | null;
  order_number?: number | string | null;
  currency?: string | null;
  total_price?: string | number | null;
  subtotal_price?: string | number | null;
  total_shipping_price?: string | number | null;
  total_shipping_price_set?: {
    shop_money?: { amount?: string | number | null; currency_code?: string | null } | null;
    presentment_money?: { amount?: string | number | null; currency_code?: string | null } | null;
  } | null;
  current_total_price?: string | number | null;
  current_subtotal_price?: string | number | null;
  current_shipping_price_set?: {
    shop_money?: { amount?: string | number | null; currency_code?: string | null } | null;
    presentment_money?: { amount?: string | number | null; currency_code?: string | null } | null;
  } | null;
  shipping_lines?: Array<{
    title?: string | null;
    code?: string | null;
    price?: string | number | null;
    discounted_price?: string | number | null;
    price_set?: {
      shop_money?: { amount?: string | number | null } | null;
    } | null;
    discounted_price_set?: {
      shop_money?: { amount?: string | number | null } | null;
    } | null;
  } | null> | null;
  cancelled_at?: string | null;
  financial_status?: string | null;
  fulfillment_status?: string | null;
  fulfillments?: Array<{
    status?: string | null;
    shipment_status?: string | null;
  } | null> | null;
  /** What the customer still owes; total − outstanding is what Shopify received. */
  total_outstanding?: string | number | null;
  updated_at?: string | null;
  created_at?: string | null;
  email?: string | null;
  phone?: string | null;
  tags?: string | string[] | null;
  gateway?: string | null;
  payment_gateway_names?: string[] | null;
  customer?: ShopifyRestCustomer | null;
  shipping_address?: ShopifyRestShippingAddress | null;
  line_items?: ShopifyRestLineItem[] | null;
  landing_site?: string | null;
  referring_site?: string | null;
  note?: string | null;
  note_attributes?: Array<{ name?: string | null; value?: string | null }> | null;
};

export type ShopifyGraphqlOrderNode = {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  cancelledAt?: string | null;
  displayFinancialStatus?: string | null;
  displayFulfillmentStatus?: string | null;
  email?: string | null;
  phone?: string | null;
  tags?: string[] | null;
  paymentGatewayNames?: string[] | null;
  totalPriceSet?: { shopMoney?: { amount?: string; currencyCode?: string } | null } | null;
  subtotalPriceSet?: { shopMoney?: { amount?: string; currencyCode?: string } | null } | null;
  totalShippingPriceSet?: { shopMoney?: { amount?: string; currencyCode?: string } | null } | null;
  currentShippingPriceSet?: { shopMoney?: { amount?: string; currencyCode?: string } | null } | null;
  shippingLines?: {
    edges?: Array<{
      node?: {
        title?: string | null;
        isRemoved?: boolean | null;
        discountedPriceSet?: { shopMoney?: { amount?: string; currencyCode?: string } | null } | null;
        originalPriceSet?: { shopMoney?: { amount?: string; currencyCode?: string } | null } | null;
      } | null;
    } | null> | null;
  } | null;
  customer?: ShopifyGraphqlCustomer | null;
  shippingAddress?: ShopifyGraphqlMailingAddress | null;
  lineItems?: { edges: Array<{ node: ShopifyGraphqlLineItemNode }> } | null;
  note?: string | null;
  customAttributes?: Array<{ key?: string | null; value?: string | null }> | null;
  customerJourneySummary?: {
    lastVisit?: ShopifyGraphqlCustomerVisit | null;
    firstVisit?: ShopifyGraphqlCustomerVisit | null;
  } | null;
  fulfillments?: Array<{
    status?: string | null;
    displayStatus?: string | null;
    deliveredAt?: string | null;
    createdAt?: string | null;
  } | null> | null;
  transactions?: Array<{
    kind?: string | null;
    status?: string | null;
    processedAt?: string | null;
    createdAt?: string | null;
  } | null> | null;
  totalReceivedSet?: { shopMoney?: { amount?: string; currencyCode?: string } | null } | null;
  totalRefundedSet?: { shopMoney?: { amount?: string; currencyCode?: string } | null } | null;
};

/** Shopify's order date as UTC ISO, or undefined when missing or unparseable. */
export function normalizeShopifyOrderDate(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  const at = Date.parse(raw);
  return Number.isFinite(at) ? new Date(at).toISOString() : undefined;
}

function parseMoney(value: string | number | null | undefined): number {
  if (typeof value === "number" && Number.isFinite(value)) return Math.max(0, value);
  if (typeof value === "string") {
    const n = Number.parseFloat(value);
    return Number.isFinite(n) ? Math.max(0, n) : 0;
  }
  return 0;
}

function moneyFromSet(
  set:
    | {
        shop_money?: { amount?: string | number | null } | null;
        presentment_money?: { amount?: string | number | null } | null;
      }
    | null
    | undefined,
): number | null {
  const raw = set?.shop_money?.amount ?? set?.presentment_money?.amount;
  if (raw == null || String(raw).trim() === "") return null;
  return parseMoney(raw);
}

function mapRestShippingLines(
  order: ShopifyRestOrder,
): Array<{ title?: string; code?: string }> | undefined {
  if (!Array.isArray(order.shipping_lines) || order.shipping_lines.length === 0) return undefined;
  const lines = order.shipping_lines
    .map((line) => ({
      title: typeof line?.title === "string" ? line.title.trim() : undefined,
      code: typeof line?.code === "string" ? line.code.trim() : undefined,
    }))
    .filter((line) => line.title || line.code);
  return lines.length ? lines : undefined;
}

function mapGraphqlShippingLines(
  node: ShopifyGraphqlOrderNode,
): Array<{ title?: string; code?: string }> | undefined {
  const edges = node.shippingLines?.edges ?? [];
  const lines = edges
    .map((edge) => ({
      title: typeof edge?.node?.title === "string" ? edge.node.title.trim() : undefined,
      code: undefined,
    }))
    .filter((line) => line.title);
  return lines.length ? lines : undefined;
}

/** Prefer Shopify shipping totals; fall back to summing shipping_lines. */
export function mapRestShippingAmount(order: ShopifyRestOrder): number {
  const fromCurrent = moneyFromSet(order.current_shipping_price_set);
  if (fromCurrent != null) return fromCurrent;

  const fromSet = moneyFromSet(order.total_shipping_price_set);
  if (fromSet != null) return fromSet;

  if (order.total_shipping_price != null && String(order.total_shipping_price).trim() !== "") {
    return parseMoney(order.total_shipping_price);
  }
  if (!Array.isArray(order.shipping_lines) || order.shipping_lines.length === 0) return 0;
  return order.shipping_lines.reduce((sum, line) => {
    if (!line) return sum;
    const fromLineSet = moneyFromSet(line.discounted_price_set) ?? moneyFromSet(line.price_set);
    if (fromLineSet != null) return sum + fromLineSet;
    const price = line.discounted_price ?? line.price;
    return sum + parseMoney(price);
  }, 0);
}

/** Shopify GraphQL shipping: current set → total set → sum of active shippingLines. */
export function mapGraphqlShippingAmount(node: ShopifyGraphqlOrderNode): number {
  const current = node.currentShippingPriceSet?.shopMoney?.amount;
  if (current != null && String(current).trim() !== "") return parseMoney(current);

  const total = node.totalShippingPriceSet?.shopMoney?.amount;
  if (total != null && String(total).trim() !== "") return parseMoney(total);

  const edges = node.shippingLines?.edges;
  if (!Array.isArray(edges) || edges.length === 0) return 0;
  return edges.reduce((sum, edge) => {
    const line = edge?.node;
    if (!line || line.isRemoved) return sum;
    const amount =
      line.discountedPriceSet?.shopMoney?.amount ?? line.originalPriceSet?.shopMoney?.amount;
    return sum + parseMoney(amount);
  }, 0);
}

/**
 * Order status from Shopify alone (see cod-lifecycle.ts). Carrier statuses keep
 * precedence when the job applies it (`shouldApplyShopifyOrderStatus`).
 */
export function mapShopifyOrderStatus(input: {
  cancelledAt?: string | null;
  financialStatus?: string | null;
  fulfillmentStatus?: string | null;
  fulfillments?: readonly ShopifyFulfillmentSignal[] | null;
  /** COD order marked as paid after checkout: the cash was collected at the door. */
  codCollected?: boolean;
}): string | undefined {
  const shipped = shopifyOrderShipped(input);
  const financial = (input.financialStatus ?? "").toUpperCase().replace(/\s+/g, "_");
  if (input.cancelledAt) return shipped ? "returned" : "cancelled";
  if (financial === "REFUNDED" || financial === "VOIDED") return shipped ? "returned" : "cancelled";
  if (shopifyFulfillmentDelivered(input.fulfillments) || input.codCollected) return "delivered";
  const fulfillment = (input.fulfillmentStatus ?? "").toUpperCase();
  if (fulfillment === "FULFILLED") return "shipped";
  if (fulfillment === "PARTIAL" || fulfillment === "PARTIALLY_FULFILLED") return "ready_to_ship";
  if (financial === "PAID" || financial === "PARTIALLY_PAID") return "confirmed";
  return undefined;
}

/** Status from fulfillment and cancellation only (no delivered/returned from Shopify). */
export function mapShopifyBaseOrderStatus(input: {
  cancelledAt?: string | null;
  financialStatus?: string | null;
  fulfillmentStatus?: string | null;
}): string | undefined {
  if (input.cancelledAt) return "cancelled";
  const fulfillment = (input.fulfillmentStatus ?? "").toUpperCase();
  if (fulfillment === "FULFILLED") return "shipped";
  if (fulfillment === "PARTIAL" || fulfillment === "PARTIALLY_FULFILLED") return "ready_to_ship";
  const financial = (input.financialStatus ?? "").toUpperCase().replace(/\s+/g, "_");
  if (financial === "REFUNDED" || financial === "VOIDED") return "cancelled";
  if (financial === "PAID" || financial === "PARTIALLY_PAID") return "confirmed";
  return undefined;
}

function isCollection(status: ShopifyMappedPayment["payment_status"]): boolean {
  return status === "cash_collected" || status === "partially_collected";
}

/**
 * Update jobs must not overwrite what the order was stored as when Shopify's
 * data cannot tell: for an order with no COD or online cue and no method other
 * than "manual", a refund keeps its kind, and a payment whose date is unknown
 * (webhook) or partial is left to the job, which compares it with the order.
 */
function forUpdateJob(
  payload: ShopifyOrderJobPayload,
  input: { financialStatus?: string | null; ambiguousManual: boolean; paidTiming: ShopifyPaidTiming },
): ShopifyOrderJobPayload {
  if (!input.ambiguousManual) return payload;
  const financial = (input.financialStatus ?? "").toUpperCase().replace(/\s+/g, "_");
  const rest = { ...payload };
  if (financial === "REFUNDED" || financial === "VOIDED") {
    delete rest.payment_kind;
    return rest;
  }
  if ((isShopifyFullyPaid(financial) && input.paidTiming === "unknown") || financial === "PARTIALLY_PAID") {
    delete rest.payment_kind;
    delete rest.payment_status;
    delete rest.expected_cod_amount;
    delete rest.collected_cod_amount;
  }
  return rest;
}

function restFulfillmentSignals(order: ShopifyRestOrder): ShopifyFulfillmentSignal[] {
  return (order.fulfillments ?? [])
    .filter((row): row is NonNullable<typeof row> => Boolean(row))
    .map((row) => ({ status: row.status ?? null, shipmentStatus: row.shipment_status ?? null }));
}

/** What Shopify received: total minus what is still outstanding (null when unknown). */
function restReceivedAmount(order: ShopifyRestOrder, total: number): number | null {
  if (order.total_outstanding == null || String(order.total_outstanding).trim() === "") return null;
  return Math.max(0, total - parseMoney(order.total_outstanding));
}

function attachMappedParts(
  payload: ShopifyOrderJobPayload,
  mapped: {
    customer?: ShopifyMappedCustomer;
    shipping?: ShopifyMappedShipping;
    line_items: ShopifyMappedLineItem[];
    shipping_lines?: Array<{ title?: string; code?: string }>;
    note_attributes?: Array<{ name?: string | null; value?: string | null }>;
    payment: ShopifyMappedPayment;
    attribution?: ShopifyMappedAttribution;
  },
): ShopifyOrderJobPayload {
  return {
    ...payload,
    ...(mapped.customer ? { customer: mapped.customer } : {}),
    ...(mapped.shipping ? { shipping: mapped.shipping } : {}),
    line_items: mapped.line_items,
    ...(mapped.shipping_lines?.length ? { shipping_lines: mapped.shipping_lines } : {}),
    ...(mapped.note_attributes?.length ? { note_attributes: mapped.note_attributes } : {}),
    payment_kind: mapped.payment.payment_kind,
    payment_status: mapped.payment.payment_status,
    expected_cod_amount: mapped.payment.expected_cod_amount,
    ...(mapped.payment.collected_cod_amount != null
      ? { collected_cod_amount: mapped.payment.collected_cod_amount }
      : {}),
    ...(mapped.attribution ? { attribution: mapped.attribution } : {}),
  };
}

/**
 * orders/create webhook (and the base of orders/updated). At creation a paid
 * order was paid at checkout; webhooks carry no transactions to say otherwise.
 */
export function mapRestOrderToCreatedPayload(
  order: ShopifyRestOrder,
  options: { paidTiming?: ShopifyPaidTiming } = {},
): ShopifyOrderJobPayload {
  const externalId =
    order.id != null
      ? String(order.id)
      : order.admin_graphql_api_id
        ? shopifyGidToExternalId(order.admin_graphql_api_id)
        : "";
  const orderNumber =
    (typeof order.name === "string" && order.name.replace(/^#/, "").trim()) ||
    (order.order_number != null ? String(order.order_number) : undefined);
  const total_amount = parseMoney(order.current_total_price ?? order.total_price);
  const shipping_amount = mapRestShippingAmount(order);
  const rawSubtotal = order.current_subtotal_price ?? order.subtotal_price;
  const subtotal_amount =
    rawSubtotal != null
      ? parseMoney(rawSubtotal)
      : Math.max(0, total_amount - shipping_amount);
  // At creation an order paid in full was paid at checkout; a deposit (partly paid) was not.
  const paidTiming: ShopifyPaidTiming =
    options.paidTiming ?? (isShopifyFullyPaid(order.financial_status) ? "at_create" : "unpaid");
  const receivedAmount = restReceivedAmount(order, total_amount);
  const { codCollectionEligible, codSignal } = shopifyPaymentSignals({
    financialStatus: order.financial_status,
    tags: order.tags,
    paymentGatewayNames: order.payment_gateway_names,
    gateway: order.gateway,
  });
  const payment = mapShopifyPayment({
    financialStatus: order.financial_status,
    tags: order.tags,
    paymentGatewayNames: order.payment_gateway_names,
    gateway: order.gateway,
    totalAmount: total_amount,
    paidTiming,
    receivedAmount,
  });
  const fulfillments = restFulfillmentSignals(order);
  const order_status = mapShopifyOrderStatus({
    cancelledAt: order.cancelled_at,
    financialStatus: order.financial_status,
    fulfillmentStatus: order.fulfillment_status,
    fulfillments,
    codCollected: isCollection(payment.payment_status),
  });
  const baseStatus = mapShopifyBaseOrderStatus({
    cancelledAt: order.cancelled_at,
    financialStatus: order.financial_status,
    fulfillmentStatus: order.fulfillment_status,
  });
  const shipped = shopifyOrderShipped({ fulfillmentStatus: order.fulfillment_status, fulfillments });
  const sourceCreatedAt = normalizeShopifyOrderDate(order.created_at);
  const updatedAt = normalizeShopifyOrderDate(order.updated_at);
  const financialStatus = (order.financial_status ?? "").trim().toUpperCase();
  const base: ShopifyOrderJobPayload = {
    external_order_id: externalId,
    order_number: orderNumber,
    ...(sourceCreatedAt ? { source_created_at: sourceCreatedAt } : {}),
    currency_code: (order.currency || "PEN").slice(0, 3).toUpperCase(),
    total_amount,
    subtotal_amount,
    shipping_amount,
    mode: "live",
    ...(order_status ? { order_status } : {}),
    ...(financialStatus ? { shopify_financial_status: financialStatus } : {}),
    shopify_paid_timing: paidTiming,
    ...(receivedAmount !== null ? { shopify_received_amount: receivedAmount } : {}),
    shopify_shipped: shipped,
    shopify_cod_collection_eligible: codCollectionEligible,
    shopify_cod_signal: codSignal,
    shopify_fulfillment_delivered: shopifyFulfillmentDelivered(fulfillments),
    ...(updatedAt ? { shopify_updated_at: updatedAt } : {}),
    ...(baseStatus ? { shopify_base_order_status: baseStatus } : {}),
  };
  const customerShipping = mapRestCustomerFields({
    customer: order.customer,
    shipping_address: order.shipping_address,
    email: order.email,
    phone: order.phone,
  });
  return attachMappedParts(base, {
    ...customerShipping,
    line_items: mapRestLineItems(order.line_items),
    shipping_lines: mapRestShippingLines(order),
    note_attributes: Array.isArray(order.note_attributes)
      ? order.note_attributes.map((row) => ({
          name: row.name ?? undefined,
          value: row.value ?? null,
        }))
      : undefined,
    payment,
    attribution: mapRestOrderAttribution({
      landing_site: order.landing_site,
      referring_site: order.referring_site,
      note: order.note,
      note_attributes: order.note_attributes,
    }),
  });
}

/**
 * orders/updated webhook. The body does not say when a payment was recorded,
 * so an order paid in full has timing "unknown": the job compares it with what
 * it saw at creation (and the webhook's updated_at). See `forUpdateJob` for
 * orders whose kind Shopify's data cannot tell.
 */
export function mapRestOrderToUpdatedPayload(order: ShopifyRestOrder): ShopifyOrderJobPayload {
  const signals = shopifyPaymentSignals({
    financialStatus: order.financial_status,
    tags: order.tags,
    paymentGatewayNames: order.payment_gateway_names,
    gateway: order.gateway,
  });
  const paidTiming: ShopifyPaidTiming = isShopifyFullyPaid(order.financial_status) ? "unknown" : "unpaid";
  return forUpdateJob(mapRestOrderToCreatedPayload(order, { paidTiming }), {
    financialStatus: order.financial_status,
    ambiguousManual: signals.ambiguousManual,
    paidTiming,
  });
}

export function mapGraphqlOrderToEnqueue(
  node: ShopifyGraphqlOrderNode,
  action: "created" | "updated",
): ProviderSyncEnqueueItem {
  const externalId = shopifyGidToExternalId(node.id);
  const money = node.totalPriceSet?.shopMoney;
  const sub = node.subtotalPriceSet?.shopMoney;
  const shipping_amount = mapGraphqlShippingAmount(node);
  const total_amount = parseMoney(money?.amount);
  const subtotal_amount =
    sub?.amount != null
      ? parseMoney(sub.amount)
      : Math.max(0, total_amount - shipping_amount);
  const fulfillments = (node.fulfillments ?? [])
    .filter((row): row is NonNullable<typeof row> => Boolean(row))
    .map((row) => ({
      status: row.status ?? null,
      shipmentStatus: row.displayStatus ?? null,
      deliveredAt: row.deliveredAt ?? null,
      createdAt: row.createdAt ?? null,
    }));
  const paid = shopifyPaidTimingFromTransactions({
    orderCreatedAt: node.createdAt,
    financialStatus: node.displayFinancialStatus,
    transactions: (node.transactions ?? []).filter(
      (row): row is NonNullable<typeof row> => Boolean(row),
    ),
    fulfillments,
  });
  const received = node.totalReceivedSet?.shopMoney?.amount;
  const refunded = node.totalRefundedSet?.shopMoney?.amount;
  const receivedAmount =
    received != null && String(received).trim() !== ""
      ? Math.max(0, parseMoney(received) - (refunded != null ? parseMoney(refunded) : 0))
      : null;
  const payment = mapShopifyPayment({
    financialStatus: node.displayFinancialStatus,
    tags: node.tags,
    paymentGatewayNames: node.paymentGatewayNames,
    totalAmount: total_amount,
    paidTiming: paid.timing,
    receivedAmount,
  });
  const collected = isCollection(payment.payment_status);
  const order_status = mapShopifyOrderStatus({
    cancelledAt: node.cancelledAt,
    financialStatus: node.displayFinancialStatus,
    fulfillmentStatus: node.displayFulfillmentStatus,
    fulfillments,
    codCollected: collected,
  });
  const baseStatus = mapShopifyBaseOrderStatus({
    cancelledAt: node.cancelledAt,
    financialStatus: node.displayFinancialStatus,
    fulfillmentStatus: node.displayFulfillmentStatus,
  });
  const graphqlSignals = shopifyPaymentSignals({
    financialStatus: node.displayFinancialStatus,
    tags: node.tags,
    paymentGatewayNames: node.paymentGatewayNames,
  });
  const sourceCreatedAt = normalizeShopifyOrderDate(node.createdAt);
  const updatedAt = normalizeShopifyOrderDate(node.updatedAt);
  const financialStatus = (node.displayFinancialStatus ?? "").trim().toUpperCase();
  const base: ShopifyOrderJobPayload = {
    external_order_id: externalId,
    order_number: node.name.replace(/^#/, "").trim() || externalId,
    ...(sourceCreatedAt ? { source_created_at: sourceCreatedAt } : {}),
    currency_code: (money?.currencyCode || "PEN").slice(0, 3).toUpperCase(),
    total_amount,
    subtotal_amount,
    shipping_amount,
    mode: "live",
    ...(order_status ? { order_status } : {}),
    ...(financialStatus ? { shopify_financial_status: financialStatus } : {}),
    shopify_paid_timing: paid.timing,
    ...(collected && paid.paidAt ? { shopify_cod_collected_at: paid.paidAt } : {}),
    ...(baseStatus ? { shopify_base_order_status: baseStatus } : {}),
    ...(updatedAt ? { shopify_updated_at: updatedAt } : {}),
    shopify_cod_signal: graphqlSignals.codSignal,
    shopify_fulfillment_delivered: shopifyFulfillmentDelivered(fulfillments),
  };
  const customerShipping = mapGraphqlCustomerFields({
    customer: node.customer,
    shippingAddress: node.shippingAddress,
    email: node.email,
    phone: node.phone,
  });
  const journey = node.customerJourneySummary;
  const visit = journey?.lastVisit ?? journey?.firstVisit ?? null;
  const utm = visit?.utmParameters;
  const payload = attachMappedParts(base, {
    ...customerShipping,
    line_items: mapGraphqlLineItems(node.lineItems?.edges),
    shipping_lines: mapGraphqlShippingLines(node),
    note_attributes: [
      ...(node.customAttributes ?? []).map((row) => ({
        name: row.key ?? undefined,
        value: row.value ?? null,
      })),
    ],
    payment,
    // Prefer REST-style merge so GraphQL sync also picks up order.note (admin notes / UTM text).
    attribution: mapRestOrderAttribution({
      landing_site: visit?.landingPage,
      referring_site: visit?.referrerUrl,
      note: node.note,
      note_attributes: [
        ...(node.customAttributes ?? []).map((row) => ({
          name: row.key,
          value: row.value,
        })),
        { name: "utm_source", value: utm?.source },
        { name: "utm_medium", value: utm?.medium },
        { name: "utm_campaign", value: utm?.campaign },
        { name: "utm_content", value: utm?.content },
        { name: "utm_term", value: utm?.term },
      ],
    }),
  });
  const jobType = action === "created" ? "shopify.order.created" : "shopify.order.updated";
  const { ambiguousManual } = graphqlSignals;
  return {
    externalId,
    action,
    eventType: jobType,
    jobType,
    payload:
      action === "updated"
        ? forUpdateJob(payload, {
            financialStatus: node.displayFinancialStatus,
            ambiguousManual,
            paidTiming: paid.timing,
          })
        : payload,
  };
}
