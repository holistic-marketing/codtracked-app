import "server-only";

import {
  EMBED_ORDER_COLUMNS,
  toEmbedOrder,
  type EmbedOrderListRow,
  type ShopifyEmbedStore,
} from "@/lib/integrations/shopify/embed-home";
import {
  computeEmbedRoas,
  countOrdersByStatus,
  embedChannelLabel,
  embedOrderAttribution,
  embedRangeStart,
  summarizeAttribution,
  summarizeCodOrders,
  type EmbedOrderRow,
  type EmbedRange,
} from "@/lib/integrations/shopify/embed-metrics";
import type {
  ShopifyEmbedAttributionView,
  ShopifyEmbedCodView,
  ShopifyEmbedOrdersView,
} from "@/lib/integrations/shopify/embed-types";
import { shopifyOwnsCodLifecycle } from "@/lib/integrations/shopify/cod-ownership";
import { labelOrderStatus } from "@/lib/orders/labels";
import type { DatabaseClient } from "@/services/_shared";

export const EMBED_ORDERS_PAGE_SIZE = 25;
const METRIC_BATCH = 1000;
const METRIC_MAX_ROWS = 20_000;

type MetricRow = EmbedOrderRow & { order_number: string | null; external_order_id: string; created_at_source: string };

/** Every synced order in the range (batched), with the columns the aggregates need. */
async function loadMetricRows(
  admin: DatabaseClient,
  storeId: string,
  range: EmbedRange,
): Promise<MetricRow[]> {
  const start = embedRangeStart(range);
  const rows: MetricRow[] = [];
  for (let from = 0; from < METRIC_MAX_ROWS; from += METRIC_BATCH) {
    let query = admin
      .from("orders")
      .select(
        "order_number, external_order_id, created_at_source, order_status, payment_status, total_amount, expected_cod_amount, collected_cod_amount, metadata",
      )
      .eq("store_id", storeId)
      .order("created_at_source", { ascending: false })
      .range(from, from + METRIC_BATCH - 1);
    if (start) query = query.gte("created_at_source", start);
    const { data, error } = await query;
    if (error) throw new Error("No se pudieron leer los pedidos de la tienda.");
    rows.push(...((data ?? []) as MetricRow[]));
    if (!data || data.length < METRIC_BATCH) break;
  }
  return rows;
}

export async function loadEmbedOrdersView(
  admin: DatabaseClient,
  store: ShopifyEmbedStore,
  page: number,
): Promise<ShopifyEmbedOrdersView> {
  const safePage = Math.max(1, Math.floor(page) || 1);
  const from = (safePage - 1) * EMBED_ORDERS_PAGE_SIZE;
  const { data, error, count } = await admin
    .from("orders")
    .select(EMBED_ORDER_COLUMNS, { count: "exact" })
    .eq("store_id", store.id)
    .order("created_at_source", { ascending: false })
    .range(from, from + EMBED_ORDERS_PAGE_SIZE - 1);
  if (error) throw new Error("No se pudieron leer los pedidos de la tienda.");
  return {
    kind: "orders",
    page: safePage,
    pageSize: EMBED_ORDERS_PAGE_SIZE,
    total: count ?? 0,
    orders: ((data ?? []) as EmbedOrderListRow[]).map(toEmbedOrder),
  };
}

export async function loadEmbedCodView(
  admin: DatabaseClient,
  store: ShopifyEmbedStore,
  range: EmbedRange,
): Promise<ShopifyEmbedCodView> {
  const [rows, shopifyLifecycle] = await Promise.all([
    loadMetricRows(admin, store.id, range),
    shopifyOwnsCodLifecycle(admin, { storeId: store.id, agencyId: store.agency_id }),
  ]);
  return {
    kind: "cod",
    range,
    currencyCode: store.currency_code,
    summary: summarizeCodOrders(rows),
    statusRows: countOrdersByStatus(rows).map((row) => ({
      ...row,
      label: labelOrderStatus(row.key),
    })),
    shopifyLifecycle,
  };
}

export async function loadEmbedAttributionView(
  admin: DatabaseClient,
  store: ShopifyEmbedStore,
  range: EmbedRange,
): Promise<ShopifyEmbedAttributionView> {
  const rows = await loadMetricRows(admin, store.id, range);
  const summary = summarizeAttribution(rows);

  const start = embedRangeStart(range);
  let spendQuery = admin
    .from("ad_spend_daily")
    .select("platform, spend")
    .eq("store_id", store.id)
    .limit(10_000);
  if (start) spendQuery = spendQuery.gte("metric_date", start.slice(0, 10));
  const [spendLookup, accountsLookup] = await Promise.all([
    spendQuery,
    admin
      .from("ad_accounts")
      .select("id", { count: "exact", head: true })
      .eq("store_id", store.id)
      .eq("is_active", true),
  ]);
  if (spendLookup.error) throw new Error("No se pudo leer el gasto publicitario.");

  const spendByPlatform: Record<string, number> = {};
  for (const row of spendLookup.data ?? []) {
    spendByPlatform[row.platform] = (spendByPlatform[row.platform] ?? 0) + Number(row.spend ?? 0);
  }
  const roas = computeEmbedRoas(spendByPlatform, summary.revenueByPlatform);

  const recentAttributed = rows
    .map((row) => ({ row, attribution: embedOrderAttribution(row.metadata) }))
    .filter(({ attribution }) => attribution.attributed)
    .slice(0, 10)
    .map(({ row, attribution }) => ({
      orderNumber: row.order_number?.trim() || row.external_order_id,
      channelLabel: embedChannelLabel(attribution),
      campaign: attribution.campaign,
      createdAt: row.created_at_source,
      capturedByEmbed: attribution.capturedByEmbed,
    }));

  return {
    kind: "attribution",
    range,
    currencyCode: store.currency_code,
    totalOrders: summary.totalOrders,
    attributedOrders: summary.attributedOrders,
    capturedByEmbed: summary.capturedByEmbed,
    channels: summary.channels,
    campaigns: summary.campaigns,
    roas,
    spendTotal: roas.reduce((sum, row) => sum + row.spend, 0),
    adAccounts: accountsLookup.count ?? 0,
    recentAttributed,
  };
}
