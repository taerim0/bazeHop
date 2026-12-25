// What the end of the credits means for a conversation (DESIGN.md §3.4). The
// personal account may refuse one that Ajou has answered (403), so the mod
// notes which those are, warns before the credits end, and says what to do
// after. Pure, so plain Node can test it (mod/test/credit.unit.mjs).

/** A conversation Ajou has answered: its session id, when it first did, in ms, and what its copies are known by. */
export type Met = { id: string; at: number; mark?: string }

export const MET_MAX = 200
/** Past this a conversation is hardly picked up again. */
export const MET_FOR_MS = 60 * 24 * 60 * 60 * 1000

/** The stored list; one of another shape is none. */
export const parseMet = (value: unknown): Met[] =>
  Array.isArray(value) ? value.filter((v): v is Met => typeof v?.id === 'string' && typeof v.at === 'number' && (v.mark === undefined || typeof v.mark === 'string')) : []

/** `list` with `id`, less what is old or past the most kept. */
export const addMet = (list: readonly Met[], id: string, now: number): Met[] =>
  [...list.filter(m => m.id !== id && now - m.at < MET_FOR_MS), { ...list.find(m => m.id === id), id, at: now }].slice(-MET_MAX)

/** How a conversation begins, its first request and answer, as a short hash; undefined before it has both. */
export function markOf(rows: readonly { role: string; text: string }[]): string | undefined {
  const [asked, said] = ['user', 'assistant'].map(role => rows.find(r => r.role === role && r.text.trim())?.text)
  if (asked === undefined || said === undefined) return undefined
  let [a, b] = [0xdeadbeef, 0x41c6ce57]
  for (const c of `${asked}\0${said}`) {
    const code = c.codePointAt(0)!
    a = Math.imul(a ^ code, 2654435761)
    b = Math.imul(b ^ code, 1597334677)
  }
  return [a ^ (b >>> 16), b ^ (a >>> 13)].map(n => (n >>> 0).toString(36)).join('-')
}

/** A balance under this is low, whatever a turn takes. */
export const LOW_FLOOR = 200

/** Whether the balance may not last two more turns like the dearest of the last two, `spent`. */
export const isLow = (left: number, spent: number): boolean => left < Math.max(LOW_FLOOR, spent * 2)

/** What a balance must gain to count as refilled. */
export const REFILL = 100

/**
 * Whether `left` is a refill since Ajou refused for want of credit at `then`. A
 * fixed amount would not do: a request may be refused with credits left, and
 * would be again and again.
 */
export const isRefilled = (left: number, then: number | null | undefined): boolean => left >= Math.max(0, then ?? 0) + REFILL

/** Added where a conversation Ajou has answered turns to the personal account. */
export const MAY_END = '이 대화는 Ajou에서 답을 받은 적이 있어 개인 계정에서 이어지지 않을 수 있습니다. 이어지지 않으면 새 대화를 열어 주십시오.'

export const lowText = (left: string): string =>
  `Ajou 잔액이 ${left} 남았습니다. 크레딧이 떨어지면 이 대화는 개인 계정에서 이어지지 않을 수 있으니, 지금 마무리해 주십시오. 떨어지면 새 대화의 bhop 패널에서 이어 쓸 수 있습니다.`

/** In place of the personal account's 403. */
export const endText = (isAgent: boolean): string =>
  isAgent
    ? 'bhop: 개인 계정이 이 서브에이전트의 요청을 거절했습니다(403). Ajou에서 답을 받은 대화라 이어받지 않는 것으로 보입니다. 같은 일을 새 서브에이전트에 맡겨 주십시오.'
    : 'bhop: 개인 계정이 이 대화를 거절했습니다(403). Ajou에서 답을 받은 대화라 이어받지 않는 것으로 보입니다. 새 대화를 열면 개인 계정으로 계속할 수 있습니다. bhop 패널의 「지난 대화 이어 쓰기」가 이 대화의 내용을 입력창에 옮겨 줍니다. Ajou 크레딧이 남아 있으면 /bhop on으로 이 대화를 이어 갈 수 있습니다.'
