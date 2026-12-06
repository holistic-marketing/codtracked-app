import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  shopifyCollectedAmount,
  shopifyFulfillmentDelivered,
  shopifyOrderShipped,
  shopifyPaidTimingAtWebhook,
  shopifyPaidTimingFromTransactions,
} from "@/lib/integrations/shopify/cod-lifecycle";

const CREATED = "2026-11-20T15:00:00Z";

describe("COD lifecycle from Shopify · payment timing", () => {
  it("is unpaid while Shopify shows the order pending", () => {
    assert.deepEqual(
      shopifyPaidTimingFromTransactions({
        orderCreatedAt: CREATED,
        financialStatus: "PENDING",
        transactions: [{ kind: "SALE", status: "PENDING", processedAt: CREATED }],
      }),
      { timing: "unpaid", paidAt: null },
    );
  });

  it("treats a payment recorded at checkout as paid at creation", () => {
    const result = shopifyPaidTimingFromTransactions({
      orderCreatedAt: CREATED,
      financialStatus: "PAID",
      transactions: [{ kind: "SALE", status: "SUCCESS", processedAt: "2026-11-20T15:02:00Z" }],
    });
    assert.equal(result.timing, "at_create");
  });

  it("treats a payment marked days later as collected after creation", () => {
    const result = shopifyPaidTimingFromTransactions({
      orderCreatedAt: CREATED,
      financialStatus: "PAID",
      transactions: [
        { kind: "SALE", status: "PENDING", processedAt: CREATED },
        { kind: "SALE", status: "SUCCESS", processedAt: "2026-11-23T10:00:00Z" },
        { kind: "REFUND", status: "SUCCESS", processedAt: "2026-11-24T10:00:00Z" },
      ],
    });
    assert.deepEqual(result, { timing: "after_create", paidAt: "2026-11-23T10:00:00.000Z" });
  });

  it("treats an order paid at checkout as paid at checkout even if more was captured later", () => {
    const result = shopifyPaidTimingFromTransactions({
      orderCreatedAt: CREATED,
      financialStatus: "PAID",
      transactions: [
        { kind: "CAPTURE", status: "SUCCESS", processedAt: "2026-11-25T10:00:00Z" },
        { kind: "SALE", status: "SUCCESS", processedAt: "2026-11-20T15:01:00Z" },
        { kind: "AUTHORIZATION", status: "SUCCESS", processedAt: "2026-11-20T15:00:30Z" },
      ],
    });
    assert.equal(result.timing, "at_create");
  });

  it("counts a payment recorded after the order shipped as collected, however soon", () => {
    const result = shopifyPaidTimingFromTransactions({
      orderCreatedAt: CREATED,
      financialStatus: "PAID",
      transactions: [{ kind: "SALE", status: "SUCCESS", processedAt: "2026-11-20T15:04:00Z" }],
      fulfillments: [{ status: "SUCCESS", createdAt: "2026-11-20T15:02:00Z" }],
    });
    assert.equal(result.timing, "after_create");
  });

  it("ignores cancelled fulfillments when dating the shipment", () => {
    const result = shopifyPaidTimingFromTransactions({
      orderCreatedAt: CREATED,
      financialStatus: "PAID",
      transactions: [{ kind: "SALE", status: "SUCCESS", processedAt: "2026-11-20T15:04:00Z" }],
      fulfillments: [{ status: "CANCELLED", createdAt: "2026-11-20T15:02:00Z" }],
    });
    assert.equal(result.timing, "at_create");
  });

  it("is unknown when Shopify shows paid but no successful transaction is returned", () => {
    assert.equal(
      shopifyPaidTimingFromTransactions({ orderCreatedAt: CREATED, financialStatus: "PAID", transactions: [] })
        .timing,
      "unknown",
    );
  });

  it("dates a webhook payment against the order's creation", () => {
    assert.equal(
      shopifyPaidTimingAtWebhook({ orderCreatedAt: CREATED, observedAt: new Date("2026-11-20T15:05:00Z") }),
      "at_create",
    );
    assert.equal(
      shopifyPaidTimingAtWebhook({ orderCreatedAt: CREATED, observedAt: new Date("2026-11-22T09:00:00Z") }),
      "after_create",
    );
    assert.equal(shopifyPaidTimingAtWebhook({ orderCreatedAt: null, observedAt: new Date() }), "unknown");
  });

  it("counts a webhook payment on an order that already shipped as collected", () => {
    assert.equal(
      shopifyPaidTimingAtWebhook({
        orderCreatedAt: CREATED,
        observedAt: new Date("2026-11-20T15:04:00Z"),
        shipped: true,
      }),
      "after_create",
    );
  });
});

