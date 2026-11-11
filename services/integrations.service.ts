import "server-only";

import type {
  ProviderConnectionResult,
  ProviderHealthResult,
  ProviderSyncInput,
  ProviderSyncResult,
} from "@/lib/integrations/contracts/common";
import {
  getCatalogEntry,
  INTEGRATION_CATALOG,
  isStoreIntegrationProvider,
  type HealthCheckStatus,
  type StoreIntegrationProvider,
  type SyncType,
} from "@/lib/integrations/catalog";
import {
  compareOverviewItems,
  deriveIntegrationOverviewStatus,
  getIntegrationCredentialExpiry,
  getIntegrationOperationalMessage,
  normalizeHealthStatus,
} from "@/lib/integrations/overview";
import {
  getAdsProvider,
  getCarrierProvider,
  getCommerceProvider,
  getMessagingProvider,
  getIntegrationRuntimeMode,
  isDemoIntegrationMode,
  resolveLiveEnviameCredentials,
  resolveLiveFlipyCredentials,
  resolveLiveMetaAdsCredentials,
  resolveLiveTikTokAdsCredentials,
  resolveLiveWhatsAppCredentials,
} from "@/lib/integrations/registry";
import {
  fingerprintEnviaApiToken,
  packEnviaApiToken,
  resolveEnviaApiTokenFromIntegration,
} from "@/lib/integrations/envia/credentials";
import { packWhatsAppAccessToken } from "@/lib/integrations/whatsapp/credentials";
import { getWhatsAppEnv, readWhatsAppCredentialsFromEnv } from "@/lib/integrations/whatsapp/env";
import { createLiveWhatsAppMessagingProvider } from "@/lib/integrations/whatsapp/live-messaging";
import { AppError, IntegrationError, ValidationError } from "@/lib/errors";
import { getPublicEnv } from "@/config/env";
import { createFlipyPartnerClient } from "@/lib/integrations/flipy/client";
import {
  fingerprintFlipyPartnerKey,
  generateFlipyWebhookSecret,
  packFlipyPartnerKey,
  packFlipyWebhookSecret,
  readFlipyTiendaId,
} from "@/lib/integrations/flipy/credentials";
import { readFlipyContactEmail } from "@/lib/integrations/flipy/settings";
import { buildStorePartnerEmailTrust } from "@/lib/integrations/flipy/partner-trust";
import {
  isStoreContactEmailVerified,
  readStoreContactEmail,
} from "@/lib/settings/store-contact-email";
import { getFlipyEnv, isFlipyConfigured } from "@/lib/integrations/flipy/env";
import { buildFlipyWebhookUrl } from "@/lib/integrations/flipy/webhook-urls";
import { ensureFlipyAutomationRules } from "@/lib/integrations/flipy/ensure-automations";
import { enqueueRawEventAndJob } from "@/lib/jobs/enqueue";
import { buildSyncEnqueueSpecs } from "@/lib/jobs/sync-enqueue-map";
import { isEncryptedSecretRef } from "@/lib/crypto/secret-box";
import {
  ensureShopifyAccessToken,
  unpackShopifyCredentials,
} from "@/lib/integrations/shopify/credentials";
import { unregisterShopifyAttributionScriptTag } from "@/lib/integrations/shopify/script-tags";
import { unregisterShopifyOrderWebhooks } from "@/lib/integrations/shopify/webhooks-register";
import { SHOPIFY_BACKFILL_VERSION } from "@/lib/integrations/shopify/sync-schedule";
import { createAdminClient } from "@/lib/supabase/admin";
import type {
  IntegrationHealthCheckRow,
  IntegrationRow,
  SyncRunItemRow,
  SyncRunRow,
} from "@/types/database";
import type { Enums, Json } from "@/types/database.generated";
import type { IntegrationOverviewItem } from "@/types/integrations";
import { requireValue, throwQueryError, type DatabaseClient } from "./_shared";

type SyncAdapter = {
  sync: (input: ProviderSyncInput) => Promise<ProviderSyncResult>;
  health: () => Promise<ProviderHealthResult>;
  connectMock: () => Promise<ProviderConnectionResult>;
};

function assertStoreScope(agencyId: string, storeId: string) {
  return {
    agencyId: requireValue(agencyId, "Agencia inválida."),
    storeId: requireValue(storeId, "Tienda inválida."),
  };
}

function shopDomainFromIntegration(integration: IntegrationRow): string | null {
  const settings = integration.settings as { shop_domain?: string } | null;
  const meta = integration.metadata as { shop_domain?: string } | null;
  return (
    settings?.shop_domain ||
    meta?.shop_domain ||
    integration.external_account_name ||
    null
  );
}

export function resolveStoreProvider(provider: string): SyncAdapter {
  if (!isStoreIntegrationProvider(provider)) {
    throw new ValidationError("Proveedor de integración no soportado.");
  }
  const credentialRef = `mock:ref:${provider}`;

  switch (provider) {
    case "shopify": {
      const adapter = getCommerceProvider("shopify");
      return {
        sync: (input) => adapter.sync(input),
        health: () => adapter.health(),
        connectMock: () =>
          adapter.connect({ shopDomain: "demo-shop.myshopify.com", credentialRef }),
      };
    }
    case "meta": {
      const adapter = getAdsProvider("meta");
      return {
        sync: (input) => adapter.sync(input),
        health: () => adapter.health(),
        connectMock: () =>
          adapter.connect({ accountExternalId: "mock-account-meta", credentialRef }),
      };
    }
    case "tiktok": {
      const adapter = getAdsProvider("tiktok");
      return {
        sync: (input) => adapter.sync(input),
        health: () => adapter.health(),
        connectMock: () =>
          adapter.connect({ accountExternalId: "mock-account-tiktok", credentialRef }),
      };
    }
    case "whatsapp": {
      const adapter = getMessagingProvider("whatsapp");
      return {
        sync: (input) => adapter.sync(input),
        health: () => adapter.health(),
        connectMock: () => adapter.connect({ phoneNumberId: "mock-phone-001", credentialRef }),
      };
    }
    case "enviame": {
      const adapter = getCarrierProvider("enviame");
      return {
        sync: (input) => adapter.sync(input),
        health: () => adapter.health(),
        connectMock: () => adapter.connect({ credentialRef }),
      };
    }
    case "envia_com": {
      const adapter = getCarrierProvider("envia_com");
      return {
        sync: (input) => adapter.sync(input),
        health: () => adapter.health(),
        connectMock: () => adapter.connect({ credentialRef }),
      };
    }
    case "flipy": {
      const adapter = getCarrierProvider("flipy");
      return {
        sync: (input) => adapter.sync(input),
        health: () => adapter.health(),
        connectMock: () => adapter.connect({ credentialRef: `flipy:${credentialRef}` }),
      };
    }
    case "custom_carrier": {
      const adapter = getCarrierProvider("custom_carrier");
      return {
        sync: (input) => adapter.sync(input),
        health: () => adapter.health(),
        connectMock: () => adapter.connect({ credentialRef }),
      };
    }
    default:
      throw new ValidationError("Proveedor de integración no soportado.");
  }
}

