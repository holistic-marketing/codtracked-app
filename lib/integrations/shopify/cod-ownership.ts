import "server-only";

import type { DatabaseClient } from "@/services/_shared";
import type { Enums } from "@/types/database.generated";

/**
 * Integrations that own the COD lifecycle of a store when connected: couriers
 * report delivered/returned, and couriers or payment processors (eCart Pay)
 * report the cash. Shopify-derived statuses must not get ahead of them.
 */
export const COD_LIFECYCLE_PROVIDERS: readonly Enums<"integration_provider">[] = [
  "flipy",
  "enviame",
  "envia_com",
  "custom_carrier",
  "custom_payment",
];

/**
 * True when Shopify alone tells the store's COD story, which is the case for a
 * store installed from the Shopify App Store and used only inside the Admin:
 * - its agency has no console members (console agencies record deliveries and
 *   cash themselves: couriers, "Cobrado", reconciliation, conversions);
 * - no courier or payment integration, no carrier shipment, no settlement batch.
 * When unsure (a lookup fails), the store keeps its previous behaviour.
 */
export async function shopifyOwnsCodLifecycle(
  admin: DatabaseClient,
  scope: { storeId: string; agencyId: string },
): Promise<boolean> {
  const [members, integrations, shipments, batches] = await Promise.all([
    admin
      .from("agency_members")
      .select("user_id", { count: "exact", head: true })
      .eq("agency_id", scope.agencyId)
      .eq("status", "active"),
    admin
      .from("integrations")
      .select("id", { count: "exact", head: true })
      .eq("store_id", scope.storeId)
      .in("provider", [...COD_LIFECYCLE_PROVIDERS])
      .not("status", "in", "(disconnected,revoked)"),
    admin.from("shipments").select("id", { count: "exact", head: true }).eq("store_id", scope.storeId),
    admin.from("settlement_batches").select("id", { count: "exact", head: true }).eq("store_id", scope.storeId),
  ]);
  if (members.error || integrations.error || shipments.error || batches.error) return false;
  return (
    (members.count ?? 0) === 0 &&
    (integrations.count ?? 0) === 0 &&
    (shipments.count ?? 0) === 0 &&
    (batches.count ?? 0) === 0
  );
}
