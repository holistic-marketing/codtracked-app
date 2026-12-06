"use client";

import { useEffect, useMemo, useState } from "react";
import {
  AttributionView,
  Card,
  CodView,
  HomeView,
  Notice,
  OrdersView,
  PlanUsageLine,
  PlanUsageNotice,
  PlanView,
} from "@/components/shopify/embed/EmbedViews";
import { formatWhen } from "@/components/shopify/embed/format";
import { embedWelcomePlanHandle } from "@/lib/billing/embed-plan-state";
import { embedHasLargerPlan, type EmbedRange } from "@/lib/integrations/shopify/embed-metrics";
import type {
  ShopifyEmbedResponse,
  ShopifyEmbedViewName,
} from "@/lib/integrations/shopify/embed-types";

type Phase =
  | { kind: "loading" }
  | { kind: "outside" }
  | { kind: "error"; message: string }
  | { kind: "ready"; data: ShopifyEmbedResponse };

declare global {
  interface Window {
    shopify?: {
      idToken: () => Promise<string>;
    };
  }
}

const APP_BRIDGE_SRC = "https://cdn.shopify.com/shopifycloud/app-bridge.js";

/** Pages of the embedded app; App Bridge shows them as the app's nav in the Admin sidebar. */
const NAV: Array<{ view: ShopifyEmbedViewName; path: string; label: string }> = [
  { view: "home", path: "/embed", label: "Inicio" },
  { view: "orders", path: "/embed/orders", label: "Pedidos" },
  { view: "cod", path: "/embed/cod", label: "Contra entrega" },
  { view: "attribution", path: "/embed/attribution", label: "Atribución" },
  { view: "plan", path: "/embed/plan", label: "Plan" },
];

/** Query params Shopify passes to the embed that in-app links keep. */
const KEPT_PARAMS = ["host", "shop", "embedded", "locale"];

/** After the App Pricing welcome link: re-read the plan a few times until Shopify reports it. */
const PLAN_POLL_ATTEMPTS = 6;
const PLAN_POLL_MS = 2500;

function waitForAppBridge(timeoutMs = 8000): Promise<Window["shopify"] | null> {
  return new Promise((resolve) => {
    const started = Date.now();
    const tick = () => {
      if (window.shopify?.idToken) {
        resolve(window.shopify);
        return;
      }
      if (Date.now() - started > timeoutMs) {
        resolve(null);
        return;
      }
      window.setTimeout(tick, 50);
    };
    tick();
  });
}

function ensureAppBridge(apiKey: string) {
  if (!document.querySelector('meta[name="shopify-api-key"]')) {
    const meta = document.createElement("meta");
    meta.name = "shopify-api-key";
    meta.content = apiKey;
    document.head.prepend(meta);
  }
  if (!document.querySelector(`script[src="${APP_BRIDGE_SRC}"]`)) {
    const script = document.createElement("script");
    script.src = APP_BRIDGE_SRC;
    document.head.appendChild(script);
  }
}

/**
 * Leave the embed iframe for Shopify Admin (App Pricing page).
 * Must run after App Bridge is ready and preferably from a user gesture.
 */
