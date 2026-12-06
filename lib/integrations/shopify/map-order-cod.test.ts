import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  mapGraphqlOrderToEnqueue,
  mapRestOrderToCreatedPayload,
  mapRestOrderToUpdatedPayload,
  mapShopifyOrderStatus,
  type ShopifyGraphqlOrderNode,
} from "@/lib/integrations/shopify/map-order";
import {
  shopifyOrderCreatedPayloadSchema,
  shopifyOrderUpdatedPayloadSchema,
} from "@/lib/jobs/handlers/shopify-order-payload";

function graphqlNode(overrides: Partial<ShopifyGraphqlOrderNode> = {}): ShopifyGraphqlOrderNode {
  return {
    id: "gid://shopify/Order/700",
    name: "#1700",
    createdAt: "2026-11-20T15:00:00Z",
    updatedAt: "2026-11-23T10:00:00Z",
    displayFinancialStatus: "PENDING",
    displayFulfillmentStatus: "UNFULFILLED",
    paymentGatewayNames: ["Cash on Delivery (COD)"],
    totalPriceSet: { shopMoney: { amount: "80.00", currencyCode: "PEN" } },
    ...overrides,
  };
}

function payloadOf(node: ShopifyGraphqlOrderNode) {
  return mapGraphqlOrderToEnqueue(node, "updated").payload as Record<string, unknown>;
}

describe("Shopify order status from Shopify data", () => {
  it("marks a fulfillment Shopify reports as delivered", () => {
    const payload = payloadOf(
      graphqlNode({
        displayFulfillmentStatus: "FULFILLED",
        fulfillments: [{ status: "SUCCESS", displayStatus: "DELIVERED", deliveredAt: "2026-11-22T12:00:00Z" }],
      }),
    );
    assert.equal(payload.order_status, "delivered");
    // Delivered but not marked as paid yet: the cash is still to collect.
    assert.equal(payload.payment_status, "cash_expected");
  });

  it("counts an order cancelled after it shipped as returned", () => {
    assert.equal(
      mapShopifyOrderStatus({
        cancelledAt: "2026-11-25T00:00:00Z",
        fulfillmentStatus: "FULFILLED",
        fulfillments: [{ status: "SUCCESS", shipmentStatus: "IN_TRANSIT" }],
      }),
      "returned",
    );
    assert.equal(
      mapShopifyOrderStatus({ financialStatus: "REFUNDED", fulfillmentStatus: "FULFILLED" }),
      "returned",
    );
  });

  it("keeps an order cancelled before shipping as cancelled", () => {
    assert.equal(mapShopifyOrderStatus({ cancelledAt: "2026-11-21T00:00:00Z", fulfillmentStatus: null }), "cancelled");
    assert.equal(mapShopifyOrderStatus({ financialStatus: "VOIDED", fulfillmentStatus: "UNFULFILLED" }), "cancelled");
  });

  it("reads GraphQL's PARTIALLY_FULFILLED like REST's partial", () => {
    assert.equal(mapShopifyOrderStatus({ fulfillmentStatus: "PARTIALLY_FULFILLED" }), "ready_to_ship");
    assert.equal(mapShopifyOrderStatus({ fulfillmentStatus: "partial" }), "ready_to_ship");
  });
});

