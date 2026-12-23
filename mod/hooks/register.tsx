import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import { bazeRules, connectorLabel, connectorsUsed, gatewayBody, gatewayHeaders, isConnector, scrub } from './gateway'
import { blockedBy, blockedInHistory, blockedTool, type Block, grepGlob, parseRules, PATH_KEYS, resolvePath } from './guard'
import { costText, findModel, firstCost, type FirstCost, modelName, parseModelId, parseModels, priceText, takesPick, type Model } from './models'
import { agentOf, DEFAULT_MODE, goesToAjou, GUIDE, GUIDE_END, guideChange, mainStaysPersonal, MODES, parseMode, READER, READER_TYPE, startsClean, type Mode } from './mode'
import {
  AT_ONCE,
  candidates,
  estimate,
  fromRoot,
  groupPrompt,
  isInside,
  isKind,
  isRef,
  oneLine,
  type GroupResult,
  hasMap,
  KINDS,
  GROUPS_MAX,
  outsideRoot,
  onlyChanged,
  parseAnswer,
  parseArgs,
  parseListing,
  planScan,
  reportPrompt,
  SCAN_TYPES,
  type ScanArgs,
  type ScanKind,
  type ScanPlan,
  type Tracked,
  typeOf,
  unopened,
  handedBack,
  warningPrompt,
  withSizes,
} from './scan'
import { daysToReset, isWide, MONTHLY, percentLeft, perDay, RING, ringSvg } from './view'
import type { Route, RulesInfo, ScanView, Switch } from '../types'

// bazehop: send the engine's model requests to the Ajou BAZE gateway while
// bhop is on, and the same request to the person's own account when the
// gateway says the credit (402) or the key (401/403) is gone (DESIGN.md §3).
// Ajou requests carry the person's baze.md rules instead of their private
// global instructions (§4).

const DEFAULT_HOST = 'https://factchat-cloud.mindlogic.ai'
/** Statuses that send this one request to the personal account. */
const FALLBACK = new Set([401, 402, 403, 404])
/** Below this balance an exhausted route does not try Ajou again. */
const RESUME_AT = 100
/** How far below the project a scan looks for repositories. */
const REPO_DEPTH = 3
const REPO_DIRS_MAX = 400
const POLL_MS = 5 * 60 * 1000

const isOn = atom({ plugin: 'bazehop', key: 'isOn' } as const, false)
const route = atom({ plugin: 'bazehop', key: 'route' } as const, { kind: 'ajou' } as Route)
const balance = atom({ plugin: 'bazehop', key: 'balance' } as const, null as number | null)
const connectorTools = atom({ plugin: 'bazehop', key: 'connectorTools' } as const, [] as string[])
const switches = atom({ plugin: 'bazehop', key: 'switches' } as const, [] as Switch[])
const rules = atom({ plugin: 'bazehop', key: 'rules' } as const, null as RulesInfo | null)
const mode = atom({ plugin: 'bazehop', key: 'mode' } as const, DEFAULT_MODE as Mode)
/** Blocked paths an ON press or a mode change found in the conversation, maybe none beside `confirmCost`, awaiting the pane's answer. */
const confirm = atom({ plugin: 'bazehop', key: 'confirm' } as const, null as string[] | null)

/** The model for subagents that name none; null leaves it to the engine. */
const pickedModel = atom({ plugin: 'bazehop', key: 'subagentModel' } as const, null as string | null)
/** What Ajou serves to Claude Code, once asked. */
const models = atom({ plugin: 'bazehop', key: 'models' } as const, [] as Model[])

/** With `confirm`: what the first request takes, where that is much. */
const confirmCost = atom({ plugin: 'bazehop', key: 'confirmCost' } as const, null as FirstCost | null)

/** `/bhop scan` or its kin as the pane shows it; the run itself is in memory. */
const scan = atom({ plugin: 'bazehop', key: 'scan' } as const, null as ScanView | null)

type Cred = { key: string; host: string }
type $ = EngineInterface

/** The key and host `baze login` saved, or BAZE_API_KEY / BAZE_API_BASE. */
async function loadCred($: $): Promise<Cred | undefined> {
  const envKey = (await $.env.get('BAZE_API_KEY'))?.trim()
  const envBase = (await $.env.get('BAZE_API_BASE'))?.trim()
  const home = await homeDir($)
  const dir = (await $.env.get('BAZE_CONFIG_DIR')) ?? (home ? `${home}/.baze` : undefined)
  let stored: { api_key?: string; host?: string } = {}
  if (dir) {
    try {
      stored = JSON.parse(await $.fs.read(`${dir}/credentials.json`))
    } catch {
      // no login yet
    }
  }
  const key = envKey || stored.api_key
  if (!key) return undefined
  const storedHost = !envKey || envKey === stored.api_key ? stored.host : undefined
  return { key, host: (envBase || storedHost || DEFAULT_HOST).replace(/\/+$/, '') }
}

const gateway = (c: Cred) => `${c.host}/v1/gateway`

/** A model request as it goes to Ajou. `body` is `gatewayBody`'s, already made safe. */
function toGateway<E extends { init?: { headers?: unknown } }>(e: E, url: URL, cred: Cred, body: string) {
  return {
    ...e,
    url: `${gateway(cred)}/claude${url.pathname}${url.search}`,
    init: { ...e.init, headers: gatewayHeaders(e.init?.headers as Record<string, string> | undefined, cred.key), body, compress: undefined },
  }
}

