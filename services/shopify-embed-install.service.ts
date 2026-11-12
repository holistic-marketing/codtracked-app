import "server-only";

import { randomBytes } from "node:crypto";
import type {
  ShopifyEmbedHome,
  ShopifyEmbedPlanChange,
  ShopifyEmbedResponse,
  ShopifyEmbedViewData,
  ShopifyEmbedViewName,
} from "@/lib/integrations/shopify/embed-types";
import { shopifyHandleToPlanCode } from "@/lib/billing/shopify-plans";
import { isEncryptedSecretRef } from "@/lib/crypto/secret-box";
import type { EmbedRange } from "@/lib/integrations/shopify/embed-metrics";
import {
  loadEmbedAttributionView,
  loadEmbedCodView,
  loadEmbedOrdersView,
} from "@/lib/integrations/shopify/embed-views";
import { fetchShopifyShopInfo } from "@/lib/integrations/shopify/admin-api";
import {
  ensureShopifyAccessToken,
  SHOPIFY_TOKEN_REFRESH_LOCK_KEY,
  packShopifyCredentials,
} from "@/lib/integrations/shopify/credentials";
import { assertShopifyShopDomain } from "@/lib/integrations/shopify/domain";
import { loadShopifyEmbedHome, loadShopifyEmbedStore } from "@/lib/integrations/shopify/embed-home";
import { exchangeShopifySessionForOfflineToken } from "@/lib/integrations/shopify/oauth";
import { registerShopifyOrderWebhooks } from "@/lib/integrations/shopify/webhooks-register";
import { verifyShopifySessionToken } from "@/lib/integrations/shopify/session-token";
import { getShopifyEnv } from "@/lib/integrations/shopify/env";
import { SHOPIFY_BACKFILL_VERSION } from "@/lib/integrations/shopify/sync-schedule";
import { syncShopifyAppPricingForAgency } from "@/lib/billing/shopify-subscription-sync";
import { logger } from "@/lib/observability/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { scheduledShopifySync } from "@/services/integrations.service";
import type { Json } from "@/types/database.generated";

type AdminClient = ReturnType<typeof createAdminClient>;

type StoreShopifyIntegration = {
  id: string;
  agency_id: string;
  store_id: string | null;
  status: string;
  secret_reference: string | null;
  settings: Json;
  metadata: Json;
};

function asRecord(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
}

async function loadStoreShopifyIntegration(
  admin: AdminClient,
  storeId: string,
): Promise<StoreShopifyIntegration | null> {
  const { data, error } = await admin
    .from("integrations")
    .select("id, agency_id, store_id, status, secret_reference, settings, metadata")
    .eq("store_id", storeId)
    .eq("provider", "shopify")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error("No se pudo leer la conexión Shopify.");
  return data;
}

/**
 * Shops imported with an older, narrower history window (or never imported)
 * get a fresh historical pull on the next job sweep (every minute).
 */
async function queueInitialBackfillIfMissing(
  admin: AdminClient,
  integration: StoreShopifyIntegration,
): Promise<void> {
  const meta = asRecord(integration.metadata);
  if (meta.shopify_initial_backfill_pending === true) return;
  if (
    meta.shopify_initial_backfill_done === true &&
    Number(meta.shopify_backfill_version ?? 1) >= SHOPIFY_BACKFILL_VERSION
  ) {
    return;
  }
  await admin
    .from("integrations")
    .update({ metadata: { ...meta, shopify_initial_backfill_pending: true } as Json })
    .eq("id", integration.id);
}

/** True when the stored offline token still answers the Admin API. */
async function storedTokenWorks(
  admin: AdminClient,
  integration: StoreShopifyIntegration,
  shop: string,
): Promise<boolean> {
  if (integration.status === "revoked" || integration.status === "disconnected") return false;
  if (!isEncryptedSecretRef(integration.secret_reference)) return false;
  try {
    const accessToken = await ensureShopifyAccessToken(
      admin,
      { ...integration, secret_reference: integration.secret_reference },
      shop,
    );
    await fetchShopifyShopInfo(shop, accessToken);
    return true;
  } catch (error) {
    logger.warn("shopify.embed.stored_token_failed", {
      shop,
      integration_id: integration.id,
      error: error instanceof Error ? error.message.slice(0, 200) : String(error),
    });
    return false;
  }
}

