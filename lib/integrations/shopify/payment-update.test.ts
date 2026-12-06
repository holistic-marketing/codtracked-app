import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  isStaleShopifyPayload,
  planShopifyOrderStatus,
  planShopifyPaymentUpdate,
  withoutShopifyLifecycle,
  type ShopifyPaymentUpdateInput,
} from "@/lib/integrations/shopify/payment-update";
import { buildShopifyCreatedOrderInsert } from "@/lib/integrations/shopify/created-order-row";
import { shopifyOrderCreatedPayloadSchema } from "@/lib/jobs/handlers/shopify-order-payload";

const CREATED = "2026-11-20T15:00:00.000Z";
const THREE_DAYS_LATER = new Date("2026-11-23T15:00:00Z");

function existing(overrides: Partial<ShopifyPaymentUpdateInput["existing"]> = {}): ShopifyPaymentUpdateInput["existing"] {
  return {
    payment_status: "cash_expected",
    expected_cod_amount: 80,
    collected_cod_amount: null,
    cash_collected_at: null,
    metadata: { shopify_payment_kind: "cod", shopify_paid_at_create: false },
    ...overrides,
  };
}

const PAID_WEBHOOK = {
  payment_kind: "cod" as const,
  payment_status: "cash_expected" as const,
  expected_cod_amount: 80,
  total_amount: 80,
  source_created_at: CREATED,
  shopify_financial_status: "PAID",
  shopify_paid_timing: "unknown" as const,
  shopify_cod_collection_eligible: true,
};

describe("Shopify order update · COD collection from webhooks", () => {
  it("collects a COD order marked as paid days after it was placed, dated by the webhook", () => {
    const plan = planShopifyPaymentUpdate({
      payload: { ...PAID_WEBHOOK, shopify_updated_at: "2026-11-22T18:00:00.000Z" },
      existing: existing(),
      shopifyOwnsLifecycle: true,
      now: THREE_DAYS_LATER,
    });
    assert.equal(plan.collected, true);
    assert.equal(plan.payment_status, "cash_collected");
    assert.equal(plan.collected_cod_amount, 80);
    assert.equal(plan.expected_cod_amount, 80);
    assert.equal(plan.cash_collected_at, "2026-11-22T18:00:00.000Z");
    assert.equal(plan.metadata.shopify_cod_collected_at, "2026-11-22T18:00:00.000Z");
    assert.equal(plan.metadata.shopify_cod_collected_amount, 80);
    assert.equal(plan.metadata.shopify_paid_at_create, false);
  });

  it("dates the payment by the webhook's updated_at, not by a late job run", () => {
    const plan = planShopifyPaymentUpdate({
      // Paid 3 minutes after checkout, before shipping; the job only ran hours later.
      payload: { ...PAID_WEBHOOK, shopify_updated_at: "2026-11-20T15:03:00.000Z" },
      existing: existing(),
      shopifyOwnsLifecycle: true,
      now: THREE_DAYS_LATER,
    });
    assert.equal(plan.collected, false);
    assert.equal(plan.payment_status, "cash_expected");
    assert.equal(plan.metadata.shopify_paid_at_create, true);
  });

  it("collects a COD order marked as paid minutes later once it has shipped", () => {
    const plan = planShopifyPaymentUpdate({
      payload: { ...PAID_WEBHOOK, shopify_shipped: true, shopify_updated_at: "2026-11-20T15:04:00.000Z" },
      existing: existing(),
      shopifyOwnsLifecycle: true,
      now: THREE_DAYS_LATER,
    });
    assert.equal(plan.collected, true);
    assert.equal(plan.payment_status, "cash_collected");
  });

  it("keeps the stored COD kind when the webhook carried no payment cue", () => {
    const plan = planShopifyPaymentUpdate({
      payload: {
        total_amount: 45,
        source_created_at: CREATED,
        shopify_financial_status: "PAID",
        shopify_paid_timing: "unknown",
        shopify_updated_at: "2026-11-22T18:00:00.000Z",
        shopify_cod_collection_eligible: true,
      },
      existing: existing({ expected_cod_amount: 45 }),
      shopifyOwnsLifecycle: true,
      now: THREE_DAYS_LATER,
    });
    assert.equal(plan.collected, true);
    assert.equal(plan.collected_cod_amount, 45);
  });

  it("does not collect an order that was already paid in full when it was placed", () => {
    const plan = planShopifyPaymentUpdate({
      payload: { ...PAID_WEBHOOK, shopify_updated_at: "2026-11-22T18:00:00.000Z" },
      existing: existing({ metadata: { shopify_payment_kind: "cod", shopify_paid_at_create: true } }),
      shopifyOwnsLifecycle: true,
      now: THREE_DAYS_LATER,
    });
    assert.equal(plan.collected, false);
    assert.equal(plan.payment_status, "cash_expected");
  });

  it("leaves orders stored before the flag existed to the scheduled sync", () => {
    const plan = planShopifyPaymentUpdate({
      payload: { ...PAID_WEBHOOK, shopify_updated_at: "2026-11-22T18:00:00.000Z" },
      existing: existing({ metadata: { shopify_payment_kind: "cod" } }),
      shopifyOwnsLifecycle: true,
      now: THREE_DAYS_LATER,
    });
    assert.equal(plan.collected, false);
    assert.equal("shopify_paid_at_create" in plan.metadata, false);
  });

  it("never counts a deposit (partly paid) as a collection", () => {
    const plan = planShopifyPaymentUpdate({
      payload: {
        total_amount: 100,
        source_created_at: CREATED,
        shopify_financial_status: "PARTIALLY_PAID",
        shopify_paid_timing: "unpaid",
        shopify_shipped: true,
      },
      existing: existing({ expected_cod_amount: 100 }),
      shopifyOwnsLifecycle: true,
      now: THREE_DAYS_LATER,
    });
    assert.equal(plan.collected, false);
    assert.equal(plan.payment_status, undefined);
  });

  it("does not collect a prepaid order paid later", () => {
    const plan = planShopifyPaymentUpdate({
      payload: { ...PAID_WEBHOOK, payment_kind: "prepaid", payment_status: "unpaid", expected_cod_amount: null },
      existing: existing({
        payment_status: "unpaid",
        expected_cod_amount: null,
        metadata: { shopify_payment_kind: "prepaid", shopify_paid_at_create: false },
      }),
      shopifyOwnsLifecycle: true,
      now: THREE_DAYS_LATER,
    });
    assert.equal(plan.collected, false);
    assert.equal(plan.payment_status, "unpaid");
  });
});

