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
  type ShopifyMappedPayment,
} from "@/lib/integrations/shopify/map-payment";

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

function mapFulfillmentToStatus(input: {
  cancelledAt?: string | null;
  financialStatus?: string | null;
  fulfillmentStatus?: string | null;
}): string | undefined {
  if (input.cancelledAt) return "cancelled";
  const fulfillment = (input.fulfillmentStatus ?? "").toUpperCase();
  if (fulfillment === "FULFILLED") return "shipped";
  if (fulfillment === "PARTIAL") return "ready_to_ship";
  const financial = (input.financialStatus ?? "").toUpperCase();
  if (financial === "REFUNDED" || financial === "VOIDED") return "cancelled";
  if (financial === "PAID" || financial === "PARTIALLY_PAID") return "confirmed";
  return undefined;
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
    ...(mapped.attribution ? { attribution: mapped.attribution } : {}),
  };
}

export function mapRestOrderToCreatedPayload(order: ShopifyRestOrder): ShopifyOrderJobPayload {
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
  const order_status = mapFulfillmentToStatus({
    cancelledAt: order.cancelled_at,
    financialStatus: order.financial_status,
    fulfillmentStatus: order.fulfillment_status,
  });
  const payment = mapShopifyPayment({
    financialStatus: order.financial_status,
    tags: order.tags,
    paymentGatewayNames: order.payment_gateway_names,
    gateway: order.gateway,
    totalAmount: total_amount,
  });
  const sourceCreatedAt = normalizeShopifyOrderDate(order.created_at);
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

export function mapRestOrderToUpdatedPayload(order: ShopifyRestOrder): ShopifyOrderJobPayload {
  return mapRestOrderToCreatedPayload(order);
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
  const order_status = mapFulfillmentToStatus({
    cancelledAt: node.cancelledAt,
    financialStatus: node.displayFinancialStatus,
    fulfillmentStatus: node.displayFulfillmentStatus,
  });
  const payment = mapShopifyPayment({
    financialStatus: node.displayFinancialStatus,
    tags: node.tags,
    paymentGatewayNames: node.paymentGatewayNames,
    totalAmount: total_amount,
  });
  const sourceCreatedAt = normalizeShopifyOrderDate(node.createdAt);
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
  return {
    externalId,
    action,
    eventType: jobType,
    jobType,
    payload,
  };
}
