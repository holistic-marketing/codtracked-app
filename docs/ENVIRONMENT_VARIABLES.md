# Environment variables

Copy `.env.example` to `.env.local` for local development. Do not commit real credentials.

| Variable | Required | Purpose |
| --- | --- | --- |
| `NEXT_PUBLIC_APP_URL` | Yes | Public application URL. Fallback when `PRODUCT_APP_URL` or `SHOPIFY_APP_URL` is unset. |
| `PRODUCT_APP_URL` | No | Paid product origin (`https://cod.codtracked.com`): login, invites, Stripe Checkout return. Defaults to `NEXT_PUBLIC_APP_URL`. Host split stays off while it shares a host with `SHOPIFY_APP_URL`. |
| `NEXT_PUBLIC_SUPABASE_URL` | Yes | Supabase project URL. |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Yes | Browser/request Supabase key. |
| `NEXT_PUBLIC_DEFAULT_LOCALE` | Yes | Default locale, normally `es-PE`. |
| `NEXT_PUBLIC_DEFAULT_TIMEZONE` | Yes | Default timezone, normally `America/Lima`. |
| `ADMIN_ALLOWED_EMAILS` | No | Comma-separated emergency allow-list for platform admin access. |
| `SUPABASE_SERVICE_ROLE_KEY` | Server only | Privileged backend operations (onboarding membership bootstrap, admin jobs); never expose to clients. |
| `ENCRYPTION_KEY` | Server only | Encryption material for sensitive server-side data. |
| `INTERNAL_JOB_SECRET` | Server only | Authenticates internal jobs. |
| `CRON_SECRET` | Server only | Authenticates scheduled requests. |
| `WEBHOOK_GLOBAL_SECRET` | Server only | Validates webhook sources. |
| `INTEGRATION_MODE` | Server only | `mock` or `live`. Defaults to `mock` outside production; **required** when resolving providers in production. |
| `MOCK_INTEGRATIONS_ENABLED` | Server only | `true`/`false`. When unset, follows `INTEGRATION_MODE===mock`. |
| `SHOPIFY_CLIENT_ID` | Server only | Shopify app Client ID (global). |
| `SHOPIFY_CLIENT_SECRET` | Server only | Shopify app Client Secret (global). Never `NEXT_PUBLIC_*`. |
| `SHOPIFY_APP_URL` | Server only | Public app base URL (defaults to `NEXT_PUBLIC_APP_URL`). |
| `SHOPIFY_REDIRECT_URI` | Server only | OAuth callback URL (defaults to `{APP_URL}/api/integrations/shopify/callback`). |
| `SHOPIFY_API_VERSION` | Server only | Admin API version, e.g. `2026-07`. |
| `SHOPIFY_SCOPES` | Server only | Comma-separated OAuth scopes for console re-authorization. Must match `scopes` in `shopify.app.toml` (default does). Do not add `write_script_tags`: storefront capture is the theme app embed only. |
| `SHOPIFY_APP_URL` webhook path | — | Live order webhooks POST to `{SHOPIFY_APP_URL}/api/integrations/shopify/webhooks`. |
| `ALLOW_JOB_WORKER` | Server / CLI only | Must be `true` to run `scripts/process-jobs.ts`. Cron endpoint uses secrets below instead. |
| `SETTLEMENT_CSV_BUCKET` | Server only | Optional Supabase Storage bucket for CSV path metadata. If unset, Sprint 5 import processes rows server-side without storing the file body. |
| `ALLOW_DEMO_SEED` | Seed CLI only | Must be `true` to run `npm run seed:demo`. |
| `DEMO_AGENCY_ID` | Seed CLI only | Target agency UUID for demo seed. |
| `DEMO_STORE_ID` | Seed CLI only | Target store UUID (must belong to agency). |
| `BILLING_PROVIDER` | Server only | `demo` (default, local) or `shopify` (App Pricing, prod). `stripe` is retired: agencies resolve to Shopify App Pricing. Independent of `INTEGRATION_MODE`. See [SHOPIFY_APP_PRICING.md](./SHOPIFY_APP_PRICING.md). |
| `SHOPIFY_APP_HANDLE` | Server only | App handle for hosted plan URLs (`admin.shopify.com/.../charges/{handle}/pricing_plans`). Required when `BILLING_PROVIDER=shopify`. |
| `SHOPIFY_PARTNER_ORG_ID` | Server only | Partner ID: the number in the Partner Dashboard URL (`partners.shopify.com/{id}`), not the Dev Dashboard organization id. Required in prod for App Pricing. |
| `SHOPIFY_PARTNER_API_TOKEN` | Server only | Partner API client token with the **Manage apps** permission (Dev Dashboard → Organization settings → Users → Security → Partner API clients). Never `NEXT_PUBLIC_*`. |
| `SHOPIFY_APP_GID` | Server only | `gid://shopify/App/{id}` (or the numeric app id) for `activeSubscription(appId, shopId)`. |
| `SHOPIFY_PARTNER_API_VERSION` | Server only | Partner GraphQL version; default `2026-10`. |
| `SHOPIFY_PLAN_HANDLE_STARTER` / `_GROWTH` / `_SCALE` | Server only | Optional Partner plan_handle overrides; default equals `plans.code`. |
| `STRIPE_SECRET_KEY` | Server only | Stripe **live** secret key (`sk_live_…`). Required when `BILLING_PROVIDER=stripe`. |
| `STRIPE_WEBHOOK_SECRET` | Server only | Live webhook signing secret (`whsec_…`) for `/api/billing/webhooks/stripe`. |
| `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` | Public | Optional until client-side Stripe Elements are used. |
| `STRIPE_API_VERSION` | Server only | Optional; defaults to SDK pin (`2026-06-24.dahlia`). |
| `STRIPE_PRICE_STARTER_MONTH` / `_YEAR` | Server only | Fallback **live** Stripe Price IDs when `plan_provider_prices` has no row. Same for `GROWTH` and `SCALE`. |
| `STRIPE_TEST_SECRET_KEY` | Server only | Stripe **test** secret (`sk_test_…`). Enables Facturación “Modo test” for allowlisted emails. |
| `STRIPE_TEST_WEBHOOK_SECRET` | Server only | Test-mode webhook signing secret (`whsec_…`). Same URL as live. |
| `STRIPE_TEST_PRICE_*` | Server only | Test Price IDs (`STRIPE_TEST_PRICE_STARTER_MONTH`, etc.). Required for test checkout (DB map is live-only). |
| `STRIPE_TEST_MODE_ALLOWED_EMAILS` | Server only | Comma-separated emails that may toggle test mode. Default: `sandrowonmer@gmail.com`. |
| `NEXT_PUBLIC_STRIPE_TEST_PUBLISHABLE_KEY` | Public | Optional test publishable key. |

Webhook URL (Stripe Dashboard — register in **both** Live and Test): `{PRODUCT_APP_URL}/api/billing/webhooks/stripe` once the product host is live. Until then it stays on the host that already receives Stripe. The app host (`SHOPIFY_APP_URL`) redirects every path except the Shopify connector, so a webhook still pointed at `app.codtracked.com` will not be delivered after the split.

Shopify App Pricing does not use this Stripe webhook; the billed plan is read from the Partner API `activeSubscription` (the source of truth Shopify documents: it keeps a deferred downgrade in `pendingUpdate` and a scheduled cancellation in `cancelAtEndOfCycle`) when the embed opens or the merchant returns from the pricing page, on the `app_subscriptions/update` webhook and from the billing cron. Without the three Partner API variables it falls back to the Admin API `currentAppInstallation.activeSubscriptions` and logs `shopify.billing.partner_api_not_configured`.

`scripts/test-rls.mjs` uses separate `SUPABASE_URL` and `ANON_KEY` variables so its purpose is explicit. See [RLS_TESTING.md](./RLS_TESTING.md).

Never expose `SUPABASE_SERVICE_ROLE_KEY`, job secrets, or provider credentials to Client Components.