describe("Shopify order update · stores driven by a courier or reconciliation", () => {
  it("never records a collection from Shopify", () => {
    const plan = planShopifyPaymentUpdate({
      payload: { ...PAID_WEBHOOK, shopify_shipped: true, shopify_updated_at: "2026-11-22T18:00:00.000Z" },
      existing: existing(),
      shopifyOwnsLifecycle: false,
      now: THREE_DAYS_LATER,
    });
    assert.equal(plan.collected, false);
    assert.equal(plan.payment_status, "cash_expected");
    assert.equal(plan.collected_cod_amount, undefined);
  });

  it("downgrades a collection the sync inferred to cash still expected", () => {
    const plan = planShopifyPaymentUpdate({
      payload: {
        payment_kind: "cod",
        payment_status: "cash_collected",
        expected_cod_amount: 80,
        collected_cod_amount: 80,
        total_amount: 80,
        shopify_paid_timing: "after_create",
        shopify_cod_collected_at: "2026-11-22T10:00:00.000Z",
      },
      existing: existing({ metadata: {} }),
      shopifyOwnsLifecycle: false,
      now: THREE_DAYS_LATER,
    });
    assert.equal(plan.payment_status, "cash_expected");
    assert.equal(plan.collected, false);
  });

  it("keeps fulfillment-only statuses for those stores", () => {
    const payload = withoutShopifyLifecycle({ order_status: "returned", shopify_base_order_status: "cancelled" });
    assert.equal(payload.order_status, "cancelled");
    assert.equal(withoutShopifyLifecycle({ order_status: "delivered" }).order_status, undefined);
  });
});

