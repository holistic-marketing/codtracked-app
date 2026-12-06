/** Pure schedule helpers for Shopify order reconcile (unit-test safe). */

export const SHOPIFY_SYNC_INTERVAL_MS = 8 * 60 * 60 * 1000; // 8h webhook catch-up

/**
 * Bump when the historical import widens. v1 pulled 90 days; v2 pulls every
 * order Shopify shares. Shops on an older version re-import when the embed opens.
 * (Fulfillments and transactions read since then reach older orders through
 * webhooks and the incremental sync; no forced re-import.)
 */
export const SHOPIFY_BACKFILL_VERSION = 2;

export function lastShopifySyncAttemptAt(integration: {
  last_success_at: string | null;
  last_error_at: string | null;
}): Date | null {
  const times = [integration.last_success_at, integration.last_error_at]
    .filter((v): v is string => Boolean(v))
    .map((v) => new Date(v).getTime())
    .filter((n) => Number.isFinite(n));
  if (times.length === 0) return null;
  return new Date(Math.max(...times));
}

export function isShopifySyncDue(
  integration: {
    last_success_at: string | null;
    last_error_at: string | null;
    metadata?: unknown;
  },
  nowMs = Date.now(),
  intervalMs = SHOPIFY_SYNC_INTERVAL_MS,
): boolean {
  // A pending backfill runs on the next sweep, not 8h later; after a failed
  // attempt it waits SHOPIFY_BACKFILL_RETRY_MS instead of retrying every minute.
  // (A sync still running is skipped by the sweep: see shopifySyncInFlight.)
  const meta = asMeta(integration.metadata);
  if (meta.shopify_initial_backfill_pending === true) {
    const failedAt = integration.last_error_at ? Date.parse(integration.last_error_at) : Number.NaN;
    const succeededAt = integration.last_success_at ? Date.parse(integration.last_success_at) : Number.NaN;
    const lastAttemptFailed =
      Number.isFinite(failedAt) && (!Number.isFinite(succeededAt) || failedAt > succeededAt);
    return !lastAttemptFailed || nowMs - failedAt >= SHOPIFY_BACKFILL_RETRY_MS;
  }
  const last = lastShopifySyncAttemptAt(integration);
  if (!last) return true;
  return nowMs - last.getTime() >= intervalMs;
}

/** Wait after a failed backfill before the sweep tries it again; also how long a running sync blocks a new one. */
export const SHOPIFY_BACKFILL_RETRY_MS = 15 * 60 * 1000;

function asMeta(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return {};
}

/** Live Shopify only (skip mock/demo rows). */
export function isLiveShopifyIntegration(integration: {
  provider: string;
  status: string;
  metadata?: unknown;
}): boolean {
  if (integration.provider !== "shopify") return false;
  if (integration.status !== "connected" && integration.status !== "error") return false;
  const meta = asMeta(integration.metadata);
  if (meta.demo === true) return false;
  if (meta.mode === "mock") return false;
  if (meta.mode != null && meta.mode !== "live") return false;
  return true;
}

/**
 * First successful pull should be historical (~90d capped) so onboarding
 * catches orders before webhooks were registered. Then cron stays incremental.
 */
export function needsShopifyInitialBackfill(integration: {
  last_success_at: string | null;
  metadata?: unknown;
}): boolean {
  const meta = asMeta(integration.metadata);
  // A queued pull (wider history, reinstall, healed token) wins over an earlier completed one;
  // otherwise the shop would run an incremental sync every minute and never re-import.
  if (meta.shopify_initial_backfill_pending === true) return true;
  if (meta.shopify_initial_backfill_done === true) return false;
  return integration.last_success_at == null;
}

export function resolveShopifyScheduledSyncType(
  integration: {
    last_success_at: string | null;
    metadata?: unknown;
  },
): "backfill" | "incremental" {
  return needsShopifyInitialBackfill(integration) ? "backfill" : "incremental";
}