/** Resolve adapter using stored credentials when INTEGRATION_MODE=live (Shopify + Meta Ads + carriers). */
export async function resolveStoreProviderForIntegration(
  provider: string,
  integration: IntegrationRow,
): Promise<SyncAdapter> {
  if (provider === "shopify" && getIntegrationRuntimeMode() === "live") {
    const shop = shopDomainFromIntegration(integration);
    if (!shop || !isEncryptedSecretRef(integration.secret_reference)) {
      throw new IntegrationError(
        "Shopify live requiere OAuth con token cifrado. Usa Conectar Shopify.",
      );
    }
    const admin = createAdminClient();
    const accessToken = await ensureShopifyAccessToken(admin, integration, shop);
    const adapter = getCommerceProvider("shopify", { shopDomain: shop, accessToken });
    return {
      sync: (input) => adapter.sync(input),
      health: () => adapter.health(),
      connectMock: async () => {
        throw new IntegrationError("Conexión mock deshabilitada en modo live.");
      },
    };
  }
  if (provider === "enviame" && getIntegrationRuntimeMode() === "live") {
    const creds = resolveLiveEnviameCredentials(integration.settings, integration.metadata);
    if (!creds) {
      throw new IntegrationError(
        "Enviame live requiere ENVIAME_API_KEY en Vercel o api_key en settings de la integración.",
      );
    }
    const adapter = getCarrierProvider("enviame", creds);
    return {
      sync: (input) => adapter.sync(input),
      health: () => adapter.health(),
      connectMock: async () => {
        throw new IntegrationError("Conexión mock deshabilitada en modo live.");
      },
    };
  }
  if (provider === "envia_com" && getIntegrationRuntimeMode() === "live") {
    const token = resolveEnviaApiTokenFromIntegration(integration);
    if (!token) {
      throw new IntegrationError(
        "Envia.com live requiere token en Integraciones (Conectar Envia) o ENVIA_API_TOKEN en Vercel.",
      );
    }
    const adapter = getCarrierProvider("envia_com", { apiToken: token });
    return {
      sync: (input) => adapter.sync(input),
      health: () => adapter.health(),
      connectMock: async () => {
        throw new IntegrationError("Conexión mock deshabilitada en modo live.");
      },
    };
  }
  if (provider === "flipy" && getIntegrationRuntimeMode() === "live") {
    const creds = resolveLiveFlipyCredentials(integration);
    if (!creds) {
      throw new IntegrationError(
        "Flipy live requiere FLIPY_PARTNER_API_KEY y tienda vinculada. Usa Conectar Flipy.",
      );
    }
    const adapter = getCarrierProvider("flipy", creds);
    return {
      sync: (input) => adapter.sync(input),
      health: () => adapter.health(),
      connectMock: async () => {
        throw new IntegrationError("Conexión mock deshabilitada en modo live.");
      },
    };
  }
  if (provider === "meta" && getIntegrationRuntimeMode() === "live") {
    const creds = resolveLiveMetaAdsCredentials(integration.settings, integration.metadata);
    if (!creds) {
      throw new IntegrationError(
        "Meta Ads live requiere META_ADS_ACCESS_TOKEN + META_AD_ACCOUNT_ID en Vercel, o ads_access_token + ad_account_id en settings de la integración.",
      );
    }
    const adapter = getAdsProvider("meta", creds);
    return {
      sync: (input) => adapter.sync(input),
      health: () => adapter.health(),
      connectMock: async () => {
        throw new IntegrationError("Conexión mock deshabilitada en modo live.");
      },
    };
  }
  if (provider === "tiktok" && getIntegrationRuntimeMode() === "live") {
    const creds = resolveLiveTikTokAdsCredentials(integration.settings, integration.metadata);
    if (!creds) {
      throw new IntegrationError(
        "TikTok Ads live requiere TIKTOK_ADS_ACCESS_TOKEN + TIKTOK_ADVERTISER_ID en Vercel, o ads_access_token + advertiser_id en settings de la integración.",
      );
    }
    const adapter = getAdsProvider("tiktok", creds);
    return {
      sync: (input) => adapter.sync(input),
      health: () => adapter.health(),
      connectMock: async () => {
        throw new IntegrationError("Conexión mock deshabilitada en modo live.");
      },
    };
  }
  if (provider === "whatsapp" && getIntegrationRuntimeMode() === "live") {
    const creds = resolveLiveWhatsAppCredentials(integration);
    if (!creds) {
      throw new IntegrationError(
        "WhatsApp live requiere token cifrado + phone_number_id (Conectar WhatsApp) o WHATSAPP_ACCESS_TOKEN + WHATSAPP_PHONE_NUMBER_ID en Vercel.",
      );
    }
    const adapter = getMessagingProvider("whatsapp", creds);
    return {
      sync: (input) => adapter.sync(input),
      health: () => adapter.health(),
      connectMock: async () => {
        throw new IntegrationError("Conexión mock deshabilitada en modo live.");
      },
    };
  }
  return resolveStoreProvider(provider);
}

function mapHealthStatus(status: ProviderHealthResult["status"]): HealthCheckStatus {
  if (status === "healthy") return "healthy";
  if (status === "degraded") return "degraded";
  return "down";
}

/**
 * Returns integrations for the given agency, optionally filtered by store.
 * agency_id is required on all integrations; store_id is nullable (agency-wide integrations have no store).
 */
export async function listIntegrations(
  client: DatabaseClient,
  agencyId: string,
  storeId?: string | null,
): Promise<IntegrationRow[]> {
  let query = client.from("integrations").select().eq("agency_id", requireValue(agencyId, "Agencia inválida."));
  if (storeId) query = query.eq("store_id", storeId);
  const result = await query.order("created_at", { ascending: false });
  throwQueryError(result.error);
  return result.data ?? [];
}

/**
 * Builds catalog + store integration overviews with a single health-check batch query (no N+1).
 */
export async function listIntegrationOverviews(
  client: DatabaseClient,
  agencyId: string,
  storeId: string,
  options?: { timeZone?: string; now?: Date },
): Promise<IntegrationOverviewItem[]> {
  const scope = assertStoreScope(agencyId, storeId);
  const timeZone = options?.timeZone?.trim() || "America/Lima";
  const now = options?.now ?? new Date();

  const integrations = await listIntegrations(client, scope.agencyId, scope.storeId);
  const byProvider = new Map<StoreIntegrationProvider, IntegrationRow>();
  for (const row of integrations) {
    if (!isStoreIntegrationProvider(row.provider)) continue;
    const existing = byProvider.get(row.provider);
    if (!existing) {
      byProvider.set(row.provider, row);
      continue;
    }
    // Prefer the newest non-disconnected row when duplicates exist.
    if (existing.status === "disconnected" && row.status !== "disconnected") {
      byProvider.set(row.provider, row);
    }
  }

  const integrationIds = [...byProvider.values()].map((row) => row.id);
  const latestHealthByIntegrationId = new Map<string, IntegrationHealthCheckRow>();

  if (integrationIds.length > 0) {
    const healthResult = await client
      .from("integration_health_checks")
      .select()
      .eq("agency_id", scope.agencyId)
      .eq("store_id", scope.storeId)
      .in("integration_id", integrationIds)
      .order("checked_at", { ascending: false });
    throwQueryError(healthResult.error);

    for (const health of healthResult.data ?? []) {
      if (!latestHealthByIntegrationId.has(health.integration_id)) {
        latestHealthByIntegrationId.set(health.integration_id, health);
      }
    }
  }

  const catalogOrder = INTEGRATION_CATALOG.map((entry) => entry.provider);
  const items: IntegrationOverviewItem[] = INTEGRATION_CATALOG.map((entry) => {
    const row = byProvider.get(entry.provider) ?? null;
    const healthRow = row ? latestHealthByIntegrationId.get(row.id) ?? null : null;
    const healthStatus = normalizeHealthStatus(healthRow?.status ?? null);
    const credentialExpiresAt = row
      ? getIntegrationCredentialExpiry(row.metadata, row.settings)
      : null;
    const persistedStatus = row?.status ?? null;
    const overviewStatus = deriveIntegrationOverviewStatus({
      persistedStatus,
      lastSuccessAt: row?.last_success_at ?? null,
      lastErrorAt: row?.last_error_at ?? null,
      latestHealthStatus: healthStatus,
    });

    const latestHealth =
      healthRow && healthStatus
        ? {
            status: healthStatus,
            checkedAt: healthRow.checked_at,
            latencyMs: healthRow.latency_ms,
            safeMessage: healthRow.safe_message,
          }
        : null;

    const demo =
      isDemoIntegrationMode() ||
      Boolean(
        row &&
          typeof row.metadata === "object" &&
          row.metadata !== null &&
          !Array.isArray(row.metadata) &&
          row.metadata.demo === true,
      );

    const base: IntegrationOverviewItem = {
      id: row?.id ?? null,
      provider: entry.provider,
      name: row?.display_name?.trim() || entry.name,
      kind: entry.kind,
      description: entry.description,
      connected:
        !!row && row.status !== "disconnected" && row.status !== "revoked",
      persistedStatus,
      overviewStatus,
      operationalMessage: "",
      lastSuccessAt: row?.last_success_at ?? null,
      lastErrorAt: row?.last_error_at ?? null,
      lastErrorMessage: row?.last_error_message ?? null,
      latestHealth,
      credentialExpiresAt,
      demo,
    };

    return {
      ...base,
      operationalMessage: getIntegrationOperationalMessage(
        { ...base, timeZone },
        now,
      ),
    };
  });

  return items.sort((a, b) => compareOverviewItems(a, b, catalogOrder));
}

