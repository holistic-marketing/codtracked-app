"use client";

import type { ReactNode } from "react";
import {
  formatCount,
  formatDate,
  formatMoney,
  formatPercent,
  formatRoas,
  formatWhen,
} from "@/components/shopify/embed/format";
import {
  EMBED_RANGES,
  EMBED_RANGE_LABELS,
  type EmbedPlanUsage,
  type EmbedRange,
} from "@/lib/integrations/shopify/embed-metrics";
import type {
  ShopifyEmbedAttributionView,
  ShopifyEmbedCodView,
  ShopifyEmbedHome,
  ShopifyEmbedOrder,
  ShopifyEmbedOrdersView,
} from "@/lib/integrations/shopify/embed-types";

export function Card({
  title,
  action,
  children,
}: {
  title?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="rounded-lg border border-border bg-surface-elevated p-4">
      {title || action ? (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          {title ? <h2 className="text-sm font-semibold text-text-primary">{title}</h2> : <span />}
          {action}
        </div>
      ) : null}
      {children}
    </section>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-md border border-border bg-surface px-3 py-2.5">
      <p className="text-[11px] font-medium uppercase tracking-[0.05em] text-text-secondary">{label}</p>
      <p className="mt-1 text-base font-semibold text-text-primary">{value}</p>
      {hint ? <p className="mt-0.5 text-[11px] text-text-secondary">{hint}</p> : null}
    </div>
  );
}

function StatGrid({ children }: { children: ReactNode }) {
  return <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">{children}</div>;
}

export function Notice({ tone = "info", children }: { tone?: "info" | "warning"; children: ReactNode }) {
  return (
    <p
      role="status"
      className={
        tone === "warning"
          ? "rounded-md border border-danger/40 bg-danger-soft px-3 py-2 text-[13px] text-text-primary"
          : "rounded-md border border-border bg-brand-softer/40 px-3 py-2 text-[13px] text-text-primary"
      }
    >
      {children}
    </p>
  );
}

function RangePicker({ range, onChange }: { range: EmbedRange; onChange: (range: EmbedRange) => void }) {
  return (
    <div className="flex flex-wrap gap-1" role="group" aria-label="Periodo">
      {EMBED_RANGES.map((value) => (
        <button
          key={value}
          type="button"
          aria-pressed={value === range}
          className={
            value === range
              ? "rounded-md bg-brand-primary px-2.5 py-1 text-[12px] font-medium text-white"
              : "rounded-md border border-border bg-surface px-2.5 py-1 text-[12px] text-text-primary hover:bg-muted"
          }
          onClick={() => onChange(value)}
        >
          {EMBED_RANGE_LABELS[value]}
        </button>
      ))}
    </div>
  );
}

function OrderRow({ order }: { order: ShopifyEmbedOrder }) {
  return (
    <li className="flex items-start justify-between gap-3 border-b border-border py-3 last:border-b-0">
      <div className="min-w-0">
        <p className="truncate text-sm font-medium text-text-primary">{order.orderNumber}</p>
        <p className="text-[12px] text-text-secondary">
          {formatDate(order.createdAt)} · {order.statusLabel} · {order.paymentLabel}
        </p>
        <p className="text-[12px] text-text-secondary">
          {order.channelLabel}
          {order.city ? ` · ${order.city}` : ""}
        </p>
      </div>
      <p className="shrink-0 text-sm text-text-primary">{formatMoney(order.totalAmount, order.currencyCode)}</p>
    </li>
  );
}

export function OrderList({ orders }: { orders: ShopifyEmbedOrder[] }) {
  return (
    <ul>
      {orders.map((order) => (
        <OrderRow key={order.id} order={order} />
      ))}
    </ul>
  );
}

function ExternalButton({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_top"
      rel="noreferrer"
      className="inline-flex rounded-md border border-border bg-surface px-3 py-1.5 text-[12px] font-medium text-text-primary hover:bg-muted"
    >
      {children}
    </a>
  );
}