/**
 * The embed always holds a fresh App Bridge session token. When the stored
 * offline token expired, failed to refresh or was revoked by an uninstall,
 * exchange the session token for a new one instead of leaving the shop with
 * frozen orders and a stale plan. A reinstall also re-registers webhooks and
 * re-imports the order history.
 */
async function healShopifyCredentials(
  admin: AdminClient,
  input: {
    shop: string;
    sessionToken: string;
    store: { id: string; agency_id: string };
    integration: StoreShopifyIntegration | null;
  },
): Promise<void> {
  const { shop, store, integration } = input;
  if (integration && (await storedTokenWorks(admin, integration, shop))) return;

  const token = await exchangeShopifySessionForOfflineToken(shop, input.sessionToken);
  const shopInfo = await fetchShopifyShopInfo(shop, token.access_token);
  const now = new Date().toISOString();
  const reinstalled =
    !integration || integration.status === "revoked" || integration.status === "disconnected";
  const prevMeta = asRecord(integration?.metadata);
  const metadata: Record<string, unknown> = {
    ...prevMeta,
    mode: "live",
    shop_domain: shop,
    origin: prevMeta.origin ?? "shopify_admin_embed",
    currency_code: shopInfo.currencyCode,
    token_renewed_at: now,
    // Orders may have been missed while the token was broken: pull the history again.
    shopify_initial_backfill_pending: true,
  };
  delete metadata.uninstalled_at;

  const secretRef = packShopifyCredentials({
    access_token: token.access_token,
    expiring: token.expiring,
    refresh_token: token.refresh_token,
    access_token_expires_at: token.access_token_expires_at,
    refresh_token_expires_at: token.refresh_token_expires_at,
  });
  const settings: Record<string, unknown> = {
    ...asRecord(integration?.settings),
    shop_domain: shop,
    shopify_token_expiring: Boolean(token.expiring),
    shopify_access_token_expires_at: token.access_token_expires_at ?? null,
  };
  // New credentials replace whatever a stuck refresh held.
  delete settings[SHOPIFY_TOKEN_REFRESH_LOCK_KEY];
  const row = {
    status: "connected" as const,
    secret_reference: secretRef,
    scopes: token.scope.split(",").map((part) => part.trim()).filter(Boolean),
    external_account_id: shopInfo.id,
    external_account_name: shopInfo.myshopifyDomain || shop,
    settings: settings as Json,
    metadata: metadata as Json,
    last_error_at: null,
    last_error_message: null,
    updated_at: now,
    ...(reinstalled ? { connected_at: now } : {}),
  };

  let integrationId = integration?.id ?? null;
  if (integration) {
    const { error } = await admin.from("integrations").update(row).eq("id", integration.id);
    if (error) throw new Error("No se pudo renovar la conexión Shopify.");
  } else {
    const { data, error } = await admin
      .from("integrations")
      .insert({
        ...row,
        agency_id: store.agency_id,
        store_id: store.id,
        provider: "shopify",
        display_name: shopInfo.name?.trim() || shop,
        connected_by: null,
        last_success_at: now,
      })
      .select("id")
      .single();
    if (error || !data) throw new Error("No se pudo guardar la conexión Shopify.");
    integrationId = data.id;
  }

  logger.info("shopify.embed.token_renewed", { shop, reinstalled });

  if (reinstalled && integrationId) {
    try {
      const registration = await registerShopifyOrderWebhooks(shop, token.access_token);
      await admin
        .from("integrations")
        .update({
          metadata: {
            ...metadata,
            webhooks: {
              callback_uri: registration.callbackUri,
              registered_at: now,
              results: registration.results,
            },
          } as Json,
        })
        .eq("id", integrationId);
    } catch {
      // The scheduled sync still catches orders if webhook registration is rejected.
    }
  }
}

export type EmbedBillingSync = {
  /** False when Shopify could not be asked for the plan (shown in the embed). */
  ok: boolean;
  outcome: string;
};

async function syncEmbedBilling(input: {
  agencyId: string;
  shopDomain: string;
  shopGid?: string | null;
}): Promise<EmbedBillingSync> {
  try {
    const result = await syncShopifyAppPricingForAgency(input);
    // "skipped" means Shopify could not be read or the plan is unknown here: say so in the embed.
    return {
      ok: result.kind !== "skipped",
      outcome: "reason" in result ? `${result.kind}:${result.reason}` : result.kind,
    };
  } catch (error) {
    logger.warn("shopify.billing.sync_failed", {
      agency_id: input.agencyId,
      shop: input.shopDomain,
      error: error instanceof Error ? error.message.slice(0, 200) : String(error),
    });
    return { ok: false, outcome: "error" };
  }
}

