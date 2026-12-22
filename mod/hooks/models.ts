// The models a subagent can be given (DESIGN.md §5). Pure, so plain Node can
// test it (mod/test/models.unit.mjs).

/** A model Ajou serves to Claude Code; prices are credits per 1,000 tokens. */
export type Model = { id: string; name: string; input: number | null; output: number | null }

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
    return [{ id, name: modelName(id), input: price(m.pricing?.input), output: price(m.pricing?.output), created: Number(m.created) || 0 }]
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

type Spawn = { subagentType: string; model?: string; provider?: { plugin?: string } }

/**
 * Whether the picked model goes to this agent. One the call names stays, and so
 * does that of an agent the person or another plugin made: its definition may
 * name one, and the engine does not say.
 */
export const takesPick = (e: Spawn, reader: string): boolean => e.model === undefined && (e.subagentType === reader || e.provider?.plugin === 'engine')
