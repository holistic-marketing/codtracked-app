import { z } from "zod";

const ORDER_STATUSES = [
  "created",
  "pending_confirmation",
  "confirmed",
  "cancelled",
  "ready_to_ship",
  "shipped",
  "in_transit",
  "out_for_delivery",
  "delivered",
  "delivery_failed",
  "rejected",
  "return_in_transit",
  "returned",
  "lost",
  "closed",
] as const;

export const shopifyMappedCustomerSchema = z
  .object({
    external_customer_id: z.string().min(1).max(200).optional(),
    email: z.string().email().max(320).optional(),
    phone: z.string().min(6).max(40).optional(),
    first_name: z.string().min(1).max(200).optional(),
    last_name: z.string().min(1).max(200).optional(),
    country_code: z.string().length(2).optional(),
    city: z.string().min(1).max(200).optional(),
    region: z.string().min(1).max(200).optional(),
    postal_code: z.string().min(1).max(40).optional(),
  })
  .strict();

export const shopifyMappedShippingSchema = z
  .object({
    address1: z.string().min(1).max(500).optional(),
    country_code: z.string().length(2).optional(),
    region: z.string().min(1).max(200).optional(),
    city: z.string().min(1).max(200).optional(),
    district: z.string().min(1).max(200).optional(),
    postal_code: z.string().min(1).max(40).optional(),
  })
  .strict();

/** Shared customer + shipping fields for create and update job payloads. */
export const shopifyOrderCustomerFieldsSchema = {
  customer: shopifyMappedCustomerSchema.optional(),
  shipping: shopifyMappedShippingSchema.optional(),
};

export const shopifyMappedLineItemSchema = z
  .object({
    external_line_item_id: z.string().min(1).max(200),
    external_product_id: z.string().min(1).max(200).optional(),
    external_variant_id: z.string().min(1).max(200).optional(),
    title: z.string().min(1).max(500),
    sku: z.string().min(1).max(120).optional(),
    quantity: z.number().int().positive(),
    unit_price: z.number().nonnegative(),
    total_discount: z.number().nonnegative().default(0),
    total_price: z.number().nonnegative(),
    product_title: z.string().min(1).max(500).optional(),
    variant_title: z.string().min(1).max(500).optional(),
    vendor: z.string().min(1).max(200).optional(),
    image_url: z.string().min(1).max(2000).optional(),
  })
  .strict();

export const shopifyOrderLineItemsFieldsSchema = {
  line_items: z.array(shopifyMappedLineItemSchema).max(200).optional(),
};

export const shopifyMappedShippingLineSchema = z
  .object({
    title: z.string().min(1).max(200).optional(),
    code: z.string().min(1).max(200).optional(),
  })
  .strict();

export const shopifyOrderShippingLineFieldsSchema = {
  shipping_lines: z.array(shopifyMappedShippingLineSchema).max(20).optional(),
};

export const shopifyOrderPaymentFieldsSchema = {
  payment_kind: z.enum(["cod", "prepaid"]).optional(),
  payment_status: z
    .enum(["cash_expected", "unpaid", "refunded", "cash_collected", "partially_collected"])
    .optional(),
  expected_cod_amount: z.number().nonnegative().nullable().optional(),
  /** COD cash Shopify shows as received when the order is marked as paid after checkout. */
  collected_cod_amount: z.number().nonnegative().nullable().optional(),
  shopify_financial_status: z.string().min(1).max(40).optional(),
  shopify_paid_timing: z.enum(["at_create", "after_create", "unpaid", "unknown"]).optional(),
  shopify_cod_collected_at: z.string().datetime({ offset: true }).optional(),
  shopify_received_amount: z.number().nonnegative().optional(),
  /** The order had shipped when Shopify sent the update (webhooks). */
  shopify_shipped: z.boolean().optional(),
  /** When Shopify last changed the order: dates a webhook payment and spots stale snapshots. */
  shopify_updated_at: z.string().datetime({ offset: true }).optional(),
  /** A later payment may count as COD cash (COD cue, or only "manual", and no online cue). */
  shopify_cod_collection_eligible: z.boolean().optional(),
  /** The order carries an explicit COD cue (tag or payment method). */
  shopify_cod_signal: z.boolean().optional(),
  /** A fulfillment Shopify reports as delivered (not inferred from a payment). */
  shopify_fulfillment_delivered: z.boolean().optional(),
};