function shopHandle(shop: string): string {
  return shop
    .replace(/\.myshopify\.com$/i, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40);
}

export type ShopifyEmbedOpenResult = {
  shop: string;
  home: ShopifyEmbedHome;
  billingSync: EmbedBillingSync;
};

/** Verified shop domain from an App Bridge session token. */
export function shopFromEmbedSessionToken(sessionToken: string): string {
  const env = getShopifyEnv();
  const session = verifyShopifySessionToken(sessionToken, {
    clientId: env.clientId,
    clientSecret: env.clientSecret,
  });
  return assertShopifyShopDomain(session.shop);
}

/**
 * Opens the embedded app the way a Shopify Admin install works:
 * session token → offline token → store linked to that shop → order sync.
 * For a shop that is already linked it renews a broken token, re-reads the
 * App Pricing plan from Shopify and queues any missing order import.
 * Does not require a pre-created COD-tracked user.
 * Does not call billing limits: the installed shop is the included connector.
 */
export async function openEmbeddedShopifyShop(sessionToken: string): Promise<ShopifyEmbedOpenResult> {
  const shop = shopFromEmbedSessionToken(sessionToken);
  const admin = createAdminClient();

  const existing = await admin
    .from("stores")
    .select("id, agency_id")
    .eq("shopify_shop_domain", shop)
    .limit(1)
    .maybeSingle();
  if (existing.error) throw new Error("No se pudo leer la tienda vinculada.");
  if (existing.data) {
    const store = existing.data;
    let integration = await loadStoreShopifyIntegration(admin, store.id);
    await healShopifyCredentials(admin, { shop, sessionToken, store, integration });
    integration = await loadStoreShopifyIntegration(admin, store.id);
    const billingSync = await syncEmbedBilling({ agencyId: store.agency_id, shopDomain: shop });
    if (integration) await queueInitialBackfillIfMissing(admin, integration);
    return { shop, home: await loadShopifyEmbedHome(shop), billingSync };
  }

  const token = await exchangeShopifySessionForOfflineToken(shop, sessionToken);
  const shopInfo = await fetchShopifyShopInfo(shop, token.access_token);
  const slug = `${shopHandle(shop) || "tienda"}-${randomBytes(3).toString("hex")}`;
  const now = new Date().toISOString();
  const name = shopInfo.name?.trim() || shop;

  const agency = await admin
    .from("agencies")
    .insert({
      name,
      slug,
      country_code: "PE",
      currency_code: shopInfo.currencyCode || "PEN",
      timezone: "America/Lima",
      is_active: true,
      settings: { shopify_connector: "free" } as Json,
    })
    .select("id")
    .single();
  if (agency.error || !agency.data) {
    throw new Error("No se pudo preparar la cuenta de esta tienda.");
  }

  const store = await admin
    .from("stores")
    .insert({
      agency_id: agency.data.id,
      name,
      slug,
      country_code: "PE",
      currency_code: shopInfo.currencyCode || "PEN",
      timezone: "America/Lima",
      shopify_shop_domain: shop,
      is_active: true,
    })
    .select("id")
    .single();
  if (store.error || !store.data) {
    await admin.from("agencies").delete().eq("id", agency.data.id);
    throw new Error("No se pudo preparar la tienda.");
  }

  const secretRef = packShopifyCredentials({
    access_token: token.access_token,
    expiring: token.expiring,
    refresh_token: token.refresh_token,
    access_token_expires_at: token.access_token_expires_at,
    refresh_token_expires_at: token.refresh_token_expires_at,
  });

  const integration = await admin
    .from("integrations")
    .insert({
      agency_id: agency.data.id,
      store_id: store.data.id,
      provider: "shopify",
      status: "connected",
      display_name: name,
      external_account_id: shopInfo.id,
      external_account_name: shopInfo.myshopifyDomain || shop,
      secret_reference: secretRef,
      scopes: token.scope.split(",").map((part) => part.trim()).filter(Boolean),
      metadata: {
        mode: "live",
        shop_domain: shop,
        origin: "shopify_admin_embed",
        currency_code: shopInfo.currencyCode,
        // First pull imports ~90 days of orders, not just the last 7.
        shopify_initial_backfill_pending: true,
      } as Json,
      settings: {
        shop_domain: shop,
        shopify_token_expiring: Boolean(token.expiring),
        shopify_access_token_expires_at: token.access_token_expires_at ?? null,
      } as Json,
      connected_at: now,
      connected_by: null,
      last_success_at: now,
    })
    .select("id")
    .single();
  if (integration.error || !integration.data) {
    await admin.from("stores").delete().eq("id", store.data.id);
    await admin.from("agencies").delete().eq("id", agency.data.id);
    throw new Error("No se pudo guardar la conexión Shopify.");
  }

  try {
    const registration = await registerShopifyOrderWebhooks(shop, token.access_token);
    await admin
      .from("integrations")
      .update({
        metadata: {
          mode: "live",
          shop_domain: shop,
          origin: "shopify_admin_embed",
          currency_code: shopInfo.currencyCode,
          shopify_initial_backfill_pending: true,
          webhooks: { callback_uri: registration.callbackUri, registered_at: now, results: registration.results },
        } as Json,
      })
      .eq("id", integration.data.id);
  } catch {
    // OAuth-equivalent: the shop stays connected if webhook registration is rejected.
  }

  // Attribution capture is the theme app embed (extensions/codtracked-attribution); no ScriptTag.

  try {
    // Historical pull (every order Shopify shares); on success runSync marks the backfill done.
    await scheduledShopifySync(admin, {
      agencyId: agency.data.id,
      storeId: store.data.id,
      syncType: "backfill",
    });
  } catch {
    // The embed still opens; the pending flag makes the next job sweep retry the import.
  }

  const billingSync = await syncEmbedBilling({
    agencyId: agency.data.id,
    shopDomain: shop,
    shopGid: shopInfo.id,
  });

  return { shop, home: await loadShopifyEmbedHome(shop), billingSync };
}