describe("COD cash collected in Shopify (scheduled sync)", () => {
  it("collects a COD order marked as paid days after it was placed", () => {
    const payload = payloadOf(
      graphqlNode({
        displayFinancialStatus: "PAID",
        displayFulfillmentStatus: "FULFILLED",
        transactions: [
          { kind: "SALE", status: "PENDING", processedAt: "2026-11-20T15:00:00Z" },
          { kind: "SALE", status: "SUCCESS", processedAt: "2026-11-23T10:00:00Z" },
        ],
        totalReceivedSet: { shopMoney: { amount: "80.00" } },
      }),
    );
    assert.equal(payload.payment_kind, "cod");
    assert.equal(payload.payment_status, "cash_collected");
    assert.equal(payload.collected_cod_amount, 80);
    assert.equal(payload.order_status, "delivered");
    assert.equal(payload.shopify_paid_timing, "after_create");
    assert.equal(payload.shopify_cod_collected_at, "2026-11-23T10:00:00.000Z");
    assert.equal(shopifyOrderUpdatedPayloadSchema.safeParse(payload).success, true);
    assert.equal(
      shopifyOrderCreatedPayloadSchema.safeParse(mapGraphqlOrderToEnqueue(graphqlNode(), "created").payload)
        .success,
      true,
    );
  });

  it("collects a COD order fulfilled and then marked as paid a few minutes later", () => {
    const payload = payloadOf(
      graphqlNode({
        displayFinancialStatus: "PAID",
        displayFulfillmentStatus: "FULFILLED",
        fulfillments: [{ status: "SUCCESS", displayStatus: "FULFILLED", createdAt: "2026-11-20T15:02:00Z" }],
        transactions: [{ kind: "SALE", status: "SUCCESS", processedAt: "2026-11-20T15:04:00Z" }],
      }),
    );
    assert.equal(payload.payment_status, "cash_collected");
    assert.equal(payload.order_status, "delivered");
  });

  it("does not collect a COD order a form app marked paid at checkout", () => {
    const payload = payloadOf(
      graphqlNode({
        displayFinancialStatus: "PAID",
        transactions: [{ kind: "SALE", status: "SUCCESS", processedAt: "2026-11-20T15:00:40Z" }],
      }),
    );
    assert.equal(payload.payment_status, "cash_expected");
    assert.equal(payload.shopify_paid_timing, "at_create");
    assert.equal(payload.order_status, "confirmed");
  });

  it("keeps an online payment captured later as prepaid", () => {
    const payload = payloadOf(
      graphqlNode({
        paymentGatewayNames: ["shopify_payments"],
        displayFinancialStatus: "PAID",
        transactions: [
          { kind: "AUTHORIZATION", status: "SUCCESS", processedAt: "2026-11-20T15:00:10Z" },
          { kind: "CAPTURE", status: "SUCCESS", processedAt: "2026-11-22T09:00:00Z" },
        ],
      }),
    );
    assert.equal(payload.payment_kind, "prepaid");
    assert.equal(payload.payment_status, "unpaid");
    assert.equal(payload.collected_cod_amount, undefined);
  });
});

describe("COD cash collected in Shopify (webhooks)", () => {
  it("dates a paid order in orders/create as paid at checkout", () => {
    const payload = mapRestOrderToCreatedPayload({
      id: 10,
      name: "#1010",
      currency: "PEN",
      total_price: "60",
      financial_status: "paid",
      tags: "contraentrega",
    });
    assert.equal(payload.shopify_paid_timing, "at_create");
    assert.equal(payload.payment_status, "cash_expected");
  });

  it("leaves the payment to the job when orders/updated shows a paid order with no cue", () => {
    const payload = mapRestOrderToUpdatedPayload({
      id: 11,
      currency: "PEN",
      total_price: "60",
      total_outstanding: "0.00",
      financial_status: "paid",
      created_at: "2026-11-20T15:00:00Z",
    });
    assert.equal(payload.shopify_paid_timing, "unknown");
    assert.equal(payload.shopify_financial_status, "PAID");
    assert.equal(payload.shopify_received_amount, 60);
    assert.equal(payload.payment_kind, undefined);
    assert.equal(payload.payment_status, undefined);
    assert.equal(shopifyOrderUpdatedPayloadSchema.safeParse(payload).success, true);
  });

  it("keeps the COD shape in orders/updated when the order says COD", () => {
    const payload = mapRestOrderToUpdatedPayload({
      id: 12,
      currency: "PEN",
      total_price: "60",
      financial_status: "paid",
      payment_gateway_names: ["Cash on Delivery (COD)"],
    });
    assert.equal(payload.payment_kind, "cod");
    assert.equal(payload.payment_status, "cash_expected");
    assert.equal(payload.shopify_paid_timing, "unknown");
  });

  it("reads delivered from the webhook's fulfillment shipment status", () => {
    const payload = mapRestOrderToUpdatedPayload({
      id: 13,
      currency: "PEN",
      total_price: "60",
      financial_status: "pending",
      fulfillment_status: "fulfilled",
      fulfillments: [{ status: "success", shipment_status: "delivered" }],
    });
    assert.equal(payload.order_status, "delivered");
    assert.equal(payload.shopify_paid_timing, "unpaid");
    assert.equal(payload.shopify_shipped, true);
  });
});