export async function getByProvider(
  client: DatabaseClient,
  agencyId: string,
  storeId: string,
  provider: string,
): Promise<IntegrationRow | null> {
  const scope = assertStoreScope(agencyId, storeId);
  if (!isStoreIntegrationProvider(provider)) return null;
  const result = await client
    .from("integrations")
    .select()
    .eq("agency_id", scope.agencyId)
    .eq("store_id", scope.storeId)
    .eq("provider", provider)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  throwQueryError(result.error);
  return result.data;
}

export async function connectMock(
  client: DatabaseClient,
  input: {
    agencyId: string;
    storeId: string;
    provider: string;
    userId: string;
  },
): Promise<IntegrationRow> {
  const scope = assertStoreScope(input.agencyId, input.storeId);
  if (!isStoreIntegrationProvider(input.provider)) {
    throw new ValidationError("Proveedor de integración no soportado.");
  }
  if (!isDemoIntegrationMode()) {
    throw new IntegrationError(
      "En este entorno no se puede conectar el modo demo. Usá un entorno local con mocks activos, o esperá la conexión live del carrier.",
    );
  }

  const provider = resolveStoreProvider(input.provider);
  const connection = await provider.connectMock();
  if (!connection.ok) {
    throw new IntegrationError(connection.error.safeMessage);
  }

  const catalog = getCatalogEntry(input.provider);
  const now = new Date().toISOString();
  const existing = await getByProvider(client, scope.agencyId, scope.storeId, input.provider);
  const payload = {
    agency_id: scope.agencyId,
    store_id: scope.storeId,
    provider: input.provider as Enums<"integration_provider">,
    status: "connected" as const,
    display_name: connection.displayName || catalog?.name || input.provider,
    external_account_id: connection.externalAccountId,
    external_account_name: connection.displayName,
    secret_reference: connection.credentialRef.startsWith("mock:")
      ? connection.credentialRef
      : `mock:ref:${input.provider}`,
    scopes: ["mock"],
    metadata: { demo: true, mode: "mock" } as Json,
    settings: {} as Json,
    connected_at: now,
    connected_by: input.userId,
    last_error_at: null,
    last_error_message: null,
  };

  if (existing) {
    const result = await client
      .from("integrations")
      .update(payload)
      .eq("id", existing.id)
      .eq("store_id", scope.storeId)
      .eq("agency_id", scope.agencyId)
      .select()
      .single();
    throwQueryError(result.error);
    if (!result.data) throw new AppError("DATABASE_ERROR", 500, "No se pudo conectar la integración.");
    return result.data;
  }

  const result = await client.from("integrations").insert(payload).select().single();
  throwQueryError(result.error);
  if (!result.data) throw new AppError("DATABASE_ERROR", 500, "No se pudo conectar la integración.");
  return result.data;
}

export async function disconnect(
  client: DatabaseClient,
  agencyId: string,
  storeId: string,
  provider: string,
): Promise<IntegrationRow> {
  const existing = await getByProvider(client, agencyId, storeId, provider);
  if (!existing) throw new ValidationError("Integración no encontrada.");

  const now = new Date().toISOString();
  let metadata = (
    existing.metadata && typeof existing.metadata === "object" && !Array.isArray(existing.metadata)
      ? { ...(existing.metadata as Record<string, unknown>) }
      : {}
  ) as Record<string, unknown>;
  let settings = (
    existing.settings && typeof existing.settings === "object" && !Array.isArray(existing.settings)
      ? { ...(existing.settings as Record<string, unknown>) }
      : {}
  ) as Record<string, unknown>;

  if (provider === "shopify") {
    const shop = shopDomainFromIntegration(existing);
    if (shop && isEncryptedSecretRef(existing.secret_reference)) {
      try {
        const accessToken = await ensureShopifyAccessToken(client, existing, shop).catch(() =>
          unpackShopifyCredentials(existing.secret_reference!).access_token,
        );
        const unregistration = await unregisterShopifyOrderWebhooks(shop, accessToken);
        metadata = {
          ...metadata,
          webhooks: {
            unregistered_at: now,
            callback_uri: unregistration.callbackUri,
            unregister_results: unregistration.results,
          },
        };
        try {
          const scriptUnreg = await unregisterShopifyAttributionScriptTag(shop, accessToken);
          metadata = {
            ...metadata,
            attribution_script_tag: {
              unregistered_at: now,
              src: scriptUnreg.src,
              unregister_results: scriptUnreg.results,
            },
          };
        } catch (scriptErr) {
          metadata = {
            ...metadata,
            attribution_script_tag: {
              ...(typeof metadata.attribution_script_tag === "object" &&
              metadata.attribution_script_tag &&
              !Array.isArray(metadata.attribution_script_tag)
                ? (metadata.attribution_script_tag as Record<string, unknown>)
                : {}),
              unregistered_at: now,
              error:
                scriptErr instanceof Error
                  ? scriptErr.message.slice(0, 300)
                  : "No se pudo desregistrar ScriptTag de atribución.",
            },
          };
        }
      } catch (err) {
        metadata = {
          ...metadata,
          webhooks: {
            ...(typeof metadata.webhooks === "object" && metadata.webhooks && !Array.isArray(metadata.webhooks)
              ? (metadata.webhooks as Record<string, unknown>)
              : {}),
            unregistered_at: now,
            error:
              err instanceof Error
                ? err.message.slice(0, 300)
                : "No se pudieron desregistrar webhooks en Shopify.",
          },
        };
      }
    }

    delete settings.shop_domain;
    // Keep shop_domain in metadata for UX default on reconnect, but clear live store link.
    await client
      .from("stores")
      .update({ shopify_shop_domain: null, updated_at: now })
      .eq("id", storeId)
      .eq("agency_id", agencyId);
  }

  if (provider === "envia_com") {
    delete settings.token_fingerprint;
    delete settings.api_token;
    delete settings.access_token;
    delete settings.token;
  }

  if (provider === "flipy") {
    delete settings.origin_address;
    delete settings.origin_lat;
    delete settings.origin_lng;
    delete settings.flipy_tienda_id;
    delete settings.webhook_url;
    delete settings.webhook_secret_ref;
    delete settings.partner_key_fingerprint;
  }

  const result = await client
    .from("integrations")
    .update({
      status: "disconnected",
      secret_reference: null,
      last_error_at: null,
      last_error_message: null,
      metadata: metadata as Json,
      settings: settings as Json,
      updated_at: now,
    })
    .eq("id", existing.id)
    .eq("store_id", storeId)
    .eq("agency_id", agencyId)
    .select()
    .single();
  throwQueryError(result.error);
  if (!result.data) throw new AppError("DATABASE_ERROR", 500, "No se pudo desconectar la integración.");
  return result.data;
}

