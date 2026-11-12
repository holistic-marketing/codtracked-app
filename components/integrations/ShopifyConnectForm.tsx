"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { ShopifyAttributionOnboarding } from "@/components/integrations/ShopifyAttributionOnboarding";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";

/**
 * Shopify connector panel in the web console.
 *
 * Shopify App Store rules: installation starts on a Shopify surface (App Store or
 * Admin) and the merchant never types a myshopify.com domain. So this panel only
 * re-authorizes a shop that is already linked (the server reads the domain from
 * the store); an unlinked store is told to install from Shopify.
 */
export function ShopifyConnectForm({
  agencySlug,
  storeSlug,
  disabled = false,
  defaultShop = "",
  connected = false,
}: {
  agencySlug: string;
  storeSlug: string;
  disabled?: boolean;
  /** Shop domain already linked to this store (from the integration row). */
  defaultShop?: string;
  connected?: boolean;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const linkedShop = defaultShop.trim();

  function reauthorize() {
    setError(null);
    setSuccess(null);
    const url = new URL("/api/integrations/shopify/connect", window.location.origin);
    url.searchParams.set("agencySlug", agencySlug);
    url.searchParams.set("storeSlug", storeSlug);
    start(() => {
      window.location.href = url.toString();
    });
  }

  function testLive() {
    setError(null);
    setSuccess(null);
    start(async () => {
      const res = await fetch("/api/integrations/shopify/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agencySlug, storeSlug }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        detail?: string;
        error?: string;
        shopName?: string;
      };
      if (!res.ok || !data.ok) {
        setError(data.detail || data.error || "La prueba GraphQL falló.");
        return;
      }
      setSuccess(data.detail || `Conectado a ${data.shopName ?? "Shopify"}.`);
      router.refresh();
    });
  }

  if (!linkedShop) {
    return (
      <div className="space-y-3 rounded-lg border border-border bg-surface-elevated p-4">
        <h2 className="text-sm font-semibold">Conectar tienda Shopify</h2>
        <p className="text-[12.5px] leading-relaxed text-text-secondary">
          La conexión con Shopify se hace desde Shopify: instala{" "}
          <span className="font-medium text-text-primary">CODTracked</span> desde la Shopify App
          Store y ábrela desde el Admin de tu tienda (Apps → CODTracked). La tienda queda vinculada
          al abrir la app, sin escribir ningún dominio.
        </p>
        <ShopifyAttributionOnboarding />
      </div>
    );
  }

  return (
    <div className="space-y-3 rounded-lg border border-border bg-surface-elevated p-4">
      <h2 className="text-sm font-semibold">
        {connected ? "Conector Shopify" : "Reautorizar conector Shopify"}
      </h2>
      <p className="text-[12.5px] text-text-secondary">
        Tienda vinculada:{" "}
        <span className="font-medium text-text-primary">{linkedShop}</span>. Reautoriza si la
        conexión dejó de responder; renueva el token y los webhooks. No se cobra un plan de Shopify
        aquí.
      </p>
      {error ? (
        <Alert variant="danger" title="Shopify">
          {error}
        </Alert>
      ) : null}
      {success ? (
        <Alert variant="success" title="GraphQL OK">
          {success}
        </Alert>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={disabled || pending} onClick={reauthorize}>
          {pending ? "Redirigiendo…" : "Reautorizar Shopify"}
        </Button>
        <Button size="sm" variant="outline" disabled={disabled || pending} onClick={testLive}>
          {pending ? "Probando…" : "Probar GraphQL"}
        </Button>
      </div>

      <ShopifyAttributionOnboarding connected={connected} />
    </div>
  );
}
