# Shopify App Pricing · fases 0–5

Cobro de la app por **Shopify App Pricing** (cargo en la factura Shopify del merchant). No es Shopify Payments de la tienda.

**Estado:** fases 0–5 en código. Ops Partner + smoke manual pendientes de ejecutar en prod/review.

---

## Modelo de producto

| Adquisición | Proveedor | Dónde elige plan |
| --- | --- | --- |
| Cualquier agencia (App Store o consola) | `shopify` | Página hospedada de Shopify Admin |
| Local / demo (`BILLING_PROVIDER=demo`) | `demo` | Facturación aplica plan sin cargo |

- **Stripe está retirado:** `decideAgencyBillingProvider` nunca lo elige, ni con `BILLING_PROVIDER=stripe` ni con una fila `stripe` vieja. Facturación no muestra Stripe (sin modo test, portal ni textos).
- Agencias sin tienda Shopify: “Elegir plan” pide conectar una tienda primero (el plan se cobra en su factura de Shopify).
- La sincronización de App Pricing reemplaza filas `demo` o `stripe`. Una fila `stripe` existente sigue dando acceso a su plan hasta que la agencia elija uno en Shopify o se limpie.

## Planes en Shopify (App Store)

Lo que se vende por Shopify tiene que poder usarse dentro del Admin (requisito 2.2.2). Por eso, en el embed, en los planes de App Pricing y en el listado los tres planes incluyen **las mismas funciones** y solo cambian los **pedidos al mes**:

| Plan | Precio (mes / año) | Pedidos al mes |
| --- | --- | --- |
| Starter | $9 / $90 | 300 |
| Growth | $19 / $190 | 1,000 |
| Scale | $99 / $990 | 5,000 |

Funciones de todos los planes: pedidos sincronizados desde Shopify, seguimiento de contra entrega (por cobrar, cobrado, entregados y devueltos, con los estados del pedido en Shopify; ver `lib/integrations/shopify/cod-lifecycle.ts`: solo cuenta como cobro un pedido con señal de contra entrega, o sin otro método que "manual", pagado completo después de enviarse o más de 10 minutos después de hacerse. Solo aplica a tiendas instaladas desde Shopify y usadas desde el Admin: si la agencia tiene miembros en la consola, o la tienda tiene courier, eCart Pay, envíos o conciliación, sigue con esos datos como antes) y atribución por canal y campaña con la captura de UTM del theme app embed. Los pedidos se cuentan por su fecha en Shopify, mes calendario (UTC). Pasarse no corta la sincronización: el embed lo avisa y, si hay un plan con más pedidos, propone subir. El uso se cuenta en todas las tiendas de la agencia (una tienda instalada desde Shopify es su propia agencia).

El ROAS solo aparece en tiendas que ya tienen una cuenta publicitaria conectada (el token vive en Vercel; no hay conexión por comercio). No se promete en Shopify hasta que cada comercio pueda conectar su cuenta de Meta o TikTok Ads desde el embed.

Textos para Partner Dashboard → App Pricing (uno por plan, mismas funciones):

- **Starter:** "Hasta 300 pedidos al mes. Pedidos sincronizados, seguimiento de contra entrega (por cobrar, cobrado, entregados y devueltos) y atribución de ventas por canal y campaña."
- **Growth:** "Hasta 1.000 pedidos al mes. Todo lo de Starter."
- **Scale:** "Hasta 5.000 pedidos al mes. Todo lo de Starter."

## Qué desbloquea cada plan en la consola

Esta tabla es la de la consola web (agencias). Esas funciones extra no se mencionan en Shopify.

Sin plan gratis y sin prueba: se paga desde el primer día. Handles en Partner Dashboard: `starter`, `growth`, `scale` (`conector` queda fuera de los planes públicos). Código: [`lib/billing/entitlements.ts`](../lib/billing/entitlements.ts); features: migración `20261022140000_plans_features_no_free.sql`.

| Plan | Precio (mes / año) | Incluye |
| --- | --- | --- |
| Sin plan (o plan bloqueado) | — | Solo Facturación, Integraciones y Configuración. Los pedidos de Shopify siguen sincronizando; el embed pide elegir un plan. |
| Starter | $9 / $90 | Embed y consola: pedidos, resumen (ROAS / RTO), Flipy y couriers, atribución, campañas, RTO, alertas, operaciones. 1 tienda, 300 pedidos/mes. |
| Growth | $19 / $190 | + Conciliación de cobros, WhatsApp, automatizaciones. 3 tiendas, 1,000 pedidos/mes. |
| Scale | $99 / $990 | + Conversiones a Meta / TikTok, claves API, marca blanca. 5 tiendas, 5,000 pedidos/mes. |

