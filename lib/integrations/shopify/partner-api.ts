import "server-only";

import {
  shopifyPartnerGraphqlUrl,
  type ShopifyPartnerEnv,
} from "@/lib/billing/shopify-partner-env";
import type { ShopifyActiveSubscriptionSnapshot } from "@/lib/billing/shopify-subscription-map";

const ACTIVE_SUBSCRIPTION_QUERY = `#graphql
  query ActiveSubscription($appId: ID!, $shopId: ID!) {
    activeSubscription(appId: $appId, shopId: $shopId) {
      billingPeriod
      cancelAtEndOfCycle
      trialEndsAt
      currentBillingCycle {
        startTime
        endTime
      }
      items {
        handle
      }
      pendingUpdate {
        billingPeriod
        items {
          handle
        }
      }
    }
  }
`;

type HandleItems = Array<{ handle?: string | null }> | null | undefined;

type ActiveSubscriptionResponse = {
  data?: {
    activeSubscription?: {
      billingPeriod?: string | null;
      cancelAtEndOfCycle?: boolean | null;
      trialEndsAt?: string | null;
      currentBillingCycle?: { startTime?: string | null; endTime?: string | null } | null;
      items?: HandleItems;
      pendingUpdate?: { billingPeriod?: string | null; items?: HandleItems } | null;
    } | null;
  };
  errors?: Array<{ message?: string }>;
};

function handles(items: HandleItems): string[] {
  return (items ?? []).map((item) => item.handle?.trim() ?? "").filter(Boolean);
}

/**
 * Partner API `activeSubscription(appId, shopId)`: the App Pricing subscription
 * Shopify bills this shop for now, or null when there is none.
 */
export async function fetchShopifyActiveSubscription(input: {
  env: ShopifyPartnerEnv;
  shopGid: string;
  fetchImpl?: typeof fetch;
}): Promise<ShopifyActiveSubscriptionSnapshot | null> {
  const res = await (input.fetchImpl ?? fetch)(shopifyPartnerGraphqlUrl(input.env), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Shopify-Access-Token": input.env.accessToken,
    },
    body: JSON.stringify({
      query: ACTIVE_SUBSCRIPTION_QUERY,
      variables: { appId: input.env.appGid, shopId: input.shopGid },
    }),
    cache: "no-store",
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Partner API activeSubscription failed (${res.status}): ${text.slice(0, 200)}`);
  }

  const json = (await res.json()) as ActiveSubscriptionResponse;
  if (json.errors?.length) {
    throw new Error(
      `Partner API activeSubscription: ${json.errors.map((e) => e.message ?? "error").join("; ").slice(0, 300)}`,
    );
  }

  const raw = json.data?.activeSubscription;
  if (!raw) return null;
  return {
    billingPeriod: raw.billingPeriod ?? null,
    cancelAtEndOfCycle: Boolean(raw.cancelAtEndOfCycle),
    trialEndsAt: raw.trialEndsAt ?? null,
    currentBillingCycle: raw.currentBillingCycle
      ? {
          startTime: raw.currentBillingCycle.startTime ?? null,
          endTime: raw.currentBillingCycle.endTime ?? null,
        }
      : null,
    itemHandles: handles(raw.items),
    pendingUpdate: raw.pendingUpdate
      ? { billingPeriod: raw.pendingUpdate.billingPeriod ?? null, itemHandles: handles(raw.pendingUpdate.items) }
      : null,
  };
}
