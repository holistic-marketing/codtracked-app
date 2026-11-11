import "server-only";

import { mergeSubscriptionBillingMetadata } from "@/lib/billing/subscription-metadata";
import { createAdminClient } from "@/lib/supabase/admin";
import type { DatabaseClient } from "@/services/_shared";
import type { Json } from "@/types/database.generated";

/** Shopify sends this topic when the merchant uninstalls the app. */
export const SHOPIFY_APP_UNINSTALLED_TOPIC = "app/uninstalled";

export const SHOPIFY_UNINSTALLED_MESSAGE = "La app se desinstaló en Shopify.";

function asRecord(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
}

/**
 * Uninstall revokes the shop's tokens and ends its App Pricing plan.
 * Mark the connection revoked (cron and billing sweeps skip it) and the plan
 * cancelled, so a reinstall from the Admin starts with a fresh token exchange
 * instead of reusing dead credentials. Orders and history are kept.
 */
export async function markShopifyAppUninstalled(input: {
  shopDomain: string;
  admin?: DatabaseClient;
}): Promise<{ kind: "skipped" | "revoked"; integrations: number }> {
  const admin = input.admin ?? createAdminClient();
  const now = new Date().toISOString();

  const { data: stores, error } = await admin
    .from("stores")
    .select("id, agency_id")
    .eq("shopify_shop_domain", input.shopDomain);
  if (error) throw error;
  if (!stores?.length) return { kind: "skipped", integrations: 0 };

  let revoked = 0;
  for (const store of stores) {
    const { data: integrations, error: integrationsError } = await admin
      .from("integrations")
      .select("id, metadata")
      .eq("store_id", store.id)
      .eq("provider", "shopify");
    if (integrationsError) throw integrationsError;

    for (const integration of integrations ?? []) {
      const { error: updateError } = await admin
        .from("integrations")
        .update({
          status: "revoked",
          last_error_at: now,
          last_error_message: SHOPIFY_UNINSTALLED_MESSAGE,
          metadata: {
            ...asRecord(integration.metadata),
            uninstalled_at: now,
            shopify_initial_backfill_pending: false,
          } as Json,
          updated_at: now,
        })
        .eq("id", integration.id);
      if (updateError) throw updateError;
      revoked += 1;
    }

    const { data: sub } = await admin
      .from("subscriptions")
      .select("id, status, billing_provider, metadata")
      .eq("agency_id", store.agency_id)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (
      sub &&
      sub.billing_provider === "shopify" &&
      (sub.status === "active" || sub.status === "trialing" || sub.status === "past_due")
    ) {
      const metadata = mergeSubscriptionBillingMetadata({
        previous: asRecord(sub.metadata),
        status: "cancelled",
        sourceEvent: "shopify.app_uninstalled",
        currentPeriodEnd: null,
      });
      await admin
        .from("subscriptions")
        .update({ status: "cancelled", metadata: metadata as Json, updated_at: now })
        .eq("id", sub.id);
    }
  }

  return { kind: "revoked", integrations: revoked };
}
