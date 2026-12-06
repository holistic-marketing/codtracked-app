# Notas de revisión · Shopify App Store (borrador)

Texto para pegar en Partner Dashboard → Distribución → **Testing instructions**. Va en inglés porque lo lee el equipo de App Review.

Antes de enviar:

- Completa los campos `[…]`. No subas credenciales reales al repo.
- Haz `shopify app deploy` (o `npx @shopify/cli@latest app deploy`) para publicar la extensión de tema, el webhook `app/uninstalled`, la declaración `network_access` y los permisos (solo `read_customers`, `read_orders`, `read_products`).
- Los planes de App Pricing, el listado y el embed tienen que decir lo mismo: los tres planes incluyen las mismas funciones y solo cambian los pedidos al mes (ver [SHOPIFY_APP_PRICING.md](./SHOPIFY_APP_PRICING.md)). No menciones en Shopify funciones que solo están en la consola (conciliación, WhatsApp, automatizaciones, conversiones, claves API, marca blanca, couriers, ROAS).
- Graba el screencast con los pasos 1–6, en inglés o con subtítulos en inglés (requisito 4.5.3). Shopify pide setup y funcionalidad completos.
- No enlaces sitios externos en las instrucciones: todo lo que App Review necesita está dentro del Admin.
- Historial de pedidos: con `read_orders` Shopify solo comparte los últimos 60 días. Si la tienda de revisión tiene pedidos más antiguos, pide `read_all_orders` en Partner Dashboard (API access), añádelo a `scopes` en `shopify.app.toml` y a `SHOPIFY_SCOPES` en Vercel, y añádelo también a la lista de permisos del primer párrafo de abajo antes de reenviar. Si no, deja la frase marcada abajo.

---

## Testing instructions (paste below)

**What CODTracked does**
CODTracked syncs a store's orders, tracks cash-on-delivery (COD) orders through delivery and cash collection using the order's own Shopify statuses, and shows which ad channel and campaign brought each order (UTM capture through a theme app embed). The app requests read-only scopes (`read_orders`, `read_customers`, `read_products`). It never creates transactions or marks orders as paid in Shopify. Everything below happens inside the Shopify admin; there is no external website or sign-up.

**Steps**
1. **Install.** The app opens embedded in the admin and links the store automatically. The app UI is in Spanish. Its pages appear in the left sidebar under CODTracked and as tabs at the top of the app: **Inicio** (home), **Pedidos** (orders), **Contra entrega** (cash on delivery), **Atribución** (attribution) and **Plan**.
2. **Choose a plan.** CODTracked has no free plan. "Elegir plan" (choose plan) opens Shopify's hosted pricing page (Shopify App Pricing). The three plans (Starter, Growth, Scale) include the same features; they differ only in how many orders a month they include (300, 1,000 and 5,000). Plans are free for partners and development stores, so no real charge is made. All charges appear on the merchant's Shopify invoice.
3. **Change plan.** Open **Plan** → "Cambiar o cancelar plan" (change or cancel plan) → pick another plan on Shopify's page and approve it. You return to the app, which confirms the new plan with Shopify within a few seconds and shows it on the plan card, with this month's orders against the new allowance ("Pedidos este mes: X de N"). Upgrades, downgrades and cancellations never need support or a reinstall. Going over the allowance never stops syncing; the app shows a notice, which suggests upgrading when a plan with more orders exists.
4. **Orders.** **Pedidos** lists every synced order (25 per page, with next/previous), with Shopify's order date, status, payment type (COD or paid online), channel and total. New orders arrive through webhooks within a minute. `[Keep only without read_all_orders:]` Shopify shares the last 60 days of orders with the app; older orders are not imported, and the page says so.
5. **Cash on delivery.** **Contra entrega** shows COD vs prepaid orders, cash still to collect, cash collected, delivered and returned orders, delivery rate and a breakdown by status, for the last 30 days, 90 days or all history. The statuses come from the order in Shopify. To try it: enable the manual payment method "Cash on Delivery (COD)" (Settings → Payments), place an order with it (payment pending), **Fulfill** it (it shows as "Enviado"/shipped) and after that **Mark as paid**: it moves to "Entregado" (delivered) and its amount to "Cobrado" (collected). A fulfillment that Shopify tracks as delivered also counts as delivered, and cancelling or fully refunding an order after it was fulfilled makes it "Devuelto" (returned). Payments made at checkout, partial payments and payments by transfer or wallet are not counted as cash collected. Click "Actualizar" (refresh) after each change; webhooks are processed within about a minute.
6. **Attribution (theme app embed).** On **Inicio** or **Atribución**, click "Activar en el editor de temas" (activate in theme editor). The theme editor opens on App embeds with "Attribution capture" ("Captura de atribución") selected; turn it on and save. In the editor the store shows the label "CODTracked · Attribution capture is on" (Spanish stores: "Captura de atribución activa"). The embed is invisible to shoppers: it only saves UTM parameters and click IDs to the cart. To see it work on the live store, open any page with `?utm_source=facebook&utm_campaign=review-test&codtracked_debug=1`: a small panel lists the captured values and "Saved to the cart". Place an order from that session; once it syncs, **Atribución** shows it under "Meta · facebook" and the campaign "review-test", in "Ventas por canal" (sales by channel) and "Campañas".

**Uninstall / reinstall**
Uninstalling cancels the plan through Shopify App Pricing and closes the store connection. Reinstalling opens the app again, reconnects the store with a new token, re-imports its orders and asks for plan approval through Shopify.
