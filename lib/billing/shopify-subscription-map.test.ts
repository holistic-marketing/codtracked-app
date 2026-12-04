import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";
import {
  mapShopifyAppSubscription,
  mapShopifyBillingPeriod,
  mapShopifyActiveSubscription,
  pickCurrentAppSubscription,
  shopifyPlanNameToPlanCode,
  type ShopifyActiveSubscriptionSnapshot,
  type ShopifyAppSubscriptionSnapshot,
} from "@/lib/billing/shopify-subscription-map";
import { normalizeShopifyShopGid } from "@/lib/billing/shopify-gids";

function sub(overrides: Partial<ShopifyAppSubscriptionSnapshot> = {}): ShopifyAppSubscriptionSnapshot {
  return {
    id: "gid://shopify/AppSubscription/1",
    name: "Growth",
    status: "ACTIVE",
    createdAt: "2026-10-01T00:00:00.000Z",
    currentPeriodEnd: "2026-11-01T00:00:00.000Z",
    trialDays: 0,
    interval: "EVERY_30_DAYS",
    ...overrides,
  };
}

describe("shopify gids", () => {
  it("normalizes shop gids", () => {
    assert.equal(normalizeShopifyShopGid("5678"), "gid://shopify/Shop/5678");
    assert.equal(normalizeShopifyShopGid("gid://shopify/Shop/1"), "gid://shopify/Shop/1");
    assert.equal(normalizeShopifyShopGid("nope"), null);
  });
});

describe("shopify App Pricing subscription (Admin API)", () => {
  it("maps billing periods", () => {
    assert.equal(mapShopifyBillingPeriod("EVERY_30_DAYS"), "month");
    assert.equal(mapShopifyBillingPeriod("ANNUAL"), "year");
    assert.equal(mapShopifyBillingPeriod("weird"), null);
  });

  it("maps plan display names to plan codes", () => {
    assert.equal(shopifyPlanNameToPlanCode("Starter"), "starter");
    assert.equal(shopifyPlanNameToPlanCode(" growth "), "growth");
    assert.equal(shopifyPlanNameToPlanCode("Plan Scale"), "scale");
    assert.equal(shopifyPlanNameToPlanCode("Conector"), null);
    assert.equal(shopifyPlanNameToPlanCode(""), null);
  });

  it("picks the active subscription, then a frozen one", () => {
    assert.equal(pickCurrentAppSubscription([]), null);
    assert.equal(
      pickCurrentAppSubscription([sub({ id: "a", status: "FROZEN" }), sub({ id: "b" })])?.id,
      "b",
    );
    assert.equal(pickCurrentAppSubscription([sub({ id: "c", status: "FROZEN" })])?.id, "c");
    assert.equal(pickCurrentAppSubscription([sub({ status: "PENDING" })]), null);
  });

  it("maps a paid monthly plan", () => {
    const mapped = mapShopifyAppSubscription(sub(), { now: new Date("2026-10-15T00:00:00Z") });
    assert.equal(mapped.status, "active");
    assert.equal(mapped.planCode, "growth");
    assert.equal(mapped.billingInterval, "month");
    assert.equal(mapped.currentPeriodEnd, "2026-11-01T00:00:00.000Z");
    assert.equal(mapped.providerSubscriptionId, "gid://shopify/AppSubscription/1");
    assert.equal(mapped.trialEndsAt, null);
  });

  it("maps an annual plan in trial", () => {
    const mapped = mapShopifyAppSubscription(
      sub({ name: "Scale", interval: "ANNUAL", trialDays: 14 }),
      { now: new Date("2026-10-05T00:00:00Z") },
    );
    assert.equal(mapped.status, "trialing");
    assert.equal(mapped.planCode, "scale");
    assert.equal(mapped.billingInterval, "year");
    assert.equal(mapped.trialEndsAt, "2026-10-15T00:00:00.000Z");
  });

  it("maps a frozen subscription to past_due", () => {
    assert.equal(mapShopifyAppSubscription(sub({ status: "FROZEN" })).status, "past_due");
  });
});

