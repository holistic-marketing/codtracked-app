import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getShopifyPartnerEnv, shopifyPartnerGraphqlUrl } from "@/lib/billing/shopify-partner-env";
import { fetchShopifyActiveSubscription } from "@/lib/integrations/shopify/partner-api";

const env = {
  SHOPIFY_PARTNER_ORG_ID: "1234567",
  SHOPIFY_PARTNER_API_TOKEN: "prtapi_test",
  SHOPIFY_APP_GID: "998877",
};

describe("Partner API env", () => {
  it("needs the partner id, token and app id", () => {
    assert.equal(getShopifyPartnerEnv({}), null);
    assert.equal(getShopifyPartnerEnv({ ...env, SHOPIFY_PARTNER_API_TOKEN: " " }), null);
    const partner = getShopifyPartnerEnv(env);
    assert.equal(partner?.appGid, "gid://shopify/App/998877");
    assert.equal(partner?.apiVersion, "2026-10");
    assert.equal(
      shopifyPartnerGraphqlUrl(partner!),
      "https://partners.shopify.com/1234567/api/2026-10/graphql.json",
    );
  });
});

describe("fetchShopifyActiveSubscription", () => {
  const partner = getShopifyPartnerEnv(env)!;

  function respond(body: unknown, status = 200): typeof fetch {
    return (async (_url: string | URL | Request, init?: RequestInit) => {
      const sent = JSON.parse(String(init?.body)) as { variables: Record<string, string> };
      assert.deepEqual(sent.variables, { appId: "gid://shopify/App/998877", shopId: "gid://shopify/Shop/5" });
      assert.equal((init?.headers as Record<string, string>)["X-Shopify-Access-Token"], "prtapi_test");
      return new Response(JSON.stringify(body), { status });
    }) as typeof fetch;
  }

  it("reads the billed plan and a deferred downgrade", async () => {
    const snapshot = await fetchShopifyActiveSubscription({
      env: partner,
      shopGid: "gid://shopify/Shop/5",
      fetchImpl: respond({
        data: {
          activeSubscription: {
            billingPeriod: "EVERY_30_DAYS",
            cancelAtEndOfCycle: false,
            trialEndsAt: null,
            currentBillingCycle: { startTime: "2026-12-01T00:00:00Z", endTime: "2026-12-31T00:00:00Z" },
            items: [{ handle: "scale" }],
            pendingUpdate: { billingPeriod: "EVERY_30_DAYS", items: [{ handle: "growth" }] },
          },
        },
      }),
    });
    assert.deepEqual(snapshot?.itemHandles, ["scale"]);
    assert.deepEqual(snapshot?.pendingUpdate?.itemHandles, ["growth"]);
    assert.equal(snapshot?.currentBillingCycle?.endTime, "2026-12-31T00:00:00Z");
  });

  it("returns null when the shop has no subscription", async () => {
    const snapshot = await fetchShopifyActiveSubscription({
      env: partner,
      shopGid: "gid://shopify/Shop/5",
      fetchImpl: respond({ data: { activeSubscription: null } }),
    });
    assert.equal(snapshot, null);
  });

  it("throws on GraphQL errors and HTTP failures", async () => {
    await assert.rejects(
      fetchShopifyActiveSubscription({
        env: partner,
        shopGid: "gid://shopify/Shop/5",
        fetchImpl: respond({ errors: [{ message: "Access denied" }] }),
      }),
      /Access denied/,
    );
    await assert.rejects(
      fetchShopifyActiveSubscription({
        env: partner,
        shopGid: "gid://shopify/Shop/5",
        fetchImpl: respond({ errors: [{ message: "Too many requests" }] }, 429),
      }),
      /\(429\)/,
    );
  });
});
