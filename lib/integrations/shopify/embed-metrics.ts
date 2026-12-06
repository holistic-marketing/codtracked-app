/**
 * Pure aggregates for the Shopify embed pages (COD, attribution, ROAS).
 * Rows come straight from `orders`; no I/O here so the math is unit-tested.
 */

export type EmbedRange = "30d" | "90d" | "all";

export const EMBED_RANGES: readonly EmbedRange[] = ["30d", "90d", "all"];

export const EMBED_RANGE_LABELS: Record<EmbedRange, string> = {
  "30d": "Últimos 30 días",
  "90d": "Últimos 90 días",
  all: "Todo el historial",
};

export function parseEmbedRange(raw: unknown): EmbedRange {
  return EMBED_RANGES.includes(raw as EmbedRange) ? (raw as EmbedRange) : "all";
}

/** Inclusive lower bound (ISO) for a range, or null for the whole history. */
export function embedRangeStart(range: EmbedRange, now = new Date()): string | null {
  if (range === "all") return null;
  const days = range === "30d" ? 30 : 90;
  return new Date(now.getTime() - days * 86_400_000).toISOString();
}

/** First instant (UTC) of the calendar month the plan's order allowance counts. */
export function embedMonthStart(now = new Date()): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
}

/** Orders placed this month against the plan's monthly allowance (null = no limit). */
export type EmbedPlanUsage = {
  ordersThisMonth: number;
  orderLimit: number | null;
  overLimit: boolean;
  /** Stores whose orders count toward the plan (the agency's). */
  stores: number;
};

export function embedPlanUsage(
  ordersThisMonth: number,
  orderLimit: number | null | undefined,
  stores = 1,
): EmbedPlanUsage {
  const used = Number.isFinite(ordersThisMonth) ? Math.max(0, Math.floor(ordersThisMonth)) : 0;
  const limit = typeof orderLimit === "number" && orderLimit > 0 ? orderLimit : null;
  return {
    ordersThisMonth: used,
    orderLimit: limit,
    overLimit: limit !== null && used > limit,
    stores: Math.max(1, Math.floor(stores) || 1),
  };
}

/** True when some plan includes more orders a month than the current allowance. */
export function embedHasLargerPlan(
  usage: EmbedPlanUsage | null,
  plans: ReadonlyArray<{ orderLimit: number | null }>,
): boolean {
  if (!usage || usage.orderLimit === null) return false;
  const limit = usage.orderLimit;
  return plans.some((plan) => plan.orderLimit === null || plan.orderLimit > limit);
}

export type EmbedOrderRow = {
  order_status: string;
  payment_status: string;
  total_amount: number;
  expected_cod_amount: number | null;
  collected_cod_amount: number | null;
  metadata: unknown;
};

const COD_PAYMENT_STATUSES = new Set([
  "cash_expected",
  "cash_collected",
  "partially_collected",
  "settlement_pending",
  "settled",
  "disputed",
  "written_off",
]);

const DELIVERED = new Set(["delivered", "closed"]);
const RETURNED = new Set(["rejected", "return_in_transit", "returned", "delivery_failed", "lost"]);
const CANCELLED = new Set(["cancelled"]);

function asRecord(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
}

function amount(value: number | null | undefined): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/** Cash on delivery vs paid online, from the Shopify payment signals stored on the order. */
export function embedOrderPaymentKind(row: Pick<EmbedOrderRow, "payment_status" | "metadata">): "cod" | "prepaid" {
  const kind = asRecord(row.metadata).shopify_payment_kind;
  if (kind === "cod" || kind === "prepaid") return kind;
  return COD_PAYMENT_STATUSES.has(row.payment_status) ? "cod" : "prepaid";
}

export function embedPaymentLabel(kind: "cod" | "prepaid"): string {
  return kind === "cod" ? "Contra entrega" : "Pagado en línea";
}

export type CodSummary = {
  orders: number;
  codOrders: number;
  prepaidOrders: number;
  /** COD orders not delivered, returned or cancelled yet. */
  codInProgress: number;
  /** COD orders whose cash is still owed (in progress, or delivered and not marked as paid). */
  codToCollect: number;
  delivered: number;
  returned: number;
  cancelled: number;
  /** Cash still expected from open COD orders. */
  cashToCollect: number;
  cashCollected: number;
  revenue: number;
  deliveredRevenue: number;
  /** delivered / (delivered + returned), null until one order closes. */
  deliveryRate: number | null;
  /** returned / (delivered + returned), null until one order closes. */
  returnRate: number | null;
};

