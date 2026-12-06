import { PermanentJobError } from "@/lib/jobs/errors";
import type { JobHandler, JobHandlerResult } from "@/lib/jobs/types";
import { shopifyOrderCreatedPayloadSchema } from "@/lib/jobs/handlers/shopify-order-payload";
import { syncShopifyOrderItems } from "@/lib/jobs/handlers/shopify-sync-order-items";
import { upsertShopifyCustomer } from "@/lib/jobs/handlers/shopify-upsert-customer";
import { upsertShopifyOrderAttribution } from "@/lib/jobs/handlers/shopify-upsert-attribution";
import { orderContactMetadataPatch } from "@/lib/conversions/resolve-order-contact";
import { buildShopifyCreatedOrderInsert } from "@/lib/integrations/shopify/created-order-row";
import { shopifyOwnsCodLifecycle } from "@/lib/integrations/shopify/cod-ownership";
import {
  SHOPIFY_SOURCE_UPDATED_AT_KEY,
  isStaleShopifyPayload,
  withoutShopifyLifecycle,
} from "@/lib/integrations/shopify/payment-update";
import { decideWhatsappCodConfirmationEnqueue } from "@/lib/integrations/whatsapp/confirmation-gate";
import { runAutomationsForTrigger } from "@/lib/automations/runner";
import type { Json } from "@/types/database.generated";

export { shopifyOrderCreatedPayloadSchema };

async function enqueueWhatsappCodConfirmationRequest(
  input: Parameters<
    typeof import("@/lib/integrations/whatsapp/enqueue-confirmation").enqueueWhatsappCodConfirmationRequest
  >[0],
) {
  const { enqueueWhatsappCodConfirmationRequest: enqueue } = await import(
    "@/lib/integrations/whatsapp/enqueue-confirmation"
  );
  return enqueue(input);
}

function asObject(payload: Json): Record<string, unknown> {
  if (payload && typeof payload === "object" && !Array.isArray(payload)) {
    return payload as Record<string, unknown>;
  }
  throw new PermanentJobError("INVALID_PAYLOAD", "El payload del pedido no es un objeto válido.");
}

