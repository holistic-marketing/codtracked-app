import { startShopifyOAuth } from "@/lib/integrations/shopify/start-oauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Re-authorize the Shopify shop already linked to a store, from the CODTracked UI.
 * GET ?agencySlug=&storeSlug=
 *
 * Takes no `shop` parameter: the domain comes from the store's integration, never
 * from merchant input (Shopify App Store requirement). New shops install from Shopify.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const agencySlug = url.searchParams.get("agencySlug")?.trim() ?? "";
  const storeSlug = url.searchParams.get("storeSlug")?.trim() ?? "";

  if (!agencySlug || !storeSlug) {
    return Response.json({ error: "Faltan agencySlug o storeSlug." }, { status: 400 });
  }

  return startShopifyOAuth({
    agencySlug,
    storeSlug,
    requestUrl: request.url,
  });
}