export function summarizeCodOrders(rows: readonly EmbedOrderRow[]): CodSummary {
  const summary: CodSummary = {
    orders: 0,
    codOrders: 0,
    prepaidOrders: 0,
    codInProgress: 0,
    codToCollect: 0,
    delivered: 0,
    returned: 0,
    cancelled: 0,
    cashToCollect: 0,
    cashCollected: 0,
    revenue: 0,
    deliveredRevenue: 0,
    deliveryRate: null,
    returnRate: null,
  };

  for (const row of rows) {
    summary.orders += 1;
    const isCancelled = CANCELLED.has(row.order_status);
    if (!isCancelled) summary.revenue += amount(row.total_amount);

    const kind = embedOrderPaymentKind(row);
    if (kind === "cod") summary.codOrders += 1;
    else summary.prepaidOrders += 1;

    const isReturned = RETURNED.has(row.order_status);
    if (DELIVERED.has(row.order_status)) {
      summary.delivered += 1;
      summary.deliveredRevenue += amount(row.total_amount);
    } else if (isReturned) {
      summary.returned += 1;
    } else if (isCancelled) {
      summary.cancelled += 1;
    } else if (kind === "cod") {
      summary.codInProgress += 1;
    }
    // Delivered but not marked as paid yet still owes its cash.
    if (kind === "cod" && !isReturned && !isCancelled && row.payment_status === "cash_expected") {
      summary.codToCollect += 1;
      summary.cashToCollect += amount(row.expected_cod_amount ?? row.total_amount);
    }
    summary.cashCollected += amount(row.collected_cod_amount);
  }

  const closed = summary.delivered + summary.returned;
  if (closed > 0) {
    summary.deliveryRate = summary.delivered / closed;
    summary.returnRate = summary.returned / closed;
  }
  return summary;
}

export type EmbedStatusRow = { key: string; count: number; amount: number };

/** Count + value per order status, most frequent first. */
export function countOrdersByStatus(rows: readonly EmbedOrderRow[]): EmbedStatusRow[] {
  const byKey = new Map<string, EmbedStatusRow>();
  for (const row of rows) {
    const current = byKey.get(row.order_status) ?? { key: row.order_status, count: 0, amount: 0 };
    current.count += 1;
    current.amount += amount(row.total_amount);
    byKey.set(row.order_status, current);
  }
  return [...byKey.values()].sort((a, b) => b.count - a.count || b.amount - a.amount);
}

export type EmbedAttribution = {
  attributed: boolean;
  platform: string;
  source: string | null;
  campaign: string | null;
  /** Captured by the CODTracked theme app embed (cart attributes). */
  capturedByEmbed: boolean;
};

const PLATFORM_LABELS: Record<string, string> = {
  meta: "Meta",
  tiktok: "TikTok",
  google: "Google",
  organic: "Orgánico",
  direct: "Directo",
  other: "Otro",
};

export function embedPlatformLabel(platform: string): string {
  return PLATFORM_LABELS[platform] ?? platform;
}

/** UTM / click-id attribution stored on the order by the Shopify sync. */
export function embedOrderAttribution(metadata: unknown): EmbedAttribution {
  const meta = asRecord(metadata);
  const attr = asRecord(meta.shopify_attribution);
  const noteAttributes = Array.isArray(meta.shopify_note_attributes) ? meta.shopify_note_attributes : [];
  const capturedByEmbed = noteAttributes.some(
    (row) => asRecord(row).name === "codtracked_landing",
  );
  const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : null);
  return {
    attributed: attr.has_attribution === true,
    platform: text(attr.platform) ?? "other",
    source: text(attr.utm_source),
    campaign: text(attr.utm_campaign),
    capturedByEmbed,
  };
}

/** "Meta · facebook" style channel label; "Sin atribución" when nothing was captured. */
export function embedChannelLabel(attribution: EmbedAttribution): string {
  if (!attribution.attributed) return "Sin atribución";
  const platform = embedPlatformLabel(attribution.platform);
  if (attribution.source && attribution.source.toLowerCase() !== platform.toLowerCase()) {
    return `${platform} · ${attribution.source}`;
  }
  return platform;
}

export type EmbedChannelRow = {
  label: string;
  platform: string | null;
  orders: number;
  revenue: number;
  deliveredRevenue: number;
};

export type EmbedAttributionSummary = {
  totalOrders: number;
  attributedOrders: number;
  capturedByEmbed: number;
  channels: EmbedChannelRow[];
  campaigns: EmbedChannelRow[];
  /** Revenue of attributed orders per ad platform (meta / tiktok / google …). */
  revenueByPlatform: Record<string, { revenue: number; deliveredRevenue: number; orders: number }>;
};