export const handleShopifyOrderCreated: JobHandler = async ({
  admin,
  job,
  payload,
}): Promise<JobHandlerResult> => {
  const parsed = shopifyOrderCreatedPayloadSchema.safeParse(asObject(payload));
  if (!parsed.success) {
    throw new PermanentJobError("INVALID_PAYLOAD", "Payload de pedido Shopify inválido.");
  }
  if (!job.store_id) {
    throw new PermanentJobError("MISSING_STORE", "El trabajo de pedido requiere store_id.");
  }

  const data = parsed.data;
  const existing = await admin
    .from("orders")
    .select("id, payment_status, confirmation_status, metadata")
    .eq("store_id", job.store_id)
    .eq("external_order_id", data.external_order_id)
    .maybeSingle();
  if (existing.error) {
    throw new PermanentJobError("DATABASE_ERROR", "No se pudo consultar el pedido existente.");
  }
  if (existing.data) {
    const storedMeta =
      existing.data.metadata && typeof existing.data.metadata === "object" && !Array.isArray(existing.data.metadata)
        ? (existing.data.metadata as Record<string, unknown>)
        : {};
    // An older Shopify snapshot (a queued sync job) never overwrites a newer one;
    // its attribution (UTMs the create webhook enriched) is still merged.
    if (isStaleShopifyPayload(data.shopify_updated_at, storedMeta)) {
      if (data.attribution) {
        await upsertShopifyOrderAttribution({
          admin,
          agencyId: job.agency_id,
          storeId: job.store_id,
          orderId: existing.data.id,
          attributedValue: data.total_amount,
          attribution: data.attribution,
        });
      }
      return {
        ok: true,
        action: "skipped",
        entityType: "order",
        entityId: existing.data.id,
        detail: "stale_snapshot",
      };
    }
    // Create is idempotent, but later webhooks/sync may inject attribution (e.g. note)
    // that was missing on the first create — apply it on the existing row.
    // Also refresh money fields so shipping/subtotal stay aligned with Shopify.
    const amountPatch: {
      total_amount?: number;
      subtotal_amount?: number;
      shipping_amount?: number;
      customer_id?: string;
    } = {};
    if (typeof data.total_amount === "number") amountPatch.total_amount = data.total_amount;
    if (typeof data.subtotal_amount === "number") amountPatch.subtotal_amount = data.subtotal_amount;
    if (typeof data.shipping_amount === "number") amountPatch.shipping_amount = data.shipping_amount;

    if (data.customer) {
      const customerId = await upsertShopifyCustomer({
        admin,
        storeId: job.store_id,
        customer: data.customer,
      });
      if (customerId) amountPatch.customer_id = customerId;
    }

    const contactMeta: Record<string, unknown> = {
      ...orderContactMetadataPatch(data.customer),
      ...(data.shopify_updated_at ? { [SHOPIFY_SOURCE_UPDATED_AT_KEY]: data.shopify_updated_at } : {}),
    };
    if (Object.keys(amountPatch).length > 0 || Object.keys(contactMeta).length > 0) {
      const existingMeta = await admin
        .from("orders")
        .select("metadata")
        .eq("id", existing.data.id)
        .eq("store_id", job.store_id)
        .maybeSingle();
      const prev =
        existingMeta.data?.metadata &&
        typeof existingMeta.data.metadata === "object" &&
        !Array.isArray(existingMeta.data.metadata)
          ? (existingMeta.data.metadata as Record<string, unknown>)
          : {};
      await admin
        .from("orders")
        .update({
          ...amountPatch,
          ...(Object.keys(contactMeta).length > 0
            ? { metadata: { ...prev, ...contactMeta } as Json }
            : {}),
        })
        .eq("id", existing.data.id)
        .eq("store_id", job.store_id);
    }
    if (data.line_items) {
      await syncShopifyOrderItems({
        admin,
        storeId: job.store_id,
        orderId: existing.data.id,
        lineItems: data.line_items,
      });
    }
    if (data.attribution) {
      await upsertShopifyOrderAttribution({
        admin,
        agencyId: job.agency_id,
        storeId: job.store_id,
        orderId: existing.data.id,
        attributedValue: data.total_amount,
        attribution: data.attribution,
      });
    }

    // Same proven path as the order-detail "Solicitar confirmación WhatsApp" button.
    const paymentForWa =
      data.payment_status ?? existing.data.payment_status ?? "cash_expected";
    if (
      decideWhatsappCodConfirmationEnqueue({
        paymentStatus: paymentForWa,
        confirmationStatus: existing.data.confirmation_status,
      }).enqueue
    ) {
      await enqueueWhatsappCodConfirmationRequest({
        admin,
        agencyId: job.agency_id,
        storeId: job.store_id,
        orderId: existing.data.id,
        source: "shopify_duplicate_repair",
        integrationId: job.integration_id,
        demoSeed: data.demo_seed ?? null,
        allowPendingResend: false,
        kick: true,
      });
    }

    return {
      ok: true,
      action: "updated",
      entityType: "order",
      entityId: existing.data.id,
      detail: "duplicate_external_order_id",
    };
  }

  if (data.demo_seed) {
    const bySeed = await admin
      .from("orders")
      .select("id")
      .eq("store_id", job.store_id)
      .contains("metadata", { demo_seed: data.demo_seed })
      .maybeSingle();
    if (bySeed.data) {
      return {
        ok: true,
        action: "skipped",
        entityType: "order",
        entityId: bySeed.data.id,
        detail: "duplicate_demo_seed",
      };
    }
  }

  const customerId = data.customer
    ? await upsertShopifyCustomer({
        admin,
        storeId: job.store_id,
        customer: data.customer,
      })
    : null;

  const now = new Date().toISOString();
  const live = data.mode === "live" || job.job_type === "shopify.order.created";
  // Couriers, payment processors and reconciliation keep the COD lifecycle of their stores.
  const rowData = (await shopifyOwnsCodLifecycle(admin, { storeId: job.store_id, agencyId: job.agency_id }))
    ? data
    : ({ ...data, ...withoutShopifyLifecycle(data) } as typeof data);
  const paymentStatus = rowData.payment_status ?? "cash_expected";
  const insert = await admin
    .from("orders")
    .insert(
      buildShopifyCreatedOrderInsert({
        agencyId: job.agency_id,
        storeId: job.store_id,
        jobId: job.id,
        customerId,
        now,
        live,
        data: rowData,
      }),
    )
    .select("id")
    .single();

  if (insert.error || !insert.data) {
    if (insert.error?.code === "23505") {
      const again = await admin
        .from("orders")
        .select("id, payment_status, confirmation_status")
        .eq("store_id", job.store_id)
        .eq("external_order_id", data.external_order_id)
        .maybeSingle();
      if (again.data) {
        // Race: another create won the insert — still offer WA like the
        // duplicate_external_order_id path (previously skipped send entirely).
        const paymentForWa =
          data.payment_status ?? again.data.payment_status ?? "cash_expected";
        if (
          decideWhatsappCodConfirmationEnqueue({
            paymentStatus: paymentForWa,
            confirmationStatus: again.data.confirmation_status,
          }).enqueue
        ) {
          await enqueueWhatsappCodConfirmationRequest({
            admin,
            agencyId: job.agency_id,
            storeId: job.store_id,
            orderId: again.data.id,
            source: "shopify_duplicate_repair",
            integrationId: job.integration_id,
            demoSeed: data.demo_seed ?? null,
            allowPendingResend: false,
            kick: true,
          });
        }
        return {
          ok: true,
          action: "skipped",
          entityType: "order",
          entityId: again.data.id,
          detail: "race_duplicate",
        };
      }
    }
    throw new PermanentJobError("DATABASE_ERROR", "No se pudo crear el pedido Shopify.");
  }

  // Same proven path as the order-detail retry button (fresh key + kick).
  if (
    decideWhatsappCodConfirmationEnqueue({
      paymentStatus,
      confirmationStatus: "not_requested",
    }).enqueue
  ) {
    await enqueueWhatsappCodConfirmationRequest({
      admin,
      agencyId: job.agency_id,
      storeId: job.store_id,
      orderId: insert.data.id,
      source: "shopify_create",
      integrationId: job.integration_id,
      demoSeed: data.demo_seed ?? null,
      allowPendingResend: false,
      kick: true,
    });
  }

  if (data.line_items) {
    await syncShopifyOrderItems({
      admin,
      storeId: job.store_id,
      orderId: insert.data.id,
      lineItems: data.line_items,
    });
  }

  if (data.attribution) {
    await upsertShopifyOrderAttribution({
      admin,
      agencyId: job.agency_id,
      storeId: job.store_id,
      orderId: insert.data.id,
      customerId,
      attributedValue: data.total_amount,
      attribution: data.attribution,
    });
  }

  try {
    await runAutomationsForTrigger({
      admin,
      trigger: "order.created",
      agencyId: job.agency_id,
      storeId: job.store_id,
      ctx: {
        orderId: insert.data.id,
        orderStatus: rowData.order_status ?? "created",
        paymentStatus,
        confirmationStatus: "not_requested",
        source: live ? "shopify" : "shopify.mock",
      },
      entityType: "order",
      entityId: insert.data.id,
    });
  } catch {
    // Automations must not fail order ingest.
  }

  if (live) {
    try {
      const { enqueueFlipyAutoCreateShipment } = await import(
        "@/lib/integrations/flipy/enqueue-auto-create"
      );
      await enqueueFlipyAutoCreateShipment({
        admin,
        agencyId: job.agency_id,
        storeId: job.store_id,
        orderId: insert.data.id,
        integrationId: job.integration_id,
      });
    } catch {
      // Flipy auto-create must not fail order ingest.
    }
  }

  return {
    ok: true,
    action: "created",
    entityType: "order",
    entityId: insert.data.id,
  };
};
