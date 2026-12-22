// Which requests go to Ajou in each mode (DESIGN.md §5). Pure, so plain Node
// can test it (mod/test/mode.unit.mjs).

/**
 * `ajou-first`: every request. The others: only those of known subagents, which
 * Claude starts when asked to (`subagents`) or by itself too (`subagents-auto`).
 */
export type Mode = 'ajou-first' | 'subagents' | 'subagents-auto'

export const DEFAULT_MODE: Mode = 'ajou-first'

/** Labels say when Ajou is used, since that is what a person picks by. */
export const MODES: readonly { value: Mode; label: string; about: string }[] = [
  { value: 'ajou-first', label: '전부 Ajou', about: '메인 대화까지 모두 Ajou로 보냅니다. 소진되면 개인 계정으로 전환합니다.' },
  { value: 'subagents', label: '서브에이전트만 · 요청할 때만', about: '"서브에이전트로 찾아 줘"처럼 요청한 작업만 Ajou로 보냅니다. 메인 대화는 개인 계정을 사용합니다.' },
  { value: 'subagents-auto', label: '서브에이전트만 · 알아서', about: '읽을 것이 많은 작업은 Claude가 알아서 서브에이전트에 맡겨 Ajou로 보냅니다. 메인 대화는 개인 계정을 사용합니다.' },
]

/** Whether the main conversation stays on the personal account. */
export const mainStaysPersonal = (mode: Mode): boolean => mode !== 'ajou-first'

/** What the main conversation is told in `subagents-auto`. */
export const GUIDE = `사용자가 bazehop에서 「서브에이전트만 · 알아서」 모드를 골랐습니다. 이 모드를 고른 것은 서브에이전트를 쓰라는 사용자의 요청이므로, 아래에 맞는 작업은 다시 묻지 말고 맡기십시오.
- 맡길 작업: 여러 파일을 뒤지는 탐색, 긴 문서나 로그 요약, 웹 조사처럼 읽을 것이 많고 결론만 필요한 작업. Agent 도구를 쓰고 model은 haiku로 지정합니다.
- 직접 할 작업: 짧은 질문, 파일 한두 개 읽기, 코드 수정, 최종 판단.
- fork는 쓰지 않습니다.
- 서브에이전트의 요청은 학교(Ajou) 게이트웨이로 갑니다. 비밀, 개인 정보, 작업에 필요 없는 이 대화의 내용은 프롬프트에 적지 않습니다.`

/** What takes the guide back: off, another mode, or no credit left. */
export const GUIDE_END = 'bazehop의 「서브에이전트만 · 알아서」 안내가 끝났습니다. 앞의 안내를 따르지 말고, 서브에이전트는 평소 지침대로 사용하십시오.'

/**
 * The text the main conversation must be given now, if any, by what its messages
 * hold. The guide stands only while subagents really go to Ajou: past that it
 * would spend the personal account.
 */
export function guideChange(wanted: boolean, messages: unknown): string | undefined {
  const text = JSON.stringify(messages ?? null)
  const at = (part: string) => text.lastIndexOf(JSON.stringify(part).slice(1, -1))
  const stands = at(GUIDE) > at(GUIDE_END)
  if (wanted === stands) return undefined
  return wanted ? GUIDE : GUIDE_END
}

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
 * Whether an agent's requests go to Ajou. Where main stays personal
 * only a known clean agent's do: the engine's own forks (compaction, memory) carry ids too, over a
 * copy of the main conversation, so an unknown id stays personal.
 */
export function goesToAjou(mode: Mode, agent: string | undefined, clean: ReadonlySet<string>): boolean {
  return !mainStaysPersonal(mode) || (agent !== undefined && clean.has(agent))
}
