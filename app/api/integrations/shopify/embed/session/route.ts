import { parseEmbedRange } from "@/lib/integrations/shopify/embed-metrics";
import {
  SHOPIFY_EMBED_VIEWS,
  type ShopifyEmbedViewName,
} from "@/lib/integrations/shopify/embed-types";
import { handleEmbeddedShopifyRequest } from "@/services/shopify-embed-install.service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type EmbedRequestBody = {
  view?: unknown;
  page?: unknown;
  range?: unknown;
  planHandle?: unknown;
};

function parseView(raw: unknown): ShopifyEmbedViewName {
  return SHOPIFY_EMBED_VIEWS.includes(raw as ShopifyEmbedViewName) ? (raw as ShopifyEmbedViewName) : "home";
}

/**
 * Embedded app data, authenticated with the App Bridge session token.
 * Body: { view?: home|orders|cod|attribution|plan, page?, range?: 30d|90d|all, planHandle? }
 */
export async function POST(request: Request) {
  const header = request.headers.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
  if (!token) {
    return Response.json({ error: "Falta el token de sesión." }, { status: 401 });
  }

  const body = ((await request.json().catch(() => null)) ?? {}) as EmbedRequestBody;
  const page = typeof body.page === "number" ? body.page : Number(body.page ?? 1);
  const planHandle =
    typeof body.planHandle === "string" && body.planHandle.trim()
      ? body.planHandle.trim().slice(0, 100)
      : null;

  try {
    const response = await handleEmbeddedShopifyRequest(token, {
      view: parseView(body.view),
      page: Number.isFinite(page) ? page : 1,
      range: parseEmbedRange(body.range),
      planHandle,
    });
    return Response.json(response);
  } catch (error) {
    const message = error instanceof Error ? error.message : "No se pudo abrir la app.";
    const status = /token de sesión|firma|audiencia|expirada|aún no válida|sin tienda|sin usuario|session token exchange/i.test(
      message,
    )
      ? 401
      : 500;
    return Response.json({ error: message }, { status });
  }
}