export async function reconnect(
  client: DatabaseClient,
  input: {
    agencyId: string;
    storeId: string;
    provider: string;
    userId: string;
  },
): Promise<IntegrationRow> {
  if (input.provider === "shopify" && getIntegrationRuntimeMode() === "live") {
    throw new IntegrationError(
      "En modo live, reconecta Shopify con OAuth (Conectar / Reautorizar Shopify), no con reconnect mock.",
    );
  }
  if (input.provider === "envia_com" && getIntegrationRuntimeMode() === "live") {
    throw new IntegrationError(
      "En modo live, actualiza Envia con el formulario de token (Conectar Envia), no con reconnect mock.",
    );
  }
  if (input.provider === "flipy" && getIntegrationRuntimeMode() === "live") {
    throw new IntegrationError(
      "En modo live, actualiza Flipy con el formulario Conectar Flipy, no con reconnect mock.",
    );
  }
  if (input.provider === "meta" && getIntegrationRuntimeMode() === "live") {
    return connectMetaAdsLive(client, {
      agencyId: input.agencyId,
      storeId: input.storeId,
      userId: input.userId,
    });
  }
  if (input.provider === "tiktok" && getIntegrationRuntimeMode() === "live") {
    return connectTikTokAdsLive(client, {
      agencyId: input.agencyId,
      storeId: input.storeId,
      userId: input.userId,
    });
  }
  return connectMock(client, input);
}

/**
 * Live Meta Ads connect (S16): creates/updates the integration row using
 * META_ADS_* env or integration settings. No OAuth UI — token lives in Vercel.
 */
export async function connectMetaAdsLive(
  client: DatabaseClient,
  input: {
    agencyId: string;
    storeId: string;
    userId: string;
  },
): Promise<IntegrationRow> {
  const scope = assertStoreScope(input.agencyId, input.storeId);
  const existing = await getByProvider(client, scope.agencyId, scope.storeId, "meta");
  const creds = resolveLiveMetaAdsCredentials(
    existing?.settings ?? null,
    existing?.metadata ?? null,
  );
  if (!creds) {
    throw new IntegrationError(
      "Meta Ads live requiere META_ADS_ACCESS_TOKEN + META_AD_ACCOUNT_ID en Vercel (o ads_access_token + ad_account_id en settings).",
    );
  }

  const now = new Date().toISOString();
  const catalog = getCatalogEntry("meta");
  const existingMeta =
    existing?.metadata && typeof existing.metadata === "object" && !Array.isArray(existing.metadata)
      ? (existing.metadata as Record<string, unknown>)
      : {};
  const backfillDone = existingMeta.ads_initial_backfill_done === true;
  const payload = {
    agency_id: scope.agencyId,
    store_id: scope.storeId,
    provider: "meta" as const,
    status: "connected" as const,
    display_name: catalog?.name || "Meta Ads",
    external_account_id: creds.adAccountId,
    external_account_name: creds.adAccountId,
    secret_reference: `env:meta-ads:${creds.source}`,
    scopes: ["ads_read"],
    metadata: {
      demo: false,
      mode: "live",
      credentials_source: creds.source,
      ad_account_id: creds.adAccountId,
      ads_initial_backfill_pending: !backfillDone,
      ads_initial_backfill_done: backfillDone,
    } as Json,
    settings: {
      ad_account_id: creds.adAccountId,
      currency: creds.currencyFallback,
    } as Json,
    connected_at: now,
    connected_by: input.userId,
    last_error_at: null,
    last_error_message: null,
  };

  if (existing) {
    const result = await client
      .from("integrations")
      .update(payload)
      .eq("id", existing.id)
      .eq("store_id", scope.storeId)
      .eq("agency_id", scope.agencyId)
      .select()
      .single();
    throwQueryError(result.error);
    if (!result.data) throw new AppError("DATABASE_ERROR", 500, "No se pudo conectar Meta Ads.");
    return result.data;
  }

  const result = await client.from("integrations").insert(payload).select().single();
  throwQueryError(result.error);
  if (!result.data) throw new AppError("DATABASE_ERROR", 500, "No se pudo conectar Meta Ads.");
  return result.data;
}

/**
 * Live TikTok Ads connect (S17): creates/updates the integration row using
 * TIKTOK_ADS_* env or integration settings. No OAuth UI — token lives in Vercel.
 */
export async function connectTikTokAdsLive(
  client: DatabaseClient,
  input: {
    agencyId: string;
    storeId: string;
    userId: string;
  },
): Promise<IntegrationRow> {
  const scope = assertStoreScope(input.agencyId, input.storeId);
  const existing = await getByProvider(client, scope.agencyId, scope.storeId, "tiktok");
  const creds = resolveLiveTikTokAdsCredentials(
    existing?.settings ?? null,
    existing?.metadata ?? null,
  );
  if (!creds) {
    throw new IntegrationError(
      "TikTok Ads live requiere TIKTOK_ADS_ACCESS_TOKEN + TIKTOK_ADVERTISER_ID en Vercel (o ads_access_token + advertiser_id en settings).",
    );
  }

  const now = new Date().toISOString();
  const catalog = getCatalogEntry("tiktok");
  const existingMeta =
    existing?.metadata && typeof existing.metadata === "object" && !Array.isArray(existing.metadata)
      ? (existing.metadata as Record<string, unknown>)
      : {};
  const backfillDone = existingMeta.ads_initial_backfill_done === true;
  const payload = {
    agency_id: scope.agencyId,
    store_id: scope.storeId,
    provider: "tiktok" as const,
    status: "connected" as const,
    display_name: catalog?.name || "TikTok Ads",
    external_account_id: creds.advertiserId,
    external_account_name: creds.advertiserId,
    secret_reference: `env:tiktok-ads:${creds.source}`,
    scopes: ["ads_read"],
    metadata: {
      demo: false,
      mode: "live",
      credentials_source: creds.source,
      advertiser_id: creds.advertiserId,
      ads_initial_backfill_pending: !backfillDone,
      ads_initial_backfill_done: backfillDone,
    } as Json,
    settings: {
      advertiser_id: creds.advertiserId,
      currency: creds.currencyFallback,
    } as Json,
    connected_at: now,
    connected_by: input.userId,
    last_error_at: null,
    last_error_message: null,
  };

  if (existing) {
    const result = await client
      .from("integrations")
      .update(payload)
      .eq("id", existing.id)
      .eq("store_id", scope.storeId)
      .eq("agency_id", scope.agencyId)
      .select()
      .single();
    throwQueryError(result.error);
    if (!result.data) throw new AppError("DATABASE_ERROR", 500, "No se pudo conectar TikTok Ads.");
    return result.data;
  }

  const result = await client.from("integrations").insert(payload).select().single();
  throwQueryError(result.error);
  if (!result.data) throw new AppError("DATABASE_ERROR", 500, "No se pudo conectar TikTok Ads.");
  return result.data;
}

/**
 * Live Envia.com connect: encrypt API token, store fingerprint for webhook tenant resolve.
 */
export async function connectEnviaLive(
  client: DatabaseClient,
  input: {
    agencyId: string;
    storeId: string;
    userId: string;
    apiToken: string;
    externalAccountId?: string | null;
  },
): Promise<IntegrationRow> {
  const scope = assertStoreScope(input.agencyId, input.storeId);
  const token = input.apiToken.trim();
  if (!token) throw new ValidationError("Token de Envia requerido.");

  let secretRef: string;
  try {
    secretRef = packEnviaApiToken(token);
  } catch {
    throw new IntegrationError(
      "ENCRYPTION_KEY no configurada. No se puede guardar el token de Envia de forma segura.",
    );
  }

  const fingerprint = fingerprintEnviaApiToken(token);
  const externalAccountId =
    input.externalAccountId?.trim() ||
    `envia:${fingerprint.slice(0, 12)}`;
  const now = new Date().toISOString();
  const existing = await getByProvider(client, scope.agencyId, scope.storeId, "envia_com");

  const settings = {
    ...(existing?.settings &&
    typeof existing.settings === "object" &&
    !Array.isArray(existing.settings)
      ? (existing.settings as Record<string, unknown>)
      : {}),
    token_fingerprint: fingerprint,
  } as Record<string, unknown>;
  delete settings.api_token;
  delete settings.access_token;
  delete settings.token;
  delete settings.ENVIA_API_TOKEN;

  const metadata = {
    ...(existing?.metadata &&
    typeof existing.metadata === "object" &&
    !Array.isArray(existing.metadata)
      ? (existing.metadata as Record<string, unknown>)
      : {}),
    mode: "live",
    demo: false,
  } as Record<string, unknown>;

  const payload = {
    agency_id: scope.agencyId,
    store_id: scope.storeId,
    provider: "envia_com" as const,
    status: "connected" as const,
    display_name: "Envia.com",
    external_account_id: externalAccountId,
    external_account_name: "Envia.com",
    secret_reference: secretRef,
    scopes: ["envia:api"],
    metadata: metadata as Json,
    settings: settings as Json,
    connected_at: now,
    connected_by: input.userId,
    last_error_at: null,
    last_error_message: null,
    last_success_at: now,
    updated_at: now,
  };

  if (existing) {
    const result = await client
      .from("integrations")
      .update(payload)
      .eq("id", existing.id)
      .eq("agency_id", scope.agencyId)
      .eq("store_id", scope.storeId)
      .select()
      .single();
    throwQueryError(result.error);
    if (!result.data) throw new AppError("DATABASE_ERROR", 500, "No se pudo actualizar Envia.");
    return result.data;
  }

  const result = await client.from("integrations").insert(payload).select().single();
  throwQueryError(result.error);
  if (!result.data) throw new AppError("DATABASE_ERROR", 500, "No se pudo conectar Envia.");
  return result.data;
}