describe("Shopify order update · scheduled sync and locks", () => {
  it("applies a collection the GraphQL sync dated from the transactions", () => {
    const plan = planShopifyPaymentUpdate({
      payload: {
        payment_kind: "cod",
        payment_status: "cash_collected",
        expected_cod_amount: 80,
        collected_cod_amount: 80,
        total_amount: 80,
        shopify_financial_status: "PAID",
        shopify_paid_timing: "after_create",
        shopify_cod_collected_at: "2026-11-22T10:00:00.000Z",
      },
      existing: existing({ metadata: {} }),
      shopifyOwnsLifecycle: true,
      now: THREE_DAYS_LATER,
    });
    assert.equal(plan.collected, true);
    assert.equal(plan.cash_collected_at, "2026-11-22T10:00:00.000Z");
    assert.equal(plan.metadata.shopify_paid_at_create, false);
  });

  it("never overwrites a payment that reconciliation or a carrier owns", () => {
    const plan = planShopifyPaymentUpdate({
      payload: {
        payment_kind: "cod",
        payment_status: "cash_collected",
        collected_cod_amount: 80,
        total_amount: 80,
        shopify_paid_timing: "after_create",
      },
      existing: existing({ payment_status: "settled", metadata: {} }),
      shopifyOwnsLifecycle: true,
      now: THREE_DAYS_LATER,
    });
    assert.equal(plan.collected, false);
    assert.equal(plan.payment_status, undefined);
  });

  it("stops treating a collection as Shopify's once someone rewrote its amount", () => {
    const plan = planShopifyPaymentUpdate({
      payload: { payment_kind: "cod", payment_status: "refunded", total_amount: 80, shopify_paid_timing: "unpaid" },
      existing: existing({
        payment_status: "cash_collected",
        collected_cod_amount: 75,
        metadata: { shopify_cod_collected_at: "2026-11-22T10:00:00.000Z", shopify_cod_collected_amount: 80 },
      }),
      shopifyOwnsLifecycle: true,
      now: THREE_DAYS_LATER,
    });
    assert.equal(plan.payment_status, undefined);
  });

  it("lets Shopify refund a collection Shopify recorded", () => {
    const plan = planShopifyPaymentUpdate({
      payload: {
        payment_kind: "cod",
        payment_status: "refunded",
        expected_cod_amount: null,
        total_amount: 80,
        shopify_financial_status: "REFUNDED",
        shopify_paid_timing: "unpaid",
      },
      existing: existing({
        payment_status: "cash_collected",
        collected_cod_amount: 80,
        cash_collected_at: "2026-11-22T10:00:00.000Z",
        metadata: { shopify_cod_collected_at: "2026-11-22T10:00:00.000Z", shopify_cod_collected_amount: 80 },
      }),
      shopifyOwnsLifecycle: true,
      now: THREE_DAYS_LATER,
    });
    assert.equal(plan.payment_status, "refunded");
    assert.equal(plan.collected_cod_amount, null);
    assert.equal(plan.cash_collected_at, null);
    assert.equal(plan.expected_cod_amount, null);
  });

  it("still refreshes the COD amount when the total changes", () => {
    const plan = planShopifyPaymentUpdate({
      payload: { total_amount: 95, shopify_paid_timing: "unpaid" },
      existing: existing({ metadata: { shopify_payment_kind: "cod" } }),
      shopifyOwnsLifecycle: true,
      now: THREE_DAYS_LATER,
    });
    assert.equal(plan.expected_cod_amount, 95);
  });
});

describe("Shopify order update · status", () => {
  const NOW = "2026-11-23T15:00:00.000Z";

  it("marks a collected COD order delivered and remembers Shopify did it", () => {
    const plan = planShopifyOrderStatus({
      current: "shipped",
      payload: { order_status: "shipped" },
      collected: true,
      shopifyOwnsLifecycle: true,
      metadata: {},
      now: NOW,
    });
    assert.equal(plan.status, "delivered");
    assert.equal(plan.metadata.shopify_delivered_at, NOW);
  });

  it("turns a delivery Shopify recorded into a return after a refund", () => {
    const plan = planShopifyOrderStatus({
      current: "delivered",
      payload: { order_status: "returned" },
      collected: false,
      shopifyOwnsLifecycle: true,
      metadata: { shopify_delivered_at: NOW },
      now: NOW,
    });
    assert.equal(plan.status, "returned");
  });

  it("never undoes a delivery a courier reported", () => {
    const plan = planShopifyOrderStatus({
      current: "delivered",
      payload: { order_status: "returned" },
      collected: false,
      shopifyOwnsLifecycle: true,
      metadata: {},
      now: NOW,
    });
    assert.equal(plan.status, undefined);
  });

  it("uses the fulfillment-only status for courier stores", () => {
    const plan = planShopifyOrderStatus({
      current: "shipped",
      payload: { order_status: "delivered", shopify_base_order_status: "shipped" },
      collected: false,
      shopifyOwnsLifecycle: false,
      metadata: {},
      now: NOW,
    });
    assert.equal(plan.status, "shipped");
    assert.equal("shopify_delivered_at" in plan.metadata, false);
  });
});