async function openShopifyAdminUrl(url: string): Promise<boolean> {
  await waitForAppBridge(4000);
  try {
    window.open(url, "_top");
    return true;
  } catch {
    try {
      if (window.top) {
        window.top.location.href = url;
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }
}

export function ShopifyEmbeddedApp({
  apiKey,
  view = "home",
  initialSearch = "",
}: {
  apiKey: string;
  view?: ShopifyEmbedViewName;
  /** Server-passed query string (Shopify params and the welcome `plan_handle`). */
  initialSearch?: string;
}) {
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [refreshing, setRefreshing] = useState(false);
  const [page, setPage] = useState(1);
  const [range, setRange] = useState<EmbedRange>("all");
  const [attempt, setAttempt] = useState(0);
  const [planPolls, setPlanPolls] = useState(0);
  const [redirectError, setRedirectError] = useState<string | null>(null);

  const welcomeHandle = useMemo(() => embedWelcomePlanHandle(initialSearch), [initialSearch]);

  const linkSearch = useMemo(() => {
    const source = new URLSearchParams(initialSearch);
    const kept = new URLSearchParams();
    for (const key of KEPT_PARAMS) {
      const value = source.get(key);
      if (value) kept.set(key, value);
    }
    const text = kept.toString();
    return text ? `?${text}` : "";
  }, [initialSearch]);
  const hrefFor = (path: string) => `${path}${linkSearch}`;

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      ensureAppBridge(apiKey);
      const bridge = await waitForAppBridge();
      if (cancelled) return;
      if (!bridge?.idToken) {
        // Inside the Admin iframe App Bridge should always load; say so instead of "open from Apps".
        setPhase(
          window.top !== window.self
            ? { kind: "error", message: "No se pudo conectar con Shopify. Recarga la app desde el Admin." }
            : { kind: "outside" },
        );
        setRefreshing(false);
        return;
      }
      try {
        const token = await bridge.idToken();
        const res = await fetch("/api/integrations/shopify/embed/session", {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify({ view, page, range, planHandle: welcomeHandle }),
        });
        const body = (await res.json()) as ShopifyEmbedResponse | { error?: string };
        if (cancelled) return;
        if (!res.ok || !("ok" in body)) {
          setPhase({
            kind: "error",
            message: "error" in body && body.error ? body.error : "No se pudo abrir la app.",
          });
        } else {
          setPhase({ kind: "ready", data: body });
        }
      } catch {
        if (!cancelled) setPhase({ kind: "error", message: "No se pudo abrir la app." });
      } finally {
        if (!cancelled) setRefreshing(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [apiKey, view, page, range, attempt, welcomeHandle]);

  const ready = phase.kind === "ready" ? phase.data : null;
  const planChange = ready?.planChange ?? null;

  // Shopify can take a few seconds to activate the plan after the merchant approves it.
  useEffect(() => {
    if (!planChange || planChange.applied || planPolls >= PLAN_POLL_ATTEMPTS) return;
    const id = window.setTimeout(() => {
      setPlanPolls((n) => n + 1);
      setAttempt((n) => n + 1);
    }, PLAN_POLL_MS);
    return () => window.clearTimeout(id);
  }, [planChange, planPolls]);

  function refresh() {
    setRefreshing(true);
    setPlanPolls(0);
    setAttempt((n) => n + 1);
  }

  function changePage(next: number) {
    setRefreshing(true);
    setPage(next);
  }

  function changeRange(next: EmbedRange) {
    setRefreshing(true);
    setRange(next);
  }

  const home = ready?.home ?? null;
  const billing = home?.billing ?? null;

  async function goToShopifyPlans() {
    const url = billing?.pricingPlansUrl;
    if (!url) return;
    setRedirectError(null);
    const ok = await openShopifyAdminUrl(url);
    if (!ok) {
      setRedirectError(
        "No se pudo abrir la página de planes. Usa el enlace directo o recarga la app desde el Admin.",
      );
    }
  }

  const planNotice = (() => {
    if (!ready) return null;
    if (planChange?.applied && planChange.deferred) {
      return (
        <Notice>
          Listo: Shopify confirmó el cambio a {billing?.pendingPlanName ?? planChange.handle}. Empieza al final de
          tu ciclo de facturación; hasta entonces sigues con {billing?.planName ?? "tu plan actual"}.
        </Notice>
      );
    }
    if (planChange?.applied) {
      return <Notice>Listo: tu plan ahora es {billing?.planName ?? planChange.handle}. El cargo aparece en tu factura de Shopify.</Notice>;
    }
    if (planChange && planPolls < PLAN_POLL_ATTEMPTS) {
      return <Notice>Confirmando con Shopify el plan «{planChange.handle}»…</Notice>;
    }
    if (planChange) {
      return (
        <Notice tone="warning">
          Shopify todavía no confirma el cambio al plan «{planChange.handle}». Pulsa «Actualizar» en unos
          segundos.
        </Notice>
      );
    }
    if (ready.billingSync && !ready.billingSync.ok) {
      return (
        <Notice tone="warning">
          No pudimos leer tu plan en Shopify en este momento, así que puede estar desactualizado. Pulsa
          «Actualizar» para reintentar.
        </Notice>
      );
    }
    return null;
  })();

  const planCard =
    home && home.linked && billing ? (
      <Card title="Plan">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm font-medium text-text-primary">{billing.statusLabel}</p>
            {billing.changeNote ? (
              <p className="mt-1 text-[12px] font-medium leading-relaxed text-text-primary">{billing.changeNote}</p>
            ) : null}
            <PlanUsageLine usage={home.usage} />
            <p className="mt-1 text-[12px] leading-relaxed text-text-secondary">{billing.billingNote}</p>
          </div>
          <div className="flex shrink-0 flex-col items-stretch gap-2">
            {billing.showPlanCta ? (
              <button
                type="button"
                className="rounded-md bg-brand-primary px-3 py-2 text-[12px] font-semibold text-white hover:opacity-90"
                onClick={() => void goToShopifyPlans()}
              >
                {billing.planCtaLabel}
              </button>
            ) : null}
            {billing.showManagePlan ? (
              <button
                type="button"
                className="rounded-md border border-border bg-surface px-3 py-1.5 text-[12px] font-medium text-text-primary hover:bg-muted"
                onClick={() => void goToShopifyPlans()}
              >
                Cambiar o cancelar plan
              </button>
            ) : null}
          </div>
        </div>
        {planNotice ? <div className="mt-3">{planNotice}</div> : null}
        {home.usage?.overLimit ? (
          <div className="mt-3">
            <PlanUsageNotice usage={home.usage} canUpgrade={embedHasLargerPlan(home.usage, home.plans)} />
          </div>
        ) : null}
        {billing.pricingPlansUrl && (billing.showPlanCta || billing.showManagePlan) ? (
          <p className="mt-3 text-[11px] text-text-secondary">
            Se abre en el Admin de Shopify (fuera de este panel).{" "}
            <a
              href={billing.pricingPlansUrl}
              target="_top"
              rel="noreferrer"
              className="font-medium text-brand-primary underline-offset-2 hover:underline"
            >
              Abrir página de planes
            </a>
          </p>
        ) : null}
        {redirectError ? <p className="mt-2 text-[12px] text-danger">{redirectError}</p> : null}
      </Card>
    ) : null;

  const current = NAV.find((item) => item.view === view) ?? NAV[0]!;

  let body: React.ReactNode = null;
  if (ready && home && home.linked) {
    if (view === "home") {
      body = <HomeView home={home} hrefFor={hrefFor} planCard={planCard} />;
    } else if (view === "plan") {
      body = <PlanView home={home} planCard={planCard} />;
    } else if (home.planRequired) {
      body = (
        <div className="space-y-4">
          {planCard}
          <Card>
            <p className="text-sm text-text-secondary">
              Elige un plan para ver esta sección. Tus pedidos ya se están sincronizando y aparecerán aquí en
              cuanto el plan esté activo.
            </p>
          </Card>
        </div>
      );
    } else if (ready.view?.kind === "orders") {
      body = <OrdersView view={ready.view} home={home} onPage={changePage} />;
    } else if (ready.view?.kind === "cod") {
      body = <CodView view={ready.view} onRange={changeRange} />;
    } else if (ready.view?.kind === "attribution") {
      body = <AttributionView view={ready.view} home={home} onRange={changeRange} />;
    }
  }

  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-6">
      <ui-nav-menu>
        <a href="/embed" rel="home">
          Inicio
        </a>
        {NAV.slice(1).map((item) => (
          <a key={item.view} href={item.path}>
            {item.label}
          </a>
        ))}
      </ui-nav-menu>

      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-brand-primary">CODTracked</p>
          <h1 className="mt-1 text-lg font-semibold text-text-primary">{current.label}</h1>
          {home?.linked ? (
            <p className="mt-1 text-[12px] text-text-secondary">
              {home.storeName} · Última sincronización: {formatWhen(home.lastSyncedAt)}
            </p>
          ) : null}
        </div>
        {ready ? (
          <button
            type="button"
            className="shrink-0 rounded-md border border-border bg-surface px-3 py-1.5 text-[12px] font-medium text-text-primary hover:bg-muted disabled:opacity-50"
            onClick={refresh}
            disabled={refreshing}
          >
            {refreshing ? "Actualizando…" : "Actualizar"}
          </button>
        ) : null}
      </div>

      <nav aria-label="Secciones" className="mt-4 flex flex-wrap gap-1 border-b border-border pb-2">
        {NAV.map((item) => (
          <a
            key={item.view}
            href={hrefFor(item.path)}
            aria-current={item.view === view ? "page" : undefined}
            className={
              item.view === view
                ? "rounded-md bg-brand-softer px-2.5 py-1 text-[12px] font-semibold text-brand-primary"
                : "rounded-md px-2.5 py-1 text-[12px] text-text-secondary hover:bg-muted hover:text-text-primary"
            }
          >
            {item.label}
          </a>
        ))}
      </nav>

      <div className="mt-4 space-y-4">
        {home?.syncProblem ? <Notice tone="warning">{home.syncProblem}</Notice> : null}

        {phase.kind === "loading" ? <p className="text-sm text-text-secondary">Abriendo la tienda…</p> : null}

        {phase.kind === "outside" ? (
          <p className="text-sm text-text-secondary">
            Abre CODTracked desde Apps en el Admin de Shopify. Esta pantalla funciona dentro de la tienda.
          </p>
        ) : null}

        {phase.kind === "error" ? (
          <div className="space-y-3">
            <p className="text-sm text-danger">{phase.message}</p>
            <button
              type="button"
              className="rounded-md border border-border bg-surface px-3 py-1.5 text-[12px] font-medium text-text-primary hover:bg-muted"
              onClick={refresh}
            >
              Reintentar
            </button>
          </div>
        ) : null}

        {ready && home && !home.linked ? (
          <Card>
            <p className="font-medium text-text-primary">{ready.shop}</p>
            <p className="mt-2 text-sm text-text-secondary">
              Shopify todavía no entregó el acceso. Cierra la app y ábrela otra vez desde el Admin.
            </p>
          </Card>
        ) : null}

        {body}
      </div>
    </main>
  );
}
