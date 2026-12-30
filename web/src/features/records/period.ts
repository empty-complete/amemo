/** The moment a period starts, from the local midnight; null — not a period. */
export function periodStart(period: string, now = new Date()): Date | null {
  const [y, m, d] = [now.getFullYear(), now.getMonth(), now.getDate()];
  // a month before the 31st is the last day of that month, not a day of the next one
  const same = (year: number, month: number) =>
    new Date(year, month, Math.min(d, new Date(year, month + 1, 0).getDate()));
  if (period === "today") return new Date(y, m, d);
  if (period === "week") return new Date(y, m, d - 7);
  if (period === "month") return same(y, m - 1);
  if (period === "year") return same(y - 1, m);
  const day = /^(\d{4})-(\d\d)-(\d\d)$/.exec(period);
  return day ? new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3])) : null;
}

/** The list offers this calendar year. The shared picker keeps its rolling year. */
export function listStart(period: string, now = new Date()) {
  return period === "year" ? new Date(now.getFullYear(), 0, 1) : periodStart(period, now);
}
