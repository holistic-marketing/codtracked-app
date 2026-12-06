import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  computeEmbedRoas,
  countOrdersByStatus,
  embedChannelLabel,
  embedHasLargerPlan,
  embedMonthStart,
  embedOrderAttribution,
  embedOrderPaymentKind,
  embedPlanUsage,
  embedRangeStart,
  ordersHistoryLimited,
  parseEmbedRange,
  summarizeAttribution,
  summarizeCodOrders,
  themeEditorAppEmbedUrl,
  type EmbedOrderRow,
} from "@/lib/integrations/shopify/embed-metrics";

function row(overrides: Partial<EmbedOrderRow> = {}): EmbedOrderRow {
  return {
    order_status: "created",
    payment_status: "cash_expected",
    total_amount: 100,
    expected_cod_amount: 100,
    collected_cod_amount: null,
    metadata: {},
    ...overrides,
  };
}

const metaAttribution = {
  shopify_attribution: {
    has_attribution: true,
    platform: "meta",
    utm_source: "facebook",
    utm_campaign: "black-friday",
  },
  shopify_note_attributes: [{ name: "utm_source", value: "facebook" }, { name: "codtracked_landing", value: "/" }],
};

describe("embed COD summary", () => {
  it("splits COD from prepaid and counts cash still to collect", () => {
    const summary = summarizeCodOrders([
      row(),
      row({ payment_status: "unpaid", expected_cod_amount: null, metadata: { shopify_payment_kind: "prepaid" } }),
      row({ order_status: "delivered", payment_status: "cash_collected", collected_cod_amount: 100 }),
      row({ order_status: "returned" }),
      row({ order_status: "cancelled" }),
    ]);
    assert.equal(summary.orders, 5);
    assert.equal(summary.codOrders, 4);
    assert.equal(summary.prepaidOrders, 1);
    assert.equal(summary.codInProgress, 1);
    assert.equal(summary.cashToCollect, 100);
    assert.equal(summary.cashCollected, 100);
    assert.equal(summary.delivered, 1);
    assert.equal(summary.returned, 1);
    assert.equal(summary.cancelled, 1);
    assert.equal(summary.revenue, 400);
    assert.equal(summary.deliveryRate, 0.5);
    assert.equal(summary.returnRate, 0.5);
  });

  it("keeps the cash of a delivered COD order to collect until it is marked as paid", () => {
    const summary = summarizeCodOrders([
      row({ order_status: "delivered", payment_status: "cash_expected", expected_cod_amount: 70 }),
      row({ order_status: "returned", payment_status: "cash_expected" }),
    ]);
    assert.equal(summary.delivered, 1);
    assert.equal(summary.codInProgress, 0);
    assert.equal(summary.cashToCollect, 70);
  });

  it("leaves rates empty until an order is delivered or returned", () => {
    const summary = summarizeCodOrders([row()]);
    assert.equal(summary.deliveryRate, null);
    assert.equal(summary.returnRate, null);
  });

  it("reads the Shopify payment kind before the payment status", () => {
    assert.equal(embedOrderPaymentKind({ payment_status: "cash_expected", metadata: { shopify_payment_kind: "prepaid" } }), "prepaid");
    assert.equal(embedOrderPaymentKind({ payment_status: "cash_expected", metadata: {} }), "cod");
    assert.equal(embedOrderPaymentKind({ payment_status: "unpaid", metadata: null }), "prepaid");
  });

  it("orders status rows by frequency", () => {
    const rows = countOrdersByStatus([row(), row(), row({ order_status: "delivered", total_amount: 50 })]);
    assert.deepEqual(rows, [
      { key: "created", count: 2, amount: 200 },
      { key: "delivered", count: 1, amount: 50 },
    ]);
  });
});