describe("COD lifecycle from Shopify · shipping", () => {
  it("reads delivered from the fulfillment display status or deliveredAt", () => {
    assert.equal(shopifyFulfillmentDelivered([{ status: "SUCCESS", shipmentStatus: "DELIVERED" }]), true);
    assert.equal(shopifyFulfillmentDelivered([{ status: "success", shipmentStatus: "delivered" }]), true);
    assert.equal(
      shopifyFulfillmentDelivered([{ status: "SUCCESS", deliveredAt: "2026-11-22T12:00:00Z" }]),
      true,
    );
    assert.equal(shopifyFulfillmentDelivered([{ status: "SUCCESS", shipmentStatus: "IN_TRANSIT" }]), false);
    assert.equal(shopifyFulfillmentDelivered([{ status: "CANCELLED", shipmentStatus: "DELIVERED" }]), false);
    assert.equal(shopifyFulfillmentDelivered(null), false);
  });

  it("knows when an order left the store", () => {
    assert.equal(shopifyOrderShipped({ fulfillmentStatus: "FULFILLED" }), true);
    assert.equal(shopifyOrderShipped({ fulfillmentStatus: "PARTIALLY_FULFILLED" }), true);
    assert.equal(shopifyOrderShipped({ fulfillmentStatus: "partial" }), true);
    assert.equal(shopifyOrderShipped({ fulfillmentStatus: "UNFULFILLED", fulfillments: [] }), false);
    // Restocked alone means cancelled and put back in stock, not shipped.
    assert.equal(shopifyOrderShipped({ fulfillmentStatus: "restocked" }), false);
    assert.equal(shopifyOrderShipped({ fulfillmentStatus: null, fulfillments: [{ status: "success" }] }), true);
    assert.equal(
      shopifyOrderShipped({ fulfillmentStatus: null, fulfillments: [{ status: "cancelled" }] }),
      false,
    );
  });
});

describe("COD lifecycle from Shopify · collected amount", () => {
  it("collects what Shopify received, never above the total", () => {
    assert.equal(shopifyCollectedAmount({ totalAmount: 120 }), 120);
    assert.equal(shopifyCollectedAmount({ totalAmount: 120, receivedAmount: 120 }), 120);
    assert.equal(shopifyCollectedAmount({ totalAmount: 120, receivedAmount: 100 }), 100);
    assert.equal(shopifyCollectedAmount({ totalAmount: 120, receivedAmount: 150 }), 120);
    assert.equal(shopifyCollectedAmount({ totalAmount: 120, receivedAmount: 0 }), 120);
  });
});

describe("COD lifecycle from Shopify · what counts as paid at checkout", () => {
  it("treats a card authorized online at checkout as an online payment, whenever it is captured", () => {
    const result = shopifyPaidTimingFromTransactions({
      orderCreatedAt: CREATED,
      financialStatus: "PAID",
      transactions: [
        { kind: "AUTHORIZATION", status: "SUCCESS", processedAt: "2026-11-20T15:00:20Z" },
        { kind: "CAPTURE", status: "SUCCESS", processedAt: "2026-11-23T09:00:00Z" },
      ],
      fulfillments: [{ status: "SUCCESS", createdAt: "2026-11-22T09:00:00Z" }],
    });
    assert.equal(result.timing, "at_create");
  });

  it("counts a balance paid at the door after a deposit at checkout", () => {
    const result = shopifyPaidTimingFromTransactions({
      orderCreatedAt: CREATED,
      financialStatus: "PAID",
      transactions: [
        { kind: "SALE", status: "SUCCESS", processedAt: "2026-11-20T15:00:30Z" },
        { kind: "SALE", status: "SUCCESS", processedAt: "2026-11-24T11:00:00Z" },
      ],
    });
    assert.deepEqual(result, { timing: "after_create", paidAt: "2026-11-24T11:00:00.000Z" });
  });

  it("waits until the order is paid in full; a later partial refund still counts as paid", () => {
    const late = [{ kind: "SALE", status: "SUCCESS", processedAt: "2026-11-24T11:00:00Z" }];
    assert.equal(
      shopifyPaidTimingFromTransactions({ orderCreatedAt: CREATED, financialStatus: "PARTIALLY_PAID", transactions: late })
        .timing,
      "unpaid",
    );
    assert.equal(
      shopifyPaidTimingFromTransactions({
        orderCreatedAt: CREATED,
        financialStatus: "PARTIALLY_REFUNDED",
        transactions: late,
      }).timing,
      "after_create",
    );
  });
});
