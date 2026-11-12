import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import {
  ensureShopifyAccessToken,
  packShopifyCredentials,
  SHOPIFY_TOKEN_REFRESH_LOCK_KEY,
  unpackShopifyCredentials,
  type ShopifyStoredCredentials,
  type ShopifyTokenRow,
  type ShopifyTokenStore,
} from "@/lib/integrations/shopify/credentials";
import type { DatabaseClient } from "@/services/_shared";
import type { Json } from "@/types/database.generated";

const HOUR = 3_600_000;
const unusedClient = {} as DatabaseClient;

before(() => {
  process.env.NEXT_PUBLIC_APP_URL ||= "https://app.example.test";
  process.env.NEXT_PUBLIC_SUPABASE_URL ||= "https://db.example.test";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||= "anon";
  process.env.ENCRYPTION_KEY ||= "0".repeat(64);
});

function creds(accessToken: string, accessExpiresInMs: number, refreshToken = "refresh-1"): string {
  return packShopifyCredentials({
    access_token: accessToken,
    expiring: true,
    refresh_token: refreshToken,
    access_token_expires_at: new Date(Date.now() + accessExpiresInMs).toISOString(),
    refresh_token_expires_at: new Date(Date.now() + 90 * 24 * HOUR).toISOString(),
  });
}

function integration(secret: string) {
  return {
    id: "int-1",
    agency_id: "agency-1",
    store_id: "store-1",
    secret_reference: secret,
    settings: { shop_domain: "demo.myshopify.com" } as Json,
    metadata: {} as Json,
  };
}

/** In-memory row whose conditional writes mirror the UPDATE … WHERE semantics. */
function memoryStore(initial: ShopifyTokenRow) {
  let row: ShopifyTokenRow = initial;
  const lockOf = (r: ShopifyTokenRow) =>
    (r.settings as Record<string, unknown> | null)?.[SHOPIFY_TOKEN_REFRESH_LOCK_KEY] as
      | string
      | undefined;
  const store: ShopifyTokenStore & { row: () => ShopifyTokenRow; replace: (r: ShopifyTokenRow) => void } = {
    row: () => row,
    replace: (next) => {
      row = next;
    },
    async read() {
      return { secret_reference: row.secret_reference, settings: structuredClone(row.settings) };
    },
    async tryLock(_id, expectedSecret, settingsWithLock, nowIso) {
      if (row.secret_reference !== expectedSecret) return false;
      const lock = lockOf(row);
      if (lock && lock >= nowIso) return false;
      row = { ...row, settings: settingsWithLock as Json };
      return true;
    },
    async persist(_id, expectedSecret, secretReference, settings) {
      if (row.secret_reference !== expectedSecret) return false;
      row = { secret_reference: secretReference, settings: settings as Json };
      return true;
    },
    async unlock(_id, lockUntil, settings) {
      if (lockOf(row) === lockUntil) row = { ...row, settings: settings as Json };
    },
  };
  return store;
}

function rotated(accessToken: string, refreshToken: string): ShopifyStoredCredentials {
  return {
    access_token: accessToken,
    refresh_token: refreshToken,
    expiring: true,
    access_token_expires_at: new Date(Date.now() + HOUR).toISOString(),
    refresh_token_expires_at: new Date(Date.now() + 90 * 24 * HOUR).toISOString(),
  };
}

describe("ensureShopifyAccessToken", () => {
  it("returns a still-valid token without touching the row", async () => {
    const secret = creds("live-token", HOUR);
    const store = memoryStore({ secret_reference: secret, settings: {} });
    const token = await ensureShopifyAccessToken(unusedClient, integration(secret), "demo.myshopify.com", {
      store,
      refresh: async () => {
        throw new Error("must not refresh");
      },
    });
    assert.equal(token, "live-token");
    assert.equal(store.row().secret_reference, secret);
  });

  it("refreshes once when several requests find the token expired", async () => {
    const secret = creds("old-token", -HOUR);
    const store = memoryStore({ secret_reference: secret, settings: { shop_domain: "demo.myshopify.com" } });
    let refreshes = 0;
    const refresh = async () => {
      refreshes += 1;
      await new Promise((resolve) => setTimeout(resolve, 50));
      return rotated("new-token", "refresh-2");
    };

    const tokens = await Promise.all(
      [1, 2, 3].map(() =>
        ensureShopifyAccessToken(unusedClient, integration(secret), "demo.myshopify.com", {
          store,
          refresh,
          maxWaitMs: 3000,
        }),
      ),
    );

    assert.equal(refreshes, 1);
    assert.deepEqual(tokens, ["new-token", "new-token", "new-token"]);
    const saved = store.row();
    assert.equal(unpackShopifyCredentials(saved.secret_reference!).refresh_token, "refresh-2");
    const settings = saved.settings as Record<string, unknown>;
    assert.equal(settings[SHOPIFY_TOKEN_REFRESH_LOCK_KEY], undefined);
    assert.equal(settings.shop_domain, "demo.myshopify.com");
  });

  it("waits for another holder instead of refreshing with the same refresh token", async () => {
    const secret = creds("old-token", -HOUR);
    const store = memoryStore({
      secret_reference: secret,
      settings: { [SHOPIFY_TOKEN_REFRESH_LOCK_KEY]: new Date(Date.now() + 15_000).toISOString() },
    });
    setTimeout(() => {
      store.replace({ secret_reference: packShopifyCredentials(rotated("holder-token", "refresh-2")), settings: {} });
    }, 100);

    const token = await ensureShopifyAccessToken(unusedClient, integration(secret), "demo.myshopify.com", {
      store,
      refresh: async () => {
        throw new Error("must not refresh while another request holds the lease");
      },
      maxWaitMs: 3000,
    });
    assert.equal(token, "holder-token");
  });

  it("keeps credentials a token exchange stored during the refresh", async () => {
    const secret = creds("old-token", -HOUR);
    const store = memoryStore({ secret_reference: secret, settings: {} });
    const exchanged = packShopifyCredentials(rotated("exchanged-token", "refresh-x"));

    const token = await ensureShopifyAccessToken(unusedClient, integration(secret), "demo.myshopify.com", {
      store,
      refresh: async () => {
        store.replace({ secret_reference: exchanged, settings: {} });
        return rotated("refreshed-token", "refresh-2");
      },
    });
    assert.equal(token, "exchanged-token");
    assert.equal(store.row().secret_reference, exchanged);
  });

  it("releases the lease when Shopify rejects the refresh", async () => {
    const secret = creds("old-token", -HOUR);
    const store = memoryStore({ secret_reference: secret, settings: {} });

    await assert.rejects(
      ensureShopifyAccessToken(unusedClient, integration(secret), "demo.myshopify.com", {
        store,
        refresh: async () => {
          throw new Error("Shopify token refresh failed (400): invalid_grant");
        },
      }),
      /invalid_grant/,
    );
    const settings = store.row().settings as Record<string, unknown>;
    assert.equal(settings[SHOPIFY_TOKEN_REFRESH_LOCK_KEY], undefined);
    assert.equal(store.row().secret_reference, secret);
  });
});
