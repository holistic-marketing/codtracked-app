import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { parseShopifyPrivacyRequest } from "@/lib/integrations/shopify/privacy-webhooks";

describe("parseShopifyPrivacyRequest", () => {
  it("reads a customers/redact body with ids as stored strings", () => {
    const request = parseShopifyPrivacyRequest(
      JSON.stringify({
        shop_id: 954889,
        shop_domain: "Demo.myshopify.com",
        customer: { id: 191167, email: "John@Example.com", phone: "555-625-1199" },
        orders_to_redact: [299938, 280263, 299938],
      }),
    );
    assert.deepEqual(request, {
      shopDomain: "demo.myshopify.com",
      customerId: "191167",
      customerEmail: "john@example.com",
      customerPhone: "555-625-1199",
      orderIds: ["299938", "280263"],
      dataRequestId: null,
    });
  });

  it("reads a customers/data_request body", () => {
    const request = parseShopifyPrivacyRequest(
      JSON.stringify({
        shop_domain: "demo.myshopify.com",
        customer: { id: "gid://shopify/Customer/191167" },
        orders_requested: [299938],
        data_request: { id: 9999 },
      }),
    );
    assert.equal(request.customerId, "191167");
    assert.deepEqual(request.orderIds, ["299938"]);
    assert.equal(request.dataRequestId, "9999");
  });

  it("returns an empty request for shop/redact or a bad body", () => {
    assert.deepEqual(parseShopifyPrivacyRequest(JSON.stringify({ shop_id: 1, shop_domain: "demo.myshopify.com" })).orderIds, []);
    const empty = parseShopifyPrivacyRequest("not json");
    assert.equal(empty.customerId, null);
    assert.equal(empty.shopDomain, null);
  });
});

describe("privacy webhook wiring", () => {
  const ingress = readFileSync("lib/integrations/shopify/webhook-ingress.ts", "utf8");
  const redact = readFileSync("lib/integrations/shopify/privacy-redact.ts", "utf8");

  it("redacts or records each compliance topic and lets Shopify retry failures", () => {
    assert.match(ingress, /redactShopifyCustomer\(shop, request\)/);
    assert.match(ingress, /redactShopifyShop\(shop\)/);
    assert.match(ingress, /recordShopifyCustomerDataRequest\(shop, request\)/);
    assert.match(ingress, /status: 500/);
  });

  it("does not wipe a shop that installed the app again", () => {
    assert.match(redact, /integration\.data\?\.status === "connected"/);
  });

  it("removes contact and address keys from orders and queued payloads", () => {
    for (const key of ["customer_email", "customer_phone", "shopify_shipping_address1"]) {
      assert.match(redact, new RegExp(`"${key}"`));
    }
    assert.match(redact, /EVENT_PAYLOAD_PII_KEYS = \["customer", "shipping", "note_attributes"\]/);
  });
});