/**
 * Sync contact email from Flipy Partner API into integrations.settings.email.
 * Flipy is source of truth when the profile endpoint returns contactEmail.
 */
export async function syncFlipyContactEmailFromPartner(
  client: DatabaseClient,
  input: {
    agencyId: string;
    storeId: string;
    integrationId: string;
    settings: unknown;
    externalAccountId?: string | null;
  },
): Promise<string | null> {
  const localEmail = readFlipyContactEmail(input.settings);
  if (!isFlipyConfigured()) return localEmail;

  const flipyTiendaId =
    readFlipyTiendaId(input.settings) ?? input.externalAccountId?.trim() ?? null;
  if (!flipyTiendaId) return localEmail;

  const env = getFlipyEnv();
  const partnerKey = env.partnerApiKey;
  if (!partnerKey) return localEmail;

  const flipyClient = createFlipyPartnerClient({
    baseUrl: env.apiBaseUrl,
    partnerKey,
    partnerId: env.partnerId,
    externalStoreId: input.storeId,
  });

  let remoteEmail: string | null = null;
  try {
    const profile = await flipyClient.getTiendaProfile(flipyTiendaId);
    remoteEmail = profile?.contactEmail?.trim() ?? null;
  } catch {
    return localEmail;
  }

  if (!remoteEmail) return localEmail;
  if (localEmail?.trim().toLowerCase() === remoteEmail.toLowerCase()) return localEmail;

  const base =
    input.settings && typeof input.settings === "object" && !Array.isArray(input.settings)
      ? (input.settings as Record<string, unknown>)
      : {};

  const result = await client
    .from("integrations")
    .update({
      settings: { ...base, email: remoteEmail } as Json,
      updated_at: new Date().toISOString(),
    })
    .eq("id", input.integrationId)
    .eq("agency_id", input.agencyId)
    .eq("store_id", input.storeId);
  throwQueryError(result.error);
  return remoteEmail;
}

/**
 * Live Flipy connect: provision partner tienda + register webhook.
 */
export async function connectFlipyLive(
  client: DatabaseClient,
  input: {
    agencyId: string;
    storeId: string;
    userId: string;
    agencySlug: string;
    storeSlug: string;
    nombre: string;
    ruc?: string | null;
    email?: string | null;
    telefono?: string | null;
    originAddress: string;
    originLat: number;
    originLng: number;
  },
): Promise<IntegrationRow> {
  const scope = assertStoreScope(input.agencyId, input.storeId);
  if (!isFlipyConfigured()) {
    throw new IntegrationError(
      "FLIPY_PARTNER_API_KEY no configurada en el servidor. Añádela en Vercel antes de conectar.",
    );
  }

  const { data: storeRow, error: storeError } = await client
    .from("stores")
    .select("settings")
    .eq("id", scope.storeId)
    .eq("agency_id", scope.agencyId)
    .single();
  if (storeError || !storeRow) {
    throw new ValidationError("No se pudo cargar la configuración de la tienda.");
  }

  const storeContact = readStoreContactEmail(storeRow.settings);
  const contactEmailVerified = isStoreContactEmailVerified(storeRow.settings);

  const existing = await getByProvider(client, scope.agencyId, scope.storeId, "flipy");
  const linkedTiendaId =
    readFlipyTiendaId(existing?.settings) ?? existing?.external_account_id?.trim() ?? null;

  if (!linkedTiendaId && !contactEmailVerified) {
    throw new ValidationError(
      "Verifica el correo operativo de la tienda en Configuración antes de conectar Flipy.",
    );
  }

  const nombre = input.nombre.trim();
  const originAddress = input.originAddress.trim();
  const contactEmail = contactEmailVerified
    ? (storeContact.contactEmail ?? "")
    : (input.email?.trim() ?? "");
  if (!nombre) throw new ValidationError("Nombre de tienda requerido.");
  if (!contactEmail) {
    throw new ValidationError("Email de contacto requerido (contactEmail en Partner API Flipy).");
  }
  if (contactEmailVerified && input.email?.trim()) {
    const submitted = input.email.trim().toLowerCase();
    if (submitted !== contactEmail.toLowerCase()) {
      throw new ValidationError(
        "El correo Flipy debe coincidir con el correo verificado de la tienda en Configuración.",
      );
    }
  }
  if (!originAddress) throw new ValidationError("Dirección de origen requerida.");
  if (!Number.isFinite(input.originLat) || !Number.isFinite(input.originLng)) {
    throw new ValidationError("Coordenadas de origen inválidas.");
  }

  const env = getFlipyEnv();
  const partnerKey = env.partnerApiKey!;
  let secretRef: string;
  try {
    secretRef = packFlipyPartnerKey(partnerKey);
  } catch {
    throw new IntegrationError(
      "ENCRYPTION_KEY no configurada. No se puede guardar la partner key de forma segura.",
    );
  }

  const webhookSecret = generateFlipyWebhookSecret();
  let webhookSecretRef: string;
  try {
    webhookSecretRef = packFlipyWebhookSecret(webhookSecret);
  } catch {
    throw new IntegrationError("No se pudo cifrar el secret del webhook Flipy.");
  }

  const webhookUrl = buildFlipyWebhookUrl(
    input.agencySlug,
    input.storeSlug,
    getPublicEnv().NEXT_PUBLIC_APP_URL,
  );

  const flipyClient = createFlipyPartnerClient({
    baseUrl: env.apiBaseUrl,
    partnerKey,
    partnerId: env.partnerId,
    externalStoreId: scope.storeId,
  });

  const profileInput = {
    nombre,
    contactEmail,
    ruc: input.ruc?.trim() || null,
    telefono: input.telefono?.trim() || null,
    originAddress,
    originLat: input.originLat,
    originLng: input.originLng,
  };

  const partnerTrust = contactEmailVerified
    ? buildStorePartnerEmailTrust({
        externalStoreId: scope.storeId,
        email: contactEmail,
        emailVerifiedAt: storeContact.contactEmailVerifiedAt,
      })
    : null;

  if (contactEmailVerified && !partnerTrust) {
    throw new IntegrationError(
      "PARTNER_EMAIL_ASSERTION_SECRET no configurada. Añádela en Vercel (debe coincidir con Flipy v0.2.1).",
    );
  }

  const provisionInput = {
    ...profileInput,
    webhookUrl,
    emailVerifiedAt: partnerTrust?.emailVerifiedAt ?? null,
    partnerEmailAssertion: partnerTrust?.partnerEmailAssertion ?? null,
  };

  const profileUpdateInput = {
    ...profileInput,
    emailVerifiedAt: partnerTrust?.emailVerifiedAt ?? null,
    partnerEmailAssertion: partnerTrust?.partnerEmailAssertion ?? null,
  };

  let tiendaId: string;
  if (linkedTiendaId) {
    tiendaId = linkedTiendaId;
    const existingSettings =
      existing?.settings && typeof existing.settings === "object" && !Array.isArray(existing.settings)
        ? (existing.settings as Record<string, unknown>)
        : {};
    const prevTelefono = String(existingSettings.telefono ?? "").trim();
    const nextTelefono = input.telefono?.trim() || "";
    const prevOriginAddress = String(existingSettings.origin_address ?? "").trim();
    const prevLat = Number(existingSettings.origin_lat);
    const prevLng = Number(existingSettings.origin_lng);
    const profileChanged =
      (readFlipyContactEmail(existing?.settings)?.trim().toLowerCase() ?? "") !==
        contactEmail.toLowerCase() ||
      (existing?.display_name?.trim() ?? "") !== nombre ||
      prevOriginAddress !== originAddress ||
      prevTelefono !== nextTelefono ||
      (Number.isFinite(prevLat) ? prevLat : null) !== input.originLat ||
      (Number.isFinite(prevLng) ? prevLng : null) !== input.originLng;

    if (profileChanged) {
      try {
        await flipyClient.updateTiendaProfile(linkedTiendaId, profileUpdateInput);
      } catch {
        // Best-effort: persist locally even if Partner API update fails.
      }
    }
  } else {
    const provisioned = await flipyClient.provisionTienda(
      provisionInput,
      `codtracked:store:${scope.storeId}`,
    );
    tiendaId = provisioned.tiendaId;
  }

  try {
    await flipyClient.registerWebhook(tiendaId, {
      webhookUrl,
      webhookSecret,
    });
  } catch (error) {
    throw new IntegrationError(
      error instanceof Error
        ? linkedTiendaId
          ? `Webhook Flipy falló: ${error.message}`
          : `Tienda provisionada pero webhook falló: ${error.message}`
        : linkedTiendaId
          ? "No se pudo actualizar el webhook Flipy."
          : "Tienda provisionada pero webhook falló.",
    );
  }

  const fingerprint = fingerprintFlipyPartnerKey(partnerKey);
  const now = new Date().toISOString();

  const settings = {
    ...(existing?.settings &&
    typeof existing.settings === "object" &&
    !Array.isArray(existing.settings)
      ? (existing.settings as Record<string, unknown>)
      : {}),
    origin_address: originAddress,
    origin_lat: input.originLat,
    origin_lng: input.originLng,
    flipy_tienda_id: tiendaId,
    webhook_url: webhookUrl,
    webhook_secret_ref: webhookSecretRef,
    partner_key_fingerprint: fingerprint,
    ruc: input.ruc?.trim() || null,
    email: contactEmail,
    telefono: input.telefono?.trim() || null,
  } as Record<string, unknown>;

  const metadata = {
    ...(existing?.metadata &&
    typeof existing.metadata === "object" &&
    !Array.isArray(existing.metadata)
      ? (existing.metadata as Record<string, unknown>)
      : {}),
    mode: "live",
    demo: false,
    embed_origin: env.embedOrigin,
  } as Record<string, unknown>;

  const payload = {
    agency_id: scope.agencyId,
    store_id: scope.storeId,
    provider: "flipy" as const,
    status: "connected" as const,
    display_name: nombre,
    external_account_id: tiendaId,
    external_account_name: "Flipy",
    secret_reference: secretRef,
    scopes: ["flipy:partner"],
    metadata: metadata as Json,
    settings: settings as Json,
    connected_at: now,
    connected_by: input.userId,
    last_error_at: null,
    last_error_message: null,
    last_success_at: now,
    updated_at: now,
  };

  if (existing) {
    const result = await client
      .from("integrations")
      .update(payload)
      .eq("id", existing.id)
      .eq("agency_id", scope.agencyId)
      .eq("store_id", scope.storeId)
      .select()
      .single();
    throwQueryError(result.error);
    if (!result.data) throw new AppError("DATABASE_ERROR", 500, "No se pudo actualizar Flipy.");
    await ensureFlipyAutomationRules({
      admin: client,
      agencyId: scope.agencyId,
      storeId: scope.storeId,
      userId: input.userId,
    });
    return result.data;
  }

  const result = await client.from("integrations").insert(payload).select().single();
  throwQueryError(result.error);
  if (!result.data) throw new AppError("DATABASE_ERROR", 500, "No se pudo conectar Flipy.");
  await ensureFlipyAutomationRules({
    admin: client,
    agencyId: scope.agencyId,
    storeId: scope.storeId,
    userId: input.userId,
  });
  return result.data;
}

