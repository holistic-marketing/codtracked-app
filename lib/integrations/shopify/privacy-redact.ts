import "server-only";

import { writeAuditLog } from "@/lib/audit/write-audit";
import type { ShopifyPrivacyRequest } from "@/lib/integrations/shopify/privacy-webhooks";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Json } from "@/types/database.generated";

/**
 * Shopify mandatory compliance webhooks (GDPR / privacy laws).
 *
 * - customers/redact: erase one customer's personal data (name, email, phone,
 *   address, IP, WhatsApp chats) while keeping the merchant's order amounts.
 * - shop/redact: sent 48 h after uninstall; erase everything that came from the shop.
 * - customers/data_request: record the request so support sends the data to the
 *   merchant within 30 days (Shopify does not take the data back).
 *
 * Every step is idempotent: Shopify retries on any non-2xx answer.
 */

type AdminClient = ReturnType<typeof createAdminClient>;

/** Order metadata keys that hold customer contact or address data. */
const ORDER_METADATA_PII_KEYS = [
  "customer_email",
  "customer_phone",
  "shopify_shipping_address1",
  "shopify_note_attributes",
] as const;

/** Job / raw event payload keys that hold the customer, address and checkout notes. */
const EVENT_PAYLOAD_PII_KEYS = ["customer", "shipping", "note_attributes"] as const;

const IN_CHUNK = 100;