async function homeDir($: $): Promise<string | undefined> {
  return (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME'))
}

async function readText($: $, path: string | undefined): Promise<string | undefined> {
  if (!path) return undefined
  try {
    return await $.fs.read(path)
  } catch {
    return undefined
  }
}

type RulePaths = { common?: string; project?: string }

/** The person's bhop folder: the common baze.md and `blocked`. BHOP_DIR moves it. */
async function bhopDir($: $): Promise<string | undefined> {
  const home = await homeDir($)
  return (await $.env.get('BHOP_DIR')) ?? (home ? `${home}/.bhop` : undefined)
}

/** Where the common and the project baze.md live. */
async function rulePaths($: $): Promise<RulePaths> {
  const dir = await bhopDir($)
  return { common: dir && `${dir}/baze.md`, project: `${await $.session.root()}/baze.md` }
}

/** Which baze.md files are in use, kept for the pane and /bhop status. */
async function refreshRules($: $): Promise<RulesInfo> {
  const p = await rulePaths($)
  const [common, project] = await Promise.all([readRules($, p.common), readRules($, p.project, await $.session.root())])
  const info: RulesInfo = { common: p.common ?? null, hasCommon: Boolean(common.text?.trim()), hasProject: Boolean(project.text?.trim()) }
  if (common.isRefused || project.isRefused) $.ui.toast('bhop: baze.md가 차단 경로나 프로젝트 밖으로 이어지는 링크라 보내지 않습니다.')
  await update($, rules, () => info)
  return info
}

/** Blocked-path rules: the defaults and `~/.bhop/blocked` (DESIGN.md §4). */
async function loadBlock($: $): Promise<Block> {
  const home = await homeDir($)
  const dir = await bhopDir($)
  const extra = await readText($, dir && `${dir}/blocked`)
  const root = await $.session.root()
  const block = parseRules(extra, home, root)
  // Where the home folder is itself a link, a resolved path names the other end.
  const real = home && (await realPath($, home))
  if (real && real !== home) block.rules.push(...parseRules(extra, real, root).rules.filter(r => 'prefix' in r))
  return block
}

/**
 * Where `path` leads once links are followed: undefined when nothing is there,
 * null for a link this engine cannot follow (2.1.334 and 2.1.336 cannot).
 */
async function realPath($: $, path: string): Promise<string | null | undefined> {
  const stat = await $.fs.stat(path, { resolve: true }).catch(() => $.fs.stat(path)).catch(() => undefined)
  if (!stat) return undefined
  if (stat.realPath !== undefined) return stat.realPath
  if (stat.isLink) return null
  // An engine that resolves nothing: look for a link among the folders above, up to the project's.
  const root = resolvePath(await $.session.root(), {})
  for (let up = path; ; ) {
    const cut = Math.max(up.lastIndexOf('/'), up.lastIndexOf('\\'))
    if (cut <= 0) return path
    up = up.slice(0, cut)
    const at = resolvePath(up, { root })
    if (at === root || !at.startsWith(`${root}/`)) return path
    if ((await $.fs.stat(up).catch(() => undefined))?.isLink) return null
  }
}

/** Why a tool call may not run: the rule it runs into by name, or by a link. */
async function whyBlocked($: $, tool: string, input: Record<string, unknown>, block: Block): Promise<string | undefined> {
  const hit = blockedTool(tool, input, block)
  if (hit) return hit
  for (const key of PATH_KEYS) {
    const path = input[key]
    if (typeof path !== 'string' || !path) continue
    const real = await realPath($, path)
    if (real === null) return `어디로 이어지는지 모르는 링크 ${path}`
    const led = real === undefined ? undefined : blockedBy(real, block)
    if (led) return `${led}로 이어지는 링크`
  }
  return undefined
}

/**
 * A baze.md's text. It goes out with every request, so a link to a blocked path
 * is not read, nor is a project's that leads out of the project.
 */
async function readRules($: $, path: string | undefined, root?: string): Promise<{ text?: string; isRefused: boolean }> {
  const real = path && (await realPath($, path))
  if (real === undefined || real === '') return { isRefused: false }
  const base = root === undefined ? undefined : ((await realPath($, root)) ?? root)
  if (real === null || blockedBy(real, await loadBlock($)) || (base !== undefined && !isInside(real, base))) return { isRefused: true }
  return { text: await readText($, path), isRefused: false }
}

/** The tools known to read claude.ai connectors. In memory too: a request can come before the state shows the last one. */
const seenConnectors = new Set<string>()
async function connectors($: $): Promise<Set<string>> {
  return new Set([...seenConnectors, ...(await read($, connectorTools))])
}

/** Blocked paths the conversation so far already holds, as Ajou would see it. */
async function blockedSoFar($: $): Promise<string[]> {
  try {
    const messages = await $.session.messages({ as: 'api' })
    return [...new Set([...blockedInHistory(scrub(messages), await loadBlock($)), ...connectorsUsed(messages, await connectors($)), ...touched])]
  } catch {
    return ['대화 기록을 확인하지 못함', ...touched]
  }
}

/** The baze.md text for this request, read fresh so edits apply at once. */
async function loadRules($: $): Promise<string | undefined> {
  const p = await rulePaths($)
  const [common, project] = await Promise.all([readRules($, p.common), readRules($, p.project, await $.session.root())])
  return bazeRules(common.text, project.text)
}

const fmt = (n: number) => Math.round(n).toLocaleString('en-US')
const MODE_KEY = 'mode'
const MODEL_KEY = 'subagent-model'
/** The pane's word for no pick; no model id looks like it. */
const NO_PICK = 'none'
const PANE = 'bazehop'
const LOGIN = '`npx @mindlogic-ai/baze login`'

/**
 * Agents started clean under this ON while main stays personal: the ones that go to Ajou.
 * In memory, not in `$.state`: a hook reads the state as it stood when its event
 * was raised, and an agent's first request is raised before a write from its
 * spawn lands. A reload empties it, and those agents go on personal.
 */
let cleanAgents = new Set<string>()

/** Blocked paths used while the credits were out: allowed then, but in the history once they are back. */
const touched = new Set<string>()

/** When the person was last told that a request was kept from Ajou. */
let unsafeToldAt = 0
const UNSAFE_QUIET_MS = 10 * 60 * 1000

/** A scan waiting for the pane's answer. */
let planned: ScanPlan | undefined

type Run = {
  plan: ScanPlan
  root: string
  /** The next group to start. */
  next: number
  /** Groups being started, and the files of each agent at work. */
  starting: number
  live: Map<string, string[]>
  /** Answers that came before their spawn was noted here. */
  early: Map<string, string | undefined>
  results: GroupResult[]
  /** Paths each agent opened with Read, as it spelled them. */
  opened: Map<string, Set<string>>
  unread: string[]
  done: number
  stopped: string | null
  problem: string | null
}
let run: Run | undefined

/**
 * Every scanner this session started. Their requests go to Ajou in any mode,
 * even off: the person's 시작 was for that. They never go personal, also not
 * once their run is over.
 */
const scanners = new Set<string>()
/** The engine's warnings on their reports already passed on, once each a run. */
const warned = new Set<string>()

let poll: { cancel: () => void } | undefined

/** Where requests go now, in words. */
function whereText(on_: boolean, r: Route, m: Mode): string {
  if (!on_) return 'OFF · 개인 계정'
  if (r.kind === 'ajou') return mainStaysPersonal(m) ? 'ON · 서브에이전트만 Ajou' : 'ON · Ajou'
  if (r.kind === 'exhausted') return 'ON · 개인 (Ajou 소진)'
  if (r.kind === 'no-key') return 'ON · 개인 (Ajou 키 없음)'
  return `ON · 개인 (Ajou 키 오류 ${r.status})`
}

/** The pane's headline. */
function headline(on_: boolean, r: Route, m: Mode): string {
  if (!on_) return '개인 계정 사용 중'
  if (r.kind === 'ajou') return mainStaysPersonal(m) ? '서브에이전트만 Ajou로 보내는 중' : 'Ajou로 보내는 중'
  if (r.kind === 'exhausted') return '개인으로 전환됨 · Ajou 소진'
  if (r.kind === 'no-key') return '개인으로 전환됨 · Ajou 키 없음'
  return `개인으로 전환됨 · Ajou 키 오류 ${r.status}`
}

/** The status dot and its color: to Ajou, on but personal, off. */
function dotOf(on_: boolean, r: Route): { dot: string; color?: string } {
  if (!on_) return { dot: '○' }
  return r.kind === 'ajou' ? { dot: '●', color: 'success' } : { dot: '◐', color: 'warning' }
}

const rulesText = (i: RulesInfo | null) =>
  i ? `공통 ${i.hasCommon ? '✓' : '✗'} · 프로젝트 ${i.hasProject ? '✓' : '✗'}` : '확인 전'

async function logSwitch($: $, text: string) {
  const at = await $.clock.now()
  await update($, switches, list => [...list, { at, text }].slice(-20))
}

async function refreshBalance($: $) {
  const cred = await loadCred($)
  if (!cred) return
  try {
    const res = await $.http.fetch(`${gateway(cred)}/credits/`, {
      headers: { authorization: `Bearer ${cred.key}` },
      timeoutMs: 15000,
    })
    if (!res.ok) return
    // Not `Number`: that makes 0 of a null.
    const left = Number.parseFloat(JSON.parse(res.text)?.total?.remaining)
    if (!Number.isFinite(left)) return
    await update($, balance, () => left)
    const r = await read($, route)
    if (r.kind === 'exhausted' && left >= RESUME_AT) {
      // Blocked paths were free to use meanwhile, so ask as `turnOn` does.
      const why = mainStaysPersonal(await read($, mode)) ? undefined : await whyAsk($)
      if (why) {
        await turnOff($)
        await ask($, why)
        $.ui.toast(`bhop: Ajou 잔액이 ${fmt(left)}로 회복됐지만 꺼 두었습니다. ${whyText(why)} bhop 패널에서 확인해 주십시오.`)
        return
      }
      await update($, route, () => ({ kind: 'ajou' }) as Route)
      await logSwitch($, `잔액 ${fmt(left)} → 다시 Ajou`)
      $.ui.toast(`bhop: Ajou 잔액이 ${fmt(left)}로 회복되어 다시 Ajou로 보냅니다.`)
    }
  } catch {
    // offline: keep the last figure
  }
}

type Why = { hits: string[]; cost: FirstCost | null }

/** What to ask about before the main conversation goes to Ajou, if anything. */
async function whyAsk($: $): Promise<Why | undefined> {
  const [hits, cost] = await Promise.all([blockedSoFar($), costNow($)])
  return hits.length || cost ? { hits, cost } : undefined
}

/** The first request's cost, where it is much. An engine that does not tell the size asks nothing. */
async function costNow($: $): Promise<FirstCost | null> {
  try {
    const [usage, model] = await Promise.all([$.session.usage(), $.session.model(), refreshModels($)])
    return firstCost(usage.context.tokens, findModel(model.replace(/\[.*\]$/, ''), await read($, models)))
  } catch {
    return null
  }
}

/** Leaves the question for the pane. */
async function ask($: $, why: Why): Promise<void> {
  await update($, confirmCost, () => why.cost)
  await update($, confirm, () => why.hits)
}

const hitsText = (hits: string[]) => `이 대화에 차단 경로(${hits.join(', ')})의 내용이 있습니다.`
const whyText = (why: Why) => [why.hits.length ? hitsText(why.hits) : '', why.cost ? costText(why.cost) : ''].filter(Boolean).join(' ')

/** Asks Ajou for its models, once a session; `again` asks anew. */
async function refreshModels($: $, again = false): Promise<void> {
  if (!again && (await read($, models)).length) return
  const cred = await loadCred($)
  if (!cred) return
  try {
    const res = await $.http.fetch(`${gateway(cred)}/models/`, { headers: { authorization: `Bearer ${cred.key}` }, timeoutMs: 15000 })
    const list = res.ok ? parseModels(res.text) : []
    if (list.length) await update($, models, () => list)
  } catch {
    // offline: keep the last list
  }
}

/** Picks the subagents' model, for later sessions too; the message to show. */
async function setModel($: $, id: string | null): Promise<string> {
  await update($, pickedModel, () => id)
  const said = id === null ? 'bhop 서브에이전트 모델: 그대로. Claude나 에이전트 설정이 정한 모델을 씁니다.' : `bhop 서브에이전트 모델: ${modelName(id)}. Ajou로 보내는 새 서브에이전트 중 모델을 따로 정하지 않은 것에 씁니다.`
  try {
    await $.store.set(MODEL_KEY, id ?? NO_PICK)
  } catch {
    return `${said} 저장하지 못해 이 세션에만 적용됩니다.`
  }
  return said
}

/** `/bhop model [이름]`; the message to show. */
async function modelCommand($: $, typed: string): Promise<string> {
  await refreshModels($)
  const list = await read($, models)
  if (typed === NO_PICK || typed === '그대로') return setModel($, null)
  if (typed) {
    const found = findModel(typed, list)
    if (found) return setModel($, found.id)
  }
  const now = await read($, pickedModel)
  if (!list.length) return 'bhop: Ajou의 모델 목록을 가져오지 못했습니다. 잠시 뒤 다시 해 주십시오.'
  const rows = list.map(m => `\n- ${m.name}${priceText(m) && ` · ${priceText(m)}`}${m.id === now ? ' (선택됨)' : ''}`).join('')
  return `${typed ? `bhop: ${typed} 모델은 목록에 없습니다.` : `bhop 서브에이전트 모델: ${now === null ? '그대로' : modelName(now)}`}\n/bhop model <이름>으로 고르고, /bhop model ${NO_PICK}으로 되돌립니다. 숫자는 1,000토큰당 입력/출력 크레딧입니다.${rows}`
}

/**
 * The picked model for an agent about to start, where it is one to change. One
 * the gateway has dropped is not used: the request would end up personal.
 */
async function modelFor($: $, e: Parameters<typeof takesPick>[0] & Parameters<typeof startsClean>[0]): Promise<string | undefined> {
  const id = await read($, pickedModel)
  if (id === null || !takesPick(e, READER_TYPE) || !startsClean(e)) return undefined
  if (!(await read($, isOn)) || (await read($, route)).kind !== 'ajou') return undefined
  const list = await read($, models)
  return list.length && !list.some(m => m.id === id) ? undefined : id
}

function startPoll($: $) {
  poll?.cancel()
  poll = $.clock.every(POLL_MS, () => refreshBalance($))
}

/**
 * Turns bhop on; the message to show, or why it stayed off. When the
 * conversation already holds a blocked path it stays off and leaves the
 * question in `confirm` for the pane, unless `force`. Where main
 * stays personal the conversation does not go to Ajou, so there is nothing to ask.
 */
async function turnOn($: $, force = false): Promise<string> {
  if (!(await loadCred($))) return `bhop: Ajou 키가 없습니다. 먼저 ${LOGIN}을 실행해 주십시오.`
  const m = await read($, mode)
  const isSent = (await read($, isOn)) && (await read($, route)).kind === 'ajou'
  const why = force || mainStaysPersonal(m) || isSent ? undefined : await whyAsk($)
  if (why) {
    await ask($, why)
    return `bhop: 아직 켜지 않았습니다. ${whyText(why)} 켜면 지금까지의 대화 전체가 Ajou로 전송됩니다. bhop 패널에서 확인하거나 /bhop on force를 입력해 주십시오.`
  }
  await update($, confirm, () => null)
  touched.clear()
  unsafeToldAt = 0
  if (!(await read($, isOn))) cleanAgents = new Set()
  await update($, isOn, () => true)
  await update($, route, () => ({ kind: 'ajou' }) as Route)
  await logSwitch($, mainStaysPersonal(m) ? 'ON → 서브에이전트만 Ajou' : 'ON → Ajou')
  startPoll($)
  await Promise.all([refreshBalance($), refreshRules($), refreshModels($)])
  if (mainStaysPersonal(m)) return 'bhop ON: 지금부터 시작하는 서브에이전트의 요청만 Ajou 크레딧으로 보냅니다. 메인 대화는 개인 계정을 사용합니다.'
  return 'bhop ON: 이 세션의 모델 요청을 Ajou 크레딧으로 보냅니다. 소진되면 개인 계정으로 넘어갑니다. 이미 대화에 있는 내용도 Ajou로 전송됩니다.'
}

async function turnOff($: $): Promise<string> {
  await update($, confirm, () => null)
  await update($, isOn, () => false)
  cleanAgents = new Set()
  await logSwitch($, 'OFF → 개인')
  poll?.cancel()
  poll = undefined
  return 'bhop OFF: 개인 계정만 사용합니다.'
}

/**
 * Changes the mode, for later sessions too; the message to show. While on, a
 * change to `ajou-first` starts sending the main conversation, so it asks what
 * `turnOn` asks, and the old mode stays until the pane's answer.
 */
async function setMode($: $, to: Mode, force = false): Promise<string> {
  const { label, about } = MODES.find(m => m.value === to)!
  const from = await read($, mode)
  const on_ = await read($, isOn)
  if (on_ && from !== to && to === 'ajou-first' && !force) {
    const why = await whyAsk($)
    if (why) {
      await ask($, why)
      return `bhop: 모드를 아직 바꾸지 않았습니다. ${whyText(why)} 바꾸면 지금까지의 대화 전체가 Ajou로 전송됩니다. bhop 패널에서 확인해 주십시오.`
    }
  }
  await update($, confirm, () => null)
  if (from !== to) {
    // Between the two subagent modes the same agents keep going to Ajou.
    if (mainStaysPersonal(from) !== mainStaysPersonal(to)) cleanAgents = new Set()
    await update($, mode, () => to)
    if (on_) await logSwitch($, `모드 → ${label}`)
  }
  try {
    await $.store.set(MODE_KEY, to)
  } catch {
    return `bhop 모드: ${label}. ${about} 저장하지 못해 이 세션에만 적용됩니다.`
  }
  return `bhop 모드: ${label}. ${about}`
}

/** A button's press: switch, and say so in one short toast. */
async function togglePower($: $) {
  if (await read($, isOn)) {
    await turnOff($)
    $.ui.toast('bhop OFF → 개인 계정')
    return
  }
  const said = await turnOn($)
  if (await read($, isOn)) $.ui.toast('bhop ON → Ajou')
  else if (await read($, confirm)) await openPane($)
  else $.ui.toast(said)
}

/** The pane's answer to the blocked-path question. */
async function answerConfirm($: $, yes: boolean) {
  if (!yes) {
    await update($, confirm, () => null)
    $.ui.toast((await read($, isOn)) ? 'bhop: 모드를 바꾸지 않았습니다.' : 'bhop: 켜지 않았습니다.')
    return
  }
  // Already on: the question came from a change to `ajou-first`.
  if (await read($, isOn)) {
    $.ui.toast(await setMode($, 'ajou-first', true))
    return
  }
  const said = await turnOn($, true)
  $.ui.toast((await read($, isOn)) ? 'bhop ON → Ajou' : said)
}

/** The pane's mode picker. */
async function pickMode($: $, value: string) {
  const to = parseMode(value)
  if (!to || to === (await read($, mode))) return
  const said = await setMode($, to)
  if (!(await read($, confirm))) $.ui.toast(said)
}

async function pickModel($: $, value: string) {
  const id = value === NO_PICK ? null : parseModelId(value)
  if (id === undefined || id === (await read($, pickedModel))) return
  $.ui.toast(await setModel($, id))
}

async function openPane($: $) {
  await Promise.all([refreshRules($), refreshBalance($), refreshModels($)])
  await $.ui.open({ id: PANE, title: 'bazehop' })
}

/** Whether bhop is on for subagents only. */
async function sendsSubagents($: $): Promise<boolean> {
  return (await read($, isOn)) && mainStaysPersonal(await read($, mode))
}

/** Whether Claude is to hand work to Ajou's subagents by itself now. */
async function delegates($: $): Promise<boolean> {
  return (await read($, isOn)) && (await read($, mode)) === 'subagents-auto' && (await read($, route)).kind === 'ajou'
}

/**
 * Tells the main conversation to use subagents, or that it no longer should. A
 * row at the end leaves what was sent before, and its cache, as they are. What
 * was told is read from the messages the model gets, so a compaction that drops
 * the row brings it again.
 */
async function tellGuide($: $): Promise<void> {
  const change = guideChange(await delegates($), await $.session.messages({ as: 'api' }))
  if (change) await $.session.append({ message: { type: 'user', content: [{ type: 'text', text: change }] } })
}

const viewOf = (plan: ScanPlan, phase: ScanView['phase'], r?: Run): ScanView => {
  const [low, high] = estimate(plan)
  const outcome = r && { plan, results: r.results, unread: r.unread }
  return {
    kind: plan.kind,
    phase,
    target: plan.target,
    since: plan.since ?? null,
    files: plan.files,
    groups: plan.groups.length,
    blocked: plan.blocked,
    large: plan.large.length,
    low,
    high,
    done: r?.done ?? 0,
    found: outcome ? candidates(outcome) : 0,
    hasMap: outcome ? hasMap(outcome) : false,
    unread: r?.unread.length ?? 0,
    stopped: r?.stopped ?? null,
    problem: r?.problem ?? null,
  }
}

/** A view kept from before 0.8.0 names no kind. */
const kindOf = (s: ScanView) => KINDS[s.kind ?? 'scan']

/** How a scan ended. One that read little must not sound like a clean bill. */
function doneText(s: ScanView): string {
  const { candidate } = kindOf(s)
  if (s.kind === 'map' && (s.found || s.hasMap)) return '읽은 내용을 모아 메인 대화가 안내를 씁니다.'
  if (s.found) return `${candidate} ${s.found}개를 메인 대화가 확인합니다.`
  if (s.unread >= s.files) return '분석하지 못했습니다. 읽은 파일이 없습니다.'
  if (s.kind === 'map') return '안내를 쓸 내용을 얻지 못했습니다.'
  if (s.hasMap) return '파일 안에서는 후보를 찾지 못했습니다. 파일 사이의 구조를 메인 대화가 확인합니다.'
  return `${s.unread ? '읽은 파일에서는 ' : ''}${candidate}를 찾지 못했습니다.`
}

type Listed = { exitCode: number; tracked: Tracked[]; sizes: string; isCut: boolean }

/** The files git tracks at `spec` in the folder `at` ('' for the project's own), by their path from the project. */
async function listTracked($: $, at: string, spec: string, isLiteral: boolean): Promise<Listed> {
  const root = await $.session.root()
  const cwd = at ? `${root}/${at}` : root
  const listed = await $.process.run(['git', ...(isLiteral ? ['--literal-pathspecs'] : []), 'ls-files', '-s', '-z', '--', spec], { cwd })
  if (listed.exitCode !== 0) return { exitCode: listed.exitCode, tracked: [], sizes: '', isCut: false }
  const tracked = parseListing(listed.stdout)
  const sized = await $.process.run(['git', 'cat-file', '--batch-check=%(objectsize)'], { cwd, stdin: tracked.map(f => `${f.id}\n`).join('') })
  return { exitCode: sized.exitCode, tracked: tracked.map(f => ({ ...f, path: at ? `${at}/${f.path}` : f.path })), sizes: sized.stdout, isCut: listed.isStdoutTruncated }
}

/**
 * What the files under `at` changed since, and `git diff`'s list of them: since
 * `asked`, or where this branch left the main one. Work not yet committed counts.
 */
async function listChanged($: $, at: string, asked: string): Promise<{ since: string; out: string } | { problem: string }> {
  const root = await $.session.root()
  const git = (...args: string[]) => $.process.run(['git', ...args], { cwd: at ? `${root}/${at}` : root })
  if (asked && !isRef(asked)) return { problem: 'bhop: --changed= 뒤에는 브랜치, 태그, 커밋 하나만 적어 주십시오.' }
  for (const ref of asked ? [asked] : ['origin/HEAD', 'origin/main', 'origin/master', 'main', 'master']) {
    const base = await git('merge-base', 'HEAD', ref)
    if (base.exitCode !== 0) continue
    const diff = await git('diff', '--name-only', '-z', '--relative', '--no-ext-diff', base.stdout.trim(), '--')
    if (diff.exitCode === 0 && !diff.isStdoutTruncated) return { since: ref, out: diff.stdout }
    return { problem: 'bhop: 바뀐 파일의 목록을 얻지 못했습니다.' }
  }
  return { problem: asked ? `bhop: ${asked}을(를) 찾지 못했습니다.` : 'bhop: 비교할 기준 브랜치를 찾지 못했습니다. --changed=main처럼 지정해 주십시오.' }
}

/** Git repositories a few folders below `from`, not those inside another. */
async function reposBelow($: $, from: string): Promise<{ repos: string[]; isCut: boolean }> {
  const root = await $.session.root()
  const repos: string[] = []
  let level = [from]
  let looked = 0
  for (let depth = 0; depth <= REPO_DEPTH && level.length; depth++) {
    looked += level.length
    if (looked > REPO_DIRS_MAX) return { repos, isCut: true }
    const below = await Promise.all(
      level.map(async dir => {
        const entries = await $.fs.list(dir ? `${root}/${dir}` : root).catch(() => [])
        if (dir !== from && entries.some(e => e.name === '.git')) {
          repos.push(dir)
          return []
        }
        // A link is not a `dir`, so none is followed out of the project.
        return entries.filter(e => e.kind === 'dir' && !e.name.startsWith('.') && e.name !== 'node_modules').map(e => (dir ? `${dir}/${e.name}` : e.name))
      }),
    )
    level = below.flat()
  }
  return { repos: repos.sort(), isCut: false }
}

/** What `target`, a path from the project, is: its folder and name there, or undefined when it is not there or leads out. */
async function placeOf($: $, target: string): Promise<{ at: string; spec: string } | undefined> {
  if (target === '.') return { at: '', spec: '.' }
  const root = await $.session.root()
  const stat = await $.fs.stat(`${root}/${target}`).catch(() => undefined)
  if (!stat) return undefined
  const real = await realPath($, `${root}/${target}`)
  if (!real || !isInside(real, (await realPath($, root)) ?? root)) return undefined
  if (stat.kind === 'dir') return { at: target, spec: '.' }
  const cut = target.lastIndexOf('/')
  return { at: target.slice(0, Math.max(cut, 0)), spec: target.slice(cut + 1) }
}

/**
 * Plans a scan of `asked`: why it cannot run, or nothing once `planned`. Where
 * the project is no repository but holds one, that one is meant; `isGuessed`
 * then, as the person did not name it.
 */
async function planTarget($: $, { target: asked, since }: ScanArgs, kind: ScanKind): Promise<{ problem?: string; isGuessed?: boolean }> {
  if (run) return { problem: `bhop: 이미 ${KINDS[run.plan.kind].label}을 하고 있습니다.` }
  if (!(await loadCred($))) return { problem: `bhop: Ajou 키가 없습니다. 먼저 ${LOGIN}을 실행해 주십시오.` }
  const root = await $.session.root()
  let target = fromRoot(asked, root)
  if (target === undefined) return { problem: 'bhop: 이 세션의 폴더 안만 분석할 수 있습니다. 다른 폴더는 그 폴더에서 새 세션을 열어 주십시오.' }
  let isGuessed = false
  let listed: Listed
  let at = ''
  try {
    const place = await placeOf($, target)
    at = place?.at ?? ''
    // Not on the disk: perhaps a pattern, which git reads.
    listed = place ? await listTracked($, place.at, place.spec, true) : await listTracked($, '', target, false)
    if (listed.exitCode !== 0) {
      // A file that is there but in no repository has none below it to look in.
      const isFile = place !== undefined && place.spec !== '.'
      const { repos, isCut } = isFile ? { repos: [], isCut: false } : await reposBelow($, place?.at ?? '')
      const [only] = repos
      if (!only) return { problem: 'bhop: git 저장소를 찾지 못했습니다. git이 추적하는 파일만 분석할 수 있으니, 저장소 폴더를 지정하거나 그 폴더에서 새 세션을 열어 주십시오.' }
      const inside = place ? only : `${only}/${target}`
      const there = repos.length === 1 && !isCut ? await placeOf($, inside) : undefined
      if (!there) {
        const some = repos.slice(0, 5).map(r => `\n- /bhop ${kind} ${oneLine(r)}`).join('')
        const why = isCut ? '폴더가 많아 git 저장소를 다 찾아보지 못했습니다' : repos.length > 1 ? '이 폴더 안에 git 저장소가 여럿입니다' : `${oneLine(target)}을(를) 찾지 못했습니다`
        return { problem: `bhop: ${why}. 저장소 폴더를 지정해 주십시오.${some}${repos.length > 5 ? `\n- 그 밖에 ${repos.length - 5}개` : ''}` }
      }
      target = inside
      isGuessed = true
      at = there.at
      listed = await listTracked($, there.at, there.spec, true)
    }
  } catch {
    return { problem: 'bhop: git을 실행하지 못했습니다.' }
  }
  if (listed.exitCode !== 0) return { problem: 'bhop: git이 파일 목록을 주지 않았습니다. 그 폴더에서 git status가 되는지 확인해 주십시오.' }
  if (listed.isCut) return { problem: `bhop: 파일이 너무 많습니다. /bhop ${kind} src처럼 폴더를 지정해 주십시오.` }
  let files = withSizes(listed.tracked, listed.sizes)
  let from: string | undefined
  if (since !== undefined) {
    const changed = await listChanged($, at, since).catch(() => ({ problem: 'bhop: git을 실행하지 못했습니다.' }))
    if ('problem' in changed) return changed
    from = changed.since
    files = onlyChanged(files, changed.out, at)
    if (!files.length) return { problem: `bhop: ${from} 이후 바뀐 파일이 없습니다. 새로 만든 파일은 git add를 해야 보입니다.` }
  }
  const block = await loadBlock($)
  const plan = planScan(target, files, p => blockedBy(`${root}/${p}`, block) !== undefined, kind)
  plan.since = from
  if (!plan.files) return { problem: 'bhop: 분석할 소스 파일이 없습니다. git이 추적하는 파일만 봅니다.' }
  if (plan.groups.length > GROUPS_MAX) {
    return { problem: `bhop: 범위가 너무 넓습니다(파일 ${plan.files}개, 예상 ${estimate(plan).join('~')}크레딧). /bhop ${kind} src처럼 폴더를 지정해 주십시오.` }
  }
  planned = plan
  await update($, scan, () => viewOf(plan, 'ask'))
  return { isGuessed }
}

async function startScan($: $): Promise<void> {
  const plan = planned
  planned = undefined
  if (!plan || run) {
    if (!run) await update($, scan, () => null)
    return
  }
  const root = await $.session.root()
  const r: Run = { plan, root, next: 0, starting: 0, live: new Map(), early: new Map(), results: [], opened: new Map(), unread: [], done: 0, stopped: null, problem: null }
  run = r
  warned.clear()
  await update($, scan, () => viewOf(plan, 'run', r))
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, plan.groups.length) }, () => launch($, r)))
}