/** Status from fulfillment/cancellation alone, for stores a courier or reconciliation drives. */
export const shopifyOrderBaseStatusFieldsSchema = {
  shopify_base_order_status: z.enum(ORDER_STATUSES).optional(),
};

export const shopifyMappedNoteAttributeSchema = z
  .object({
    name: z.string().min(1).max(200).optional(),
    value: z.string().max(2000).nullable().optional(),
  })
  .strict();

export const shopifyOrderNoteAttributeFieldsSchema = {
  note_attributes: z.array(shopifyMappedNoteAttributeSchema).max(80).optional(),
};

export const shopifyMappedAttributionSchema = z
  .object({
    landing_site: z.string().max(2000).nullable(),
    referring_site: z.string().max(2000).nullable(),
    has_attribution: z.boolean(),
    utm_source: z.string().max(500).nullable(),
    utm_medium: z.string().max(500).nullable(),
    utm_campaign: z.string().max(500).nullable(),
    utm_term: z.string().max(500).nullable(),
    utm_content: z.string().max(500).nullable(),
    fbclid: z.string().max(500).nullable(),
    ttclid: z.string().max(500).nullable(),
    gclid: z.string().max(500).nullable(),
    platform: z.enum(["meta", "tiktok", "google", "organic", "direct", "other"]),
  })
  .strict();

export const shopifyOrderAttributionFieldsSchema = {
  attribution: shopifyMappedAttributionSchema.optional(),
};

/** Shopify's own order date (createdAt / created_at), so the app shows the same date as the Admin. */
export const shopifyOrderSourceCreatedAtSchema = z.string().datetime({ offset: true }).optional();

export const shopifyOrderCreatedPayloadSchema = z.object({
  external_order_id: z.string().min(1).max(200),
  order_number: z.string().min(1).max(100).optional(),
  source_created_at: shopifyOrderSourceCreatedAtSchema,
  currency_code: z.string().length(3).default("PEN"),
  total_amount: z.number().nonnegative().default(0),
  subtotal_amount: z.number().nonnegative().optional(),
  shipping_amount: z.number().nonnegative().optional(),
  order_status: z.enum(ORDER_STATUSES).optional(),
  demo_seed: z.string().min(1).max(200).optional(),
  mode: z.enum(["mock", "live"]).optional(),
  ...shopifyOrderCustomerFieldsSchema,
  ...shopifyOrderLineItemsFieldsSchema,
  ...shopifyOrderShippingLineFieldsSchema,
  ...shopifyOrderPaymentFieldsSchema,
  ...shopifyOrderBaseStatusFieldsSchema,
  ...shopifyOrderAttributionFieldsSchema,
  ...shopifyOrderNoteAttributeFieldsSchema,
});

export const shopifyOrderUpdatedPayloadSchema = z.object({
  external_order_id: z.string().min(1).max(200),
  source_created_at: shopifyOrderSourceCreatedAtSchema,
  order_status: z.enum(ORDER_STATUSES).optional(),
  total_amount: z.number().nonnegative().optional(),
  subtotal_amount: z.number().nonnegative().optional(),
  shipping_amount: z.number().nonnegative().optional(),
  demo_seed: z.string().min(1).max(200).optional(),
  mode: z.enum(["mock", "live"]).optional(),
  ...shopifyOrderCustomerFieldsSchema,
  ...shopifyOrderLineItemsFieldsSchema,
  ...shopifyOrderShippingLineFieldsSchema,
  ...shopifyOrderPaymentFieldsSchema,
  ...shopifyOrderBaseStatusFieldsSchema,
  ...shopifyOrderAttributionFieldsSchema,
  ...shopifyOrderNoteAttributeFieldsSchema,
});

export { ORDER_STATUSES };
