/**
 * Detect COD vs prepaid from Shopify order signals (shared by webhook + GraphQL).
 *
 * Rules (CODTracked ICP = COD-first):
 * 1. Explicit COD tag/gateway → COD
 * 2. Explicit prepaid/online gateway, an online authorization, or paid financial without COD → prepaid
 * 3. Ambiguous → COD (cash_expected)
 * Refunded/voided financial → payment_status refunded, no COD expected.
 * A COD order paid in full after it was placed → cash collected (see cod-lifecycle.ts), but only
 * with real COD evidence: a COD cue, or no payment method other than Shopify's "manual".
 */

import {
  isShopifyFinanciallyPaid,
  isShopifyFullyPaid,
  shopifyCollectedAmount,
  type ShopifyPaidTiming,
} from "@/lib/integrations/shopify/cod-lifecycle";

export type ShopifyPaymentKind = "cod" | "prepaid";

export type ShopifyMappedPaymentStatus =
  | "cash_expected"
  | "unpaid"
  | "refunded"
  | "cash_collected"
  | "partially_collected";

export type ShopifyMappedPayment = {
  payment_kind: ShopifyPaymentKind;
  /**
   * Statuses Shopify can set. Later lifecycle statuses (settlement, disputes…)
   * stay owned by ops/reconciliation.
   */
  payment_status: ShopifyMappedPaymentStatus;
  expected_cod_amount: number | null;
  /** Cash Shopify shows as received for a COD order marked as paid after checkout. */
  collected_cod_amount: number | null;
};

/**
 * Payment collected when the order is delivered. A method named after the
 * delivery wins over the instruments it lists ("Pago a la entrega: efectivo,
 * Yape o tarjeta", "Card on Delivery").
 */
const COD_TEXT =
  /\b(cod|c\.o\.d|[a-z]+[_\s-]?on[_\s-]?delivery|upon[_\s-]?delivery|contra[_\s-]*entrega|contraentrega|contra[_\s-]*reembolso|contrareembolso|(?:pago|paga|pagas|pague)\s+(?:a|en)\s+la\s+entrega|al\s+momento\s+de\s+la\s+entrega|a\s+la\s+entrega|en\s+la\s+entrega|al\s+entregar|al\s+recibir|cuando\s+recib[a-z]*|pago\s+en\s+casa|na\s+entrega)\b/i;

const PREPAID_TAG = /\b(prepaid|pre[_\s-]?paid|paid[_\s-]?online|pagado\s*online|pago\s*online)\b/i;

/** Online gateways: always paid at checkout. Shopify's test gateway is "bogus". */
const PREPAID_GATEWAY =
  /\b(shopify[_\s-]?payments|paypal|stripe|mercado\s*pago|mercadopago|niubiz|culqi|openpay|kushki|payu|izipay|wompi|visa|mastercard|amex|apple\s*pay|google\s*pay|bogus|gift[_\s-]?card|tarjeta\s+de\s+regalo|conekta|epayco|manual)\b/i;

/** Methods paid before shipping (transfers, deposits, cash vouchers)… */
const PAY_BEFORE_METHOD =
  /\b(transfer|transferencia|transferencias|bank|banco|bancaria|deposit|deposito|depósito|money\s*order|pagoefectivo|oxxo)\b/i;

/** …and instruments a customer may also use at the door (card, wallets). */
const DOOR_INSTRUMENT = /\b(card|tarjeta|yape|plin|nequi|daviplata|pix)\b/i;

/** The name places the payment at the delivery ("al motorizado", "en destino", "a domicilio"). */
const DOOR_PLACE =
  /\b(motorizado|repartidor|courier|delivery|domicilio|destino|llegue|llega|llegada|recib[a-z]*|entrega|puerta)\b/i;

/** Cash or a card terminal next to an instrument ("Efectivo, Yape o Plin"). */
const DOOR_CASH = /\b(efectivo|cash|dinheiro|contado|pos|dat[aá]fono)\b/i;

/**
 * Prepaid unless the method's name places the payment at the door: a
 * transfer "al motorizado" or "Efectivo, Yape o Plin" stays COD-first.
 */
function isPrepaidMethodName(gateway: string): boolean {
  if (PREPAID_GATEWAY.test(gateway) && !MANUAL_ONLY.test(gateway.trim())) return true;
  if (PAY_BEFORE_METHOD.test(gateway) && !DOOR_PLACE.test(gateway)) return true;
  return DOOR_INSTRUMENT.test(gateway) && !DOOR_PLACE.test(gateway) && !DOOR_CASH.test(gateway);
}