describe("Shopify order create · collected and timing on the new row", () => {
  function row(payload: Record<string, unknown>) {
    return buildShopifyCreatedOrderInsert({
      agencyId: "a",
      storeId: "s",
      jobId: "j",
      customerId: null,
      now: "2026-12-06T00:00:00.000Z",
      live: true,
      data: shopifyOrderCreatedPayloadSchema.parse(payload),
    });
  }

  it("stores the collection, when it happened and the delivery", () => {
    const created = row({
      external_order_id: "9001",
      currency_code: "PEN",
      total_amount: 80,
      order_status: "delivered",
      payment_kind: "cod",
      payment_status: "cash_collected",
      expected_cod_amount: 80,
      collected_cod_amount: 80,
      shopify_paid_timing: "after_create",
      shopify_cod_collected_at: "2026-11-22T10:00:00.000Z",
      mode: "live",
    });
    assert.equal(created.payment_status, "cash_collected");
    assert.equal(created.collected_cod_amount, 80);
    assert.equal(created.cash_collected_at, "2026-11-22T10:00:00.000Z");
    assert.equal(created.order_status, "delivered");
    const meta = created.metadata as Record<string, unknown>;
    assert.equal(meta.shopify_paid_at_create, false);
    assert.equal(meta.shopify_cod_collected_at, "2026-11-22T10:00:00.000Z");
    assert.equal(meta.shopify_cod_collected_amount, 80);
    assert.equal(meta.shopify_delivered_at, "2026-12-06T00:00:00.000Z");
  });

  it("marks orders paid at checkout so later webhooks do not count them as collected", () => {
    const created = row({
      external_order_id: "9002",
      total_amount: 50,
      payment_kind: "cod",
      payment_status: "cash_expected",
      shopify_paid_timing: "at_create",
    });
    assert.equal("collected_cod_amount" in created, false);
    assert.equal("cash_collected_at" in created, false);
    assert.equal((created.metadata as Record<string, unknown>).shopify_paid_at_create, true);
  });
});