function AttributionSetupSteps({ themeEditorUrl }: { themeEditorUrl: string | null }) {
  return (
    <div className="space-y-2 text-[13px] text-text-secondary">
      <ol className="list-decimal space-y-1 pl-5">
        <li>
          Activa «Captura de atribución» en el editor de temas (App embeds) y guarda. El botón abre el editor
          con el embed ya seleccionado.
        </li>
        <li>
          En el editor de temas verás la etiqueta «CODTracked · Captura de atribución activa». Los compradores no
          ven nada: el embed solo guarda los UTM en el carrito.
        </li>
        <li>
          Para probarlo en la tienda publicada, abre una página con{" "}
          <code className="rounded bg-muted px-1">?utm_source=facebook&amp;utm_campaign=prueba&amp;codtracked_debug=1</code>
          : aparece un aviso con los datos capturados.
        </li>
        <li>Haz un pedido. Al sincronizarse, este panel muestra su canal y campaña.</li>
      </ol>
      {themeEditorUrl ? <ExternalButton href={themeEditorUrl}>Activar en el editor de temas</ExternalButton> : null}
    </div>
  );
}

export function HomeView({
  home,
  hrefFor,
  planCard,
}: {
  home: ShopifyEmbedHome;
  hrefFor: (path: string) => string;
  planCard: ReactNode;
}) {
  const hasPlan = !home.planRequired;
  return (
    <div className="space-y-4">
      {planCard}
      <Card title="Puesta en marcha">
        <ol className="space-y-3 text-[13px]">
          <li className="flex gap-2">
            <span aria-hidden>{hasPlan ? "✅" : "⬜"}</span>
            <span className="text-text-primary">
              {hasPlan ? "Plan activo." : "Elige un plan para ver pedidos, contra entrega y atribución."}
            </span>
          </li>
          <li className="flex gap-2">
            <span aria-hidden>{home.ordersTotal > 0 ? "✅" : "⬜"}</span>
            <span className="text-text-primary">
              {home.ordersTotal > 0
                ? `${home.ordersTotal} pedidos sincronizados desde Shopify.`
                : "Importando pedidos desde Shopify. Los nuevos llegan en un minuto; el historial puede tardar más en completarse."}
            </span>
          </li>
          <li className="flex gap-2">
            <span aria-hidden>➡️</span>
            <div className="space-y-2">
              <p className="text-text-primary">Activa la captura de atribución en tu tema.</p>
              <AttributionSetupSteps themeEditorUrl={home.themeEditorUrl} />
            </div>
          </li>
        </ol>
      </Card>
      {hasPlan ? (
        <Card
          title="Pedidos recientes"
          action={
            <a href={hrefFor("/embed/orders")} className="text-[12px] font-medium text-brand-primary hover:underline">
              Ver todos ({home.ordersTotal})
            </a>
          }
        >
          {home.orders.length === 0 ? (
            <p className="text-sm text-text-secondary">Cuando entren pedidos en Shopify, aparecerán aquí.</p>
          ) : (
            <OrderList orders={home.orders} />
          )}
        </Card>
      ) : null}
    </div>
  );
}

export function OrdersView({
  view,
  home,
  onPage,
}: {
  view: ShopifyEmbedOrdersView;
  home: ShopifyEmbedHome;
  onPage: (page: number) => void;
}) {
  const pages = Math.max(1, Math.ceil(view.total / view.pageSize));
  const from = view.total === 0 ? 0 : (view.page - 1) * view.pageSize + 1;
  const to = Math.min(view.total, view.page * view.pageSize);
  return (
    <Card title={`Pedidos (${view.total})`}>
      {home.historyNote ? (
        <div className="mb-3">
          <Notice>{home.historyNote}</Notice>
        </div>
      ) : null}
      {view.orders.length === 0 ? (
        <p className="text-sm text-text-secondary">Cuando entren pedidos en Shopify, aparecerán aquí.</p>
      ) : (
        <OrderList orders={view.orders} />
      )}
      <div className="mt-3 flex items-center justify-between gap-2 text-[12px] text-text-secondary">
        <span>
          {from}–{to} de {view.total}
        </span>
        <div className="flex gap-2">
          <button
            type="button"
            disabled={view.page <= 1}
            onClick={() => onPage(view.page - 1)}
            className="rounded-md border border-border bg-surface px-2.5 py-1 text-text-primary disabled:opacity-40"
          >
            Anterior
          </button>
          <button
            type="button"
            disabled={view.page >= pages}
            onClick={() => onPage(view.page + 1)}
            className="rounded-md border border-border bg-surface px-2.5 py-1 text-text-primary disabled:opacity-40"
          >
            Siguiente
          </button>
        </div>
      </div>
    </Card>
  );
}