/** Shopify's generic "manual" payment (admin orders, "Mark as paid"), not a named method. */
const MANUAL_ONLY = /^manual$/i;

/** Paid before the delivery, even if the name mentions it ("Pago previo a la entrega: transferencia o Yape"). */
const PREPAID_PHRASE =
  /\b((?:previo|previa|antes)\s+(?:a|de)\s+la\s+entrega|pago\s+anticipado|por\s+adelantado|adelantado|prepago|prepagado)\b/i;

function normalizeTags(tags: string[] | string | null | undefined): string[] {
  if (Array.isArray(tags)) {
    return tags.map((t) => String(t).trim()).filter(Boolean);
  }
  if (typeof tags === "string" && tags.trim()) {
    return tags.split(",").map((t) => t.trim()).filter(Boolean);
  }
  return [];
}

function normalizeGateways(
  names: string[] | string | null | undefined,
  gateway?: string | null,
): string[] {
  const out: string[] = [];
  if (Array.isArray(names)) {
    for (const n of names) {
      const v = String(n).trim();
      if (v) out.push(v);
    }
  } else if (typeof names === "string" && names.trim()) {
    out.push(names.trim());
  }
  if (gateway && gateway.trim()) out.push(gateway.trim());
  return out;
}

function hasCodSignal(tags: string[], gateways: string[]): boolean {
  if (tags.some((t) => COD_TEXT.test(t))) return true;
  if (gateways.some((g) => COD_TEXT.test(g) && !PREPAID_PHRASE.test(g))) return true;
  return false;
}

function hasPrepaidSignal(tags: string[], gateways: string[]): boolean {
  if (tags.some((t) => PREPAID_TAG.test(t))) return true;
  // "manual" alone is ambiguous in LATAM COD; only count as prepaid with other prepaid cues
  // or when no COD cue and financial is paid (handled below). For gateways:
  for (const g of gateways) {
    if (PREPAID_PHRASE.test(g)) return true;
    if (COD_TEXT.test(g)) continue;
    if (isPrepaidMethodName(g)) return true;
  }
  return false;
}

type PaymentSignalInput = {
  financialStatus?: string | null;
  tags?: string[] | string | null;
  paymentGatewayNames?: string[] | string | null;
  gateway?: string | null;
};

export type ShopifyPaymentSignals = {
  codSignal: boolean;
  prepaidSignal: boolean;
  /** PAID or PARTIALLY_PAID: some money came in. */
  financiallyPaid: boolean;
  /** No COD or prepaid cue and no payment method other than Shopify's generic "manual". */
  ambiguousManual: boolean;
  /** A payment made later counts as COD cash only with a COD cue or an ambiguous manual method. */
  codCollectionEligible: boolean;
};

/** COD / prepaid cues and whether Shopify shows the order as (partly) paid. */
export function shopifyPaymentSignals(input: PaymentSignalInput): ShopifyPaymentSignals {
  const tags = normalizeTags(input.tags);
  const gateways = normalizeGateways(input.paymentGatewayNames, input.gateway);
  const codSignal = hasCodSignal(tags, gateways);
  const prepaidSignal = hasPrepaidSignal(tags, gateways);
  const manualOnly = gateways.every((gateway) => MANUAL_ONLY.test(gateway));
  const ambiguousManual = !codSignal && !prepaidSignal && manualOnly;
  return {
    codSignal,
    prepaidSignal,
    financiallyPaid: isShopifyFinanciallyPaid(input.financialStatus),
    ambiguousManual,
    codCollectionEligible: !prepaidSignal && (codSignal || manualOnly),
  };
}

