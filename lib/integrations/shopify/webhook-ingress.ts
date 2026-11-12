import "server-only";

import { syncShopifyAppPricingForShop } from "@/lib/billing/shopify-subscription-sync";
import {
  SHOPIFY_APP_UNINSTALLED_TOPIC,
  markShopifyAppUninstalled,
} from "@/lib/integrations/shopify/app-uninstalled";
import { isEncryptedSecretRef } from "@/lib/crypto/secret-box";
import { enqueueRawEventAndJob } from "@/lib/jobs/enqueue";
import { ensureShopifyAccessToken } from "@/lib/integrations/shopify/credentials";
import { enrichShopifyOrderAttribution } from "@/lib/integrations/shopify/enrich-order-attribution";
import { getShopifyEnv } from "@/lib/integrations/shopify/env";
import { verifyShopifyWebhookHmac } from "@/lib/integrations/shopify/hmac";
import { assertShopifyShopDomain } from "@/lib/integrations/shopify/domain";
import {
  mapRestOrderToCreatedPayload,
  mapRestOrderToUpdatedPayload,
  type ShopifyRestOrder,
} from "@/lib/integrations/shopify/map-order";
import {
  acknowledgeShopifyPrivacyWebhook,
  isShopifyPrivacyTopic,
  parseShopifyPrivacyRequest,
} from "@/lib/integrations/shopify/privacy-webhooks";
import {
  recordShopifyCustomerDataRequest,
  redactShopifyCustomer,
  redactShopifyShop,
} from "@/lib/integrations/shopify/privacy-redact";
import {
  shopifyOrderWebhookIdempotencyKey,
  shopifyOrderWebhookJobType,
} from "@/lib/integrations/shopify/webhook-job";
import { logger } from "@/lib/observability/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Json } from "@/types/database.generated";

/** Shopify sends this topic when the merchant approves, changes or cancels a plan. */
export const SHOPIFY_APP_SUBSCRIPTIONS_UPDATE_TOPIC = "app_subscriptions/update";

export type ShopifyWebhookHandled = {
  ok: true;
  skipped?: boolean;
  reason?: string;
  jobId?: string;
  rawEventId?: string;
};

/**
 * Verify HMAC, handle GDPR compliance topics (200 + log), or resolve tenant and enqueue order jobs.
 */
