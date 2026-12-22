export interface SavingsSummary {
  totalManualHoursSaved: number;
  totalApiDollarsSaved: number;
  totalRuns: number;
}

function toFiniteNonNegative(value: unknown, decimals: number | null): number {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  if (!Number.isFinite(n) || n < 0) return 0;
  return decimals === null ? Math.trunc(n) : Number(n.toFixed(decimals));
}

export function parseSavingsSummary(raw: unknown): SavingsSummary {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { totalManualHoursSaved: 0, totalApiDollarsSaved: 0, totalRuns: 0 };
  }
  const obj = raw as Record<string, unknown>;
  return {
    totalManualHoursSaved: toFiniteNonNegative(obj["totalManualHoursSaved"], 2),
    totalApiDollarsSaved: toFiniteNonNegative(obj["totalApiDollarsSaved"], 2),
    totalRuns: toFiniteNonNegative(obj["totalRuns"], null),
  };
}