export async function connectWhatsAppLive(
  client: DatabaseClient,
  input: {
    agencyId: string;
    storeId: string;
    userId: string;
    accessToken: string;
    phoneNumberId: string;
    businessAccountId?: string | null;
    confirmationTemplateName?: string | null;
    confirmationTemplateLanguage?: string | null;
  },
): Promise<IntegrationRow> {
  const scope = assertStoreScope(input.agencyId, input.storeId);
  const accessToken = input.accessToken.trim();
  const phoneNumberId = input.phoneNumberId.trim();
  if (!accessToken) throw new ValidationError("Access token de WhatsApp requerido.");
  if (!phoneNumberId) throw new ValidationError("Phone number ID de WhatsApp requerido.");

  let secretRef: string;
  try {
    secretRef = packWhatsAppAccessToken(accessToken);
  } catch {
    throw new IntegrationError(
      "ENCRYPTION_KEY no configurada. No se puede guardar el token de WhatsApp de forma segura.",
    );
  }

  const envDefaults = getWhatsAppEnv();
  const probe = createLiveWhatsAppMessagingProvider("whatsapp", {
    accessToken,
    phoneNumberId,
    businessAccountId: input.businessAccountId?.trim() || envDefaults.businessAccountId,
    apiVersion: envDefaults.apiVersion,
    confirmationTemplateName: input.confirmationTemplateName?.trim() || null,
    confirmationTemplateLanguage: input.confirmationTemplateLanguage?.trim() || "es",
    source: "integration",
  });
  const health = await probe.health();
  if (health.status === "unhealthy") {
    throw new IntegrationError(
      health.message || "WhatsApp Cloud API rechazó las credenciales. Revisa token y phone_number_id.",
    );
  }

  const now = new Date().toISOString();
  const existing = await getByProvider(client, scope.agencyId, scope.storeId, "whatsapp");

  const settings = {
    ...(existing?.settings &&
    typeof existing.settings === "object" &&
    !Array.isArray(existing.settings)
      ? (existing.settings as Record<string, unknown>)
      : {}),
    phone_number_id: phoneNumberId,
    ...(input.businessAccountId?.trim()
      ? { business_account_id: input.businessAccountId.trim() }
      : {}),
    ...(input.confirmationTemplateName?.trim()
      ? { confirmation_template_name: input.confirmationTemplateName.trim() }
      : {}),
    confirmation_template_language: input.confirmationTemplateLanguage?.trim() || "es",
  } as Record<string, unknown>;
  delete settings.access_token;
  delete settings.whatsapp_access_token;
  delete settings.WHATSAPP_ACCESS_TOKEN;

  const metadata = {
    ...(existing?.metadata &&
    typeof existing.metadata === "object" &&
    !Array.isArray(existing.metadata)
      ? (existing.metadata as Record<string, unknown>)
      : {}),
    mode: "live",
    demo: false,
  } as Record<string, unknown>;

  const payload = {
    agency_id: scope.agencyId,
    store_id: scope.storeId,
    provider: "whatsapp" as const,
    status: "connected" as const,
    display_name: "WhatsApp Business",
    external_account_id: phoneNumberId,
    external_account_name: "WhatsApp Cloud API",
    secret_reference: secretRef,
    scopes: ["whatsapp_business_messaging", "whatsapp_business_management"],
    metadata: metadata as Json,
    settings: settings as Json,
    connected_at: now,
    connected_by: input.userId,
    last_error_at: null,
    last_error_message: null,
    last_success_at: now,
    updated_at: now,
  };

  if (existing) {
    const result = await client
      .from("integrations")
      .update(payload)
      .eq("id", existing.id)
      .eq("agency_id", scope.agencyId)
      .eq("store_id", scope.storeId)
      .select()
      .single();
    throwQueryError(result.error);
    if (!result.data) throw new AppError("DATABASE_ERROR", 500, "No se pudo actualizar WhatsApp.");
    return result.data;
  }

  const result = await client.from("integrations").insert(payload).select().single();
  throwQueryError(result.error);
  if (!result.data) throw new AppError("DATABASE_ERROR", 500, "No se pudo conectar WhatsApp.");
  return result.data;
}