Precios: `public.plans` (migración `20261022120000_plans_prices_9_19_99.sql`). Los planes de Partner Dashboard y los Price IDs de Stripe se cambian a mano y deben coincidir.

- Secciones: `PlanGate` en el `layout.tsx` de cada sección muestra “Elige un plan” / “Mejora tu plan”; el menú las marca con candado.
- Server actions de pedidos, Flipy y secciones de pago llaman `assertPlanSection`. Conectar Shopify (`app/actions/integrations.ts`) queda abierto.
- Jobs: sin `automations` solo corren reglas de sistema (Flipy sin puja 24h); sin `whatsapp` no se encola la confirmación COD; sin `conversions` no se registran ni envían conversiones.
- Límite de pedidos: cuenta también los pedidos de Shopify del mes; al superarlo se muestra un aviso, la sincronización no se corta.
- Mensajes de pago vencido / cancelado apuntan al Admin de Shopify cuando `billing_provider = shopify`.

---

## Fases (código)

| Fase | Entrega |
| --- | --- |
| 0 | Partner checklist, mapeo `plan_handle`, migración `provider=shopify` |
| 1 | Adapter `createShopifyBillingProvider` + router por agencia |
| 2 | Partner API `activeSubscription` (plan cobrado; bajada de plan en `pendingUpdate`, cancelación programada en `cancelAtEndOfCycle`) → `subscriptions` al abrir el embed, al volver de la página de planes, con el webhook `app_subscriptions/update` y el cron. Sin credenciales Partner usa la Admin API `currentAppInstallation.activeSubscriptions`. |
| 3 | CTA plan en `/embed` (`open … _top`) + welcome `plan_handle` |
| 4 | Facturación dual (Shopify solo lectura / Stripe intacto) |
| 5 | Gates App Store, smoke script, docs de reenvío |

Detalle operativo de Partner: [APP_STORE_BILLING_EXTERNAL.md](./APP_STORE_BILLING_EXTERNAL.md).

---

## Fase 5 — Smoke + reenvío (hecho en repo)

### Gates en código

- `lib/billing/app-store-gates.ts` — OAuth ≠ `/billing`; plan embed = Admin Shopify.
- `/api/integrations/shopify/install` sin tenant → redirect a `/embed` (nunca login→Facturación).
- Agencias que vienen de Shopify (embed o tienda conectada) siempre usan App Pricing; solo una suscripción Stripe ya guardada se mantiene (`decideAgencyBillingProvider`).
- La recarga Flipy (saldo del courier, no cobro de la app) se muestra igual en review: nunca se oculta a App Review.
- Host split: `/api/internal/*` no rebota fuera de `app.*` (crons).

### Comando

```bash
npm run smoke:app-pricing
npx tsx --test lib/billing/app-store-gates.test.ts lib/billing/embed-plan-state.test.ts lib/billing/console-billing-mode.test.ts lib/billing/provider.test.ts lib/strategic/flipy-recarga.test.ts lib/hosts/host-gate.test.ts
```

### Checklist manual (Partner / prod)

1. [ ] App Pricing activo con Starter / Growth / Scale públicos, sin plan Free ni prueba, “Free for partners and developers” marcado; welcome → `/embed`.
2. [ ] Install → embed pide plan; CTA plan → Admin; tras elegir plan se ven los pedidos; sin Stripe Checkout.
3. [ ] Decline → re-approve → sync (`subscriptions.billing_provider=shopify`).
4. [ ] Upgrade/downgrade → Facturación consola → **Sincronizar estado**.
5. [ ] Uninstall + reinstall.
6. [ ] Notas de revisión pegadas desde [SHOPIFY_REVIEW_NOTES.md](./SHOPIFY_REVIEW_NOTES.md).
7. [ ] `PRODUCT_APP_URL=https://cod.codtracked.com` + Stripe webhooks en host producto.
8. [ ] Theme app embed onboarding en notas de revisión.
9. [ ] Reenviar en Partner Dashboard.

### Env mínimo prod

| Variable | Uso |
| --- | --- |
| `SHOPIFY_APP_HANDLE` | URL de la página de planes (`…/charges/<handle>/pricing_plans`) |
| `SHOPIFY_PARTNER_ORG_ID` / `SHOPIFY_PARTNER_API_TOKEN` / `SHOPIFY_APP_GID` | Partner API `activeSubscription`: fuente del plan cobrado |
| `BILLING_PROVIDER` | `shopify` en prod (`stripe` ya no se usa); `demo` en local |
| `PRODUCT_APP_URL` | Consola / Stripe legado |