describe("Only real COD evidence turns a later payment into cash collected", () => {
  const paidLater = {
    displayFinancialStatus: "PAID",
    transactions: [
      { kind: "SALE", status: "PENDING", processedAt: "2026-11-20T15:00:00Z" },
      { kind: "SALE", status: "SUCCESS", processedAt: "2026-11-20T17:00:00Z" },
    ],
  };

  it("keeps a bank transfer or wallet confirmed later as prepaid", () => {
    for (const gateway of ["Transferencia bancaria", "Bank Deposit", "Yape", "Plin", "PagoEfectivo", "manual, Bank Deposit"]) {
      const payload = payloadOf(graphqlNode({ ...paidLater, paymentGatewayNames: gateway.split(", ") }));
      assert.equal(payload.payment_status, "unpaid", gateway);
      assert.equal(payload.order_status, "confirmed", gateway);
    }
  });

  it("collects an admin order with no payment method (manual) marked paid later", () => {
    const created = mapGraphqlOrderToEnqueue(graphqlNode({ ...paidLater, paymentGatewayNames: ["manual"] }), "created")
      .payload as Record<string, unknown>;
    assert.equal(created.payment_status, "cash_collected");
    assert.equal(created.order_status, "delivered");
  });

  it("keeps an unknown gateway paid later on the previous mapping", () => {
    const payload = payloadOf(graphqlNode({ ...paidLater, paymentGatewayNames: ["Acme Pay"] }));
    assert.equal(payload.payment_kind, "prepaid");
    assert.equal(payload.payment_status, "unpaid");
  });

  it("treats a card authorized at checkout (REST authorized) as an online payment", () => {
    const payload = mapRestOrderToCreatedPayload({
      id: 21,
      currency: "PEN",
      total_price: "60",
      financial_status: "authorized",
      payment_gateway_names: ["Acme Pay"],
    });
    assert.equal(payload.payment_kind, "prepaid");
    assert.equal(payload.payment_status, "unpaid");
  });
});

describe("Refunds and courier stores", () => {
  it("keeps an ambiguous refunded order COD and leaves its kind to the stored row in updates", () => {
    const created = mapRestOrderToCreatedPayload({ id: 31, currency: "PEN", total_price: "60", financial_status: "voided", cancelled_at: "2026-11-21T00:00:00Z" });
    assert.equal(created.payment_kind, "cod");
    assert.equal(created.payment_status, "refunded");
    const updated = mapRestOrderToUpdatedPayload({ id: 31, currency: "PEN", total_price: "60", financial_status: "voided", cancelled_at: "2026-11-21T00:00:00Z" });
    assert.equal(updated.payment_kind, undefined);
    assert.equal(updated.payment_status, "refunded");
    const graphqlUpdate = payloadOf(graphqlNode({ paymentGatewayNames: [], displayFinancialStatus: "VOIDED", cancelledAt: "2026-11-21T00:00:00Z" }));
    assert.equal(graphqlUpdate.payment_kind, undefined);
  });

  it("carries the fulfillment-only status for stores a courier drives", () => {
    const payload = mapRestOrderToUpdatedPayload({
      id: 32,
      currency: "PEN",
      total_price: "60",
      financial_status: "pending",
      fulfillment_status: "fulfilled",
      fulfillments: [{ status: "success", shipment_status: "delivered" }],
      updated_at: "2026-11-22T10:00:00Z",
    });
    assert.equal(payload.order_status, "delivered");
    assert.equal(payload.shopify_base_order_status, "shipped");
    assert.equal(payload.shopify_updated_at, "2026-11-22T10:00:00.000Z");
    assert.equal(shopifyOrderUpdatedPayloadSchema.safeParse(payload).success, true);
  });

  it("nets refunds out of the cash a partially refunded COD order collected", () => {
    const payload = payloadOf(
      graphqlNode({
        displayFinancialStatus: "PARTIALLY_REFUNDED",
        displayFulfillmentStatus: "FULFILLED",
        fulfillments: [{ status: "SUCCESS", createdAt: "2026-11-21T09:00:00Z" }],
        transactions: [
          { kind: "SALE", status: "SUCCESS", processedAt: "2026-11-22T10:00:00Z" },
          { kind: "REFUND", status: "SUCCESS", processedAt: "2026-11-25T10:00:00Z" },
        ],
        totalReceivedSet: { shopMoney: { amount: "80.00" } },
        totalRefundedSet: { shopMoney: { amount: "20.00" } },
      }),
    );
    assert.equal(payload.payment_status, "cash_collected");
    assert.equal(payload.collected_cod_amount, 60);
  });
});

