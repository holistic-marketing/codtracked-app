import "server-only";

import { normalizeShopifyAppGid } from "@/lib/billing/shopify-gids";

/**
 * Partner API credentials for reading Shopify App Pricing subscriptions
 * (`activeSubscription`, the source of truth Shopify documents for gating).
 *
 *   SHOPIFY_PARTNER_ORG_ID       — Partner ID: the number in the Partner Dashboard URL
 *                                  (partners.shopify.com/{id}/…), not the Dev Dashboard org id
 *   SHOPIFY_PARTNER_API_TOKEN    — Partner API client token with the "Manage apps" permission
 *   SHOPIFY_APP_GID              — gid://shopify/App/{id} (or the numeric app id)
 *   SHOPIFY_PARTNER_API_VERSION  — default 2026-10
 */

export const SHOPIFY_PARTNER_API_DEFAULT_VERSION = "2026-10";

function readTrimmed(env: Record<string, string | undefined>, name: string): string | null {
  const raw = env[name];
  return typeof raw === "string" && raw.trim() ? raw.trim() : null;
}

export type ShopifyPartnerEnv = {
  orgId: string;
  accessToken: string;
  appGid: string;
  apiVersion: string;
};

/** Null until all three Partner API variables are set (the sync then falls back to the Admin API). */
export function getShopifyPartnerEnv(
  env: Record<string, string | undefined> = process.env,
): ShopifyPartnerEnv | null {
  const orgId = readTrimmed(env, "SHOPIFY_PARTNER_ORG_ID");
  const accessToken = readTrimmed(env, "SHOPIFY_PARTNER_API_TOKEN");
  const appRaw = readTrimmed(env, "SHOPIFY_APP_GID");
  if (!orgId || !accessToken || !appRaw) return null;
  try {
    return {
      orgId,
      accessToken,
      appGid: normalizeShopifyAppGid(appRaw),
      apiVersion: readTrimmed(env, "SHOPIFY_PARTNER_API_VERSION") ?? SHOPIFY_PARTNER_API_DEFAULT_VERSION,
    };
  } catch {
    return null;
  }
}

export function shopifyPartnerGraphqlUrl(env: ShopifyPartnerEnv): string {
  return `https://partners.shopify.com/${encodeURIComponent(env.orgId)}/api/${env.apiVersion}/graphql.json`;
}