/** Starts the next group's agent, if the run still goes. */
async function launch($: $, r: Run): Promise<void> {
  const group = r.stopped === null ? r.plan.groups[r.next] : undefined
  if (!group) return
  const nth = ++r.next
  r.starting++
  let id: string | undefined
  try {
    const { kind } = r.plan
    const started = await $.agent.spawn({ subagentType: typeOf(kind), prompt: groupPrompt(r.root, group, kind), description: `${KINDS[kind].label} ${nth}/${r.plan.groups.length}` })
    id = started.agentId
  } catch {
    // counted as unread below
  }
  if (!id) r.problem ??= '에이전트를 시작하지 못함'
  if (id) scanners.add(id)
  if (id && !r.early.has(id)) {
    r.live.set(id, group)
    r.starting--
    return
  }
  r.starting--
  await settle($, r, group, id, id ? r.early.get(id) : undefined)
}

/** Takes one group's answer, or none when its agent failed, and goes on. */
async function settle($: $, r: Run, group: string[], id: string | undefined, answer: string | undefined): Promise<void> {
  if (answer === undefined) r.unread.push(...group)
  else {
    r.results.push(parseAnswer(answer))
    r.unread.push(...unopened(group, (id && r.opened.get(id)) || [], r.root))
  }
  r.done++
  await launch($, r)
  if (run !== r) return
  const isOver = !r.live.size && !r.starting && (r.stopped !== null || r.next >= r.plan.groups.length)
  if (!isOver) {
    await update($, scan, () => viewOf(r.plan, 'run', r))
    return
  }
  run = undefined
  r.unread.push(...r.plan.groups.slice(r.next).flat())
  const outcome = { plan: r.plan, results: r.results, unread: r.unread }
  await update($, scan, () => viewOf(r.plan, 'done', r))
  await refreshBalance($)
  $.ui.toast(`bhop: ${doneText(viewOf(r.plan, 'done', r))}`)
  // Resolves only once its turn starts, so it is not awaited here.
  if (candidates(outcome) || hasMap(outcome)) void $.prompt.submit({ text: reportPrompt(outcome) }).catch(() => $.ui.toast(`bhop: ${KINDS[r.plan.kind].label} 결과를 메인 대화에 넘기지 못했습니다. 다시 실행해 주십시오.`))
}

