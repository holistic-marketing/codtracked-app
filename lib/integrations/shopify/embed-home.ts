import "server-only";

import { loadAgencyEntitlements } from "@/lib/billing/limits";
import { getShopifyAppHandle } from "@/lib/billing/shopify-billing-env";
import { resolveEmbedPlanState } from "@/lib/billing/embed-plan-state";
import { buildShopifyAppPricingPlansUrlFromShop } from "@/lib/billing/shopify-pricing-url";
import { SHOPIFY_PENDING_PLAN_CODE_KEY } from "@/lib/billing/shopify-subscription-map";
import {
  embedChannelLabel,
  embedMonthStart,
  embedOrderAttribution,
  embedOrderPaymentKind,
  embedPaymentLabel,
  embedPlanUsage,
  ordersHistoryLimited,
  themeEditorAppEmbedUrl,
} from "@/lib/integrations/shopify/embed-metrics";
import type {
  ShopifyEmbedHome,
  ShopifyEmbedOrder,
  ShopifyEmbedPlanOption,
} from "@/lib/integrations/shopify/embed-types";
import { labelOrderStatus } from "@/lib/orders/labels";
import { createAdminClient } from "@/lib/supabase/admin";
import type { DatabaseClient } from "@/services/_shared";
import type { Enums } from "@/types/database.generated";

export type { ShopifyEmbedHome, ShopifyEmbedOrder } from "@/lib/integrations/shopify/embed-types";

const HOME_RECENT_ORDERS = 5;

export const EMBED_ORDER_COLUMNS =
  "id, order_number, external_order_id, total_amount, currency_code, order_status, payment_status, created_at_source, shipping_city, metadata";

export type EmbedOrderListRow = {
  id: string;
  order_number: string | null;
  external_order_id: string;
  total_amount: number;
  currency_code: string;
  order_status: Enums<"order_status">;
  payment_status: Enums<"payment_status">;
  created_at_source: string;
  shipping_city: string | null;
  metadata: unknown;
};

export function toEmbedOrder(row: EmbedOrderListRow): ShopifyEmbedOrder {
  return {
    id: row.id,
    orderNumber: row.order_number?.trim() || row.external_order_id,
    totalAmount: row.total_amount,
    currencyCode: row.currency_code,
    statusLabel: labelOrderStatus(row.order_status),
    createdAt: row.created_at_source,
    paymentLabel: embedPaymentLabel(embedOrderPaymentKind(row)),
    channelLabel: embedChannelLabel(embedOrderAttribution(row.metadata)),
    city: row.shipping_city,
  };
}

export type ShopifyEmbedStore = {
  id: string;
  agency_id: string;
  name: string;
  currency_code: string;
};

export async function loadShopifyEmbedStore(
  admin: DatabaseClient,
  shop: string,
): Promise<ShopifyEmbedStore | null> {
  const { data, error } = await admin
    .from("stores")
    .select("id, agency_id, name, currency_code")
    .eq("shopify_shop_domain", shop)
    .limit(1)
    .maybeSingle();
  if (error) throw new Error("No se pudo leer la tienda vinculada.");
  return data;
}

function pricingPlansUrlFor(shop: string): string | null {
  const appHandle = getShopifyAppHandle();
  if (!appHandle) return null;
  try {
    return buildShopifyAppPricingPlansUrlFromShop({ shopDomain: shop, appHandle });
  } catch {
    return null;
  }
}

function themeEditorUrlFor(shop: string): string | null {
  return themeEditorAppEmbedUrl({ shopDomain: shop, apiKey: process.env.SHOPIFY_CLIENT_ID ?? "" });
}

function syncProblemFor(status: string | null | undefined): string | null {
  if (status === "revoked" || status === "disconnected") {
    return "La conexión con Shopify se cerró. Abre CODTracked de nuevo desde Apps para reconectarla.";
  }
  if (status === "error") {
    return "La última sincronización con Shopify falló. CODTracked lo vuelve a intentar solo; si sigue así, recarga la app.";
  }
  return null;
}

export const EMBED_HISTORY_NOTE =
  "Shopify comparte con CODTracked los pedidos de los últimos 60 días. Los pedidos más antiguos no se importan.";

/**
 * Orders placed this month (Shopify's date) in every store of the agency: the
 * plan's monthly allowance is per agency. A shop installed from the App Store
 * is its own agency, so this is that shop's orders.
 */
async function countAgencyOrdersThisMonth(
  admin: DatabaseClient,
  store: ShopifyEmbedStore,
): Promise<{ count: number | null; stores: number; error: unknown }> {
  const stores = await admin.from("stores").select("id").eq("agency_id", store.agency_id);
  if (stores.error) return { count: null, stores: 1, error: stores.error };
  const storeIds = (stores.data ?? []).map((row) => row.id);
  if (!storeIds.includes(store.id)) storeIds.push(store.id);
  const { count, error } = await admin
    .from("orders")
    .select("id", { count: "exact", head: true })
    .in("store_id", storeIds)
    .gte("created_at_source", embedMonthStart());
  return { count, stores: storeIds.length, error };
}

/** Plan codes sold through Shopify App Pricing (Partner Dashboard handles). */
const SHOPIFY_PLAN_CODES = ["starter", "growth", "scale"];

