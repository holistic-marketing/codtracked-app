import type { EmbedPlanChange, EmbedPlanState } from "@/lib/billing/embed-plan-state";
import type {
  CodSummary,
  EmbedChannelRow,
  EmbedPlanUsage,
  EmbedRange,
  EmbedRoasRow,
} from "@/lib/integrations/shopify/embed-metrics";

/** A plan as Shopify sells it: every plan has the same features, they differ in monthly orders. */
export type ShopifyEmbedPlanOption = {
  code: string;
  name: string;
  /** Orders a month the plan includes (null = no limit). */
  orderLimit: number | null;
};

export type ShopifyEmbedOrder = {
  id: string;
  orderNumber: string;
  totalAmount: number;
  currencyCode: string;
  statusLabel: string;
  /** Shopify's order date. */
  createdAt: string;
  paymentLabel: string;
  channelLabel: string;
  city: string | null;
};

export type ShopifyEmbedHome = {
  linked: boolean;
  storeName: string | null;
  lastSyncedAt: string | null;
  /** Recent orders for the home page (empty while a plan is required). */
  orders: ShopifyEmbedOrder[];
  /** Every order synced for this shop. */
  ordersTotal: number;
  /** No active plan: orders keep syncing but the embed asks to pick a plan first. */
  planRequired: boolean;
  /** App Pricing surface for the embed (never Stripe / never product host). */
  billing: EmbedPlanState;
  /** Why the Shopify connection is not healthy, in plain words (null when it is). */
  syncProblem: string | null;
  /** Set when Shopify only shares part of the order history with the app. */
  historyNote: string | null;
  /** Theme editor deep link that turns on the attribution app embed. */
  themeEditorUrl: string | null;
  /** Orders this month against the active plan's allowance (null without a plan). */
  usage: EmbedPlanUsage | null;
  /** Plans merchants can pick on Shopify's pricing page, smallest first. */
  plans: ShopifyEmbedPlanOption[];
};

export const SHOPIFY_EMBED_VIEWS = ["home", "orders", "cod", "attribution", "plan"] as const;
export type ShopifyEmbedViewName = (typeof SHOPIFY_EMBED_VIEWS)[number];

export type ShopifyEmbedOrdersView = {
  kind: "orders";
  page: number;
  pageSize: number;
  total: number;
  orders: ShopifyEmbedOrder[];
};

export type ShopifyEmbedCodView = {
  kind: "cod";
  range: EmbedRange;
  currencyCode: string;
  summary: CodSummary;
  statusRows: Array<{ key: string; label: string; count: number; amount: number }>;
  /** Delivered, returned and collected come from Shopify (false: a courier or reconciliation drives them). */
  shopifyLifecycle: boolean;
};

export type ShopifyEmbedAttributionView = {
  kind: "attribution";
  range: EmbedRange;
  currencyCode: string;
  totalOrders: number;
  attributedOrders: number;
  capturedByEmbed: number;
  channels: EmbedChannelRow[];
  campaigns: EmbedChannelRow[];
  roas: EmbedRoasRow[];
  spendTotal: number;
  /** Ad accounts (Meta / TikTok) connected for this store. */
  adAccounts: number;
  recentAttributed: Array<{
    orderNumber: string;
    channelLabel: string;
    campaign: string | null;
    createdAt: string;
    capturedByEmbed: boolean;
  }>;
};

export type ShopifyEmbedViewData =
  | ShopifyEmbedOrdersView
  | ShopifyEmbedCodView
  | ShopifyEmbedAttributionView
  | null;

/** Outcome of re-reading the App Pricing plan when the embed opened. */
export type ShopifyEmbedBillingSync = { ok: boolean; outcome: string };

/** Plan the merchant just approved on Shopify's pricing page (welcome link `plan_handle`). */
export type ShopifyEmbedPlanChange = EmbedPlanChange;

export type ShopifyEmbedResponse = {
  ok: true;
  shop: string;
  home: ShopifyEmbedHome;
  view: ShopifyEmbedViewData;
  billingSync: ShopifyEmbedBillingSync | null;
  planChange: ShopifyEmbedPlanChange | null;
};
