// The models a subagent can be given (DESIGN.md §5). Pure, so plain Node can
// test it (mod/test/models.unit.mjs).

/** A model Ajou serves to Claude Code; prices are credits per 1,000 tokens. */
export type Model = { id: string; name: string; input: number | null; output: number | null; cacheWrite: number | null; cacheWrite1h: number | null }

const ID = /^claude-[a-z0-9.-]{1,80}$/i

/** `claude-haiku-4-5-20251001` as `Haiku 4.5`. */
export function modelName(id: string): string {
  const [family = id, ...version] = id.replace(/^claude-/i, '').replace(/-\d{8}$/, '').split('-')
  return [family.charAt(0).toUpperCase() + family.slice(1), version.join('.')].filter(Boolean).join(' ')
}

/** A saved or typed id, if it can be one. */
export const parseModelId = (value: unknown): string | undefined => (typeof value === 'string' && ID.test(value) ? value : undefined)

/**
 * The gateway's `/models/` answer as what Claude Code can run: the models with
 * the Claude path, cheapest first. A dollar a million tokens is a credit a thousand.
 */
export function parseModels(text: string): Model[] {
  const data: unknown = JSON.parse(text)?.data
  if (!Array.isArray(data)) return []
  const price = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
  const rows = data.flatMap((m): (Model & { created: number })[] => {
    const id = parseModelId(m?.id)
    if (!id || m.type !== 'llm' || !Array.isArray(m.endpoints) || !m.endpoints.some((e: unknown) => String(e).includes('/gateway/claude/'))) return []
    return [{ id, name: modelName(id), input: price(m.pricing?.input), output: price(m.pricing?.output), cacheWrite: price(m.pricing?.cache_write), cacheWrite1h: price(m.pricing?.cache_write_1h), created: Number(m.created) || 0 }]
  })
  rows.sort((a, b) => (a.output ?? Infinity) - (b.output ?? Infinity) || b.created - a.created || (a.id < b.id ? -1 : 1))
  return rows.map(({ created: _, ...m }) => m)
}

/** What a model costs, in the pane's words. */
export const priceText = (m: Model): string => (m.input === null || m.output === null ? '' : `${m.input}/${m.output}`)

/** The model `typed` means: an id, or a name as the list shows it (`haiku 5.5`). */
export function findModel(typed: string, models: readonly Model[]): Model | undefined {
  const key = (s: string) => s.toLowerCase().replace(/^claude-/, '').replace(/-\d{8}$/, '').replace(/[\s.]+/g, '-')
  return models.find(m => m.id.toLowerCase() === typed.toLowerCase()) ?? models.find(m => key(m.id) === key(typed))
}

/** What sending a conversation to Ajou for the first time takes; no credits where the model's price is not known. */
export type FirstCost = { tokens: number; low: number | null; high: number | null }

/** Credits from which a first request is asked about: 5% of a month's. */
export const COST_ASK = 400
/** The same where the price is not known, in tokens. */
export const TOKENS_ASK = 100_000

/**
 * The first request's cost where it is worth asking about. None of the
 * conversation is cached at Ajou yet, so all of it is written to the cache, at
 * the short or the long rate (a real 320,000 tokens took 2,105, between the two).
 */
export function firstCost(tokens: number | undefined, model: Model | undefined): FirstCost | null {
  if (!tokens) return null
  if (!model || model.input === null) return tokens >= TOKENS_ASK ? { tokens, low: null, high: null } : null
  const at = (rate: number) => Math.ceil((tokens / 1000) * rate)
  const high = at(model.cacheWrite1h ?? model.input * 2)
  return high >= COST_ASK ? { tokens, low: at(model.cacheWrite ?? model.input * 1.25), high } : null
}

/** A first cost in the pane's words. */
export function costText(c: FirstCost): string {
  const n = (v: number) => v.toLocaleString('en-US')
  const size = `대화가 깁니다(약 ${c.tokens >= 10_000 ? `${n(Math.round(c.tokens / 10_000))}만` : n(c.tokens)} 토큰).`
  return c.low === null || c.high === null ? `${size} 첫 요청에 크레딧이 많이 들 수 있습니다.` : `${size} 첫 요청에 약 ${n(c.low)}~${n(c.high)}크레딧이 듭니다.`
}

type Spawn = { subagentType: string; model?: string; provider?: { plugin?: string } }

/**
 * Whether the picked model goes to this agent. One the call names stays, and so
 * does that of an agent the person or another plugin made: its definition may
 * name one, and the engine does not say.
 */
export const takesPick = (e: Spawn, reader: string): boolean => e.model === undefined && (e.subagentType === reader || e.provider?.plugin === 'engine')