/** The plans on Shopify's pricing page, smallest allowance first. */
async function loadShopifyPlanOptions(admin: DatabaseClient): Promise<ShopifyEmbedPlanOption[]> {
  const { data, error } = await admin
    .from("plans")
    .select("code, name, order_limit")
    .in("code", SHOPIFY_PLAN_CODES)
    .eq("is_active", true);
  if (error) return [];
  return (data ?? [])
    .map((plan) => ({ code: plan.code, name: plan.name, orderLimit: plan.order_limit }))
    .sort((a, b) => (a.orderLimit ?? Number.MAX_SAFE_INTEGER) - (b.orderLimit ?? Number.MAX_SAFE_INTEGER));
}

/** App Store surface: linked shop, plan state and recent orders (no Stripe). */
export async function loadShopifyEmbedHome(
  shop: string,
  admin: DatabaseClient = createAdminClient(),
): Promise<ShopifyEmbedHome> {
  const store = await loadShopifyEmbedStore(admin, shop);
  if (!store) {
    return {
      linked: false,
      storeName: null,
      lastSyncedAt: null,
      orders: [],
      ordersTotal: 0,
      planRequired: true,
      billing: resolveEmbedPlanState({
        subscriptionStatus: null,
        planName: null,
        planCode: null,
        pricingPlansUrl: pricingPlansUrlFor(shop),
      }),
      syncProblem: null,
      historyNote: null,
      themeEditorUrl: themeEditorUrlFor(shop),
      usage: null,
      plans: await loadShopifyPlanOptions(admin),
    };
  }

  const integrationLookup = await admin
    .from("integrations")
    .select("last_success_at, status, scopes")
    .eq("store_id", store.id)
    .eq("provider", "shopify")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (integrationLookup.error) {
    throw new Error("No se pudo leer la conexión Shopify.");
  }

  const [ordersLookup, countLookup, monthLookup, plans] = await Promise.all([
    admin
      .from("orders")
      .select(EMBED_ORDER_COLUMNS)
      .eq("store_id", store.id)
      .order("created_at_source", { ascending: false })
      .limit(HOME_RECENT_ORDERS),
    admin.from("orders").select("id", { count: "exact", head: true }).eq("store_id", store.id),
    countAgencyOrdersThisMonth(admin, store),
    loadShopifyPlanOptions(admin),
  ]);
  if (ordersLookup.error || countLookup.error || monthLookup.error) {
    throw new Error("No se pudieron leer los pedidos de la tienda.");
  }

  const { entitlements, limits } = await loadAgencyEntitlements(admin, store.agency_id);
  const planRequired = entitlements.tier !== "paid";

  let subscriptionStatus: string | null = null;
  let planName: string | null = null;
  let planCode: string | null = null;
  let pendingPlanName: string | null = null;
  const { data: sub } = await admin
    .from("subscriptions")
    .select("status, plan_id, cancel_at_period_end, current_period_end, metadata")
    .eq("agency_id", store.agency_id)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  subscriptionStatus = sub?.status ?? null;
  const subMeta =
    sub?.metadata && typeof sub.metadata === "object" && !Array.isArray(sub.metadata)
      ? (sub.metadata as Record<string, unknown>)
      : {};
  const pendingRaw = subMeta[SHOPIFY_PENDING_PLAN_CODE_KEY];
  const pendingPlanCode = typeof pendingRaw === "string" && pendingRaw.trim() ? pendingRaw.trim() : null;
  if (sub?.plan_id || pendingPlanCode) {
    const { data: plans } = await admin
      .from("plans")
      .select("id, name, code")
      .or(
        [sub?.plan_id ? `id.eq.${sub.plan_id}` : null, pendingPlanCode ? `code.eq.${pendingPlanCode}` : null]
          .filter(Boolean)
          .join(","),
      );
    const current = (plans ?? []).find((plan) => plan.id === sub?.plan_id);
    planName = current?.name ?? null;
    planCode = current?.code ?? null;
    pendingPlanName = (plans ?? []).find((plan) => plan.code === pendingPlanCode)?.name ?? null;
  }

  return {
    linked: true,
    storeName: store.name,
    lastSyncedAt: integrationLookup.data?.last_success_at ?? null,
    planRequired,
    orders: (planRequired ? [] : ((ordersLookup.data ?? []) as EmbedOrderListRow[])).map(toEmbedOrder),
    ordersTotal: countLookup.count ?? 0,
    billing: resolveEmbedPlanState({
      subscriptionStatus,
      planName,
      planCode,
      pricingPlansUrl: pricingPlansUrlFor(shop),
      cancelAtPeriodEnd: sub?.cancel_at_period_end ?? false,
      periodEnd: sub?.current_period_end ?? null,
      pendingPlanName,
      pendingPlanCode,
    }),
    syncProblem: syncProblemFor(integrationLookup.data?.status),
    historyNote: ordersHistoryLimited(integrationLookup.data?.scopes) ? EMBED_HISTORY_NOTE : null,
    themeEditorUrl: themeEditorUrlFor(shop),
    usage: planRequired ? null : embedPlanUsage(monthLookup.count ?? 0, limits?.orderLimit, monthLookup.stores),
    plans,
  };
}
