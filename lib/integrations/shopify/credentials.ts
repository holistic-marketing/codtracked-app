import "server-only";

import { decryptSecret, encryptSecret, isEncryptedSecretRef } from "@/lib/crypto/secret-box";
import { getShopifyEnv } from "@/lib/integrations/shopify/env";
import { createAdminClient } from "@/lib/supabase/admin";
import type { DatabaseClient } from "@/services/_shared";
import type { IntegrationRow } from "@/types/database";
import type { Json } from "@/types/database.generated";

export type ShopifyStoredCredentials = {
  /** Always present. */
  access_token: string;
  /** True when acquired with expiring=1. */
  expiring?: boolean;
  refresh_token?: string | null;
  /** ISO timestamp when access_token expires. */
  access_token_expires_at?: string | null;
  /** ISO timestamp when refresh_token expires. */
  refresh_token_expires_at?: string | null;
};

const REFRESH_SKEW_MS = 60_000;

export function packShopifyCredentials(creds: ShopifyStoredCredentials): string {
  return encryptSecret(JSON.stringify(creds));
}

/** Supports legacy plaintext access_token blobs and new JSON credential packs. */
export function unpackShopifyCredentials(secretReference: string): ShopifyStoredCredentials {
  const raw = decryptSecret(secretReference);
  try {
    const parsed = JSON.parse(raw) as Partial<ShopifyStoredCredentials>;
    if (parsed && typeof parsed.access_token === "string" && parsed.access_token.length > 0) {
      return {
        access_token: parsed.access_token,
        expiring: Boolean(parsed.expiring ?? parsed.refresh_token),
        refresh_token: typeof parsed.refresh_token === "string" ? parsed.refresh_token : null,
        access_token_expires_at:
          typeof parsed.access_token_expires_at === "string" ? parsed.access_token_expires_at : null,
        refresh_token_expires_at:
          typeof parsed.refresh_token_expires_at === "string"
            ? parsed.refresh_token_expires_at
            : null,
      };
    }
  } catch {
    /* legacy single-token blob */
  }
  return { access_token: raw, expiring: false };
}

function expiresSoon(iso: string | null | undefined): boolean {
  if (!iso) return false;
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return false;
  return at <= Date.now() + REFRESH_SKEW_MS;
}

export async function refreshShopifyOfflineToken(input: {
  shop: string;
  refreshToken: string;
}): Promise<ShopifyStoredCredentials> {
  const env = getShopifyEnv();
  const res = await fetch(`https://${input.shop}/admin/oauth/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      client_id: env.clientId,
      client_secret: env.clientSecret,
      grant_type: "refresh_token",
      refresh_token: input.refreshToken,
    }),
    cache: "no-store",
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Shopify token refresh failed (${res.status}): ${text.slice(0, 200)}`);
  }
  const data = (await res.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    refresh_token_expires_in?: number;
  };
  if (!data.access_token || !data.refresh_token) {
    throw new Error("Shopify refresh no devolvió access_token/refresh_token.");
  }
  const now = Date.now();
  return {
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expiring: true,
    access_token_expires_at: new Date(now + (data.expires_in ?? 3600) * 1000).toISOString(),
    refresh_token_expires_at: new Date(
      now + (data.refresh_token_expires_in ?? 7776000) * 1000,
    ).toISOString(),
  };
}

/** True when this expiring offline token must be refreshed before use. */
export function needsShopifyTokenRefresh(creds: ShopifyStoredCredentials): boolean {
  return (
    Boolean(creds.expiring && creds.refresh_token) &&
    (!creds.access_token_expires_at || expiresSoon(creds.access_token_expires_at))
  );
}

/**
 * Settings key holding the per-shop refresh lease (ISO time it lapses).
 * Token writers that replace credentials (OAuth, embed token exchange) drop it.
 */
export const SHOPIFY_TOKEN_REFRESH_LOCK_KEY = "shopify_token_refresh_lock_until";

