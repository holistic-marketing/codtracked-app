import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  embedPlanChange,
  embedWelcomePlanHandle,
  resolveEmbedPlanState,
} from "@/lib/billing/embed-plan-state";

describe("embed plan state", () => {
  const pricing =
    "https://admin.shopify.com/store/demo/charges/codtracked/pricing_plans";

  it("shows choose-plan CTA when there is no subscription", () => {
    const state = resolveEmbedPlanState({
      subscriptionStatus: null,
      planName: null,
      planCode: null,
      pricingPlansUrl: pricing,
    });
    assert.equal(state.showPlanCta, true);
    assert.equal(state.showManagePlan, false);
    assert.equal(state.planCtaLabel, "Elegir plan");
    assert.match(state.billingNote, /factura de Shopify/);
  });

  it("shows manage plan when trialing or active", () => {
    const trial = resolveEmbedPlanState({
      subscriptionStatus: "trialing",
      planName: "Starter",
      planCode: "starter",
      pricingPlansUrl: pricing,
    });
    assert.equal(trial.showPlanCta, false);
    assert.equal(trial.showManagePlan, true);
    assert.equal(trial.statusLabel, "Prueba · Starter");

    const active = resolveEmbedPlanState({
      subscriptionStatus: "active",
      planName: "Growth",
      planCode: "growth",
      pricingPlansUrl: pricing,
    });
    assert.equal(active.showPlanCta, false);
    assert.equal(active.showManagePlan, true);
    assert.equal(active.statusLabel, "Plan Growth");
  });

  it("hides CTAs when pricing URL is unavailable", () => {
    const state = resolveEmbedPlanState({
      subscriptionStatus: null,
      planName: null,
      planCode: null,
      pricingPlansUrl: null,
    });
    assert.equal(state.showPlanCta, false);
    assert.equal(state.showManagePlan, false);
  });

  it("explains a downgrade Shopify applies at the end of the cycle", () => {
    const state = resolveEmbedPlanState({
      subscriptionStatus: "active",
      planName: "Scale",
      planCode: "scale",
      pricingPlansUrl: pricing,
      periodEnd: "2026-12-31T15:00:00Z",
      pendingPlanName: "Growth",
      pendingPlanCode: "growth",
    });
    assert.equal(state.statusLabel, "Plan Scale");
    assert.equal(state.pendingPlanCode, "growth");
    assert.equal(state.changeNote, "Cambia a Growth el 31 de diciembre de 2026. Hasta entonces sigues con Scale.");
  });

  it("explains a scheduled cancellation", () => {
    const state = resolveEmbedPlanState({
      subscriptionStatus: "active",
      planName: "Scale",
      planCode: "scale",
      pricingPlansUrl: pricing,
      cancelAtPeriodEnd: true,
      periodEnd: null,
    });
    assert.match(state.changeNote ?? "", /^Tu plan termina al final del ciclo de facturación\./);
    assert.equal(state.showManagePlan, true);
  });

  it("has no change note without a pending change", () => {
    const state = resolveEmbedPlanState({
      subscriptionStatus: "cancelled",
      planName: "Scale",
      planCode: "scale",
      pricingPlansUrl: pricing,
      cancelAtPeriodEnd: true,
    });
    assert.equal(state.changeNote, null);
  });

  it("confirms an approved plan now or from the end of the cycle", () => {
    const toCode = (handle: string) => (["starter", "growth", "scale"].includes(handle) ? handle : null);
    const now = { status: "active" as const, planCode: "growth", pendingPlanCode: null };
    assert.deepEqual(embedPlanChange("growth", now, toCode), {
      handle: "growth",
      planCode: "growth",
      applied: true,
      deferred: false,
    });
    const later = { status: "active" as const, planCode: "scale", pendingPlanCode: "growth" };
    assert.deepEqual(embedPlanChange("growth", later, toCode), {
      handle: "growth",
      planCode: "growth",
      applied: true,
      deferred: true,
    });
    const stale = { status: "active" as const, planCode: "scale", pendingPlanCode: null };
    assert.equal(embedPlanChange("growth", stale, toCode)?.applied, false);
    assert.equal(embedPlanChange("", stale, toCode), null);
  });

  it("reads welcome plan_handle from the return URL", () => {
    assert.equal(embedWelcomePlanHandle("?shop=x&plan_handle=starter"), "starter");
    assert.equal(embedWelcomePlanHandle(new URLSearchParams("planHandle=growth")), "growth");
    assert.equal(embedWelcomePlanHandle(""), null);
  });
});
