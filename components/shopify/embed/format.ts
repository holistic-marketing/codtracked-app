export function formatMoney(amount: number, currency: string) {
  try {
    return new Intl.NumberFormat("es-PE", { style: "currency", currency }).format(amount);
  } catch {
    return `${amount.toFixed(2)} ${currency}`;
  }
}

export function formatDate(iso: string | null) {
  if (!iso) return "aún no";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "aún no";
  return date.toLocaleDateString("es", { day: "2-digit", month: "short", year: "numeric" });
}

export function formatWhen(iso: string | null) {
  if (!iso) return "aún no";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "aún no";
  return date.toLocaleString("es");
}

export function formatPercent(rate: number | null) {
  if (rate == null || !Number.isFinite(rate)) return "—";
  return `${(rate * 100).toFixed(1)} %`;
}

export function formatCount(value: number) {
  return new Intl.NumberFormat("es-PE", { maximumFractionDigits: 0 }).format(value);
}

export function formatRoas(roas: number | null) {
  if (roas == null || !Number.isFinite(roas)) return "—";
  return `${roas.toFixed(2)}x`;
}
