// Figures the pane and the footer show (DESIGN.md §6). Pure, so plain Node can
// test them (mod/test/view.unit.mjs).

/** Credits given each month, back to this figure on the 1st. */
export const MONTHLY = 8000

const DAY = 24 * 60 * 60 * 1000
/** The month turns on Korean time, whatever zone the person's machine is in. */
const KST = 9 * 60 * 60 * 1000

/** Whole days from today to the next 1st, by the Korean calendar; 1 on the last day. */
export function daysToReset(now: number): number {
  const d = new Date(now + KST)
  const today = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())
  const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)
  return Math.round((next - today) / DAY)
}

/** The balance as a whole percent of the month's credits, 0 to 100. */
export function percentLeft(balance: number): number {
  const p = (balance / MONTHLY) * 100
  if (p > 0 && p < 1) return 1
  return Math.max(0, Math.min(100, Math.floor(p)))
}

/** Credits a day that would use the balance up by the reset. */
export function perDay(balance: number, now: number): number {
  return Math.max(0, Math.floor(balance / daysToReset(now)))
}

/** Whether the pane is wider than tall, a cell being about twice as tall as wide. */
export const isWide = (columns: number, rows: number): boolean => columns >= 70 && columns > rows * 2