describe("shopify App Pricing subscription (Partner API)", () => {
  function active(overrides: Partial<ShopifyActiveSubscriptionSnapshot> = {}): ShopifyActiveSubscriptionSnapshot {
    return {
      billingPeriod: "EVERY_30_DAYS",
      cancelAtEndOfCycle: false,
      trialEndsAt: null,
      currentBillingCycle: { startTime: "2026-12-01T00:00:00Z", endTime: "2026-12-31T00:00:00Z" },
      itemHandles: ["scale"],
      pendingUpdate: null,
      ...overrides,
    };
  }
  const shopGid = "gid://shopify/Shop/1";

  it("maps the billed plan and its cycle", () => {
    const mapped = mapShopifyActiveSubscription(active(), { shopGid });
    assert.equal(mapped.status, "active");
    assert.equal(mapped.planCode, "scale");
    assert.equal(mapped.billingInterval, "month");
    assert.equal(mapped.currentPeriodEnd, "2026-12-31T00:00:00Z");
    assert.equal(mapped.cancelAtPeriodEnd, false);
    assert.equal(mapped.pendingPlanCode, null);
    assert.equal(mapped.providerSubscriptionId, "shopify-app-pricing:gid://shopify/Shop/1");
  });

  it("keeps the billed plan during a deferred downgrade and reports the pending one", () => {
    const mapped = mapShopifyActiveSubscription(
      active({ pendingUpdate: { billingPeriod: "EVERY_30_DAYS", itemHandles: ["growth"] } }),
      { shopGid },
    );
    assert.equal(mapped.planCode, "scale");
    assert.equal(mapped.pendingPlanCode, "growth");
  });

  it("ignores a pending update to the same plan (interval change)", () => {
    const mapped = mapShopifyActiveSubscription(
      active({ billingPeriod: "ANNUAL", pendingUpdate: { billingPeriod: "EVERY_30_DAYS", itemHandles: ["scale"] } }),
      { shopGid },
    );
    assert.equal(mapped.billingInterval, "year");
    assert.equal(mapped.pendingPlanCode, null);
  });

  it("keeps a scheduled cancellation active until the end of the cycle", () => {
    const mapped = mapShopifyActiveSubscription(active({ cancelAtEndOfCycle: true }), { shopGid });
    assert.equal(mapped.status, "active");
    assert.equal(mapped.cancelAtPeriodEnd, true);
  });

  it("maps a trial", () => {
    const mapped = mapShopifyActiveSubscription(
      active({ trialEndsAt: "2026-12-20T00:00:00Z", currentBillingCycle: null, itemHandles: ["starter"] }),
      { shopGid, now: new Date("2026-12-10T00:00:00Z") },
    );
    assert.equal(mapped.status, "trialing");
    assert.equal(mapped.planCode, "starter");
    assert.equal(mapped.currentPeriodEnd, null);
  });

  it("returns no plan code for unknown handles", () => {
    assert.equal(mapShopifyActiveSubscription(active({ itemHandles: ["conector"] }), { shopGid }).planCode, null);
  });
});

describe("plan sync source", () => {
  const ROOT = process.cwd();

  it("reads Partner API activeSubscription and falls back to the Admin API only without credentials", () => {
    const sync = readFileSync(resolve(ROOT, "lib/billing/shopify-subscription-sync.ts"), "utf8");
    assert.ok(sync.includes("const partnerEnv = getShopifyPartnerEnv();"));
    assert.ok(sync.includes("fetchShopifyActiveSubscription({ env: partnerEnv, shopGid })"));
    assert.ok(sync.indexOf("fetchShopifyActiveSubscription(") < sync.indexOf("fetchShopifyAppSubscriptions("));
    assert.ok(sync.includes("shopify.billing.partner_api_not_configured"));
    const partner = readFileSync(resolve(ROOT, "lib/integrations/shopify/partner-api.ts"), "utf8");
    assert.ok(partner.includes("activeSubscription(appId: $appId, shopId: $shopId)"));
    for (const field of ["cancelAtEndOfCycle", "trialEndsAt", "currentBillingCycle", "pendingUpdate"]) {
      assert.match(partner, new RegExp(field));
    }
  });

  it("re-syncs on the app_subscriptions/update webhook", () => {
    const ingress = readFileSync(resolve(ROOT, "lib/integrations/shopify/webhook-ingress.ts"), "utf8");
    assert.match(ingress, /SHOPIFY_APP_SUBSCRIPTIONS_UPDATE_TOPIC = "app_subscriptions\/update"/);
    assert.match(ingress, /syncShopifyAppPricingForShop\(/);
    // HMAC is checked before any topic is handled.
    assert.ok(
      ingress.indexOf("verifyShopifyWebhookHmac(") < ingress.indexOf("SHOPIFY_APP_SUBSCRIPTIONS_UPDATE_TOPIC) {"),
    );
    const toml = readFileSync(resolve(ROOT, "shopify.app.toml"), "utf8");
    assert.match(
      toml,
      /topics = \["app_subscriptions\/update"\]\r?\nuri = "https:\/\/app\.codtracked\.com\/api\/integrations\/shopify\/webhooks"/,
    );
  });

  it("declares absolute webhook URIs (a relative path would land under /embed and 404)", () => {
    const toml = readFileSync(resolve(ROOT, "shopify.app.toml"), "utf8");
    const uris = [...toml.matchAll(/^uri = "([^"]+)"/gm)].map((m) => m[1]);
    assert.equal(uris.length >= 2, true);
    for (const uri of uris) {
      assert.equal(uri, "https://app.codtracked.com/api/integrations/shopify/webhooks");
    }
  });
});
