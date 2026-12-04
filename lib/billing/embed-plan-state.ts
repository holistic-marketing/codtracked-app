/**
 * Pure helpers for the Shopify embed plan CTA (App Pricing).
 * Soft gate: connector/orders stay visible; CTA sends merchants to Shopify's hosted plans.
 */

export type EmbedPlanStatus =
  | "none"
  | "trialing"
  | "active"
  | "past_due"
  | "cancelled"
  | "expired"
  | "paused";

export type EmbedPlanStateInput = {
  subscriptionStatus: string | null | undefined;
  planName: string | null | undefined;
  planCode: string | null | undefined;
  pricingPlansUrl: string | null | undefined;
  /** Shopify ends the plan at the end of the cycle (cancellation or uninstall). */
  cancelAtPeriodEnd?: boolean | null;
  /** End of the billing cycle Shopify reports for the current plan. */
  periodEnd?: string | null;
  /** Plan Shopify switches to at the end of the cycle (deferred downgrade). */
  pendingPlanName?: string | null;
  pendingPlanCode?: string | null;
};

export type EmbedPlanState = {
  status: EmbedPlanStatus;
  planName: string | null;
  planCode: string | null;
  pricingPlansUrl: string | null;
  /** Primary CTA when the merchant still needs to pick/approve a plan. */
  showPlanCta: boolean;
  planCtaLabel: string;
  /** Secondary control when a Shopify plan is already active. */
  showManagePlan: boolean;
  managePlanLabel: string;
  statusLabel: string;
  billingNote: string;
  pendingPlanName: string | null;
  pendingPlanCode: string | null;
  /** Plan change or cancellation Shopify applies at the end of the cycle, in plain words. */
  changeNote: string | null;
};

const PERIOD_END_FORMAT = new Intl.DateTimeFormat("es-PE", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "America/Lima",
});

function periodEndLabel(raw: string | null | undefined): string | null {
  const time = raw ? Date.parse(raw) : Number.NaN;
  return Number.isFinite(time) ? PERIOD_END_FORMAT.format(new Date(time)) : null;
}

function changeNoteFor(input: {
  hasPaidLike: boolean;
  planName: string | null;
  pendingPlanName: string | null;
  cancelAtPeriodEnd: boolean;
  periodEnd: string | null;
}): string | null {
  if (!input.hasPaidLike) return null;
  const when = input.periodEnd ? `el ${input.periodEnd}` : "al final del ciclo de facturación";
  if (input.pendingPlanName) {
    const until = input.planName ? ` Hasta entonces sigues con ${input.planName}.` : "";
    return `Cambia a ${input.pendingPlanName} ${when}.${until}`;
  }
  if (input.cancelAtPeriodEnd) {
    return `Tu plan termina ${when}. Elige un plan para seguir usando CODTracked después.`;
  }
  return null;
}

function normalizeStatus(raw: string | null | undefined): EmbedPlanStatus {
  switch ((raw ?? "").trim().toLowerCase()) {
    case "trialing":
      return "trialing";
    case "active":
      return "active";
    case "past_due":
      return "past_due";
    case "cancelled":
      return "cancelled";
    case "expired":
      return "expired";
    case "paused":
      return "paused";
    default:
      return "none";
  }
}

export function resolveEmbedPlanState(input: EmbedPlanStateInput): EmbedPlanState {
  const status = normalizeStatus(input.subscriptionStatus);
  const pricingPlansUrl = input.pricingPlansUrl?.trim() || null;
  const planName = input.planName?.trim() || null;
  const planCode = input.planCode?.trim() || null;
  const hasPaidLike = status === "active" || status === "trialing";
  const canOpenPlans = Boolean(pricingPlansUrl);
  const pendingPlanCode = input.pendingPlanCode?.trim() || null;
  const pendingPlanName = pendingPlanCode ? input.pendingPlanName?.trim() || pendingPlanCode : null;

  const statusLabel =
    status === "trialing"
      ? planName
        ? `Prueba · ${planName}`
        : "Prueba activa"
      : status === "active"
        ? planName
          ? `Plan ${planName}`
          : "Plan activo"
        : status === "past_due"
          ? "Pago pendiente"
          : status === "cancelled" || status === "expired"
            ? "Sin plan activo"
            : status === "paused"
              ? "Plan pausado"
              : "Sin plan";

  return {
    status,
    planName,
    planCode,
    pricingPlansUrl,
    showPlanCta: canOpenPlans && !hasPaidLike,
    planCtaLabel:
      status === "past_due"
        ? "Actualizar plan en Shopify"
        : status === "cancelled" || status === "expired" || status === "paused"
          ? "Reactivar plan"
          : "Elegir plan",
    showManagePlan: canOpenPlans && hasPaidLike,
    managePlanLabel: "Administrar plan",
    statusLabel,
    billingNote: canOpenPlans
      ? "Los planes se eligen y cobran en tu factura de Shopify. No hay checkout de tarjeta dentro de esta app."
      : "Configura SHOPIFY_APP_HANDLE para ofrecer planes en Shopify.",
    pendingPlanName,
    pendingPlanCode,
    changeNote: changeNoteFor({
      hasPaidLike,
      planName,
      pendingPlanName,
      cancelAtPeriodEnd: Boolean(input.cancelAtPeriodEnd),
      periodEnd: periodEndLabel(input.periodEnd),
    }),
  };
}

/** Plan the merchant just approved on Shopify's pricing page (welcome link `plan_handle`). */
export type EmbedPlanChange = {
  handle: string;
  planCode: string | null;
  /** True once Shopify reports that plan, now or from the end of the cycle. */
  applied: boolean;
  /** Shopify confirmed the plan but switches to it at the end of the cycle. */
  deferred: boolean;
};

export function embedPlanChange(
  planHandle: string | null | undefined,
  billing: Pick<EmbedPlanState, "status" | "planCode" | "pendingPlanCode">,
  toPlanCode: (handle: string) => string | null,
): EmbedPlanChange | null {
  const handle = planHandle?.trim();
  if (!handle) return null;
  const planCode = toPlanCode(handle);
  const active = billing.status === "active" || billing.status === "trialing";
  const current = Boolean(planCode) && billing.planCode === planCode;
  const deferred = Boolean(planCode) && !current && billing.pendingPlanCode === planCode;
  return { handle, planCode, applied: active && (current || deferred), deferred: active && deferred };
}

/** True when the welcome redirect from App Pricing includes a plan handle. */
export function embedWelcomePlanHandle(
  search: string | URLSearchParams | null | undefined,
): string | null {
  if (!search) return null;
  const params =
    typeof search === "string"
      ? new URLSearchParams(search.startsWith("?") ? search.slice(1) : search)
      : search;
  const handle = params.get("plan_handle")?.trim() || params.get("planHandle")?.trim();
  return handle || null;
}