export function CodView({
  view,
  onRange,
}: {
  view: ShopifyEmbedCodView;
  onRange: (range: EmbedRange) => void;
}) {
  const s = view.summary;
  const money = (n: number) => formatMoney(n, view.currencyCode);
  return (
    <div className="space-y-4">
      <Card title="Contra entrega" action={<RangePicker range={view.range} onChange={onRange} />}>
        <StatGrid>
          <Stat label="Pedidos" value={String(s.orders)} hint={`${s.codOrders} contra entrega · ${s.prepaidOrders} pagados`} />
          <Stat
            label="Por cobrar"
            value={money(s.cashToCollect)}
            hint={`${s.codToCollect} pedidos contra entrega sin cobrar`}
          />
          <Stat label="Cobrado" value={money(s.cashCollected)} />
          <Stat label="Entregados" value={String(s.delivered)} hint={money(s.deliveredRevenue)} />
          <Stat label="Devueltos o rechazados" value={String(s.returned)} />
          <Stat label="Tasa de entrega" value={formatPercent(s.deliveryRate)} hint={`Devolución ${formatPercent(s.returnRate)}`} />
        </StatGrid>
        <p className="mt-3 text-[12px] leading-relaxed text-text-secondary">
          Las tasas se calculan sobre pedidos ya cerrados (entregados o devueltos).{" "}
          {view.shopifyLifecycle
            ? "CODTracked lee los estados de Shopify: un pedido contra entrega cuenta como cobrado y entregado cuando lo marcas como pagado en Shopify después de enviarlo, o más de 10 minutos después de hacerse; como entregado, cuando Shopify marca su envío como entregado; y como devuelto, cuando se cancela o se reembolsa por completo después de enviarse. No cuentan como cobro los pagos parciales, los hechos al comprar ni los de métodos que se pagan por adelantado (transferencias, billeteras o tarjetas en línea)."
            : "En esta tienda las entregas y los cobros se registran en CODTracked (transportadora, cobros o conciliación); no se deducen de Shopify."}
        </p>
      </Card>
      <Card title="Pedidos por estado">
        {view.statusRows.length === 0 ? (
          <p className="text-sm text-text-secondary">Sin pedidos en este periodo.</p>
        ) : (
          <table className="w-full text-[13px]">
            <thead>
              <tr className="text-left text-[11px] uppercase tracking-[0.05em] text-text-secondary">
                <th className="py-1 font-medium">Estado</th>
                <th className="py-1 text-right font-medium">Pedidos</th>
                <th className="py-1 text-right font-medium">Valor</th>
              </tr>
            </thead>
            <tbody>
              {view.statusRows.map((row) => (
                <tr key={row.key} className="border-t border-border">
                  <td className="py-2 text-text-primary">{row.label}</td>
                  <td className="py-2 text-right text-text-primary">{row.count}</td>
                  <td className="py-2 text-right text-text-primary">{money(row.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </div>
  );
}

function ChannelTable({
  rows,
  currency,
  empty,
}: {
  rows: ShopifyEmbedAttributionView["channels"];
  currency: string;
  empty: string;
}) {
  if (rows.length === 0) return <p className="text-sm text-text-secondary">{empty}</p>;
  return (
    <table className="w-full text-[13px]">
      <thead>
        <tr className="text-left text-[11px] uppercase tracking-[0.05em] text-text-secondary">
          <th className="py-1 font-medium">Origen</th>
          <th className="py-1 text-right font-medium">Pedidos</th>
          <th className="py-1 text-right font-medium">Ventas</th>
          <th className="py-1 text-right font-medium">Entregado</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.label} className="border-t border-border">
            <td className="py-2 text-text-primary">{row.label}</td>
            <td className="py-2 text-right text-text-primary">{row.orders}</td>
            <td className="py-2 text-right text-text-primary">{formatMoney(row.revenue, currency)}</td>
            <td className="py-2 text-right text-text-primary">{formatMoney(row.deliveredRevenue, currency)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function AttributionView({
  view,
  home,
  onRange,
}: {
  view: ShopifyEmbedAttributionView;
  home: ShopifyEmbedHome;
  onRange: (range: EmbedRange) => void;
}) {
  const currency = view.currencyCode;
  const share = view.totalOrders > 0 ? view.attributedOrders / view.totalOrders : null;
  const withSpend = view.roas.filter((row) => row.spend > 0);
  const totalRevenue = withSpend.reduce((sum, row) => sum + row.revenue, 0);
  const totalDelivered = withSpend.reduce((sum, row) => sum + row.deliveredRevenue, 0);
  // ROAS needs ad spend; it only shows for stores whose ad account is already connected.
  const showRoas = view.adAccounts > 0 || view.spendTotal > 0;
  return (
    <div className="space-y-4">
      <Card
        title={showRoas ? "Atribución y ROAS" : "Atribución"}
        action={<RangePicker range={view.range} onChange={onRange} />}
      >
        <StatGrid>
          <Stat
            label="Pedidos con atribución"
            value={`${view.attributedOrders} de ${view.totalOrders}`}
            hint={formatPercent(share)}
          />
          <Stat label="Capturados por el embed" value={String(view.capturedByEmbed)} hint="UTM guardados en el carrito" />
          {showRoas ? (
            <>
              <Stat label="Gasto publicitario" value={formatMoney(view.spendTotal, currency)} />
              <Stat
                label="ROAS"
                value={formatRoas(view.spendTotal > 0 ? totalRevenue / view.spendTotal : null)}
                hint={`Entregado: ${formatRoas(view.spendTotal > 0 ? totalDelivered / view.spendTotal : null)}`}
              />
            </>
          ) : null}
        </StatGrid>
      </Card>

      {showRoas ? (
        <Card title="ROAS por plataforma">
          {view.roas.length === 0 ? (
            <p className="text-sm text-text-secondary">
              Todavía no hay gasto ni ventas atribuidas a Meta, TikTok o Google en este periodo.
            </p>
          ) : (
            <table className="w-full text-[13px]">
              <thead>
                <tr className="text-left text-[11px] uppercase tracking-[0.05em] text-text-secondary">
                  <th className="py-1 font-medium">Plataforma</th>
                  <th className="py-1 text-right font-medium">Gasto</th>
                  <th className="py-1 text-right font-medium">Ventas</th>
                  <th className="py-1 text-right font-medium">ROAS</th>
                  <th className="py-1 text-right font-medium">ROAS entregado</th>
                </tr>
              </thead>
              <tbody>
                {view.roas.map((row) => (
                  <tr key={row.platform} className="border-t border-border">
                    <td className="py-2 text-text-primary">{row.label}</td>
                    <td className="py-2 text-right text-text-primary">{formatMoney(row.spend, currency)}</td>
                    <td className="py-2 text-right text-text-primary">{formatMoney(row.revenue, currency)}</td>
                    <td className="py-2 text-right text-text-primary">{formatRoas(row.roas)}</td>
                    <td className="py-2 text-right text-text-primary">{formatRoas(row.deliveredRoas)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      ) : null}

      <Card title="Ventas por canal">
        <ChannelTable rows={view.channels} currency={currency} empty="Sin pedidos en este periodo." />
      </Card>

      <Card title="Campañas (utm_campaign)">
        <ChannelTable
          rows={view.campaigns}
          currency={currency}
          empty="Ningún pedido trae utm_campaign en este periodo."
        />
      </Card>

      <Card title="Últimos pedidos atribuidos">
        {view.recentAttributed.length === 0 ? (
          <p className="text-sm text-text-secondary">
            Aún no hay pedidos con UTM. Sigue los pasos de abajo para generar uno de prueba.
          </p>
        ) : (
          <ul>
            {view.recentAttributed.map((row) => (
              <li
                key={`${row.orderNumber}-${row.createdAt}`}
                className="flex items-center justify-between gap-3 border-b border-border py-2 text-[13px] last:border-b-0"
              >
                <span className="text-text-primary">
                  {row.orderNumber} · {row.channelLabel}
                  {row.campaign ? ` · ${row.campaign}` : ""}
                </span>
                <span className="shrink-0 text-[12px] text-text-secondary">
                  {row.capturedByEmbed ? "Embed · " : ""}
                  {formatDate(row.createdAt)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title="Captura de atribución en la tienda">
        <AttributionSetupSteps themeEditorUrl={home.themeEditorUrl} />
      </Card>
    </div>
  );
}

/** "Pedidos este mes: 120 de 300 incluidos." under the plan status. */
export function PlanUsageLine({ usage }: { usage: EmbedPlanUsage | null }) {
  if (!usage) return null;
  return (
    <p className="mt-1 text-[12px] text-text-secondary">
      {usage.stores > 1 ? `Pedidos este mes en tus ${usage.stores} tiendas: ` : "Pedidos este mes: "}
      {formatCount(usage.ordersThisMonth)}
      {usage.orderLimit !== null ? ` de ${formatCount(usage.orderLimit)} incluidos en tu plan` : ""}.
    </p>
  );
}

/** Shown while the month's orders exceed the plan; nothing stops syncing. */
export function PlanUsageNotice({
  usage,
  canUpgrade,
}: {
  usage: EmbedPlanUsage | null;
  /** A plan with more orders a month exists. */
  canUpgrade: boolean;
}) {
  if (!usage?.overLimit || usage.orderLimit === null) return null;
  return (
    <Notice tone="warning">
      Este mes llevas {formatCount(usage.ordersThisMonth)} pedidos y tu plan incluye{" "}
      {formatCount(usage.orderLimit)}. CODTracked sigue sincronizando todo
      {canUpgrade ? "; sube de plan para cubrir tu volumen." : "."}
    </Notice>
  );
}

export function PlanView({ home, planCard }: { home: ShopifyEmbedHome; planCard: ReactNode }) {
  return (
    <div className="space-y-4">
      {planCard}
      <Card title="Qué incluye cada plan">
        <p className="text-[13px] leading-relaxed text-text-secondary">
          Todos los planes incluyen lo mismo: pedidos sincronizados desde Shopify, seguimiento de contra entrega
          (por cobrar, cobrado, entregados y devueltos) y atribución de ventas por canal y campaña con la captura de
          UTM en tu tema. Solo cambia cuántos pedidos al mes incluye cada uno.
        </p>
        {home.plans.length > 0 ? (
          <ul className="mt-2 space-y-1.5 text-[13px] text-text-secondary">
            {home.plans.map((plan) => (
              <li key={plan.code}>
                <span className="font-medium text-text-primary">{plan.name}:</span>{" "}
                {plan.orderLimit !== null
                  ? `hasta ${formatCount(plan.orderLimit)} pedidos al mes.`
                  : "sin límite de pedidos al mes."}
              </li>
            ))}
          </ul>
        ) : null}
        <p className="mt-3 text-[12px] leading-relaxed text-text-secondary">
          Los pedidos se cuentan por la fecha en que se hicieron en Shopify, por mes calendario en hora UTC. Si
          un mes pasas los de tu plan, CODTracked sigue sincronizando todo y te lo avisa.
          Subes o bajas de plan en la página de planes de Shopify, sin contactar a soporte. El cargo aparece en tu
          factura de Shopify y este panel muestra el plan nuevo al volver.
        </p>
      </Card>
      <Card title="Conexión con Shopify">
        <p className="text-[13px] text-text-secondary">
          Última sincronización: {formatWhen(home.lastSyncedAt)} · {home.ordersTotal} pedidos sincronizados.
        </p>
      </Card>
    </div>
  );
}