export function mapShopifyPayment(
  input: PaymentSignalInput & {
    totalAmount: number;
    /**
     * When the payment was recorded. Defaults to "paid at checkout" when the
     * order is paid, which keeps checkout payments prepaid and COD orders expected.
     */
    paidTiming?: ShopifyPaidTiming;
    /** Amount Shopify shows as received, net of refunds (GraphQL received − refunded, REST total − outstanding). */
    receivedAmount?: number | null;
  },
): ShopifyMappedPayment {
  const financial = (input.financialStatus ?? "").toUpperCase().replace(/\s+/g, "_");
  const total = Number.isFinite(input.totalAmount) ? Math.max(0, input.totalAmount) : 0;
  const { codSignal, prepaidSignal, financiallyPaid, codCollectionEligible, ambiguousManual } =
    shopifyPaymentSignals(input);

  if (financial === "REFUNDED" || financial === "VOIDED") {
    return {
      // A COD cue, or no method but "manual", keeps a refunded or voided order COD;
      // any other named method (listed or not) was an online or prepaid payment.
      payment_kind: codSignal || ambiguousManual ? "cod" : "prepaid",
      payment_status: "refunded",
      expected_cod_amount: null,
      collected_cod_amount: null,
    };
  }

  const timing = input.paidTiming ?? (isShopifyFullyPaid(financial) ? "at_create" : "unpaid");

  // Paid in full after checkout, with COD evidence: the COD cash came in.
  if (isShopifyFullyPaid(financial) && timing === "after_create" && codCollectionEligible) {
    return {
      payment_kind: "cod",
      payment_status: "cash_collected",
      expected_cod_amount: total,
      collected_cod_amount: shopifyCollectedAmount({
        totalAmount: total,
        receivedAmount: input.receivedAmount,
      }),
    };
  }

  // Explicit COD always wins (including when Shopify marks paid at checkout).
  if (codSignal) {
    return {
      payment_kind: "cod",
      payment_status: "cash_expected",
      expected_cod_amount: total,
      collected_cod_amount: null,
    };
  }

  // A card authorized online at checkout (even if the authorization later expired) is not cash on delivery.
  if (
    prepaidSignal ||
    financiallyPaid ||
    financial === "AUTHORIZED" ||
    financial === "EXPIRED" ||
    isShopifyFullyPaid(financial)
  ) {
    return {
      payment_kind: "prepaid",
      payment_status: "unpaid",
      expected_cod_amount: null,
      collected_cod_amount: null,
    };
  }

  // COD-first default for ambiguous Shopify COD checkouts (often pending + empty gateway).
  return {
    payment_kind: "cod",
    payment_status: "cash_expected",
    expected_cod_amount: total,
    collected_cod_amount: null,
  };
}

/** Payment statuses owned by ops/reconciliation — Shopify sync must not overwrite them. */
export const SHOPIFY_PAYMENT_LOCKED_STATUSES = new Set([
  "cash_collected",
  "partially_collected",
  "settlement_pending",
  "settled",
  "disputed",
  "refunded",
  "written_off",
]);

export function shouldApplyShopifyPaymentSync(currentPaymentStatus: string | null | undefined): boolean {
  if (!currentPaymentStatus) return true;
  return !SHOPIFY_PAYMENT_LOCKED_STATUSES.has(currentPaymentStatus);
}

/** Order metadata key set when Shopify (not a carrier or reconciliation) recorded the COD collection. */
export const SHOPIFY_COD_COLLECTED_AT_KEY = "shopify_cod_collected_at";

/** Amount Shopify recorded as collected: if the row no longer shows it, someone else took over. */
export const SHOPIFY_COD_COLLECTED_AMOUNT_KEY = "shopify_cod_collected_amount";

/** Order metadata key: whether the order was paid in full when it was placed (absent = unknown). */
export const SHOPIFY_PAID_AT_CREATE_KEY = "shopify_paid_at_create";

/**
 * True while the stored collection is still the one Shopify recorded: same
 * status and amount. Once a carrier or reconciliation rewrites it, it is theirs.
 */
export function shopifyOwnsCollection(input: {
  current: string | null | undefined;
  collectedAmount: number | string | null | undefined;
  metadata: Record<string, unknown>;
}): boolean {
  if (input.current !== "cash_collected") return false;
  if (typeof input.metadata[SHOPIFY_COD_COLLECTED_AT_KEY] !== "string") return false;
  const recorded = Number(input.metadata[SHOPIFY_COD_COLLECTED_AMOUNT_KEY]);
  const stored = Number(input.collectedAmount);
  return Number.isFinite(recorded) && Number.isFinite(stored) && Math.abs(recorded - stored) < 0.005;
}

/**
 * Like `shouldApplyShopifyPaymentSync`, but a collection Shopify itself recorded
 * (and nobody rewrote) stays Shopify's: Shopify can refresh or refund it.
 */
export function shouldApplyShopifyPaymentUpdate(input: {
  current: string | null | undefined;
  incoming: string | null | undefined;
  collectedAmount: number | string | null | undefined;
  metadata: Record<string, unknown>;
}): boolean {
  if (shouldApplyShopifyPaymentSync(input.current)) return true;
  return (
    shopifyOwnsCollection(input) &&
    (input.incoming === "cash_collected" || input.incoming === "refunded")
  );
}