export type ShopifyEmbedRequest = {
  view: ShopifyEmbedViewName;
  page?: number;
  range?: EmbedRange;
  /** `plan_handle` from the App Pricing welcome link, when present. */
  planHandle?: string | null;
};

function planChangeFor(
  planHandle: string | null | undefined,
  home: ShopifyEmbedHome,
): ShopifyEmbedPlanChange | null {
  const handle = planHandle?.trim();
  if (!handle) return null;
  const planCode = shopifyHandleToPlanCode(handle);
  const active = home.billing.status === "active" || home.billing.status === "trialing";
  return { handle, planCode, applied: Boolean(planCode) && active && home.billing.planCode === planCode };
}

/**
 * One call per embed page. Home, Plan and the App Pricing welcome link run
 * the full open: token check, plan re-read from Shopify, import queue.
 * Other pages only read what is already synced for the shop.
 */
export async function handleEmbeddedShopifyRequest(
  sessionToken: string,
  request: ShopifyEmbedRequest,
): Promise<ShopifyEmbedResponse> {
  const shop = shopFromEmbedSessionToken(sessionToken);
  const admin = createAdminClient();

  let home: ShopifyEmbedHome;
  let billingSync: EmbedBillingSync | null = null;
  const existing = await loadShopifyEmbedStore(admin, shop);
  const fullOpen = request.view === "home" || request.view === "plan" || Boolean(request.planHandle);
  if (fullOpen || !existing) {
    const opened = await openEmbeddedShopifyShop(sessionToken);
    home = opened.home;
    billingSync = opened.billingSync;
  } else {
    home = await loadShopifyEmbedHome(shop, admin);
  }

  const store = existing ?? (await loadShopifyEmbedStore(admin, shop));
  let view: ShopifyEmbedViewData = null;
  if (store && home.linked && !home.planRequired) {
    const range = request.range ?? "all";
    if (request.view === "orders") view = await loadEmbedOrdersView(admin, store, request.page ?? 1);
    else if (request.view === "cod") view = await loadEmbedCodView(admin, store, range);
    else if (request.view === "attribution") view = await loadEmbedAttributionView(admin, store, range);
  }

  return {
    ok: true,
    shop,
    home,
    view,
    billingSync,
    planChange: planChangeFor(request.planHandle, home),
  };
}
