// Which requests go to Ajou in each mode (DESIGN.md §5). Pure, so plain Node
// can test it (mod/test/mode.unit.mjs).

/** `ajou-first`: every request. `subagents`: only those of known subagents. */
export type Mode = 'ajou-first' | 'subagents'

export const DEFAULT_MODE: Mode = 'ajou-first'

export const MODES: readonly { value: Mode; label: string; about: string }[] = [
  { value: 'ajou-first', label: 'Ajou 먼저', about: '모든 요청을 Ajou로 보내고, 소진되면 개인 계정으로 전환합니다.' },
  { value: 'subagents', label: '서브에이전트만 Ajou', about: '메인 대화는 개인 계정으로, 서브에이전트는 Ajou로 보냅니다.' },
]

/** A mode from the store or a command, or undefined when it names none. */
export function parseMode(value: unknown): Mode | undefined {
  return MODES.find(m => m.value === value)?.value
}

/** The engine names the agent a request belongs to here; the main loop has none. */
const AGENT_HEADER = 'x-claude-code-agent-id'

export function agentOf(headers: Record<string, string> | undefined): string | undefined {
  return Object.entries(headers ?? {}).find(([k]) => k.toLowerCase() === AGENT_HEADER)?.[1]
}

type Spawn = { fork: boolean; resume?: unknown }

/**
 * Whether a spawn starts with a context of its own. A fork copies the main
 * conversation, and a resumed agent may be one or hold what it read while its
 * requests were personal.
 */
export const startsClean = (e: Spawn): boolean => !e.fork && e.resume === undefined

/**
 * Whether an agent's requests go to Ajou. In `subagents` only a known clean
 * agent's do: the engine's own forks (compaction, memory) carry ids too, over a
 * copy of the main conversation, so an unknown id stays personal.
 */
export function goesToAjou(mode: Mode, agent: string | undefined, clean: ReadonlySet<string>): boolean {
  return mode === 'ajou-first' || (agent !== undefined && clean.has(agent))
}