describe("Shopify order update · second review", () => {
  it("never infers COD cash from a webhook when the order also has an online or transfer method", () => {
    const plan = planShopifyPaymentUpdate({
      payload: {
        ...PAID_WEBHOOK,
        shopify_cod_collection_eligible: false,
        shopify_updated_at: "2026-11-22T18:00:00.000Z",
      },
      existing: existing(),
      shopifyOwnsLifecycle: true,
      now: THREE_DAYS_LATER,
    });
    assert.equal(plan.collected, false);
    assert.equal(plan.payment_status, "cash_expected");
  });

  it("ignores a later extra payment on an order paid in full at checkout", () => {
    const plan = planShopifyPaymentUpdate({
      payload: {
        payment_kind: "cod",
        payment_status: "cash_collected",
        expected_cod_amount: 80,
        collected_cod_amount: 80,
        total_amount: 80,
        shopify_financial_status: "PAID",
        shopify_paid_timing: "after_create",
      },
      existing: existing({
        payment_status: "unpaid",
        expected_cod_amount: null,
        metadata: { shopify_payment_kind: "prepaid", shopify_paid_at_create: true },
      }),
      shopifyOwnsLifecycle: true,
      now: THREE_DAYS_LATER,
    });
    assert.equal(plan.collected, false);
    assert.equal(plan.rejectedCollection, true);
    assert.equal(plan.payment_status, undefined);
    assert.equal(plan.metadata.shopify_payment_kind, "prepaid");
    assert.equal("shopify_paid_at_create" in plan.metadata, false);
    const status = planShopifyOrderStatus({
      current: "confirmed",
      payload: { order_status: "delivered", shopify_base_order_status: "confirmed" },
      collected: false,
      shopifyOwnsLifecycle: true,
      metadata: {},
      now: "2026-11-23T15:00:00.000Z",
      rejectedCollection: true,
    });
    assert.equal(status.status, "confirmed");
  });

  it("turns an order with no payment cue paid at checkout into a prepaid order right away", () => {
    const plan = planShopifyPaymentUpdate({
      payload: {
        total_amount: 60,
        source_created_at: CREATED,
        shopify_financial_status: "PAID",
        shopify_paid_timing: "unknown",
        shopify_updated_at: "2026-11-20T15:02:00.000Z",
        shopify_cod_collection_eligible: true,
      },
      existing: existing({ expected_cod_amount: 60 }),
      shopifyOwnsLifecycle: true,
      now: THREE_DAYS_LATER,
    });
    assert.equal(plan.payment_status, "unpaid");
    assert.equal(plan.expected_cod_amount, null);
    assert.equal(plan.metadata.shopify_payment_kind, "prepaid");
    assert.equal(plan.metadata.shopify_paid_at_create, true);
  });

  it("keeps the previous behaviour (prepaid) for console stores", () => {
    const plan = planShopifyPaymentUpdate({
      payload: {
        total_amount: 60,
        source_created_at: CREATED,
        shopify_financial_status: "PAID",
        shopify_paid_timing: "unknown",
        shopify_shipped: true,
        shopify_updated_at: "2026-11-22T15:00:00.000Z",
        shopify_cod_collection_eligible: true,
      },
      existing: existing({ expected_cod_amount: 60 }),
      shopifyOwnsLifecycle: false,
      now: THREE_DAYS_LATER,
    });
    assert.equal(plan.collected, false);
    assert.equal(plan.payment_status, "unpaid");
    assert.equal(plan.metadata.shopify_payment_kind, "prepaid");
  });

  it("spots an older Shopify snapshot than the one the row reflects", () => {
    const meta = { shopify_source_updated_at: "2026-11-22T10:30:00.000Z" };
    assert.equal(isStaleShopifyPayload("2026-11-22T10:00:00.000Z", meta), true);
    assert.equal(isStaleShopifyPayload("2026-11-22T10:30:00.000Z", meta), false);
    assert.equal(isStaleShopifyPayload("2026-11-22T11:00:00.000Z", meta), false);
    assert.equal(isStaleShopifyPayload(undefined, meta), false);
    assert.equal(isStaleShopifyPayload("2026-11-22T10:00:00.000Z", {}), false);
  });
});

describe("Shopify order update · third review", () => {
  it("keeps the previous mapping for console stores: no COD cue means a prepaid payment", () => {
    const plan = planShopifyPaymentUpdate({
      payload: {
        payment_kind: "cod",
        payment_status: "cash_collected",
        expected_cod_amount: 60,
        collected_cod_amount: 60,
        total_amount: 60,
        shopify_financial_status: "PAID",
        shopify_paid_timing: "after_create",
        shopify_cod_signal: false,
      },
      existing: existing({ expected_cod_amount: 60 }),
      shopifyOwnsLifecycle: false,
      now: THREE_DAYS_LATER,
    });
    assert.equal(plan.collected, false);
    assert.equal(plan.payment_status, "unpaid");
    assert.equal(plan.expected_cod_amount, null);
    assert.equal(plan.metadata.shopify_payment_kind, "prepaid");
  });

  it("keeps a delivery Shopify's fulfillment reported when it refuses a collection", () => {
    const status = planShopifyOrderStatus({
      current: "shipped",
      payload: {
        order_status: "delivered",
        shopify_base_order_status: "shipped",
        shopify_fulfillment_delivered: true,
      },
      collected: false,
      shopifyOwnsLifecycle: true,
      metadata: {},
      now: "2026-11-23T15:00:00.000Z",
      rejectedCollection: true,
    });
    assert.equal(status.status, "delivered");
  });
});