/** Connect WhatsApp using env defaults when token/phone are only in Vercel. */
export async function connectWhatsAppLiveFromEnv(
  client: DatabaseClient,
  input: { agencyId: string; storeId: string; userId: string },
): Promise<IntegrationRow> {
  const fromEnv = readWhatsAppCredentialsFromEnv();
  if (!fromEnv) {
    throw new IntegrationError(
      "WhatsApp live requiere WHATSAPP_ACCESS_TOKEN + WHATSAPP_PHONE_NUMBER_ID en Vercel, o Conectar con token + phone_number_id.",
    );
  }
  return connectWhatsAppLive(client, {
    agencyId: input.agencyId,
    storeId: input.storeId,
    userId: input.userId,
    accessToken: fromEnv.accessToken,
    phoneNumberId: fromEnv.phoneNumberId,
    businessAccountId: fromEnv.businessAccountId,
    confirmationTemplateName: fromEnv.confirmationTemplateName,
    confirmationTemplateLanguage: fromEnv.confirmationTemplateLanguage,
  });
}

export async function testConnection(
  client: DatabaseClient,
  agencyId: string,
  storeId: string,
  provider: string,
): Promise<IntegrationHealthCheckRow> {
  const scope = assertStoreScope(agencyId, storeId);
  const integration = await getByProvider(client, scope.agencyId, scope.storeId, provider);
  if (!integration) throw new ValidationError("Integración no encontrada.");
  if (integration.status === "disconnected" || integration.status === "revoked") {
    throw new ValidationError("La integración está desconectada.");
  }

  const adapter = await resolveStoreProviderForIntegration(provider, integration);
  const health = await adapter.health();
  const status = mapHealthStatus(health.status);
  // Writes via service role after caller already authorized integrations.manage.
  const admin = createAdminClient();
  const result = await admin
    .from("integration_health_checks")
    .insert({
      agency_id: scope.agencyId,
      store_id: scope.storeId,
      integration_id: integration.id,
      status,
      latency_ms: health.latencyMs,
      checked_at: health.checkedAt,
      safe_message: health.message,
      details: { demo: health.demo, mode: health.mode } as Json,
    })
    .select()
    .single();
  throwQueryError(result.error);
  if (!result.data) throw new AppError("DATABASE_ERROR", 500, "No se pudo registrar la prueba de conexión.");

  const integrationPatch =
    status === "healthy"
      ? {
          status: "connected" as const,
          last_success_at: health.checkedAt,
          last_error_at: null,
          last_error_message: null,
        }
      : {
          status: (status === "degraded" ? "degraded" : "error") as Enums<"integration_status">,
          last_error_at: health.checkedAt,
          last_error_message: health.message,
        };

  await admin
    .from("integrations")
    .update(integrationPatch)
    .eq("id", integration.id)
    .eq("store_id", scope.storeId);

  return result.data;
}

async function runSync(
  client: DatabaseClient,
  input: {
    agencyId: string;
    storeId: string;
    provider: string;
    userId?: string | null;
    syncType: SyncType;
    triggerSource?: "manual" | "scheduled";
  },
): Promise<SyncRunRow> {
  const scope = assertStoreScope(input.agencyId, input.storeId);
  const integration = await getByProvider(client, scope.agencyId, scope.storeId, input.provider);
  if (!integration) throw new ValidationError("Integración no encontrada.");
  if (integration.status === "disconnected" || integration.status === "revoked") {
    throw new ValidationError("La integración está desconectada.");
  }

  // Sync row/item writes use service role after the caller authorized integrations.manage.
  const db = createAdminClient();
  const startedAt = new Date().toISOString();
  const runtimeMode = getIntegrationRuntimeMode();
  const triggerSource = input.triggerSource ?? "manual";
  const insertRun = await db
    .from("sync_runs")
    .insert({
      agency_id: scope.agencyId,
      store_id: scope.storeId,
      integration_id: integration.id,
      provider: input.provider,
      sync_type: input.syncType,
      trigger_source: triggerSource,
      status: "running",
      started_at: startedAt,
      created_by: input.userId ?? null,
      metadata: {
        demo: runtimeMode === "mock",
        mode: runtimeMode,
        trigger: triggerSource,
      } as Json,
    })
    .select()
    .single();
  throwQueryError(insertRun.error);
  if (!insertRun.data) throw new AppError("DATABASE_ERROR", 500, "No se pudo iniciar la sincronización.");

  const run = insertRun.data;
  const syncKind = input.syncType === "backfill" ? "historical" : "incremental";

  try {
    const adapter = await resolveStoreProviderForIntegration(input.provider, integration);
    const syncResult = await adapter.sync({ kind: syncKind });
    const finishedAt = new Date().toISOString();

    if (!syncResult.ok) {
      const failed = await db
        .from("sync_runs")
        .update({
          status: "failed",
          finished_at: finishedAt,
          error_code: syncResult.error.code,
          error_message: syncResult.error.safeMessage,
          failed_total: 1,
        })
        .eq("id", run.id)
        .eq("store_id", scope.storeId)
        .select()
        .single();
      throwQueryError(failed.error);

      await db
        .from("integrations")
        .update({
          status: "error",
          last_error_at: finishedAt,
          last_error_message: syncResult.error.safeMessage,
        })
        .eq("id", integration.id)
        .eq("store_id", scope.storeId);

      if (!failed.data) throw new IntegrationError(syncResult.error.safeMessage);
      return failed.data;
    }

    const liveEnqueues = syncResult.enqueues ?? [];
    const items: Array<{
      sync_run_id: string;
      entity_type: string;
      external_id: string;
      status: string;
      action: string;
      metadata: Json;
    }> = [];
    const entityType = getCatalogEntry(input.provider)?.kind ?? "integration";
    // sync_run_items.status CHECK: created | updated | skipped | failed | processed
    if (liveEnqueues.length) {
      for (const item of liveEnqueues.slice(0, 40)) {
        const itemStatus =
          item.action === "created" || item.action === "updated" || item.action === "skipped"
            ? item.action
            : "processed";
        items.push({
          sync_run_id: run.id,
          entity_type: entityType,
          external_id: item.externalId,
          status: itemStatus,
          action: item.action,
          metadata: { demo: false, mode: "live" } as Json,
        });
      }
    } else {
      for (let i = 0; i < Math.min(syncResult.inserted, 5); i += 1) {
        items.push({
          sync_run_id: run.id,
          entity_type: entityType,
          external_id: `mock-${input.provider}-${i + 1}`,
          status: "created",
          action: "created",
          metadata: { demo: true } as Json,
        });
      }
      for (let i = 0; i < Math.min(syncResult.updated, 3); i += 1) {
        items.push({
          sync_run_id: run.id,
          entity_type: entityType,
          external_id: `mock-${input.provider}-upd-${i + 1}`,
          status: "updated",
          action: "updated",
          metadata: { demo: true } as Json,
        });
      }
      for (let i = 0; i < Math.min(syncResult.duplicates, 2); i += 1) {
        items.push({
          sync_run_id: run.id,
          entity_type: entityType,
          external_id: `mock-${input.provider}-dup-${i + 1}`,
          status: "skipped",
          action: "skipped",
          metadata: { demo: true, reason: "duplicate" } as Json,
        });
      }
    }
    if (items.length) {
      const itemsResult = await db.from("sync_run_items").insert(items);
      throwQueryError(itemsResult.error);
    }

    // Enqueue domain jobs via service role (processor claim/write path).
    // Live adapters that return empty enqueues must NOT fall back to mock specs.
    const enqueueSpecs = liveEnqueues.length
      ? liveEnqueues.map((e) => ({
          eventType: e.eventType,
          jobType: e.jobType,
          action: e.action,
          payload: e.payload as Json,
        }))
      : runtimeMode === "live"
        ? []
        : buildSyncEnqueueSpecs({
            provider: input.provider,
            syncRunId: run.id,
            inserted: syncResult.inserted,
            updated: syncResult.updated,
          });
    if (enqueueSpecs.length) {
      for (let i = 0; i < enqueueSpecs.length; i += 1) {
        const spec = enqueueSpecs[i]!;
        await enqueueRawEventAndJob(db, {
          agencyId: scope.agencyId,
          storeId: scope.storeId,
          provider: input.provider as Enums<"integration_provider">,
          integrationId: integration.id,
          eventType: spec.eventType,
          jobType: spec.jobType,
          idempotencyKey: `${run.id}:${spec.jobType}:${i + 1}`,
          correlationId: run.id,
          externalEventId: `${run.id}:${i + 1}`,
          payload: {
            ...(typeof spec.payload === "object" && spec.payload && !Array.isArray(spec.payload)
              ? spec.payload
              : {}),
            sync_run_id: run.id,
          } as Json,
        });
      }
    }

    const completed = await db
      .from("sync_runs")
      .update({
        status: "completed",
        finished_at: finishedAt,
        cursor_after: syncResult.nextCursor,
        received_total: syncResult.processed,
        created_total: syncResult.inserted,
        updated_total: syncResult.updated,
        skipped_total: syncResult.duplicates,
        failed_total: 0,
        metadata: {
          demo: syncResult.demo,
          mode: syncResult.mode,
          durationMs: syncResult.durationMs,
          enqueuedJobs: enqueueSpecs.length,
        } as Json,
      })
      .eq("id", run.id)
      .eq("store_id", scope.storeId)
      .select()
      .single();
    throwQueryError(completed.error);

    const clearAdsInitialBackfill =
      input.syncType === "backfill" &&
      (input.provider === "meta" || input.provider === "tiktok");
    const clearShopifyInitialBackfill =
      input.syncType === "backfill" && input.provider === "shopify";

    const prevMeta =
      integration.metadata &&
      typeof integration.metadata === "object" &&
      !Array.isArray(integration.metadata)
        ? (integration.metadata as Record<string, unknown>)
        : {};

    await db
      .from("integrations")
      .update({
        status: "connected",
        last_success_at: finishedAt,
        last_error_at: null,
        last_error_message: null,
        ...(clearAdsInitialBackfill
          ? {
              metadata: {
                ...prevMeta,
                ads_initial_backfill_pending: false,
                ads_initial_backfill_done: true,
              } as Json,
            }
          : clearShopifyInitialBackfill
            ? {
                metadata: {
                  ...prevMeta,
                  shopify_initial_backfill_pending: false,
                  shopify_initial_backfill_done: true,
                  shopify_backfill_version: SHOPIFY_BACKFILL_VERSION,
                } as Json,
              }
            : {}),
      })
      .eq("id", integration.id)
      .eq("store_id", scope.storeId);

    if (!completed.data) throw new AppError("DATABASE_ERROR", 500, "No se pudo completar la sincronización.");
    return completed.data;
  } catch (error) {
    const finishedAt = new Date().toISOString();
    const safeMessage =
      error instanceof AppError
        ? error.safeMessage
        : error instanceof Error
          ? error.message.slice(0, 300)
          : "No se pudo completar la sincronización.";
    await db
      .from("sync_runs")
      .update({
        status: "failed",
        finished_at: finishedAt,
        error_code: error instanceof AppError ? error.code : "SYNC_FAILED",
        error_message: safeMessage,
        failed_total: 1,
      })
      .eq("id", run.id)
      .eq("store_id", scope.storeId);
    await db
      .from("integrations")
      .update({
        status: "error",
        last_error_at: finishedAt,
        last_error_message: safeMessage,
      })
      .eq("id", integration.id)
      .eq("store_id", scope.storeId);
    if (error instanceof AppError) throw error;
    throw new IntegrationError(safeMessage);
  }
}