export async function handleShopifyWebhookIngress(input: {
  rawBody: string;
  hmacHeader: string | null;
  shopHeader: string | null;
  topicHeader: string | null;
  webhookIdHeader: string | null;
}): Promise<{ status: number; body: Record<string, unknown> }> {
  const { clientSecret } = getShopifyEnv();
  if (!verifyShopifyWebhookHmac(input.rawBody, input.hmacHeader, clientSecret)) {
    return { status: 401, body: { error: "HMAC inválido" } };
  }

  const topic = (input.topicHeader ?? "").toLowerCase();

  // GDPR / App Store compliance — HMAC already OK. Redact or record, then 200;
  // a failure answers 500 so Shopify retries (every step is idempotent).
  if (isShopifyPrivacyTopic(topic)) {
    const request = parseShopifyPrivacyRequest(input.rawBody);
    let shop: string | null = null;
    try {
      shop = assertShopifyShopDomain(input.shopHeader ?? request.shopDomain ?? "");
    } catch {
      const raw = (input.shopHeader ?? "").trim();
      shop = raw.length > 0 ? raw : null;
    }
    const ack = acknowledgeShopifyPrivacyWebhook({
      topic,
      shop,
      webhookId: input.webhookIdHeader?.trim() || null,
      rawBody: input.rawBody,
    });
    if (!shop || !/\.myshopify\.com$/.test(shop)) return ack;
    try {
      const outcome =
        topic === "customers/redact"
          ? await redactShopifyCustomer(shop, request)
          : topic === "shop/redact"
            ? await redactShopifyShop(shop)
            : await recordShopifyCustomerDataRequest(shop, request);
      logger.info("shopify.webhook.privacy_done", { topic, shop, ...outcome });
      return { status: 200, body: { ...ack.body, ...outcome } };
    } catch (error) {
      logger.error("shopify.webhook.privacy_failed", {
        topic,
        shop,
        error: error instanceof Error ? error.message.slice(0, 300) : String(error),
      });
      return { status: 500, body: { error: "No se pudo procesar la solicitud de privacidad." } };
    }
  }

  let shop: string;
  try {
    shop = assertShopifyShopDomain(input.shopHeader ?? "");
  } catch {
    return { status: 400, body: { error: "Shop inválido" } };
  }

  // App Pricing: approve / change / cancel. Re-read the plan with the shop token so the
  // console unlocks or locks right away; the cron sweep covers a missed delivery.
  if (topic === SHOPIFY_APP_SUBSCRIPTIONS_UPDATE_TOPIC) {
    const outcome = await syncShopifyAppPricingForShop({ shopDomain: shop });
    logger.info("shopify.webhook.app_subscription", { shop, outcome: outcome.kind });
    return { status: 200, body: { ok: true, billing: outcome.kind } };
  }

  // Uninstall: tokens are dead from now on; a reinstall exchanges a new one in the embed.
  if (topic === SHOPIFY_APP_UNINSTALLED_TOPIC) {
    const outcome = await markShopifyAppUninstalled({ shopDomain: shop });
    logger.info("shopify.webhook.app_uninstalled", { shop, ...outcome });
    return { status: 200, body: { ok: true, skipped: true, reason: "app_uninstalled" } };
  }

  const orderJobType = shopifyOrderWebhookJobType(topic);
  if (!orderJobType) {
    return { status: 200, body: { ok: true, skipped: true, reason: "topic_ignored" } };
  }

  let order: ShopifyRestOrder;
  try {
    order = JSON.parse(input.rawBody) as ShopifyRestOrder;
  } catch {
    return { status: 400, body: { error: "JSON inválido" } };
  }

  const admin = createAdminClient();
  const storeLookup = await admin
    .from("stores")
    .select("id, agency_id, shopify_shop_domain")
    .eq("shopify_shop_domain", shop)
    .limit(1)
    .maybeSingle();

  if (storeLookup.error || !storeLookup.data) {
    return { status: 404, body: { error: "Tienda no vinculada en CODTracked" } };
  }

  const store = storeLookup.data;
  const integrationLookup = await admin
    .from("integrations")
    .select("id, agency_id, store_id, secret_reference, status, settings, metadata")
    .eq("agency_id", store.agency_id)
    .eq("store_id", store.id)
    .eq("provider", "shopify")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (
    integrationLookup.error ||
    !integrationLookup.data ||
    integrationLookup.data.status === "disconnected" ||
    integrationLookup.data.status === "revoked"
  ) {
    return { status: 404, body: { error: "Integración Shopify no conectada" } };
  }

  if (!isEncryptedSecretRef(integrationLookup.data.secret_reference)) {
    return { status: 409, body: { error: "Falta credencial live cifrada" } };
  }

  const integration = integrationLookup.data;

  const isCreate = orderJobType === "shopify.order.created";
  let payload = isCreate ? mapRestOrderToCreatedPayload(order) : mapRestOrderToUpdatedPayload(order);
  if (!payload.external_order_id) {
    return { status: 400, body: { error: "Pedido sin id" } };
  }

  let attributionEnriched = false;
  let journeyReady: boolean | null = null;
  // Near-realtime: if REST webhook lacks UTMs, pull GraphQL journey/attrs before enqueue.
  if (!payload.attribution?.has_attribution) {
    try {
      // Short wait only: the webhook must ACK quickly; the job worker retries enrichment.
      const accessToken = await ensureShopifyAccessToken(admin, integration, shop, {
        maxWaitMs: 1500,
      });
      const enrich = await enrichShopifyOrderAttribution({
        shop,
        accessToken,
        externalOrderId: payload.external_order_id,
        current: payload.attribution,
        // Keep webhook under Shopify's ACK window; short single retry only.
        retryDelayMs: isCreate ? 1200 : 0,
      });
      attributionEnriched = enrich.enriched;
      journeyReady = enrich.journeyReady;
      if (enrich.enriched || enrich.attribution.landing_site || enrich.attribution.referring_site) {
        payload = { ...payload, attribution: enrich.attribution };
      }
    } catch (err) {
      logger.warn("shopify.webhook.attribution_enrich_failed", {
        shop,
        topic,
        external_order_id: payload.external_order_id,
        error: err instanceof Error ? err.message.slice(0, 300) : "enrich_failed",
      });
    }
  }

  const attributionDebug = {
    external_order_id: payload.external_order_id,
    raw_landing_site: order.landing_site ?? null,
    raw_referring_site: order.referring_site ?? null,
    raw_note_present: Boolean(order.note?.trim()),
    mapped_has_attribution: Boolean(payload.attribution?.has_attribution),
    mapped_landing_site: payload.attribution?.landing_site ?? null,
    mapped_utm_source: payload.attribution?.utm_source ?? null,
    mapped_fbclid: payload.attribution?.fbclid ?? null,
    attribution_enriched: attributionEnriched,
    journey_ready: journeyReady,
  };
  logger.debug("shopify.webhook.attribution_debug", {
    shop,
    topic,
    ...attributionDebug,
  });

  const jobType = orderJobType;
  const webhookId = input.webhookIdHeader?.trim() || "";
  const idempotencyKey = shopifyOrderWebhookIdempotencyKey({
    shop,
    topic,
    webhookId: input.webhookIdHeader,
    externalOrderId: payload.external_order_id,
    occurredAt: order.updated_at ?? order.created_at ?? null,
  });

  const enqueued = await enqueueRawEventAndJob(admin, {
    agencyId: store.agency_id,
    storeId: store.id,
    provider: "shopify",
    integrationId: integration.id,
    eventType: jobType,
    jobType,
    idempotencyKey,
    externalEventId: webhookId || `${topic}:${payload.external_order_id}`,
    payload: payload as unknown as Json,
  });

  return {
    status: 200,
    body: {
      ok: true,
      created: enqueued.created,
      jobId: enqueued.jobId,
      rawEventId: enqueued.rawEventId,
      attribution_debug: attributionDebug,
    },
  };
}