/** A crashed holder blocks other refreshes at most this long. */
const REFRESH_LOCK_TTL_MS = 20_000;
const REFRESH_WAIT_MS = 10_000;
const REFRESH_POLL_MS = 400;

export type ShopifyTokenRow = { secret_reference: string | null; settings: Json };

/**
 * Conditional writes on one integration row. Each write is a single UPDATE …
 * WHERE, so Postgres decides who wins when several requests race.
 */
export type ShopifyTokenStore = {
  read(integrationId: string): Promise<ShopifyTokenRow | null>;
  /** Take the lease when credentials are unchanged and no live lease exists. */
  tryLock(
    integrationId: string,
    expectedSecret: string,
    settingsWithLock: Record<string, unknown>,
    nowIso: string,
  ): Promise<boolean>;
  /** Save rotated credentials only when nobody replaced them meanwhile. */
  persist(
    integrationId: string,
    expectedSecret: string,
    secretReference: string,
    settings: Record<string, unknown>,
  ): Promise<boolean>;
  /** Drop our lease (no-op when it is no longer ours). */
  unlock(integrationId: string, lockUntil: string, settings: Record<string, unknown>): Promise<void>;
};

export function supabaseShopifyTokenStore(admin: DatabaseClient): ShopifyTokenStore {
  const lockColumn = `settings->>${SHOPIFY_TOKEN_REFRESH_LOCK_KEY}`;
  return {
    async read(integrationId) {
      const { data, error } = await admin
        .from("integrations")
        .select("secret_reference, settings")
        .eq("id", integrationId)
        .maybeSingle();
      if (error) throw new Error(`No se pudo leer la credencial Shopify: ${error.message}`);
      return data;
    },
    async tryLock(integrationId, expectedSecret, settingsWithLock, nowIso) {
      const free = await admin
        .from("integrations")
        .update({ settings: settingsWithLock as Json })
        .eq("id", integrationId)
        .eq("secret_reference", expectedSecret)
        .is(lockColumn, null)
        .select("id");
      if (free.error) throw new Error(`No se pudo reservar la renovación Shopify: ${free.error.message}`);
      if (free.data.length > 0) return true;
      const lapsed = await admin
        .from("integrations")
        .update({ settings: settingsWithLock as Json })
        .eq("id", integrationId)
        .eq("secret_reference", expectedSecret)
        .lt(lockColumn, nowIso)
        .select("id");
      if (lapsed.error) {
        throw new Error(`No se pudo reservar la renovación Shopify: ${lapsed.error.message}`);
      }
      return lapsed.data.length > 0;
    },
    async persist(integrationId, expectedSecret, secretReference, settings) {
      const now = new Date().toISOString();
      const { data, error } = await admin
        .from("integrations")
        .update({
          secret_reference: secretReference,
          settings: settings as Json,
          last_success_at: now,
          updated_at: now,
        })
        .eq("id", integrationId)
        .eq("secret_reference", expectedSecret)
        .select("id");
      if (error) throw new Error(`No se pudo guardar el token Shopify renovado: ${error.message}`);
      return data.length > 0;
    },
    async unlock(integrationId, lockUntil, settings) {
      await admin
        .from("integrations")
        .update({ settings: settings as Json })
        .eq("id", integrationId)
        .eq(lockColumn, lockUntil);
    },
  };
}

function settingsRecord(raw: Json | null | undefined): Record<string, unknown> {
  return raw && typeof raw === "object" && !Array.isArray(raw)
    ? { ...(raw as Record<string, unknown>) }
    : {};
}

function withoutRefreshLock(settings: Record<string, unknown>): Record<string, unknown> {
  const next = { ...settings };
  delete next[SHOPIFY_TOKEN_REFRESH_LOCK_KEY];
  return next;
}