export async function syncNow(
  client: DatabaseClient,
  input: { agencyId: string; storeId: string; provider: string; userId: string },
): Promise<SyncRunRow> {
  return runSync(client, { ...input, syncType: "incremental", triggerSource: "manual" });
}

export async function backfill(
  client: DatabaseClient,
  input: { agencyId: string; storeId: string; provider: string; userId: string },
): Promise<SyncRunRow> {
  return runSync(client, { ...input, syncType: "backfill", triggerSource: "manual" });
}

/** Cron / worker path: no actor, trigger_source=scheduled. */
export async function scheduledAdsSync(
  client: DatabaseClient,
  input: {
    agencyId: string;
    storeId: string;
    provider: "meta" | "tiktok";
    syncType: "incremental" | "backfill";
  },
): Promise<SyncRunRow> {
  return runSync(client, {
    agencyId: input.agencyId,
    storeId: input.storeId,
    provider: input.provider,
    syncType: input.syncType,
    userId: null,
    triggerSource: "scheduled",
  });
}

/** Cron / worker path for Shopify order reconcile. */
export async function scheduledShopifySync(
  client: DatabaseClient,
  input: {
    agencyId: string;
    storeId: string;
    syncType: "incremental" | "backfill";
  },
): Promise<SyncRunRow> {
  return runSync(client, {
    agencyId: input.agencyId,
    storeId: input.storeId,
    provider: "shopify",
    syncType: input.syncType,
    userId: null,
    triggerSource: "scheduled",
  });
}

export async function listSyncRuns(
  client: DatabaseClient,
  agencyId: string,
  storeId: string,
  options: { integrationId?: string; provider?: string; limit?: number } = {},
): Promise<SyncRunRow[]> {
  const scope = assertStoreScope(agencyId, storeId);
  let query = client
    .from("sync_runs")
    .select()
    .eq("agency_id", scope.agencyId)
    .eq("store_id", scope.storeId)
    .order("created_at", { ascending: false })
    .limit(options.limit ?? 25);
  if (options.integrationId) query = query.eq("integration_id", options.integrationId);
  if (options.provider) query = query.eq("provider", options.provider);
  const result = await query;
  throwQueryError(result.error);
  return result.data ?? [];
}

export async function getSyncRun(
  client: DatabaseClient,
  agencyId: string,
  storeId: string,
  runId: string,
): Promise<{ run: SyncRunRow; items: SyncRunItemRow[] } | null> {
  const scope = assertStoreScope(agencyId, storeId);
  const runResult = await client
    .from("sync_runs")
    .select()
    .eq("id", requireValue(runId, "Ejecución inválida."))
    .eq("agency_id", scope.agencyId)
    .eq("store_id", scope.storeId)
    .maybeSingle();
  throwQueryError(runResult.error);
  if (!runResult.data) return null;

  const itemsResult = await client
    .from("sync_run_items")
    .select()
    .eq("sync_run_id", runResult.data.id)
    .order("created_at", { ascending: true });
  throwQueryError(itemsResult.error);

  return { run: runResult.data, items: itemsResult.data ?? [] };
}

export async function latestHealth(
  client: DatabaseClient,
  agencyId: string,
  storeId: string,
  integrationId: string,
): Promise<IntegrationHealthCheckRow | null> {
  const scope = assertStoreScope(agencyId, storeId);
  const result = await client
    .from("integration_health_checks")
    .select()
    .eq("agency_id", scope.agencyId)
    .eq("store_id", scope.storeId)
    .eq("integration_id", requireValue(integrationId, "Integración inválida."))
    .order("checked_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  throwQueryError(result.error);
  return result.data;
}