describe("Second review · payment names, refunds and snapshots", () => {
  it("keeps methods named after the delivery as COD, whatever instruments they list", () => {
    for (const gateway of [
      "Card on Delivery",
      "Cash/Card on Delivery",
      "Pago a la entrega (efectivo o tarjeta)",
      "Paga cuando recibas: efectivo, Yape o Plin",
      "Pagamento na entrega (dinheiro, cartão ou Pix)",
    ]) {
      const payload = mapRestOrderToCreatedPayload({
        id: 41,
        currency: "PEN",
        total_price: "60",
        financial_status: "pending",
        payment_gateway_names: [gateway],
      });
      assert.equal(payload.payment_kind, "cod", gateway);
      assert.equal(payload.payment_status, "cash_expected", gateway);
    }
  });

  it("keeps a refunded order paid through a named online method prepaid", () => {
    const payload = mapRestOrderToCreatedPayload({
      id: 42,
      currency: "MXN",
      total_price: "60",
      financial_status: "refunded",
      payment_gateway_names: ["Acme Pay"],
    });
    assert.equal(payload.payment_kind, "prepaid");
    assert.equal(payload.payment_status, "refunded");
  });

  it("says in the webhook payload whether a later payment may be COD cash", () => {
    const cod = mapRestOrderToUpdatedPayload({
      id: 43,
      currency: "PEN",
      total_price: "60",
      financial_status: "paid",
      payment_gateway_names: ["Cash on Delivery (COD)"],
    });
    assert.equal(cod.shopify_cod_collection_eligible, true);
    const mixed = mapRestOrderToUpdatedPayload({
      id: 44,
      currency: "PEN",
      total_price: "60",
      financial_status: "paid",
      payment_gateway_names: ["Cash on Delivery (COD)", "shopify_payments"],
    });
    assert.equal(mixed.shopify_cod_collection_eligible, false);
  });

  it("carries Shopify's updated time in sync snapshots", () => {
    const payload = payloadOf(graphqlNode({ updatedAt: "2026-11-23T10:00:00Z" }));
    assert.equal(payload.shopify_updated_at, "2026-11-23T10:00:00.000Z");
  });
});

describe("Third review · payment names", () => {
  it("treats a method paid before the delivery as prepaid even if it names the delivery", () => {
    const payload = mapRestOrderToCreatedPayload({
      id: 51,
      currency: "PEN",
      total_price: "60",
      financial_status: "pending",
      payment_gateway_names: ["Pago previo a la entrega (transferencia o Yape)"],
    });
    assert.equal(payload.payment_kind, "prepaid");
  });

  it("treats an expired card authorization as an online payment", () => {
    const payload = mapRestOrderToCreatedPayload({
      id: 52,
      currency: "PEN",
      total_price: "60",
      financial_status: "expired",
      payment_gateway_names: ["Acme Pay"],
    });
    assert.equal(payload.payment_kind, "prepaid");
    assert.equal(payload.payment_status, "unpaid");
  });

  it("does not take words like Codensa or Recibo for COD", () => {
    for (const gateway of ["Codensa", "Recibo de pago"]) {
      const payload = mapRestOrderToCreatedPayload({
        id: 53,
        currency: "PEN",
        total_price: "60",
        financial_status: "paid",
        payment_gateway_names: [gateway],
      });
      assert.equal(payload.payment_kind, "prepaid", gateway);
    }
  });
});

describe("Final review · instruments paid at the door", () => {
  function kindOf(gateway: string) {
    return mapRestOrderToCreatedPayload({
      id: 61,
      currency: "PEN",
      total_price: "100",
      financial_status: "pending",
      payment_gateway_names: [gateway],
    }).payment_kind;
  }

  it("keeps COD methods that list how the customer pays at the door as COD", () => {
    for (const gateway of [
      "Pago con Yape o efectivo al motorizado",
      "Efectivo, Yape o Plin",
      "Pago en destino (efectivo o tarjeta)",
      "Efectivo o Nequi",
      "Pago con Yape al delivery",
      "Efectivo o tarjeta",
      "Cash or card",
      "Pago a domicilio (efectivo o tarjeta)",
      "Transferencia o efectivo al motorizado",
    ]) {
      assert.equal(kindOf(gateway), "cod", gateway);
    }
  });

  it("keeps plain wallets, cards, transfers and deposits prepaid", () => {
    for (const gateway of [
      "Yape",
      "Plin",
      "Tarjeta de crédito o débito",
      "Transferencia bancaria",
      "Bank Deposit",
      "Depósito en efectivo",
      "PagoEfectivo",
      "gift_card",
      "shopify_payments",
      "Pago previo a la entrega (transferencia o Yape)",
    ]) {
      assert.equal(kindOf(gateway), "prepaid", gateway);
    }
  });
});
