# Notas de revisión · Shopify App Store (borrador)

Texto para pegar en Partner Dashboard → Distribución → **Testing instructions**. Va en inglés porque lo lee el equipo de App Review.

Antes de enviar:

- Completa los campos `[…]`. No subas credenciales reales al repo.
- Haz `shopify app deploy` para publicar la extensión de tema y el webhook `app/uninstalled`.
- Graba el screencast con los pasos 1–7. Shopify pide setup y funcionalidad completos (requisito 4.5).
- No enlaces sitios externos en las instrucciones: todo lo que App Review necesita está dentro del Admin.
- Historial de pedidos: con `read_orders` Shopify solo comparte los últimos 60 días. Si la tienda de revisión tiene pedidos más antiguos, pide `read_all_orders` en Partner Dashboard (API access) y añádelo a `scopes` en `shopify.app.toml` antes de reenviar. Si no, deja la frase marcada abajo.

---

## Testing instructions (paste below)

**What CODTracked does**
CODTracked syncs a store's orders and tracks cash-on-delivery (COD) orders through delivery and cash collection, and shows which ad channel and campaign brought each order. The app requests read-only scopes. It never creates transactions or marks orders as paid in Shopify. Everything below happens inside the Shopify admin; there is no external website or sign-up.

**Steps**
1. **Install.** The app opens embedded in the admin and links the store automatically. The app UI is in Spanish. Its pages appear in the left sidebar under CODTracked and as tabs at the top of the app: **Inicio** (home), **Pedidos** (orders), **Contra entrega** (cash on delivery), **Atribución y ROAS** and **Plan**.
2. **Choose a plan.** CODTracked has no free plan. "Elegir plan" (choose plan) opens Shopify's hosted pricing page (Shopify App Pricing). Plans are free for partners and development stores, so no real charge is made. All charges appear on the merchant's Shopify invoice.
3. **Change plan.** Open **Plan** → "Cambiar o cancelar plan" (change or cancel plan) → pick another plan (Starter, Growth or Scale) on Shopify's page and approve it. You return to the app, which confirms the new plan with Shopify within a few seconds and shows it on the plan card. Upgrades, downgrades and cancellations never need support or a reinstall.
4. **Orders.** **Pedidos** lists every synced order (25 per page, with next/previous), with Shopify's order date, status, payment type (COD or paid online), channel and total. New orders arrive through webhooks within a minute. `[Keep only without read_all_orders:]` Shopify shares the last 60 days of orders with the app; older orders are not imported, and the page says so.
5. **Cash on delivery.** **Contra entrega** shows COD vs prepaid orders, cash still to collect, cash collected, delivered and returned orders, delivery rate and a breakdown by status, for the last 30 days, 90 days or all history.
6. **Attribution (theme app embed).** On **Inicio** or **Atribución y ROAS**, click "Activar en el editor de temas" (activate in theme editor). The theme editor opens on App embeds with "Attribution capture" ("Captura de atribución") selected; turn it on and save. In the editor the store shows the label "CODTracked · Attribution capture is on" (Spanish stores: "Captura de atribución activa"). The embed is invisible to shoppers: it only saves UTM parameters and click IDs to the cart. To see it work on the live store, open any page with `?utm_source=facebook&utm_campaign=review-test&codtracked_debug=1`: a small panel lists the captured values and "Saved to the cart". Place an order from that session; once it syncs, **Atribución y ROAS** shows it under "Meta · facebook" and the campaign "review-test".
7. **ROAS.** ROAS compares ad spend from a connected Meta Ads or TikTok Ads account with the revenue of the orders attributed to it, and also the delivered-only ROAS that matters for COD. Without a connected ad account the page explains this and still shows sales by channel and campaign.

**Uninstall / reinstall**
Uninstalling cancels the plan through Shopify App Pricing and closes the store connection. Reinstalling opens the app again, reconnects the store with a new token, re-imports its orders and asks for plan approval through Shopify.

**About Flipy (third-party courier)**
Flipy is an independent last-mile courier with its own app and merchants. It is optional and not part of the embedded app, so it does not need to be tested. CODTracked does not charge for, and receives no commission from, Flipy deliveries or top-ups; those are paid to Flipy on Flipy's own site.