/** Stops a run: its agents' next requests are refused, so they end at once. */
async function stopScan($: $, why: string): Promise<void> {
  planned = undefined
  const r = run
  if (!r) {
    await update($, scan, () => null)
    return
  }
  if (r.stopped !== null) return
  r.stopped = why
  await update($, scan, () => viewOf(r.plan, 'run', r))
}

/** The answer a scanner's request gets instead of the personal account's. */
const refused = (why: string) => ({
  value: {
    status: 400,
    ok: false,
    headers: { 'content-type': 'application/json' },
    text: JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: `bhop 분석: ${why}` } }),
  },
})

/** `/bhop scan [경로] [--changed] [--yes]`, and its kin alike; the message to show. */
async function scanCommand($: $, kind: ScanKind, args: string): Promise<string> {
  const asked = parseArgs(args)
  const { problem, isGuessed } = await planTarget($, asked, kind)
  if (problem) return problem
  if (asked.isSure && !isGuessed) {
    await startScan($)
    return `bhop: ${KINDS[kind].label}을 시작했습니다. 이 코드는 Ajou로 전송됩니다.`
  }
  await openPane($)
  if (isGuessed) return `bhop: 이 폴더 안의 git 저장소 ${oneLine(planned?.target ?? '')}을(를) 찾아 패널에 띄웠습니다. 시작을 누르기 전에는 아무것도 보내지 않습니다.`
  return 'bhop: 분석할 범위와 예상 크레딧을 패널에 띄웠습니다. 시작을 누르기 전에는 아무것도 보내지 않습니다.'
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'bhop',
      description: 'bazehop: Ajou 크레딧을 먼저 사용합니다 (on | off | mode | model | scan | refactor | bugs | tests | docs | map | status | panel)',
      argumentHint: 'on | off | mode ajou-first|subagents|subagents-auto | model [이름] | scan|refactor|bugs|tests|docs|map [경로] [--changed] | status | panel',
    })
    try {
      await $.agent.register(READER)
      for (const { agent } of Object.values(KINDS)) await $.agent.register(agent)
    } catch {
      // the guide still stands; Claude picks another agent
    }
    $.ui.status(undefined) // the footer item replaced the status line
    const started = await next(e)
    void refreshRules($)
    // While on, the session keeps its own mode: another session may have saved
    // one that sends the main conversation, which this one never agreed to.
    if (!(await read($, isOn))) {
      const saved = parseMode(await $.store.get(MODE_KEY).catch(() => undefined))
      if (saved) await update($, mode, () => saved)
      const id = parseModelId(await $.store.get(MODEL_KEY).catch(() => undefined))
      if (id) await update($, pickedModel, () => id)
    }
    if (await read($, isOn)) {
      startPoll($)
      void refreshBalance($)
      void refreshModels($)
    }
    return started
  })

  on('command.run', { command: 'bhop' }, async ($, e) => {
    const arg = e.args.trim().toLowerCase()
    const kind = arg.split(/\s/)[0]
    if (isKind(kind)) return { text: await scanCommand($, kind, e.args.trim().slice(kind.length)) }
    if (arg === 'on' || arg === 'on force') {
      const text = await turnOn($, arg === 'on force')
      if (await read($, confirm)) await openPane($)
      return { text }
    }
    if (arg === 'off') return { text: await turnOff($) }
    if (arg === 'panel') {
      await openPane($)
      return { text: 'bhop 패널을 열었습니다.' }
    }
    if (arg === 'mode' || arg.startsWith('mode ')) {
      const to = parseMode(arg.slice('mode '.length).trim())
      if (!to) return { text: `사용법: /bhop mode ${MODES.map(m => m.value).join(' | ')}` }
      const text = await setMode($, to)
      if (await read($, confirm)) await openPane($)
      return { text }
    }
    if (arg === 'model' || arg.startsWith('model ')) return { text: await modelCommand($, arg.slice('model '.length).trim()) }
    if (arg === '' || arg === 'status') {
      if (await read($, isOn)) await refreshBalance($)
      const info = await refreshRules($)
      const picked = await read($, pickedModel)
      const b = await read($, balance)
      const where = whereText(await read($, isOn), await read($, route), await read($, mode))
      return { text: `bhop ${where}${b === null ? '' : ` · Ajou 잔액 ${fmt(b)}`}\n서브에이전트 모델: ${picked === null ? '그대로' : modelName(picked)}\nbaze.md: ${rulesText(info)} (${info.common ?? '?'})` }
    }
    return { text: '사용법: /bhop on | off | mode | model | scan | refactor | bugs | tests | docs | map | status | panel' }
  })

  // One item in the footer under the prompt, beside the engine's own labels;
  // a press opens the pane, where everything else lives (DESIGN.md §6).
  // A desktop clips the bottom of this row, so the label is in capitals (no
  // tail to lose), the text is small and the dot a low glyph.
  on('ui.render', { component: 'SessionMode' }, async ($, e, next) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    const on_ = await read($, isOn)
    const r = await read($, route)
    const b = await read($, balance)
    const { dot, color } = dotOf(on_, r)
    const tail = !on_ ? '' : r.kind !== 'ajou' ? ' 개인' : b !== null ? ` ${percentLeft(b)}%` : ''
    return (
      <Box flexDirection="row">
        <Button key="bhop" plain onPress={() => openPane($)}>
          <Text size="caption" color={color} dimColor={!color}>{e.surface === 'terminal' ? dot : '•'}</Text>
          <Text size="caption"> BHOP{tail}</Text>
        </Button>
        <Text> </Text>
        {await next(e)}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Select, Text } = $.ui.resolve(e)
    // Every surface but the terminal draws Svg.
    const Svg = e.surface === 'terminal' ? undefined : $.ui.resolve(e).Svg
    const on_ = await read($, isOn)
    const r = await read($, route)
    const m = await read($, mode)
    const b = await read($, balance)
    const info = await read($, rules)
    const log = await read($, switches)
    const picked = await read($, pickedModel)
    const list = await read($, models)
    const pickedRow = list.find(x => x.id === picked)
    const asked = await read($, confirm)
    const cost = await read($, confirmCost)
    const s = await read($, scan)
    const now = await $.clock.now()
    const days = daysToReset(now)
    const pct = b === null ? 0 : percentLeft(b)
    const { dot, color } = dotOf(on_, r)
    const barRows = e.surface === 'terminal' ? 1 : 0.3
    const time = (at: number) => new Date(at).toTimeString().slice(0, 5)
    // Beside the chat the pane is tall: one column. Under it, wide: two.
    const wide = isWide(e.props.bodyColumns, e.props.scroll.bodyRows)
    const track = e.surface === 'terminal' ? 'userMessageBackground' : 'promptBorder'
    const fill = pct < 10 ? 'warning' : 'success'
    const amount = (
      <Box flexDirection="column">
        <Text size="title" weight="semibold" tabular>{b === null ? '–' : fmt(b)}</Text>
        <Text dimColor>{b === null ? '잔액을 조회하지 못했습니다' : `${fmt(MONTHLY)} 중 ${pct}% 남음`}</Text>
      </Box>
    )
    const resetIn = days === 1 ? '내일' : `${days}일 뒤`
    const power = <Button key="power" variant={!wide && !on_ ? 'primary' : 'secondary'} label={on_ ? '끄기' : '켜기'} onPress={() => togglePower($)} />
    const refresh = <Button key="refresh" plain dimColor label="새로고침" onPress={() => Promise.all([refreshBalance($), refreshRules($), refreshModels($, true)])} />
    const reset = (
      <Box flexDirection="column">
        <Box flexDirection="row" justifyContent="space-between" alignItems="center">
          <Text dimColor>{resetIn} 초기화</Text>
          {wide && refresh}
        </Box>
        {b !== null && b > 0 && <Text dimColor>하루 {fmt(perDay(b, now))}씩 쓰면 소진</Text>}
      </Box>
    )
    const card = (name: string, value: string) => (
      <Box key={name} flexDirection="column" flexGrow={1} width="50%" paddingX={1} paddingY={0.5} borderStyle="round" borderColor="promptBorder">
        <Text size="caption" dimColor>{name}</Text>
        <Text weight="semibold" tabular>{value}</Text>
      </Box>
    )
    // The tall pane shows a ring with the balance inside and a card for each
    // other figure. A terminal draws no Svg: a bar standing up, the figures beside.
    const gaugeRows = Math.max(6, Math.min(12, Math.floor(e.props.scroll.bodyRows / 3)))
    const filledRows = e.surface === 'terminal' ? Math.max(1, Math.round((gaugeRows * pct) / 100)) : (gaugeRows * pct) / 100
    const usage = wide ? (
      <Box flexDirection="column">
        {amount}
        <Box key="bar" width="100%" height={barRows} marginTop={barRows / 2} marginBottom={barRows / 2} backgroundColor={track}>
          {pct > 0 && <Box width={`${pct}%`} height={barRows} backgroundColor={fill} />}
        </Box>
        {reset}
      </Box>
    ) : Svg ? (
      <Box flexDirection="column" rowGap={1}>
        <Box key="ring" alignSelf="center">
          <Svg source={ringSvg(pct, pct < 10)} width={RING} height={RING} alt={b === null ? '잔액 조회 실패' : `잔액 ${pct}% 남음`} />
          <Box position="absolute" top={0} left={0} right={0} bottom={0} flexDirection="column" alignItems="center" justifyContent="center">
            <Text size="title" weight="semibold" tabular>{b === null ? '–' : fmt(b)}</Text>
            <Text size="caption" dimColor>{b === null ? '조회하지 못함' : `${fmt(MONTHLY)} 중 ${pct}% 남음`}</Text>
          </Box>
        </Box>
        <Box key="cards" flexDirection="row" columnGap={1}>
          {card('초기화', resetIn)}
          {card('하루 권장', b === null ? '–' : fmt(perDay(b, now)))}
        </Box>
      </Box>
    ) : (
      <Box flexDirection="row" columnGap={2}>
        <Box key="gauge" flexDirection="column" justifyContent="flex-end" flexShrink={0} width={2} height={gaugeRows} backgroundColor={track}>
          {pct > 0 && <Box width={2} height={filledRows} backgroundColor={fill} />}
        </Box>
        <Box flexDirection="column" flexGrow={1} justifyContent="space-between">
          {amount}
          {reset}
        </Box>
      </Box>
    )
    const details = (
      <Box flexDirection="column">
        <Text size="caption" dimColor>모드</Text>
        <Select
          key="mode"
          options={MODES.map(({ value, label }) => ({ value, label }))}
          value={m}
          onSelect={value => pickMode($, value)}
        />
        <Text size="caption" dimColor>{MODES.find(x => x.value === m)?.about}</Text>
        <Box flexDirection="column" marginTop={1}>
          <Text size="caption" dimColor>서브에이전트 모델</Text>
          <Select
            key="model"
            options={[
              { value: NO_PICK, label: '그대로' },
              ...(picked !== null && !pickedRow ? [{ value: picked, label: modelName(picked) }] : []),
              ...list.map(x => ({ value: x.id, label: priceText(x) ? `${x.name} · ${priceText(x)}` : x.name })),
            ]}
            value={picked ?? NO_PICK}
            onSelect={value => pickModel($, value)}
          />
          {picked !== null && list.length > 0 && !pickedRow ? (
            <Text size="caption" color="warning">Ajou 목록에 없는 모델이라 적용하지 않습니다.</Text>
          ) : (
            <Text size="caption" dimColor>
              {list.length === 0
                ? '모델 목록을 가져오지 못했습니다. 새로고침을 눌러 주십시오.'
                : picked === null
                  ? 'Claude나 에이전트 설정이 정한 모델을 씁니다. 숫자는 1,000토큰당 입력/출력 크레딧입니다.'
                  : 'Ajou로 보내는 새 서브에이전트 중 모델을 따로 정하지 않은 것에 씁니다.'}
            </Text>
          )}
        </Box>
        {info && !info.hasCommon && !info.hasProject && (
          <Box marginTop={1}>
            <Text size="caption" color="warning">baze.md가 없어 Ajou 요청이 규칙 없이 전송됩니다.</Text>
          </Box>
        )}
        {/* Above the log, which grows on each press: the buttons stay put. */}
        {!wide && (
          <Box key="actions" flexDirection="row" alignItems="center" columnGap={2} marginTop={1}>
            {power}
            {refresh}
          </Box>
        )}
        {log.length > 0 && (
          <Box flexDirection="column" marginTop={1}>
            <Text size="caption" dimColor>최근 전환</Text>
            {log.slice(-3).reverse().map(s => (
              <Box key={`${s.at}-${s.text}`} flexDirection="row" columnGap={1}>
                <Text size="caption" dimColor tabular>{time(s.at)}</Text>
                <Text size="caption">{s.text}</Text>
              </Box>
            ))}
          </Box>
        )}
      </Box>
    )
    return (
      <Box flexDirection="column">
        {asked && (
          <Box flexDirection="column" marginBottom={1}>
            <Text bold>⚠ {on_ ? '모드를 바꾸기' : '켜기'} 전에 확인해 주십시오</Text>
            {asked.length > 0 && <Text>{hitsText(asked)}</Text>}
            {cost && <Text color="warning">{costText(cost)}{b === null ? '' : ` (남은 ${fmt(b)})`}</Text>}
            {cost && <Text size="caption" dimColor>새 대화에서 켜거나 서브에이전트만 보내는 모드를 쓰면 적게 듭니다.</Text>}
            <Text>{on_ ? '바꾸면' : '켜면'} 지금까지의 대화 전체가 Ajou 게이트웨이로 전송됩니다.</Text>
            <Box marginTop={1}>
              <Button key="no" variant="primary" label={on_ ? '바꾸지 않기' : '켜지 않기'} onPress={() => answerConfirm($, false)} />
              <Text> </Text>
              <Button key="yes" label={on_ ? '그래도 바꾸기' : '그래도 켜기'} onPress={() => answerConfirm($, true)} />
            </Box>
          </Box>
        )}
        {s && (
          <Box key="scan" flexDirection="column" marginBottom={1} paddingX={1} borderStyle="round" borderColor="promptBorder">
            <Text weight="semibold">
              {kindOf(s).label} · {s.target === '.' ? '프로젝트 전체' : s.target}{s.since ? ` · ${s.since} 이후 바뀐 파일` : ''}
            </Text>
            {s.phase === 'ask' && (
              <Box flexDirection="column">
                <Text>파일 {s.files}개를 에이전트 {s.groups}개가 읽습니다.</Text>
                {kindOf(s).about && <Text>{kindOf(s).about}</Text>}
                <Text>예상 {s.low}~{s.high}크레딧{b === null ? '' : ` (남은 ${fmt(b)})`}</Text>
                {s.blocked + s.large > 0 && <Text size="caption" dimColor>제외: 차단 경로 {s.blocked}개, 너무 큰 파일 {s.large}개</Text>}
                <Text color="warning">시작하면 이 코드가 Ajou 게이트웨이로 전송됩니다.</Text>
              </Box>
            )}
            {s.phase === 'run' && <Text>{s.stopped === null ? `읽는 중 ${s.done}/${s.groups}${s.kind === 'map' ? '' : ` · 후보 ${s.found}개`}` : `멈추는 중 · ${s.stopped}`}</Text>}
            {s.phase === 'done' && (
              <Box flexDirection="column">
                <Text>{doneText(s)}</Text>
                {s.unread > 0 && <Text color="warning">읽지 못한 파일 {s.unread}개{(s.stopped ?? s.problem) === null ? '' : ` · ${s.stopped ?? s.problem}`}</Text>}
              </Box>
            )}
            <Box marginTop={1} flexDirection="row" columnGap={1}>
              {s.phase === 'ask' && <Button key="scan-start" variant="primary" label="시작" onPress={() => startScan($)} />}
              {s.phase === 'ask' && <Button key="scan-cancel" label="취소" onPress={() => stopScan($, '취소함')} />}
              {s.phase === 'run' && s.stopped === null && <Button key="scan-stop" label="중지" onPress={() => stopScan($, '사용자가 중지함')} />}
              {s.phase === 'done' && <Button key="scan-close" label="닫기" onPress={() => stopScan($, '닫음')} />}
            </Box>
          </Box>
        )}
        <Box flexDirection="row" justifyContent="space-between" alignItems="center">
          <Text weight="semibold">
            <Text color={color}>{dot}</Text> {headline(on_, r, m)}
          </Text>
          {wide && power}
        </Box>
        <Box key="body" flexDirection={wide ? 'row' : 'column'} marginTop={1}>
          <Box width={wide ? '50%' : '100%'} flexDirection="column" paddingRight={wide ? 3 : 0}>{usage}</Box>
          <Box width={wide ? '50%' : '100%'} flexDirection="column" marginTop={wide ? 0 : 1}>{details}</Box>
        </Box>
      </Box>
    )
  })

  // While requests go to Ajou, a tool call may not touch a blocked path: what
  // it read would go to the gateway with the next request (DESIGN.md §4). A
  // clean subagent keeps to it on the personal account too: its requests may
  // go to Ajou again once the balance is back.
  on('tool.call', async ($, e, next) => {
    // Grep of a folder: blocked files are left out of the search.
    const input = e as unknown as Record<string, unknown>
    const clean = (block: Block) => (e.tool === 'Grep' ? { ...e, glob: grepGlob(input, block) } : e)
    if (e.agentId !== undefined && scanners.has(e.agentId)) {
      const root = await $.session.root()
      const block = await loadBlock($)
      const path = input.file_path ?? input.path
      const real = typeof path === 'string' && path ? await realPath($, path) : undefined
      const isOut = typeof real === 'string' && !isInside(real, (await realPath($, root)) ?? root)
      const why = (await whyBlocked($, e.tool, input, block)) ?? outsideRoot(e.tool, input, root) ?? (isOut ? String(path) : undefined)
      if (why !== undefined) return { deny: `bhop 분석: 차단 경로나 프로젝트 폴더 밖(${why})은 읽지 않습니다.` }
      const ran = await next(clean(block))
      if (e.tool === 'Read' && ran.deny === undefined && typeof input.file_path === 'string') run?.opened.set(e.agentId, (run.opened.get(e.agentId) ?? new Set()).add(input.file_path))
      return ran
    }
    if (!(await read($, isOn))) return next(e)
    const m = await read($, mode)
    const isAway = m === 'ajou-first' && (await read($, route)).kind !== 'ajou'
    if (!isAway && !goesToAjou(m, e.agentId, cleanAgents)) return next(e)
    if (isConnector(e.tool, await connectors($))) {
      // What it answers would go to Ajou: now, or with the history once credits are back.
      const label = connectorLabel(e.tool)
      if (isAway) {
        touched.add(label)
        return next(e)
      }
      await logSwitch($, `차단: ${label}`)
      return { deny: `bhop: Ajou로 보내는 중에는 claude.ai ${label}의 도구를 쓰지 않습니다. 필요하면 사용자에게 /bhop off 후 다시 요청해 달라고 안내해 주십시오.` }
    }
    let block: Block | undefined
    let hit: string | undefined
    try {
      block = await loadBlock($)
      hit = await whyBlocked($, e.tool, input, block)
    } catch {
      hit = '확인 실패'
    }
    if (isAway) {
      if (hit) touched.add(hit)
      return next(e)
    }
    if (!hit && block) return next(clean(block))
    await logSwitch($, `차단: ${e.tool} (${hit})`)
    return {
      deny: `bhop: Ajou로 보내는 중에는 차단 경로(${hit})를 다루지 않습니다. 필요하면 사용자에게 /bhop off 후 다시 요청해 달라고 안내해 주십시오.`,
    }
  }).catch(($, e, next) => (e.agentId !== undefined && scanners.has(e.agentId) ? { deny: 'bhop 분석: 확인하지 못해 막았습니다.' } : next(e)))

  // The model hears of the reader only while the guide stands.
  on('agent.offer', { agent: READER_TYPE }, async ($, e, next) => ((await delegates($)) ? next(e) : { isOffered: false }))

  // At `turn.start` the turn's first request is already made: a row added there
  // goes with the one after.
  on('prompt.submit', async ($, e, next) => {
    // In auto mode the engine also gives main each scanner's report as it came.
    // `settle` hands them over once. Rewriting such a message changes nothing
    // (2.1.354), so it is dropped and the engine's warning sent on by itself.
    const report = e.origin?.kind === 'peer' ? handedBack(e.text) : undefined
    if (report && scanners.has(report.id)) {
      if (report.warning && !warned.has(report.warning)) {
        warned.add(report.warning)
        // A row for main's next request: a prompt cannot be submitted from here.
        await $.session.append({ message: { type: 'user', content: [{ type: 'text', text: warningPrompt(report.warning) }] } })
      }
      return { drop: 'bhop: 분석 에이전트의 보고는 모아서 따로 전달합니다.' }
    }
    await tellGuide($)
    return next(e)
  }).catch(($, e, next) => next(e))

  // Where main stays personal, note each agent that starts with a context of its own; only
  // these go to Ajou (mode.ts).
  on('agent.spawn', async ($, e, next) => {
    if (SCAN_TYPES.includes(e.subagentType ?? '')) {
      const started = await next(e)
      if (started.agentId) scanners.add(started.agentId)
      return started
    }
    const agents = cleanAgents
    const covered = startsClean(e) && (await sendsSubagents($))
    const model = await modelFor($, e)
    const started = await next(model ? { ...e, model } : e)
    // Turned off or changed meanwhile, `cleanAgents` is another set by now.
    if (covered && started.agentId) agents.add(started.agentId)
    return started
  })

  // Only the commands start these.
  for (const agent of SCAN_TYPES) on('agent.offer', { agent }, () => ({ isOffered: false }))

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    const id = e.agentId
    const r = run
    if (id === undefined || !r || !scanners.has(id)) return result
    const answer = e.reason === 'answer' ? e.answer : undefined
    if (answer === undefined) r.problem ??= '에이전트가 오류로 끝남'
    const group = r.live.get(id)
    if (group) {
      r.live.delete(id)
      await settle($, r, group, id, answer)
    } else r.early.set(id, answer)
    return result
  })

  // Record which tools come from claude.ai connectors, so a routed request
  // leaves them out (DESIGN.md §3.2).
  on('tool.describe', async ($, e, next) => {
    const server = (e as { mcpServer?: { type?: string } }).mcpServer
    if (server?.type === 'claudeai-proxy') {
      seenConnectors.add(e.tool)
      await update($, connectorTools, list => (list.includes(e.tool) ? list : [...list, e.tool]))
    }
    return next(e)
  })

  on('http.fetch', async ($, e, next) => {
    if (next.origin.plugin !== 'engine') return next(e)
    let url: URL
    try {
      url = new URL(e.url)
    } catch {
      return next(e)
    }
    if (url.pathname !== '/v1/messages') return next(e)
    const agent = agentOf(e.init?.headers as Record<string, string> | undefined)
    if (agent !== undefined && scanners.has(agent)) {
      if (!run || run.stopped !== null) return refused('분석이 끝났습니다.')
      const key = await loadCred($)
      const safe = key && gatewayBody(e.init?.body, await connectors($))
      if (!key || safe === undefined) {
        const problem = key ? '개인 지침 표시가 섞여 있어 보내지 않음' : 'Ajou 키가 없음'
        run.problem ??= problem
        return refused(problem)
      }
      const sent = await next(toGateway(e, url, key, safe))
      if (sent.deny !== undefined) return refused('게이트웨이로 보내지 못했습니다.')
      if (!FALLBACK.has(sent.value.status)) return sent
      const why = sent.value.status === 402 ? 'Ajou 크레딧이 소진됨' : `Ajou 키 오류 ${sent.value.status}`
      await stopScan($, why)
      return refused(why)
    }
    if (!(await read($, isOn))) return next(e)
    if ((await read($, route)).kind !== 'ajou') return next(e)
    if (!goesToAjou(await read($, mode), agent, cleanAgents)) return next(e)

    const cred = await loadCred($)
    if (!cred) {
      await update($, route, () => ({ kind: 'no-key' }) as Route)
      await logSwitch($, 'Ajou 키 없음 → 개인')
      $.ui.toast(`bhop: Ajou 키가 없어 개인 계정으로 보냅니다. ${LOGIN} 후 다시 켜 주십시오.`)
      return next(e)
    }
    const body = gatewayBody(e.init?.body, await connectors($), await loadRules($))
    if (body === undefined) {
      if (Date.now() - unsafeToldAt > UNSAFE_QUIET_MS) {
        unsafeToldAt = Date.now()
        await logSwitch($, '개인 지침 표시가 섞인 요청 → 개인')
        $.ui.toast('bhop: 요청에 개인 지침 표시가 섞여 있어 Ajou 대신 개인 계정으로 보냅니다. 이 내용이 대화에 남아 있는 동안 계속됩니다.')
      }
      return next(e)
    }

    const routed = await next(toGateway(e, url, cred, body))
    if (routed.deny !== undefined) return next(e)

    const status = routed.value.status
    if (!FALLBACK.has(status)) {
      if (routed.value.ok) void refreshBalance($)
      return routed
    }
    if (status === 402) {
      await update($, route, () => ({ kind: 'exhausted', at: Date.now() }) as Route)
      await logSwitch($, 'Ajou 소진(402) → 개인')
      $.ui.toast('bhop: Ajou 크레딧이 소진되어 개인 계정으로 전환합니다.')
    } else if (status === 401 || status === 403) {
      await update($, route, () => ({ kind: 'key-error', status }) as Route)
      await logSwitch($, `Ajou 키 거절(${status}) → 개인`)
      $.ui.toast(`bhop: Ajou 키가 거절되어(${status}) 개인 계정으로 전환합니다.`)
    }
    return next(e)
  }).catch(($, e, next) => {
    const agent = agentOf(e.init?.headers as Record<string, string> | undefined)
    return agent !== undefined && scanners.has(agent) ? refused('요청을 처리하지 못했습니다.') : next(e)
  })
}