function chunks<T>(items: T[], size = IN_CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function record(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === "object" && !Array.isArray(raw)
    ? { ...(raw as Record<string, unknown>) }
    : {};
}

function fail(step: string, error: { message: string } | null): void {
  if (error) throw new Error(`shopify privacy ${step}: ${error.message}`);
}

async function storesForShop(admin: AdminClient, shop: string) {
  const { data, error } = await admin
    .from("stores")
    .select("id, agency_id")
    .eq("shopify_shop_domain", shop);
  fail("stores", error);
  return data ?? [];
}

/** Customer rows for this Shopify customer: by Shopify id, then email / phone (guest checkouts). */
async function matchCustomerIds(
  admin: AdminClient,
  storeId: string,
  request: ShopifyPrivacyRequest,
): Promise<string[]> {
  const ids = new Set<string>();
  const lookups: Array<[column: "external_customer_id" | "email" | "phone", value: string | null]> = [
    ["external_customer_id", request.customerId],
    ["email", request.customerEmail],
    ["phone", request.customerPhone],
  ];
  for (const [column, value] of lookups) {
    if (!value) continue;
    const { data, error } = await admin
      .from("customers")
      .select("id")
      .eq("store_id", storeId)
      .eq(column, value);
    fail(`customers by ${column}`, error);
    for (const row of data ?? []) ids.add(row.id);
  }
  return [...ids];
}

async function matchOrders(
  admin: AdminClient,
  storeId: string,
  customerIds: string[],
  externalOrderIds: string[],
): Promise<Array<{ id: string; external_order_id: string; metadata: Json }>> {
  const byId = new Map<string, { id: string; external_order_id: string; metadata: Json }>();
  for (const part of chunks(externalOrderIds)) {
    const { data, error } = await admin
      .from("orders")
      .select("id, external_order_id, metadata")
      .eq("store_id", storeId)
      .in("external_order_id", part);
    fail("orders by id", error);
    for (const row of data ?? []) byId.set(row.id, row);
  }
  for (const part of chunks(customerIds)) {
    const { data, error } = await admin
      .from("orders")
      .select("id, external_order_id, metadata")
      .eq("store_id", storeId)
      .in("customer_id", part);
    fail("orders by customer", error);
    for (const row of data ?? []) byId.set(row.id, row);
  }
  return [...byId.values()];
}

/** Strip customer / address keys from queued job and raw event payloads of these orders. */
async function redactEventPayloads(
  admin: AdminClient,
  storeId: string,
  externalOrderIds: string[],
): Promise<number> {
  let redacted = 0;
  for (const table of ["raw_events", "background_jobs"] as const) {
    for (const part of chunks(externalOrderIds)) {
      const { data, error } = await admin
        .from(table)
        .select("id, payload")
        .eq("store_id", storeId)
        .in("payload->>external_order_id", part);
      fail(`${table} lookup`, error);
      for (const row of data ?? []) {
        const payload = record(row.payload);
        if (!EVENT_PAYLOAD_PII_KEYS.some((key) => key in payload)) continue;
        for (const key of EVENT_PAYLOAD_PII_KEYS) delete payload[key];
        payload.privacy_redacted = true;
        const update = await admin
          .from(table)
          .update({ payload: payload as Json })
          .eq("id", row.id);
        fail(`${table} redact`, update.error);
        redacted += 1;
      }
    }
  }
  return redacted;
}

export type ShopifyCustomerRedactResult = {
  stores: number;
  customers: number;
  orders: number;
  events: number;
};

export async function redactShopifyCustomer(
  shop: string,
  request: ShopifyPrivacyRequest,
): Promise<ShopifyCustomerRedactResult> {
  const admin = createAdminClient();
  const result: ShopifyCustomerRedactResult = { stores: 0, customers: 0, orders: 0, events: 0 };
  const now = new Date().toISOString();

  for (const store of await storesForShop(admin, shop)) {
    result.stores += 1;
    const customerIds = await matchCustomerIds(admin, store.id, request);
    const orders = await matchOrders(admin, store.id, customerIds, request.orderIds);
    const orderIds = orders.map((order) => order.id);

    for (const order of orders) {
      const metadata = record(order.metadata);
      for (const key of ORDER_METADATA_PII_KEYS) delete metadata[key];
      metadata.privacy_redacted_at = now;
      const update = await admin
        .from("orders")
        .update({
          customer_id: null,
          customer_ip: null,
          browser_user_agent: null,
          shipping_district: null,
          shipping_postal_code: null,
          shipping_latitude: null,
          shipping_longitude: null,
          metadata: metadata as Json,
        })
        .eq("id", order.id)
        .eq("store_id", store.id);
      fail("orders redact", update.error);
    }

    for (const part of chunks(orderIds)) {
      // Hashed email / phone sent to ad platforms.
      const conversions = await admin
        .from("conversion_events")
        .update({ user_data: {} as Json })
        .eq("store_id", store.id)
        .in("order_id", part);
      fail("conversion_events redact", conversions.error);
      const shipments = await admin
        .from("shipments")
        .update({ destination_district: null })
        .eq("store_id", store.id)
        .in("order_id", part);
      fail("shipments redact", shipments.error);
      const messages = await admin
        .from("whatsapp_messages")
        .delete()
        .eq("store_id", store.id)
        .in("order_id", part);
      fail("whatsapp_messages by order", messages.error);
      const conversations = await admin
        .from("whatsapp_conversations")
        .delete()
        .eq("store_id", store.id)
        .in("order_id", part);
      fail("whatsapp_conversations by order", conversations.error);
    }

    for (const part of chunks(customerIds)) {
      const conversations = await admin
        .from("whatsapp_conversations")
        .select("id")
        .eq("store_id", store.id)
        .in("customer_id", part);
      fail("whatsapp_conversations by customer", conversations.error);
      const conversationIds = (conversations.data ?? []).map((row) => row.id);
      if (conversationIds.length > 0) {
        const messages = await admin
          .from("whatsapp_messages")
          .delete()
          .in("conversation_id", conversationIds);
        fail("whatsapp_messages by conversation", messages.error);
        const deleted = await admin.from("whatsapp_conversations").delete().in("id", conversationIds);
        fail("whatsapp_conversations delete", deleted.error);
      }
      const touchpoints = await admin
        .from("attribution_touchpoints")
        .update({ customer_id: null })
        .eq("store_id", store.id)
        .in("customer_id", part);
      fail("attribution_touchpoints unlink", touchpoints.error);
      const customers = await admin
        .from("customers")
        .delete()
        .eq("store_id", store.id)
        .in("id", part);
      fail("customers delete", customers.error);
    }

    const externalOrderIds = [
      ...new Set([...request.orderIds, ...orders.map((order) => order.external_order_id)]),
    ];
    result.events += await redactEventPayloads(admin, store.id, externalOrderIds);
    result.customers += customerIds.length;
    result.orders += orders.length;

    await writeAuditLog({
      action: "shopify_customer_redacted",
      entityType: "shopify_customer",
      entityId: request.customerId,
      agencyId: store.agency_id,
      storeId: store.id,
      newData: { customers: customerIds.length, orders: orders.length } as Json,
    });
  }

  return result;
}

export type ShopifyShopRedactResult = {
  stores: number;
  /** Stores skipped because the app is installed again. */
  skipped: number;
  agenciesDeleted: number;
  storesCleared: number;
};

/**
 * shop/redact. A store whose agency only exists for this shop (created by the
 * Shopify install) is deleted with its agency; a console store keeps its own data
 * and loses everything that came from Shopify.
 */
export async function redactShopifyShop(shop: string): Promise<ShopifyShopRedactResult> {
  const admin = createAdminClient();
  const result: ShopifyShopRedactResult = { stores: 0, skipped: 0, agenciesDeleted: 0, storesCleared: 0 };

  for (const store of await storesForShop(admin, shop)) {
    result.stores += 1;

    const integration = await admin
      .from("integrations")
      .select("status")
      .eq("store_id", store.id)
      .eq("provider", "shopify")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    fail("integration", integration.error);
    if (integration.data?.status === "connected") {
      // Reinstalled since the uninstall: Shopify cancels the redaction in that case.
      result.skipped += 1;
      continue;
    }

    const agency = await admin
      .from("agencies")
      .select("id, settings")
      .eq("id", store.agency_id)
      .maybeSingle();
    fail("agency", agency.error);
    const siblings = await admin
      .from("stores")
      .select("id", { count: "exact", head: true })
      .eq("agency_id", store.agency_id);
    fail("agency stores", siblings.error);
    const createdByInstall = record(agency.data?.settings).shopify_connector === "free";

    if (agency.data && createdByInstall && (siblings.count ?? 0) <= 1) {
      // Cascades to the store, its orders, customers, events and the subscription.
      const deleted = await admin.from("agencies").delete().eq("id", store.agency_id);
      fail("agency delete", deleted.error);
      result.agenciesDeleted += 1;
      continue;
    }

    // Console store: drop what came from Shopify, keep the merchant's account.
    const steps: Array<[string, PromiseLike<{ error: { message: string } | null }>]> = [
      [
        "orders",
        admin.from("orders").delete().eq("store_id", store.id).like("source_name", "shopify%"),
      ],
      [
        "customers",
        admin.from("customers").delete().eq("store_id", store.id).eq("metadata->>source", "shopify"),
      ],
      ["attribution_touchpoints", admin.from("attribution_touchpoints").delete().eq("store_id", store.id)],
      [
        "background_jobs",
        admin.from("background_jobs").delete().eq("store_id", store.id).like("job_type", "shopify.%"),
      ],
      [
        "raw_events",
        admin.from("raw_events").delete().eq("store_id", store.id).eq("provider", "shopify"),
      ],
      [
        "integrations",
        admin.from("integrations").delete().eq("store_id", store.id).eq("provider", "shopify"),
      ],
      [
        "store link",
        admin
          .from("stores")
          .update({ shopify_shop_domain: null, updated_at: new Date().toISOString() })
          .eq("id", store.id),
      ],
    ];
    for (const [step, query] of steps) {
      const { error } = await query;
      fail(`shop redact ${step}`, error);
    }
    result.storesCleared += 1;

    await writeAuditLog({
      action: "shopify_shop_redacted",
      entityType: "store",
      entityId: store.id,
      agencyId: store.agency_id,
      storeId: store.id,
    });
  }

  return result;
}

/**
 * customers/data_request: Shopify expects the app to hand the customer's data to
 * the merchant. Record it (ids only) so support can answer within 30 days.
 */
export async function recordShopifyCustomerDataRequest(
  shop: string,
  request: ShopifyPrivacyRequest,
): Promise<{ stores: number; customers: number; orders: number }> {
  const admin = createAdminClient();
  const result = { stores: 0, customers: 0, orders: 0 };
  for (const store of await storesForShop(admin, shop)) {
    result.stores += 1;
    const customerIds = await matchCustomerIds(admin, store.id, request);
    const orders = await matchOrders(admin, store.id, customerIds, request.orderIds);
    result.customers += customerIds.length;
    result.orders += orders.length;
    await writeAuditLog({
      action: "shopify_customer_data_requested",
      entityType: "shopify_customer",
      entityId: request.customerId,
      agencyId: store.agency_id,
      storeId: store.id,
      newData: {
        data_request_id: request.dataRequestId,
        customer_row_ids: customerIds,
        order_ids: orders.map((order) => order.id),
        due_by: new Date(Date.now() + 30 * 24 * 3_600_000).toISOString(),
      } as Json,
    });
  }
  return result;
}
