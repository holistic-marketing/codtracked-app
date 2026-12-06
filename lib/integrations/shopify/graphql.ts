import "server-only";

import { getShopifyEnv } from "@/lib/integrations/shopify/env";

/** A throttled call waits for Shopify's bucket to refill, at most this many times. */
const MAX_THROTTLE_RETRIES = 4;
const MAX_THROTTLE_WAIT_MS = 10_000;

type ShopifyGraphqlCost = {
  requestedQueryCost?: number;
  throttleStatus?: { currentlyAvailable?: number; restoreRate?: number };
};

type ShopifyGraphqlResponse<T> = {
  data?: T;
  errors?: Array<{ message: string; extensions?: { code?: string } }>;
  extensions?: { cost?: ShopifyGraphqlCost };
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * How long until the bucket holds the requested cost again (Shopify refills
 * `restoreRate` points a second). Falls back to an exponential backoff.
 */
export function shopifyThrottleWaitMs(cost: ShopifyGraphqlCost | undefined, attempt: number): number {
  const requested = cost?.requestedQueryCost;
  const available = cost?.throttleStatus?.currentlyAvailable;
  const rate = cost?.throttleStatus?.restoreRate;
  if (
    typeof requested === "number" &&
    typeof available === "number" &&
    typeof rate === "number" &&
    rate > 0
  ) {
    const ms = (Math.max(0, requested - available) / rate) * 1000 + 250;
    return Math.min(MAX_THROTTLE_WAIT_MS, Math.max(500, Math.ceil(ms)));
  }
  return Math.min(MAX_THROTTLE_WAIT_MS, 1000 * 2 ** attempt);
}

function isThrottled<T>(json: ShopifyGraphqlResponse<T>): boolean {
  return (json.errors ?? []).some(
    (error) => error.extensions?.code === "THROTTLED" || /throttled/i.test(error.message),
  );
}

export async function shopifyAdminGraphql<T>(
  shop: string,
  accessToken: string,
  query: string,
  variables?: Record<string, unknown>,
): Promise<T> {
  const { apiVersion } = getShopifyEnv();
  for (let attempt = 0; ; attempt += 1) {
    const res = await fetch(`https://${shop}/admin/api/${apiVersion}/graphql.json`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Shopify-Access-Token": accessToken,
      },
      body: JSON.stringify({ query, variables }),
      cache: "no-store",
    });

    if (res.status === 429 && attempt < MAX_THROTTLE_RETRIES) {
      const retryAfter = Number(res.headers.get("Retry-After"));
      await sleep(
        Number.isFinite(retryAfter) && retryAfter > 0
          ? Math.min(MAX_THROTTLE_WAIT_MS, retryAfter * 1000)
          : shopifyThrottleWaitMs(undefined, attempt),
      );
      continue;
    }
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`Shopify GraphQL failed (${res.status}): ${text.slice(0, 200)}`);
    }

    const json = (await res.json()) as ShopifyGraphqlResponse<T>;
    if (json.errors?.length) {
      if (isThrottled(json) && attempt < MAX_THROTTLE_RETRIES) {
        await sleep(shopifyThrottleWaitMs(json.extensions?.cost, attempt));
        continue;
      }
      throw new Error(json.errors.map((e) => e.message).join("; "));
    }
    if (json.data == null) {
      throw new Error("Shopify GraphQL no devolvió datos.");
    }
    return json.data;
  }
}
