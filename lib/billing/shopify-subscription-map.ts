import type { BillingInterval } from "@/lib/integrations/contracts/billing";
import { shopifyHandleToPlanCode } from "@/lib/billing/shopify-plans";
import type { Enums } from "@/types/database.generated";

/**
 * One AppSubscription from the Admin API
 * (`currentAppInstallation.activeSubscriptions`), read with the shop's own token.
 */
export type ShopifyAppSubscriptionSnapshot = {
  id: string;
  /** Plan name shown on Shopify's pricing page (Starter / Growth / Scale). */
  name: string;
  /** ACTIVE | FROZEN | PENDING | ACCEPTED | CANCELLED | DECLINED | EXPIRED */
  status: string;
  createdAt: string | null;
  currentPeriodEnd: string | null;
  trialDays: number | null;
  /** AppPricingInterval of the recurring line item (EVERY_30_DAYS | ANNUAL). */
  interval: string | null;
};

export type MappedShopifySubscription = {
  status: Enums<"subscription_status">;
  planCode: string | null;
  billingInterval: BillingInterval | null;
  cancelAtPeriodEnd: boolean;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  trialEndsAt: string | null;
  providerSubscriptionId: string;
};

/** Map AppPricingInterval → local billing interval. */
export function mapShopifyBillingPeriod(
  billingPeriod: string | null | undefined,
): BillingInterval | null {
  if (!billingPeriod) return null;
  const value = billingPeriod.trim().toUpperCase();
  if (
    value === "ANNUAL" ||
    value === "EVERY_365_DAYS" ||
    value === "YEAR" ||
    value === "YEARLY"
  ) {
    return "year";
  }
  if (
    value === "EVERY_30_DAYS" ||
    value === "MONTHLY" ||
    value === "MONTH" ||
    value === "EVERY_30_DAY"
  ) {
    return "month";
  }
  return null;
}

/**
 * App Pricing exposes the plan by its display name, not its handle.
 * "Growth", " growth ", "Plan Growth" → growth (handles default to the plan codes).
 */
export function shopifyPlanNameToPlanCode(name: string | null | undefined): string | null {
  const normalized = (name ?? "").trim().toLowerCase().replace(/^plan\s+/, "");
  if (!normalized) return null;
  return shopifyHandleToPlanCode(normalized);
}

/** Statuses that keep the app paid: ACTIVE, and FROZEN (store on hold, Shopify retries). */
const PAID_STATUSES = ["ACTIVE", "FROZEN"] as const;

/** The subscription that decides the plan: ACTIVE first, then FROZEN. */
export function pickCurrentAppSubscription(
  subscriptions: readonly ShopifyAppSubscriptionSnapshot[],
): ShopifyAppSubscriptionSnapshot | null {
  for (const status of PAID_STATUSES) {
    const match = subscriptions.find((sub) => sub.status.toUpperCase() === status);
    if (match) return match;
  }
  return null;
}

/** Subscription metadata key for a plan that starts at the end of the cycle. */
export const SHOPIFY_PENDING_PLAN_CODE_KEY = "shopify_pending_plan_code";

/**
 * Partner API `activeSubscription`: the subscription Shopify bills the merchant for now.
 * A downgrade that waits for the end of the cycle keeps the current plan in the items
 * and puts the new one in `pendingUpdate`; a scheduled cancellation (uninstall included)
 * keeps the plan with `cancelAtEndOfCycle`. Null means no subscription.
 */
export type ShopifyActiveSubscriptionSnapshot = {
  billingPeriod: string | null;
  cancelAtEndOfCycle: boolean;
  trialEndsAt: string | null;
  currentBillingCycle: { startTime: string | null; endTime: string | null } | null;
  itemHandles: string[];
  pendingUpdate: { billingPeriod: string | null; itemHandles: string[] } | null;
};

export type MappedShopifyActiveSubscription = MappedShopifySubscription & {
  planHandle: string | null;
  /** Plan that starts at the end of the cycle (deferred downgrade), when it differs. */
  pendingPlanCode: string | null;
};

function firstKnownPlan(handles: readonly string[]): { handle: string; code: string } | null {
  for (const raw of handles) {
    const handle = raw.trim();
    const code = handle ? shopifyHandleToPlanCode(handle) : null;
    if (code) return { handle, code };
  }
  return null;
}

export function mapShopifyActiveSubscription(
  snapshot: ShopifyActiveSubscriptionSnapshot,
  input: { shopGid: string; now?: Date },
): MappedShopifyActiveSubscription {
  const now = input.now ?? new Date();
  const trialEnd = snapshot.trialEndsAt ? Date.parse(snapshot.trialEndsAt) : Number.NaN;
  const trialActive = Number.isFinite(trialEnd) && trialEnd > now.getTime();
  const current = firstKnownPlan(snapshot.itemHandles);
  const pending = snapshot.pendingUpdate ? firstKnownPlan(snapshot.pendingUpdate.itemHandles) : null;

  return {
    status: trialActive ? "trialing" : "active",
    planCode: current?.code ?? null,
    planHandle: current?.handle ?? null,
    billingInterval: mapShopifyBillingPeriod(snapshot.billingPeriod),
    cancelAtPeriodEnd: snapshot.cancelAtEndOfCycle,
    currentPeriodStart: snapshot.currentBillingCycle?.startTime ?? null,
    currentPeriodEnd: snapshot.currentBillingCycle?.endTime ?? null,
    trialEndsAt: snapshot.trialEndsAt,
    providerSubscriptionId: `shopify-app-pricing:${input.shopGid}`,
    pendingPlanCode: pending && pending.code !== current?.code ? pending.code : null,
  };
}

function addDaysIso(iso: string, days: number): string | null {
  const start = Date.parse(iso);
  if (!Number.isFinite(start)) return null;
  return new Date(start + days * 86_400_000).toISOString();
}

export function mapShopifyAppSubscription(
  snapshot: ShopifyAppSubscriptionSnapshot,
  input: { now?: Date } = {},
): MappedShopifySubscription {
  const now = input.now ?? new Date();
  const trialEndsAt =
    snapshot.trialDays && snapshot.trialDays > 0 && snapshot.createdAt
      ? addDaysIso(snapshot.createdAt, snapshot.trialDays)
      : null;
  const trialActive = trialEndsAt !== null && Date.parse(trialEndsAt) > now.getTime();
  const frozen = snapshot.status.toUpperCase() === "FROZEN";

  return {
    status: frozen ? "past_due" : trialActive ? "trialing" : "active",
    planCode: shopifyPlanNameToPlanCode(snapshot.name),
    billingInterval: mapShopifyBillingPeriod(snapshot.interval),
    // The Admin API has no "cancel at end of cycle" flag; cancelling ends the subscription.
    cancelAtPeriodEnd: false,
    currentPeriodStart: null,
    currentPeriodEnd: snapshot.currentPeriodEnd,
    trialEndsAt,
    providerSubscriptionId: snapshot.id,
  };
}
