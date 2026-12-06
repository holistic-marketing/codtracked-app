import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  SHOPIFY_SYNC_INTERVAL_MS,
  isLiveShopifyIntegration,
  isShopifySyncDue,
  lastShopifySyncAttemptAt,
  needsShopifyInitialBackfill,
  resolveShopifyScheduledSyncType,
} from "@/lib/integrations/shopify/sync-schedule";

describe("shopify sync due watermark", () => {
  const interval = SHOPIFY_SYNC_INTERVAL_MS;

  it("is due when never attempted", () => {
    assert.equal(
      isShopifySyncDue({ last_success_at: null, last_error_at: null }, Date.now(), interval),
      true,
    );
  });

  it("is not due inside the interval after success", () => {
    const now = Date.now();
    const recent = new Date(now - interval / 2).toISOString();
    assert.equal(
      isShopifySyncDue({ last_success_at: recent, last_error_at: null }, now, interval),
      false,
    );
  });

  it("is due after the interval", () => {
    const now = Date.now();
    const old = new Date(now - interval - 1000).toISOString();
    assert.equal(
      isShopifySyncDue({ last_success_at: old, last_error_at: null }, now, interval),
      true,
    );
  });

  it("uses the newer of success/error as last attempt", () => {
    const success = "2026-07-24T10:00:00.000Z";
    const error = "2026-07-24T12:00:00.000Z";
    const last = lastShopifySyncAttemptAt({ last_success_at: success, last_error_at: error });
    assert.equal(last?.toISOString(), error);
  });
});

describe("shopify live filter + initial backfill", () => {
  it("accepts connected live shopify only", () => {
    assert.equal(
      isLiveShopifyIntegration({
        provider: "shopify",
        status: "connected",
        metadata: { mode: "live", demo: false },
      }),
      true,
    );
    assert.equal(
      isLiveShopifyIntegration({
        provider: "shopify",
        status: "connected",
        metadata: { mode: "mock", demo: true },
      }),
      false,
    );
    assert.equal(
      isLiveShopifyIntegration({
        provider: "meta",
        status: "connected",
        metadata: { mode: "live" },
      }),
      false,
    );
  });

  it("requires initial backfill until done flag or first success", () => {
    assert.equal(needsShopifyInitialBackfill({ last_success_at: null, metadata: {} }), true);
    assert.equal(
      needsShopifyInitialBackfill({
        last_success_at: null,
        metadata: { shopify_initial_backfill_pending: true },
      }),
      true,
    );
    assert.equal(
      needsShopifyInitialBackfill({
        last_success_at: "2026-07-25T00:00:00.000Z",
        metadata: { shopify_initial_backfill_done: true, shopify_backfill_version: 3 },
      }),
      false,
    );
    assert.equal(
      resolveShopifyScheduledSyncType({
        last_success_at: null,
        metadata: { shopify_initial_backfill_pending: true },
      }),
      "backfill",
    );
    assert.equal(
      resolveShopifyScheduledSyncType({
        last_success_at: "2026-07-25T00:00:00.000Z",
        metadata: { shopify_initial_backfill_done: true, shopify_backfill_version: 3 },
      }),
      "incremental",
    );
  });
});

describe("initial 90-day import from the Shopify embed", () => {
  it("runs a pending backfill on the next sweep instead of 8h later", () => {
    const now = Date.parse("2026-10-22T16:00:00.000Z");
    const justSynced = {
      last_success_at: "2026-10-22T15:59:00.000Z",
      last_error_at: null,
    };
    assert.equal(isShopifySyncDue(justSynced, now), false);
    assert.equal(
      isShopifySyncDue({ ...justSynced, metadata: { shopify_initial_backfill_pending: true } }, now),
      true,
    );
    assert.equal(
      resolveShopifyScheduledSyncType({
        last_success_at: justSynced.last_success_at,
        metadata: { shopify_initial_backfill_pending: true },
      }),
      "backfill",
    );
  });

  it("installs from the embed with a historical pull and a pending flag", async () => {
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const source = readFileSync(
      resolve(process.cwd(), "services/shopify-embed-install.service.ts"),
      "utf8",
    );
    assert.match(source, /syncType: "backfill"/);
    assert.doesNotMatch(source, /syncType: "incremental"/);
    assert.equal((source.match(/shopify_initial_backfill_pending: true/g) ?? []).length >= 2, true);
    assert.match(source, /await queueInitialBackfillIfMissing\(admin, integration\)/);
    // Shops imported with the older 90-day window re-import once when the embed opens.
    assert.match(source, /shopify_backfill_version \?\? 1\) >= SHOPIFY_BACKFILL_VERSION/);
  });

  it("renews a broken token from the embed session instead of leaving the shop frozen", async () => {
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const source = readFileSync(
      resolve(process.cwd(), "services/shopify-embed-install.service.ts"),
      "utf8",
    );
    assert.match(source, /await healShopifyCredentials\(admin, \{ shop, sessionToken, store, integration \}\)/);
    assert.match(source, /exchangeShopifySessionForOfflineToken\(shop, input\.sessionToken\)/);
    // The plan re-read is not swallowed: the embed is told when Shopify could not be read.
    assert.doesNotMatch(source, /syncShopifyAppPricingForAgencySafe/);
  });
});

describe("re-import after the history window or the token changes", () => {
  it("runs a queued pull even when an earlier one completed", () => {
    const integration = {
      last_success_at: "2026-11-20T00:00:00.000Z",
      metadata: {
        shopify_initial_backfill_done: true,
        shopify_backfill_version: 2,
        shopify_initial_backfill_pending: true,
      },
    };
    assert.equal(needsShopifyInitialBackfill(integration), true);
    assert.equal(resolveShopifyScheduledSyncType(integration), "backfill");
  });

  it("waits before retrying a pull that just failed", () => {
    const now = Date.parse("2026-12-06T12:00:00.000Z");
    const pending = { shopify_initial_backfill_pending: true };
    const failedRecently = {
      last_success_at: "2026-12-01T00:00:00.000Z",
      last_error_at: "2026-12-06T11:55:00.000Z",
      metadata: pending,
    };
    assert.equal(isShopifySyncDue(failedRecently, now), false);
    assert.equal(
      isShopifySyncDue({ ...failedRecently, last_error_at: "2026-12-06T11:40:00.000Z" }, now),
      true,
    );
    // The last attempt succeeded: run the queued pull right away.
    assert.equal(
      isShopifySyncDue(
        { last_success_at: "2026-12-06T11:59:00.000Z", last_error_at: "2026-12-06T10:00:00.000Z", metadata: pending },
        now,
      ),
      true,
    );
  });
});

describe("re-import only when queued", () => {
  it("does not re-import a completed shop just because its backfill version is older", () => {
    assert.equal(
      needsShopifyInitialBackfill({
        last_success_at: "2026-11-20T00:00:00.000Z",
        metadata: { shopify_initial_backfill_done: true, shopify_backfill_version: 1 },
      }),
      false,
    );
  });
});
