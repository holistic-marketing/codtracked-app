import "server-only";

import { authPaths } from "@/config/auth";
import { routes } from "@/config/routes";
import { can } from "@/lib/permissions/can";
import { getUser } from "@/lib/auth/get-session";
import { assertShopifyShopDomain } from "@/lib/integrations/shopify/domain";
import { getShopifyEnv } from "@/lib/integrations/shopify/env";
import { buildShopifyAuthorizeUrl } from "@/lib/integrations/shopify/oauth";
import { extractRequestOrigin } from "@/lib/integrations/shopify/oauth-return-origin";
import { createShopifyOAuthState } from "@/lib/integrations/shopify/oauth-state";
import { createClient } from "@/lib/supabase/server";
import { getAccessibleStores } from "@/lib/tenant/get-accessible-stores";

/**
 * Shop domain already linked to a store: integration settings, then metadata
 * (kept after a disconnect), then the store row. Never typed by the merchant.
 */
async function linkedShopDomainForStore(storeId: string): Promise<string | null> {
  const client = await createClient();
  const integration = await client
    .from("integrations")
    .select("settings, metadata")
    .eq("store_id", storeId)
    .eq("provider", "shopify")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  const settings = integration.data?.settings as { shop_domain?: string } | null | undefined;
  const metadata = integration.data?.metadata as { shop_domain?: string } | null | undefined;
  if (settings?.shop_domain) return settings.shop_domain;
  if (metadata?.shop_domain) return metadata.shop_domain;

  const store = await client
    .from("stores")
    .select("shopify_shop_domain")
    .eq("id", storeId)
    .maybeSingle();
  return store.data?.shopify_shop_domain ?? null;
}

/**
 * Starts Shopify OAuth for a store. Auth + integrations.manage only — no billing gates.
 * On success redirects to Shopify authorize URL; errors return to integrations/shopify
 * (never /billing or Stripe). See docs/SHOPIFY_APP_PRICING.md.
 *
 * `shopRaw` only comes from a Shopify redirect (legacy install URL). The console
 * omits it and re-authorizes the shop already linked to the store: Shopify does
 * not allow asking the merchant to type a myshopify.com domain.
 */
export async function startShopifyOAuth(input: {
  agencySlug: string;
  storeSlug: string;
  shopRaw?: string;
  requestUrl: string;
}): Promise<Response> {
  getShopifyEnv(); // validate config early

  const user = await getUser();
  if (!user) {
    const login = new URL(authPaths.login, input.requestUrl);
    login.searchParams.set("next", input.requestUrl);
    return Response.redirect(login, 302);
  }

  const stores = await getAccessibleStores();
  const match = stores.find(
    (s) => s.agencySlug === input.agencySlug && s.storeSlug === input.storeSlug,
  );
  if (!match?.storeId) {
    return Response.json({ error: "Tienda no encontrada o sin acceso." }, { status: 403 });
  }

  const membershipRoles = [match.effectiveRole];
  if (!can(membershipRoles, "integrations.manage")) {
    return Response.json({ error: "No tienes permiso para conectar integraciones." }, { status: 403 });
  }

  let shop: string;
  try {
    const raw = input.shopRaw?.trim() || (await linkedShopDomainForStore(match.storeId));
    if (!raw) {
      return Response.redirect(
        new URL(
          shopifyIntegrationsReturnUrl(input.agencySlug, input.storeSlug, {
            shopify_error:
              "Esta tienda no tiene una tienda Shopify vinculada. Instala CODTracked desde la Shopify App Store y ábrela desde el Admin de Shopify.",
          }),
          input.requestUrl,
        ),
        302,
      );
    }
    shop = assertShopifyShopDomain(raw);
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : "Dominio Shopify inválido." },
      { status: 400 },
    );
  }

  try {
    const state = createShopifyOAuthState({
      agencyId: match.agencyId,
      storeId: match.storeId,
      userId: user.id,
      shop,
      agencySlug: input.agencySlug,
      storeSlug: input.storeSlug,
      returnOrigin: extractRequestOrigin(input.requestUrl),
    });
    const authorizeUrl = buildShopifyAuthorizeUrl(shop, state);
    return Response.redirect(authorizeUrl, 302);
  } catch (err) {
    const message =
      err instanceof Error && /ENCRYPTION_KEY/i.test(err.message)
        ? "Falta ENCRYPTION_KEY en el entorno del servidor. Agrégala en Vercel y redeploy."
        : err instanceof Error
          ? err.message
          : "No se pudo iniciar OAuth de Shopify.";
    return Response.redirect(
      new URL(
        shopifyIntegrationsReturnUrl(input.agencySlug, input.storeSlug, {
          shopify_error: message,
        }),
        input.requestUrl,
      ),
      302,
    );
  }
}

export function shopifyIntegrationsReturnUrl(
  agencySlug: string,
  storeSlug: string,
  query?: Record<string, string>,
): string {
  const path = routes.store.integrationDetail(agencySlug, storeSlug, "shopify");
  if (!query || !Object.keys(query).length) return path;
  const params = new URLSearchParams(query);
  return `${path}?${params.toString()}`;
}

/** Guard for tests / callers: OAuth bounce paths must stay off Facturación. */
export function assertShopifyOAuthReturnAvoidsBilling(path: string): void {
  if (/\/billing(\/|$|\?)/i.test(path)) {
    throw new Error("OAuth Shopify no puede redirigir a Facturación.");
  }
}