export function summarizeAttribution(rows: readonly EmbedOrderRow[]): EmbedAttributionSummary {
  const channels = new Map<string, EmbedChannelRow>();
  const campaigns = new Map<string, EmbedChannelRow>();
  const revenueByPlatform: EmbedAttributionSummary["revenueByPlatform"] = {};
  let attributedOrders = 0;
  let capturedByEmbed = 0;

  const bump = (map: Map<string, EmbedChannelRow>, label: string, platform: string | null, row: EmbedOrderRow) => {
    const current = map.get(label) ?? { label, platform, orders: 0, revenue: 0, deliveredRevenue: 0 };
    current.orders += 1;
    current.revenue += amount(row.total_amount);
    if (DELIVERED.has(row.order_status)) current.deliveredRevenue += amount(row.total_amount);
    map.set(label, current);
  };

  for (const row of rows) {
    if (CANCELLED.has(row.order_status)) continue;
    const attribution = embedOrderAttribution(row.metadata);
    if (attribution.capturedByEmbed) capturedByEmbed += 1;
    bump(channels, embedChannelLabel(attribution), attribution.attributed ? attribution.platform : null, row);
    if (!attribution.attributed) continue;
    attributedOrders += 1;
    if (attribution.campaign) bump(campaigns, attribution.campaign, attribution.platform, row);
    const platform = (revenueByPlatform[attribution.platform] ??= {
      revenue: 0,
      deliveredRevenue: 0,
      orders: 0,
    });
    platform.orders += 1;
    platform.revenue += amount(row.total_amount);
    if (DELIVERED.has(row.order_status)) platform.deliveredRevenue += amount(row.total_amount);
  }

  const byOrders = (a: EmbedChannelRow, b: EmbedChannelRow) => b.orders - a.orders || b.revenue - a.revenue;
  return {
    totalOrders: rows.filter((row) => !CANCELLED.has(row.order_status)).length,
    attributedOrders,
    capturedByEmbed,
    channels: [...channels.values()].sort(byOrders),
    campaigns: [...campaigns.values()].sort(byOrders).slice(0, 20),
    revenueByPlatform,
  };
}

export type EmbedRoasRow = {
  platform: string;
  label: string;
  spend: number;
  revenue: number;
  deliveredRevenue: number;
  /** revenue / spend; null without spend. */
  roas: number | null;
  /** delivered revenue / spend: what COD actually returns. */
  deliveredRoas: number | null;
};

/** ROAS per ad platform: ad spend synced from Meta / TikTok vs attributed order revenue. */
export function computeEmbedRoas(
  spendByPlatform: Record<string, number>,
  revenueByPlatform: EmbedAttributionSummary["revenueByPlatform"],
): EmbedRoasRow[] {
  const platforms = new Set([...Object.keys(spendByPlatform), ...Object.keys(revenueByPlatform)]);
  const rows: EmbedRoasRow[] = [];
  for (const platform of platforms) {
    if (platform === "organic" || platform === "direct" || platform === "other") continue;
    const spend = amount(spendByPlatform[platform]);
    const revenue = amount(revenueByPlatform[platform]?.revenue);
    const deliveredRevenue = amount(revenueByPlatform[platform]?.deliveredRevenue);
    rows.push({
      platform,
      label: embedPlatformLabel(platform),
      spend,
      revenue,
      deliveredRevenue,
      roas: spend > 0 ? revenue / spend : null,
      deliveredRoas: spend > 0 ? deliveredRevenue / spend : null,
    });
  }
  return rows.sort((a, b) => b.spend - a.spend || b.revenue - a.revenue);
}

/** Theme editor deep link that opens App embeds with CODTracked's attribution embed selected. */
export function themeEditorAppEmbedUrl(input: { shopDomain: string; apiKey: string }): string | null {
  const shop = input.shopDomain.trim().toLowerCase();
  const apiKey = input.apiKey.trim();
  if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(shop) || !apiKey) return null;
  const store = shop.replace(/\.myshopify\.com$/, "");
  const params = new URLSearchParams({
    context: "apps",
    activateAppId: `${apiKey}/attribution-embed`,
  });
  return `https://admin.shopify.com/store/${store}/themes/current/editor?${params.toString()}`;
}

/** True when Shopify only shares the last 60 days of orders with the app. */
export function ordersHistoryLimited(scopes: readonly string[] | null | undefined): boolean {
  return !(scopes ?? []).some((scope) => scope.trim() === "read_all_orders");
}
