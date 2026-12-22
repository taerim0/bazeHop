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

/** The ring gauge's side, in CSS pixels. */
export const RING = 156

/**
 * The balance as a ring, filled clockwise from the top. An image cannot read
 * the app's theme, so its colors are ones that show on light and dark alike.
 */
export function ringSvg(pct: number, low: boolean): string {
  const c = RING / 2
  const width = 10
  const radius = c - width / 2 - 1
  const around = 2 * Math.PI * radius
  const circle = (stroke: string, rest = '') =>
    `<circle cx="${c}" cy="${c}" r="${radius}" fill="none" stroke="${stroke}" stroke-width="${width}"${rest}/>`
  const filled = ((around * Math.max(0, Math.min(100, pct))) / 100).toFixed(1)
  const arc = circle(low ? '#d99a2b' : '#5fb760', ` stroke-linecap="round" stroke-dasharray="${filled} ${around.toFixed(1)}" transform="rotate(-90 ${c} ${c})"`)
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${RING}" height="${RING}" viewBox="0 0 ${RING} ${RING}">${circle('#808080', ' stroke-opacity="0.22"')}${pct > 0 ? arc : ''}</svg>`
}

/** Whether the pane is wider than tall, a cell being about twice as tall as wide. */
export const isWide = (columns: number, rows: number): boolean => columns >= 70 && columns > rows * 2
