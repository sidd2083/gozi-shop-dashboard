export function toSafeNumber(value: unknown, fallback = 0): number {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : fallback;
  }
  if (typeof value === 'string') {
    const cleaned = value.trim().replace(/,/g, '');
    if (!cleaned) return fallback;
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) ? parsed : fallback;
  }
  return fallback;
}

export function toSafePositiveInt(value: unknown, fallback = 0): number {
  const num = Math.floor(toSafeNumber(value, fallback));
  return num >= 0 ? num : fallback;
}

export function formatRs(value: unknown): string {
  const safe = Math.round(toSafeNumber(value, 0));
  return `Rs. ${safe.toLocaleString('en-IN')}`;
}