/** Access token from a row another request just wrote, when it is usable. */
function usableToken(row: ShopifyTokenRow | null): string | null {
  if (!row || !isEncryptedSecretRef(row.secret_reference)) return null;
  const creds = unpackShopifyCredentials(row.secret_reference);
  return needsShopifyTokenRefresh(creds) ? null : creds.access_token;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export type EnsureShopifyAccessTokenOptions = {
  /** How long to wait for another request's refresh (webhooks pass a short wait). */
  maxWaitMs?: number;
  /** Test seams. */
  store?: ShopifyTokenStore;
  refresh?: typeof refreshShopifyOfflineToken;
};

/**
 * Return a usable Admin API access token, refreshing expiring offline tokens when needed.
 *
 * Shopify rotates the refresh token on every refresh, and two refreshes (or a refresh
 * and a token exchange) racing for one shop leave one result invalid. So only the
 * request holding the per-shop lease refreshes; the others wait and reuse its token.
 * Rotated credentials are saved only if nobody replaced them meanwhile, with the
 * service-role client so RLS can never silently drop a rotated refresh token.
 */
export async function ensureShopifyAccessToken(
  _client: DatabaseClient,
  integration: Pick<
    IntegrationRow,
    "id" | "agency_id" | "store_id" | "secret_reference" | "settings" | "metadata"
  >,
  shop: string,
  options: EnsureShopifyAccessTokenOptions = {},
): Promise<string> {
  if (!isEncryptedSecretRef(integration.secret_reference)) {
    throw new Error("Falta credencial Shopify cifrada.");
  }
  const current = unpackShopifyCredentials(integration.secret_reference);
  if (!needsShopifyTokenRefresh(current)) return current.access_token;

  const store = options.store ?? supabaseShopifyTokenStore(createAdminClient());
  const refresh = options.refresh ?? refreshShopifyOfflineToken;
  const deadline = Date.now() + (options.maxWaitMs ?? REFRESH_WAIT_MS);

  for (;;) {
    // Re-read: the copy the caller holds may already be rotated by another request.
    const row = await store.read(integration.id);
    if (!row || !isEncryptedSecretRef(row.secret_reference)) {
      throw new Error("Falta credencial Shopify cifrada.");
    }
    const creds = unpackShopifyCredentials(row.secret_reference);
    if (!needsShopifyTokenRefresh(creds)) return creds.access_token;
    if (creds.refresh_token_expires_at && expiresSoon(creds.refresh_token_expires_at)) {
      throw new Error(
        "El refresh token de Shopify expiró. Abre CODTracked desde el Admin de Shopify para renovarlo.",
      );
    }

    const now = Date.now();
    const lockUntil = new Date(now + REFRESH_LOCK_TTL_MS).toISOString();
    const settings = withoutRefreshLock(settingsRecord(row.settings));
    const locked = await store.tryLock(
      integration.id,
      row.secret_reference,
      { ...settings, [SHOPIFY_TOKEN_REFRESH_LOCK_KEY]: lockUntil },
      new Date(now).toISOString(),
    );

    if (locked) {
      let next: ShopifyStoredCredentials;
      try {
        next = await refresh({ shop, refreshToken: creds.refresh_token! });
      } catch (error) {
        await store.unlock(integration.id, lockUntil, settings).catch(() => undefined);
        // An embed token exchange may have stored new credentials meanwhile.
        const replaced = usableToken(await store.read(integration.id).catch(() => null));
        if (replaced) return replaced;
        throw error;
      }
      const saved = await store.persist(integration.id, row.secret_reference, packShopifyCredentials(next), {
        ...settings,
        shopify_token_expiring: true,
        shopify_access_token_expires_at: next.access_token_expires_at ?? null,
      });
      if (saved) return next.access_token;
      // Credentials were replaced while we refreshed (token exchange): the newest acquisition wins.
      return usableToken(await store.read(integration.id)) ?? next.access_token;
    }

    if (Date.now() >= deadline) {
      throw new Error("Otra solicitud está renovando el token de Shopify. Reintenta en unos segundos.");
    }
    await sleep(REFRESH_POLL_MS);
  }
}