describe("embed attribution and ROAS", () => {
  it("labels channels from the UTMs stored on the order", () => {
    const attribution = embedOrderAttribution(metaAttribution);
    assert.equal(attribution.attributed, true);
    assert.equal(attribution.capturedByEmbed, true);
    assert.equal(embedChannelLabel(attribution), "Meta · facebook");
    assert.equal(embedChannelLabel(embedOrderAttribution({})), "Sin atribución");
  });

  it("groups revenue by channel, campaign and ad platform", () => {
    const summary = summarizeAttribution([
      row({ metadata: metaAttribution }),
      row({ order_status: "delivered", metadata: metaAttribution }),
      row(),
      row({ order_status: "cancelled", metadata: metaAttribution }),
    ]);
    assert.equal(summary.totalOrders, 3);
    assert.equal(summary.attributedOrders, 2);
    assert.equal(summary.capturedByEmbed, 2);
    assert.equal(summary.channels[0]?.label, "Meta · facebook");
    assert.equal(summary.campaigns[0]?.label, "black-friday");
    assert.deepEqual(summary.revenueByPlatform.meta, { revenue: 200, deliveredRevenue: 100, orders: 2 });
  });

  it("computes ROAS only where there is ad spend", () => {
    const rows = computeEmbedRoas(
      { meta: 50, tiktok: 0 },
      { meta: { revenue: 200, deliveredRevenue: 100, orders: 2 }, organic: { revenue: 10, deliveredRevenue: 0, orders: 1 } },
    );
    assert.equal(rows.length, 2);
    assert.equal(rows[0]?.platform, "meta");
    assert.equal(rows[0]?.roas, 4);
    assert.equal(rows[0]?.deliveredRoas, 2);
    assert.equal(rows[1]?.roas, null);
  });
});

describe("embed helpers", () => {
  it("parses ranges and their start date", () => {
    assert.equal(parseEmbedRange("30d"), "30d");
    assert.equal(parseEmbedRange("nope"), "all");
    assert.equal(embedRangeStart("all"), null);
    const now = new Date("2026-11-11T00:00:00.000Z");
    assert.equal(embedRangeStart("30d", now), "2026-10-12T00:00:00.000Z");
  });

  it("builds the theme editor link that activates the attribution embed", () => {
    const url = themeEditorAppEmbedUrl({ shopDomain: "demo-store.myshopify.com", apiKey: "abc123" });
    assert.equal(
      url,
      "https://admin.shopify.com/store/demo-store/themes/current/editor?context=apps&activateAppId=abc123%2Fattribution-embed",
    );
    assert.equal(themeEditorAppEmbedUrl({ shopDomain: "evil.com", apiKey: "abc" }), null);
  });

  it("knows when Shopify limits order history to 60 days", () => {
    assert.equal(ordersHistoryLimited(["read_orders"]), true);
    assert.equal(ordersHistoryLimited(["read_orders", "read_all_orders"]), false);
    assert.equal(ordersHistoryLimited(null), true);
  });
});

describe("embed plan usage", () => {
  it("counts the month from its first day in UTC", () => {
    assert.equal(embedMonthStart(new Date("2026-12-06T03:00:00Z")), "2026-12-01T00:00:00.000Z");
    assert.equal(embedMonthStart(new Date("2027-01-01T00:00:00Z")), "2027-01-01T00:00:00.000Z");
  });

  it("flags a month above the plan's orders and never below", () => {
    assert.deepEqual(embedPlanUsage(120, 300), { ordersThisMonth: 120, orderLimit: 300, overLimit: false, stores: 1 });
    assert.deepEqual(embedPlanUsage(300, 300), { ordersThisMonth: 300, orderLimit: 300, overLimit: false, stores: 1 });
    assert.deepEqual(embedPlanUsage(301, 300), { ordersThisMonth: 301, orderLimit: 300, overLimit: true, stores: 1 });
  });

  it("counts the agency's stores toward the plan", () => {
    assert.equal(embedPlanUsage(1200, 1000, 3).stores, 3);
    assert.equal(embedPlanUsage(1200, 1000, 3).overLimit, true);
  });

  it("treats a missing limit as unlimited", () => {
    assert.deepEqual(embedPlanUsage(9000, null), { ordersThisMonth: 9000, orderLimit: null, overLimit: false, stores: 1 });
    assert.deepEqual(embedPlanUsage(5, 0), { ordersThisMonth: 5, orderLimit: null, overLimit: false, stores: 1 });
  });
});

describe("embed plan upgrade hint", () => {
  const plans = [{ orderLimit: 300 }, { orderLimit: 1000 }, { orderLimit: 5000 }];
  it("offers an upgrade only when a plan with more orders exists", () => {
    assert.equal(embedHasLargerPlan(embedPlanUsage(400, 300), plans), true);
    assert.equal(embedHasLargerPlan(embedPlanUsage(6000, 5000), plans), false);
    assert.equal(embedHasLargerPlan(null, plans), false);
  });

  it("counts delivered COD orders not marked as paid as still to collect", () => {
    const summary = summarizeCodOrders([
      row({ order_status: "delivered", payment_status: "cash_expected", expected_cod_amount: 70 }),
      row(),
      row({ order_status: "delivered", payment_status: "cash_collected", collected_cod_amount: 100 }),
    ]);
    assert.equal(summary.codToCollect, 2);
    assert.equal(summary.codInProgress, 1);
    assert.equal(summary.cashToCollect, 170);
  });
});
