import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import { bazeRules, connectorLabel, connectorsUsed, gatewayBody, isConnector, modelOf, scrub } from './gateway'
import { blockedBy, blockedInHistory, type Block, grepGlob, isInside } from './guard'
import {
  addConnector,
  bhopDir,
  connectors,
  type $,
  FALLBACK,
  gateway,
  loadBlock,
  loadCred,
  LOGIN,
  ownFiles,
  readText,
  realPath,
  toGateway,
  whyBlocked,
} from './io'
import { costText, findModel, firstCost, type FirstCost, modelName, parseModelId, parseModels, priceText, takesPick, type Model } from './models'
import { agentOf, DEFAULT_MODE, goesToAjou, guideChange, mainStaysPersonal, modeList, MODES, namedMode, parseMode, READER, READER_TYPE, startsClean, type Mode, isGuide } from './mode'
import { isKind, KINDS, oneLine, parseArgs, SCAN_TYPES, type ScanKind } from './scan'
import {
  addScanner,
  doneText,
  endScanner,
  forgetCommand,
  handOver,
  isScanner,
  judgeCall,
  kindOf,
  noteOpened,
  planTarget,
  readyRequest,
  type Run,
  scanView,
  startScan,
  stopRefused,
  stopScan,
  takeReport,
} from './run'
import { markAsked, takeVerdicts } from './recall'
import { type Carry, carryKey, carryNote, parseCarry } from './carry'
import { addMet, endText, isLow, isRefilled, isTrouble, keyReason, lowText, markOf, MAY_END, parseMet, TROUBLE_AFTER, troubleText } from './credit'
import { daysToReset, isWide, MONTHLY, percentLeft, perDay, RING, ringSvg } from './view'
import type { Route, RulesInfo, Switch } from '../types'

// bazehop: send the engine's model requests to the Ajou BAZE gateway while
// bhop is on, and the same request to the person's own account when the
// gateway says the credit (402) or the key (401/403) is gone (DESIGN.md §3).
// Ajou requests carry the person's baze.md rules instead of their private
// global instructions (§4).

const POLL_MS = 5 * 60 * 1000

const isOn = atom({ plugin: 'bazehop', key: 'isOn' } as const, false)
const route = atom({ plugin: 'bazehop', key: 'route' } as const, { kind: 'ajou' } as Route)
const balance = atom({ plugin: 'bazehop', key: 'balance' } as const, null as number | null)
const unserved = atom({ plugin: 'bazehop', key: 'unserved' } as const, null as string | null)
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

/** The conversation whose credits were last found low, and the one the personal account refused. */
const lowIn = atom({ plugin: 'bazehop', key: 'lowIn' } as const, null as string | null)
const endedIn = atom({ plugin: 'bazehop', key: 'endedIn' } as const, null as string | null)
/** The note an earlier conversation of this project left, if any. */
const carry = atom({ plugin: 'bazehop', key: 'carry' } as const, null as Carry | null)

type BazeMd = { text?: string; isRefused: boolean }

/** The common and the project baze.md, for the pane and for a request alike. */
async function readBoth($: $): Promise<{ path?: string; common: BazeMd; project: BazeMd }> {
  const [dir, root, block] = await Promise.all([bhopDir($), $.session.root(), loadBlock($)])
  const path = dir && `${dir}/baze.md`
  const [common, project] = await Promise.all([readRules($, path, block), readRules($, `${root}/baze.md`, block, root)])
  return { path, common, project }
}

/** Which baze.md files are in use, kept for the pane and /bhop status. */
async function refreshRules($: $): Promise<RulesInfo> {
  const { path, common, project } = await readBoth($)
  const info: RulesInfo = { common: path ?? null, hasCommon: Boolean(common.text?.trim()), hasProject: Boolean(project.text?.trim()) }
  if (common.isRefused || project.isRefused) $.ui.toast('bhop: baze.md가 차단 경로나 프로젝트 밖으로 이어지는 링크라 보내지 않습니다.')
  await update($, rules, () => info)
  return info
}

/**
 * A baze.md's text. It goes out with every request, so a link to a blocked path
 * is not read, nor is a project's that leads out of the project.
 */
async function readRules($: $, path: string | undefined, block: Block, root?: string): Promise<BazeMd> {
  const real = path && (await realPath($, path))
  if (real === undefined || real === '') return { isRefused: false }
  const base = root === undefined ? undefined : ((await realPath($, root)) ?? root)
  if (real === null || blockedBy(real, block) || (base !== undefined && !isInside(real, base))) return { isRefused: true }
  return { text: await readText($, path), isRefused: false }
}

/** Blocked paths the conversation so far already holds, as Ajou would see it. */
async function blockedSoFar($: $): Promise<string[]> {
  try {
    const messages = await $.session.messages({ as: 'api' })
    return [...new Set([...blockedInHistory(scrub(messages, await ownFiles($)), await loadBlock($)), ...connectorsUsed(messages, await connectors($)), ...touched])]
  } catch {
    return ['대화 기록을 확인하지 못함', ...touched]
  }
}

/** The baze.md text for this request, read fresh so edits apply at once. */
async function loadRules($: $): Promise<string | undefined> {
  const { common, project } = await readBoth($)
  return bazeRules(common.text, project.text)
}

const fmt = (n: number) => Math.round(n).toLocaleString('en-US')
const MODE_KEY = 'mode'
const MODEL_KEY = 'subagent-model'
/** The pane's word for no pick; no model id looks like it. */
const NO_PICK = 'none'
const PANE = 'bazehop'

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

let poll: { cancel: () => void } | undefined

const MET_KEY = 'ajou-sessions'
/** The conversation Ajou answered in this process, noted in the store already. */
let metId: string | undefined
/** The one whose beginning is noted too. */
let markedId: string | undefined
/** The conversation the person was last told is Ajou's. */
let toldMetId: string | undefined
/** Subagents Ajou has answered. */
const metAgents = new Set<string>()
/** The balance as main's turn began, and what its last one took. */
let turnFrom: number | null = null
let lastSpent = 0
/** The balance read after the latest answer, and how long a turn's end waits for it. */
let lastRead: Promise<void> = Promise.resolve()
const LAST_READ_MS = 3000
/** Whether this ON has left Ajou. In memory: requests refused at the same moment each still see the old state. */
let hasLeft = false
/** The models a request was told of as not served, under this ON. */
const toldUnserved = new Set<string>()
/** Failures in a row, by agent ('' is main), and whether the person was told of them. */
const failures = new Map<string, number>()
let isTroubleTold = false
/** So long without the head of an answer is worth a word. */
const SLOW_MS = 30_000

/** Notes that Ajou has answered this conversation; the store keeps it for a later resume. */
async function noteMet($: $): Promise<void> {
  // Nothing here may fail the request: Ajou has answered it.
  try {
    const id = await $.session.id()
    if (metId === id) return
    metId = id
    await $.store.set(MET_KEY, addMet(parseMet(await $.store.get(MET_KEY)), id, await $.clock.now()))
  } catch {
    // known in this process at least
  }
}

/** Notes how a conversation Ajou has answered begins, once it has an answer, to know a copy of it by. */
async function noteMark($: $): Promise<void> {
  try {
    const id = await $.session.id()
    if (metId !== id || markedId === id) return
    const mark = markOf(await $.session.messages())
    if (mark === undefined) return
    markedId = id
    const met = parseMet(await $.store.get(MET_KEY))
    if (met.some(m => m.id === id && !m.mark)) await $.store.set(MET_KEY, met.map(m => (m.id === id ? { ...m, mark } : m)))
  } catch {
    // a copy is not known then
  }
}

/** Whether Ajou has ever answered this conversation. */
async function hasMet($: $): Promise<boolean> {
  try {
    const id = await $.session.id()
    if (metId === id) return true
    const met = parseMet(await $.store.get(MET_KEY))
    if (met.some(m => m.id === id)) return true
    // A copy (`/branch`, `--fork-session`) has an id of its own and the same beginning.
    const mark = met.some(m => m.mark) ? markOf(await $.session.messages()) : undefined
    return mark !== undefined && met.some(m => m.mark === mark)
  } catch {
    return false
  }
}

/**
 * Sets a conversation up with what was saved. Each has a state of its own, so
 * after `/clear` too the mode is the default until this puts the saved one back.
 */
async function takeUp($: $): Promise<void> {
  // What is kept in memory was the last conversation's.
  hasLeft = (await read($, route)).kind !== 'ajou'
  failures.clear()
  isTroubleTold = false
  // While on, the session keeps its own mode: another session may have saved
  // one that sends the main conversation, which this one never agreed to.
  if (!(await read($, isOn))) {
    poll?.cancel()
    poll = undefined
    const saved = parseMode(await $.store.get(MODE_KEY).catch(() => undefined))
    if (saved) await update($, mode, () => saved)
    const id = parseModelId(await $.store.get(MODEL_KEY).catch(() => undefined))
    if (id) await update($, pickedModel, () => id)
    await tellMet($)
    return
  }
  startPoll($)
  void refreshBalance($)
  void refreshModels($)
}

/** Tells, of a conversation taken up again while off, that Ajou has answered it: the personal account may refuse it. */
async function tellMet($: $): Promise<void> {
  try {
    const id = await $.session.id()
    if (toldMetId === id || !(await hasMet($)) || !(await $.session.messages()).length) return
    toldMetId = id
    const how = mainStaysPersonal(await read($, mode)) ? '/bhop mode ajou-first로 바꾸고 /bhop on을' : '/bhop on을'
    $.ui.toast(`bhop: Ajou에서 쓰던 대화입니다. 지금은 꺼져 있어 개인 계정이 거절할 수 있습니다. 이어 가려면 먼저 ${how} 입력해 주십시오.`)
  } catch {
    // only a word of advice
  }
}

/**
 * The process went on under another conversation. An empty one (`/clear`) holds
 * nothing of what was read before, and is told of a note as a new session is.
 */
async function afterSwap($: $): Promise<void> {
  if ((await $.session.messages()).length) return
  touched.clear()
  // A question about the conversation that is gone.
  await update($, confirm, () => null)
  await tellCarry($)
}

/** Leaves a note for a new conversation to go on from. A failure costs only that. */
async function leaveCarry($: $, hasEnded: boolean): Promise<void> {
  try {
    const [from, root, at] = await Promise.all([$.session.id(), $.session.root(), $.clock.now()])
    const [all, hits, own] = await Promise.all([$.session.messages(), blockedSoFar($), ownFiles($)])
    // The new conversation may go to Ajou, and the note has no label to be cut by.
    const rows = all.map(r => ({ ...r, text: scrub(r.text, own) as string }))
    // The engine keeps our own word on a refusal as if it were an answer.
    const note = carryNote(rows.filter(r => !isGuide(r.text) && !r.text.includes(endText(false))), root, hits.length > 0)
    if (note) await $.store.set(carryKey(root), { from, at, ...note, hasEnded, isTold: false } satisfies Carry)
  } catch {
    // no note: the earlier conversation can still be read
  }
}

/** Reads the note of another conversation of this project; null where there is none. */
async function refreshCarry($: $): Promise<Carry | null> {
  try {
    const [id, root, now] = await Promise.all([$.session.id(), $.session.root(), $.clock.now()])
    const found = parseCarry(await $.store.get(carryKey(root)), now)
    const left = found?.from === id ? null : found
    await update($, carry, () => left)
    return left
  } catch {
    return null
  }
}

/** Tells a new conversation, once, that one that was refused left a note. */
async function tellCarry($: $): Promise<void> {
  const left = await refreshCarry($)
  if (!left?.hasEnded || left.isTold) return
  $.ui.toast(`bhop: 끊긴 지난 대화(${left.first})를 이어 쓸 수 있습니다. bhop 패널에서 「지난 대화 이어 쓰기」를 눌러 주십시오.`)
  try {
    await $.store.set(carryKey(await $.session.root()), { ...left, isTold: true } satisfies Carry)
  } catch {
    // told again next time
  }
}

async function dropCarry($: $): Promise<void> {
  const shown = await read($, carry)
  await update($, carry, () => null)
  try {
    const key = carryKey(await $.session.root())
    // Another conversation may have left a newer one since the pane was drawn.
    const kept = (await $.store.get(key)) as Partial<Carry> | undefined
    if (kept?.from === shown?.from && kept?.at === shown?.at) await $.store.delete(key)
  } catch {
    // it goes with its age
  }
}

/** Puts the note in the prompt box, after what is there. The person sends it. */
async function useCarry($: $): Promise<void> {
  const left = await read($, carry)
  if (!left) return
  const draft = await $.prompt.read().then(b => b.text, () => '')
  const gap = !draft.trim() || draft.endsWith('\n\n') ? '' : '\n\n'
  const { isFilled } = await $.prompt.fill({ text: gap + left.text, mode: 'append' }).catch(() => ({ isFilled: false }))
  if (!isFilled) {
    $.ui.toast('bhop: 입력창에 넣지 못했습니다. 열린 확인 창이 있으면 닫고 다시 눌러 주십시오.')
    return
  }
  await dropCarry($)
  $.ui.toast('bhop: 지난 대화의 내용을 입력창에 넣었습니다. 읽어 보고 보내 주십시오.')
}

/** Says once a conversation that its credits are about to end. */
async function warnLow($: $, left: number): Promise<void> {
  if (!(await read($, isOn)) || mainStaysPersonal(await read($, mode)) || (await read($, route)).kind !== 'ajou') return
  const spent = Math.max(lastSpent, turnFrom === null ? 0 : turnFrom - left)
  const id = await $.session.id()
  const told = (await read($, lowIn)) === id
  if (!isLow(left, spent)) {
    // A refill: the next end is told of anew.
    if (told && left > (turnFrom ?? left)) await update($, lowIn, () => null)
    return
  }
  if (told || !(await hasMet($))) return
  await update($, lowIn, () => id)
  await leaveCarry($, false)
  $.ui.toast(`bhop: ${lowText(fmt(left))}`)
}

/** Where requests go now, in words. */
function whereText(on_: boolean, r: Route, m: Mode): string {
  if (!on_) return 'OFF · 개인 계정'
  if (r.kind === 'ajou') return mainStaysPersonal(m) ? 'ON · 서브에이전트만 Ajou' : 'ON · Ajou'
  if (r.kind === 'exhausted') return 'ON · 개인 (Ajou 소진)'
  if (r.kind === 'no-key') return `ON · 개인 (${r.label})`
  if (r.kind === 'unserved') return `ON · 개인 (Ajou에서 ${modelName(r.model)} 사용 불가)`
  return `ON · 개인 (Ajou 키 오류 ${r.status})`
}

/** The route as the person should see it: main's requests go personal too where Ajou does not serve its model. */
async function shownRoute($: $): Promise<Route> {
  const [r, model, m] = await Promise.all([read($, route), read($, unserved), read($, mode)])
  return r.kind === 'ajou' && model !== null && !mainStaysPersonal(m) ? { kind: 'unserved', model } : r
}

/** The pane's headline. */
function headline(on_: boolean, r: Route, m: Mode): string {
  if (!on_) return '개인 계정 사용 중'
  if (r.kind === 'ajou') return mainStaysPersonal(m) ? '서브에이전트만 Ajou로 보내는 중' : 'Ajou로 보내는 중'
  if (r.kind === 'exhausted') return '개인으로 전환됨 · Ajou 소진'
  if (r.kind === 'no-key') return `개인으로 전환됨 · ${r.label}`
  if (r.kind === 'unserved') return `${modelName(r.model)} 요청은 개인으로 보내는 중 · Ajou에서 사용 불가`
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

/** Main's turn begins and ends: what it took tells how long the rest will last. */
async function beginTurn($: $): Promise<void> {
  turnFrom = await read($, balance)
}
async function endTurn($: $): Promise<void> {
  // The last answer's balance may still be on its way, and with it the warning and the note.
  await noteMark($)
  const enough = new AbortController()
  await Promise.race([lastRead, $.clock.sleep(LAST_READ_MS, { signal: enough.signal }).catch(() => undefined)])
  enough.abort()
  const left = await read($, balance)
  if (turnFrom !== null && left !== null) lastSpent = Math.max(0, turnFrom - left)
  // Near the end, each turn's may be the last; a refused one has left its own.
  const id = await $.session.id().catch(() => undefined)
  if (id !== undefined && (await read($, lowIn)) === id && (await read($, endedIn)) !== id) await leaveCarry($, false)
}

/** The balance as Ajou tells it: what is left, that it refused the key, or nothing where it could not be asked. */
type Seen = { left: number } | { status: number; reason?: string } | undefined

async function readBalance($: $): Promise<Seen> {
  const cred = await loadCred($)
  if ('problem' in cred) return undefined
  try {
    const res = await $.http.fetch(`${gateway(cred)}/credits/`, {
      headers: { authorization: `Bearer ${cred.key}` },
      timeoutMs: 15000,
    })
    if (res.status === 401 || res.status === 403) return { status: res.status, reason: keyReason(res.text) }
    if (!res.ok) return undefined
    // Not `Number`: that makes 0 of a null.
    const left = Number.parseFloat(JSON.parse(res.text)?.total?.remaining)
    if (!Number.isFinite(left)) return undefined
    await update($, balance, () => left)
    return { left }
  } catch {
    // offline: keep the last figure
    return undefined
  }
}

/** Reads the balance, warns where it is low, and goes back to Ajou where it is possible again. */
async function refreshBalance($: $): Promise<void> {
  const seen = await readBalance($)
  if (seen && 'left' in seen) await takeBalance($, seen.left).catch(() => undefined)
}

async function takeBalance($: $, left: number): Promise<void> {
  const r = await read($, route)
  await warnLow($, left)
  // The figure at the refusal was read a request earlier: a lower one since is the truer.
  if (r.kind === 'exhausted' && typeof r.left === 'number' && left < r.left) await update($, route, () => ({ ...r, left }) as Route)
  // The balance was read with the key: it is good again.
  const isKeyBack = r.kind === 'no-key' || (r.kind === 'key-error' && !r.isOpen)
  if (isKeyBack && left <= 0) await update($, route, () => ({ kind: 'exhausted', at: Date.now(), left }) as Route)
  else if ((isKeyBack || (r.kind === 'exhausted' && isRefilled(left, r.left))) && (await read($, isOn))) {
    const what = isKeyBack ? 'Ajou 키를 다시 쓸 수 있' : `Ajou 잔액이 ${fmt(left)}로 회복됐`
    // Blocked paths were free to use meanwhile, so ask as `turnOn` does.
    const why = mainStaysPersonal(await read($, mode)) ? undefined : await whyAsk($)
    if (why) {
      await turnOff($)
      await ask($, why)
      $.ui.toast(`bhop: ${what}지만 꺼 두었습니다. ${whyText(why)} bhop 패널에서 확인해 주십시오.`)
      return
    }
    hasLeft = false
    await update($, route, () => ({ kind: 'ajou' }) as Route)
    await logSwitch($, isKeyBack ? '키 확인됨 → 다시 Ajou' : `잔액 ${fmt(left)} → 다시 Ajou`)
    $.ui.toast(isKeyBack ? 'bhop: Ajou 키를 다시 쓸 수 있어 Ajou로 보냅니다.' : `bhop: Ajou 잔액이 ${fmt(left)}로 회복되어 다시 Ajou로 보냅니다.`)
  }
}

const refusedText = (seen: { status: number; reason?: string }) =>
  `Ajou가 키를 거절했습니다(${seen.status}${seen.reason ? `, ${seen.reason}` : ''}). 아주LLM에서 키를 확인하고 ${LOGIN}으로 다시 로그인해 주십시오.`

/** Moves to the personal account until Ajou is possible again. Only the first of several refused at once says so. */
async function leaveAjou($: $, to: Route, log: string, said: string): Promise<void> {
  if (hasLeft) return
  hasLeft = true
  await update($, route, () => to)
  await logSwitch($, log)
  $.ui.toast(`bhop: ${said}`)
}

/** `model` as the engine names it, with no `[1m]`. */
const plainModel = (model: string) => model.replace(/\[.*\]$/, '')
const isMainModel = async ($: $, model: string) => plainModel(await $.session.model().catch(() => '')) === plainModel(model)

/** Ajou does not serve this model to the key: its requests go personal, the others still to Ajou. */
async function noteUnserved($: $, status: number, model: string, agent: string | undefined): Promise<void> {
  if (agent === undefined && (await isMainModel($, model))) await update($, unserved, () => plainModel(model))
  if (toldUnserved.has(model)) return
  toldUnserved.add(model)
  await logSwitch($, `${modelName(model)} 사용 불가(${status}) → 개인`)
  $.ui.toast(`bhop: Ajou에서 ${modelName(model)} 모델을 쓸 수 없어(${status}) 이 모델의 요청은 개인 계정으로 보냅니다. Ajou 크레딧을 쓰려면 /model로 다른 모델을 골라 주십시오.`)
}

/**
 * Notes a failure the engine tries again by itself; whether this request goes
 * personal instead. One of a conversation Ajou has answered does not: the
 * personal account may refuse it, and a wait can still save it.
 */
async function noteTrouble($: $, agent: string | undefined, status?: number, retryAfter?: string): Promise<boolean> {
  const count = (failures.get(agent ?? '') ?? 0) + 1
  failures.set(agent ?? '', count)
  if (count < TROUBLE_AFTER) return false
  const isHandedOver = !((agent !== undefined && metAgents.has(agent)) || (await hasMet($)))
  if (!isTroubleTold) {
    isTroubleTold = true
    await logSwitch($, `Ajou ${status === undefined ? '연결 실패' : `오류(${status})`}${isHandedOver ? ' → 개인' : ''}`)
    $.ui.toast(`bhop: ${troubleText(status, retryAfter, isHandedOver)}`)
  }
  return isHandedOver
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
  if ('problem' in cred) return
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
  const cred = await loadCred($)
  if ('problem' in cred) return `bhop: ${cred.problem}`
  const seen = await readBalance($)
  if (seen && 'status' in seen) return `bhop: ${refusedText(seen)}`
  // With nothing left the conversation does not go to Ajou yet; `takeBalance` asks once it would.
  const isEmpty = seen !== undefined && seen.left <= 0
  const m = await read($, mode)
  const isSent = (await read($, isOn)) && (await read($, route)).kind === 'ajou'
  const why = force || isEmpty || mainStaysPersonal(m) || isSent ? undefined : await whyAsk($)
  if (why) {
    await ask($, why)
    return `bhop: 아직 켜지 않았습니다. ${whyText(why)} 켜면 지금까지의 대화 전체가 Ajou로 전송됩니다. bhop 패널에서 확인하거나 /bhop on force를 입력해 주십시오.`
  }
  await update($, confirm, () => null)
  touched.clear()
  unsafeToldAt = 0
  if (!(await read($, isOn))) cleanAgents = new Set()
  hasLeft = isEmpty
  toldUnserved.clear()
  failures.clear()
  isTroubleTold = false
  await update($, unserved, () => null)
  await update($, isOn, () => true)
  await update($, route, () => (isEmpty ? { kind: 'exhausted', at: Date.now(), left: seen.left } : { kind: 'ajou' }) as Route)
  await logSwitch($, isEmpty ? 'ON → 개인 (Ajou 잔액 없음)' : mainStaysPersonal(m) ? 'ON → 서브에이전트만 Ajou' : 'ON → Ajou')
  startPoll($)
  if (seen) await warnLow($, seen.left)
  await Promise.all([refreshRules($), refreshModels($)])
  if ((await loadBlock($).catch(() => undefined))?.isGarbled) $.ui.toast('bhop: ~/.bhop/blocked에 읽을 수 없는 글자가 있습니다. 그 줄은 막지 못하니 파일을 UTF-8로 다시 저장해 주십시오.')
  if (isEmpty) return 'bhop ON: Ajou 잔액이 없어 지금은 개인 계정으로 보냅니다. 크레딧이 채워지면 Ajou로 바꾸고 알려 드립니다.'
  if (mainStaysPersonal(m)) return 'bhop ON: 지금부터 시작하는 서브에이전트의 요청만 Ajou 크레딧으로 보냅니다. 메인 대화는 개인 계정을 사용합니다.'
  return 'bhop ON: 이 세션의 모델 요청을 Ajou 크레딧으로 보냅니다. 이미 대화에 있는 내용도 Ajou로 전송됩니다. 크레딧이 떨어지면 개인 계정으로 보내지만, Ajou에서 쓰던 대화는 이어지지 않을 수 있습니다.'
}

async function turnOff($: $): Promise<string> {
  const isMain = (await read($, isOn)) && !mainStaysPersonal(await read($, mode))
  await update($, confirm, () => null)
  await update($, isOn, () => false)
  cleanAgents = new Set()
  await logSwitch($, 'OFF → 개인')
  poll?.cancel()
  poll = undefined
  return `bhop OFF: 개인 계정만 사용합니다.${isMain && (await hasMet($)) ? ` ${MAY_END}` : ''}`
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
  const end = on_ && !mainStaysPersonal(from) && mainStaysPersonal(to) && (await hasMet($)) ? ` ${MAY_END}` : ''
  try {
    await $.store.set(MODE_KEY, to)
  } catch {
    return `bhop 모드: ${label}. ${about} 저장하지 못해 이 세션에만 적용됩니다.${end}`
  }
  return `bhop 모드: ${label}. ${about}${end}`
}

/** A button's press: switch, and say so in one short toast. */
async function togglePower($: $) {
  if (await read($, isOn)) {
    const said = await turnOff($)
    $.ui.toast(said.includes(MAY_END) ? said : 'bhop OFF → 개인 계정')
    return
  }
  const said = await turnOn($)
  if (await read($, isOn)) $.ui.toast(mainStaysPersonal(await read($, mode)) ? 'bhop ON → 서브에이전트만 Ajou' : 'bhop ON → Ajou')
  else if (await read($, confirm)) await openPane($)
  else $.ui.toast(said)
}

/**
 * Whether the question in `confirm` is about a change to `ajou-first`. In that
 * mode already, it is about ON again after the requests went personal.
 */
const asksMode = (on_: boolean, m: Mode) => on_ && m !== 'ajou-first'

/** The pane's answer to the blocked-path question. */
async function answerConfirm($: $, yes: boolean) {
  const isMode = asksMode(await read($, isOn), await read($, mode))
  if (!yes) {
    await update($, confirm, () => null)
    $.ui.toast(isMode ? 'bhop: 모드를 바꾸지 않았습니다.' : 'bhop: 켜지 않았습니다.')
    return
  }
  if (isMode) {
    $.ui.toast(await setMode($, 'ajou-first', true))
    return
  }
  const said = await turnOn($, true)
  // Without a key it may still be on, but personal.
  $.ui.toast((await read($, isOn)) && (await read($, route)).kind === 'ajou' ? 'bhop ON → Ajou' : said)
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
  await Promise.all([refreshRules($), refreshBalance($), refreshModels($), refreshCarry($)])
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

/** After a run: the balance it left, then its result. Does nothing while it goes. */
async function finishScan($: $, over: Run | undefined): Promise<void> {
  if (!over) return
  await refreshBalance($)
  await handOver($, over)
}

/** Keeps what main's report judged false, and says so. A failure costs only that. */
async function keepVerdicts($: $, turnId: string, report: string | undefined): Promise<void> {
  const kept = await takeVerdicts($, turnId, report).catch(() => 0)
  if (kept) $.ui.toast(`bhop: 아님으로 판정한 후보 ${kept}개를 다음 분석부터 찾지 않습니다.`)
}

/** The answer a request gets in place of an account's own. */
const answerWith = (message: string) => ({
  value: {
    status: 400,
    ok: false,
    headers: { 'content-type': 'application/json' },
    text: JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message } }),
  },
})
/** What a scanner's request gets instead of the personal account's answer. */
const refused = (why: string) => answerWith(`bhop 분석: ${why}`)

/**
 * What to say where the personal account would not go on with what Ajou has
 * answered; undefined for any other answer. Claude Code keeps a conversation to
 * its organization, so nothing is tried to get past it.
 */
async function endOf($: $, status: number, agent: string | undefined): Promise<string | undefined> {
  if (status !== 403) return undefined
  // An agent may carry main's history, so what main met counts for it too.
  if (agent !== undefined) return metAgents.has(agent) || (await hasMet($)) ? endText(true) : undefined
  if (!(await hasMet($))) return undefined
  const id = await $.session.id().catch(() => null)
  await update($, endedIn, () => id)
  await leaveCarry($, true)
  return endText(false)
}

/** Why an analysis would end before it reads anything, if so. */
async function whyNoScan($: $): Promise<string | undefined> {
  const seen = await readBalance($)
  if (!seen) return undefined
  if ('status' in seen) return refusedText(seen)
  return seen.left <= 0 ? 'Ajou 잔액이 없어 분석할 수 없습니다. 분석은 개인 계정으로 보내지 않습니다.' : undefined
}

/** The pane's 시작. */
async function pressScan($: $): Promise<void> {
  const no = await whyNoScan($)
  if (no) return $.ui.toast(`bhop: ${no}`)
  await finishScan($, await startScan($))
}

/** `/bhop scan [경로] [--changed] [--fresh] [--yes]`, and its kin alike; the message to show. */
async function scanCommand($: $, kind: ScanKind, args: string): Promise<string> {
  const no = await whyNoScan($)
  if (no) return `bhop: ${no}`
  const asked = parseArgs(args)
  const { problem, guessed } = await planTarget($, asked, kind)
  if (problem) return problem
  if (asked.isSure && guessed === undefined) {
    await finishScan($, await startScan($))
    const added = (await scanView($))?.added
    return `bhop: ${KINDS[kind].label}을 시작했습니다. 이 코드는 Ajou로 전송됩니다.${added ? ` git에 추가하지 않은 새 파일 ${added}개는 읽지 않습니다.` : ''}`
  }
  await openPane($)
  if (guessed !== undefined) return `bhop: 이 폴더 안의 git 저장소 ${oneLine(guessed)}을(를) 찾아 패널에 띄웠습니다. 시작을 누르기 전에는 아무것도 보내지 않습니다.`
  return 'bhop: 분석할 범위와 예상 크레딧을 패널에 띄웠습니다. 시작을 누르기 전에는 아무것도 보내지 않습니다.'
}

const labelOf = (m: Mode): string => MODES.find(x => x.value === m)?.label ?? m

/** What each command does, a line each. */
const HELP = `사용법:
- /bhop on, /bhop off: 켜기, 끄기
- /bhop status: 상태, 잔액, 모드
- /bhop panel: 패널 열기
- /bhop mode [이름]: 모드 보기, 바꾸기
- /bhop model [이름]: 서브에이전트 모델 보기, 바꾸기
${(Object.keys(KINDS) as ScanKind[]).map(k => `- /bhop ${k} [경로]: ${KINDS[k].label}`).join('\n')}
- /bhop forget [경로]: 아님으로 판정한 후보의 기억 지우기
분석에는 --changed(바뀐 파일만)와 --fresh(지난 판정 무시)를 붙일 수 있습니다.`

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'bhop',
      description: 'bazehop: Ajou 크레딧을 먼저 사용합니다 (on | off | mode | model | scan | refactor | bugs | tests | docs | map | forget | status | panel)',
      argumentHint: 'on | off | mode ajou-first|subagents|subagents-auto | model [이름] | scan|refactor|bugs|tests|docs|map [경로] [--changed] [--fresh] | forget [경로] | status | panel',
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
    void tellCarry($)
    await takeUp($)
    return started
  })

  // `/clear`, `/branch`, `/resume`: no `session.start` comes for these.
  on('session.load', async ($, e, next) => {
    const loaded = await next(e)
    if (loaded.skip === undefined) await takeUp($).then(() => afterSwap($)).catch(() => undefined)
    return loaded
  })

  on('command.run', { command: 'bhop' }, async ($, e) => {
    const arg = e.args.trim().toLowerCase()
    const kind = arg.split(/\s/)[0]
    if (isKind(kind)) return { text: await scanCommand($, kind, e.args.trim().slice(kind.length)) }
    if (kind === 'forget') return { text: await forgetCommand($, e.args.trim().slice(kind.length)) }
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
      const asked = arg.slice('mode '.length).trim()
      const to = namedMode(asked)
      if (!to) return { text: `${asked ? `bhop: ${oneLine(asked)}은(는) 없는 모드이거나 하나로 정해지지 않습니다.\n` : ''}지금 모드: ${labelOf(await read($, mode))}\n사용법:\n${modeList()}` }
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
      const [on_, m] = [await read($, isOn), await read($, mode)]
      const where = whereText(on_, await shownRoute($), m)
      return { text: `bhop ${where}${b === null ? '' : ` · Ajou 잔액 ${fmt(b)}`}${(await read($, endedIn)) === (await $.session.id().catch(() => undefined)) ? '\n이 대화는 개인 계정이 거절했습니다. 새 대화를 열고 bhop 패널의 「지난 대화 이어 쓰기」를 눌러 주십시오.' : ''}\n모드: ${labelOf(m)}${on_ ? '' : ' (켜면 적용)'}\n서브에이전트 모델: ${picked === null ? '그대로' : modelName(picked)}\nbaze.md: ${rulesText(info)} (${info.common ?? '?'})` }
    }
    return { text: `${arg === 'help' ? '' : `bhop: ${oneLine(arg)}은(는) 없는 명령입니다.\n`}${HELP}` }
  })

  // One item in the footer under the prompt, beside the engine's own labels;
  // a press opens the pane, where everything else lives (DESIGN.md §6).
  // A desktop clips the bottom of this row, so the label is in capitals (no
  // tail to lose), the text is small and the dot a low glyph.
  on('ui.render', { component: 'SessionMode' }, async ($, e, next) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    const on_ = await read($, isOn)
    const r = await shownRoute($)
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
    const r = await shownRoute($)
    const m = await read($, mode)
    const b = await read($, balance)
    const info = await read($, rules)
    const log = await read($, switches)
    const picked = await read($, pickedModel)
    const list = await read($, models)
    const pickedRow = list.find(x => x.id === picked)
    const asked = await read($, confirm)
    const isMode = asksMode(on_, m)
    const cost = await read($, confirmCost)
    const s = await scanView($)
    const now = await $.clock.now()
    const here = await $.session.id().catch(() => undefined)
    const isMainOnAjou = on_ && r.kind === 'ajou' && !mainStaysPersonal(m)
    const hasEnded = !isMainOnAjou && (await read($, endedIn)) === here
    const isNearEnd = isMainOnAjou && b !== null && (await read($, lowIn)) === here
    const left = await read($, carry)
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
            <Text bold>⚠ {isMode ? '모드를 바꾸기' : '켜기'} 전에 확인해 주십시오</Text>
            {asked.length > 0 && <Text>{hitsText(asked)}</Text>}
            {cost && <Text color="warning">{costText(cost)}{b === null ? '' : ` (남은 ${fmt(b)})`}</Text>}
            {cost && <Text size="caption" dimColor>새 대화에서 켜거나 서브에이전트만 보내는 모드를 쓰면 적게 듭니다.</Text>}
            <Text>{isMode ? '바꾸면' : '켜면'} 지금까지의 대화 전체가 Ajou 게이트웨이로 전송됩니다.</Text>
            <Box marginTop={1}>
              <Button key="no" variant="primary" label={isMode ? '바꾸지 않기' : '켜지 않기'} onPress={() => answerConfirm($, false)} />
              <Text> </Text>
              <Button key="yes" label={isMode ? '그래도 바꾸기' : '그래도 켜기'} onPress={() => answerConfirm($, true)} />
            </Box>
          </Box>
        )}
        {(hasEnded || isNearEnd) && (
          <Box key="end" flexDirection="column" marginBottom={1}>
            <Text bold>⚠ {hasEnded ? '새 대화가 필요합니다' : '크레딧이 얼마 남지 않았습니다'}</Text>
            <Text>{hasEnded ? 'Ajou에서 답을 받은 대화라 개인 계정이 이어받지 않는 것으로 보입니다. 새 대화를 열고 bhop 패널에서 「지난 대화 이어 쓰기」를 누르면 개인 계정으로 계속할 수 있습니다.' : lowText(fmt(b ?? 0))}</Text>
          </Box>
        )}
        {left && left.from !== here && !hasEnded && (
          <Box key="carry" flexDirection="column" marginBottom={1} paddingX={1} borderStyle="round" borderColor="promptBorder">
            <Text weight="semibold">지난 대화 이어 쓰기</Text>
            <Text>{left.first}</Text>
            <Text size="caption" dimColor>그 대화의 요청, 마지막 답, 고친 파일 목록을 입력창에 넣습니다. 보내기 전에 읽고 고칠 수 있습니다.</Text>
            {isMainOnAjou && <Text size="caption" color="warning">보내면 이 내용이 Ajou 게이트웨이로 전송됩니다.</Text>}
            <Box marginTop={1} flexDirection="row" columnGap={1}>
              <Button key="carry-use" variant="primary" label="입력창에 넣기" onPress={() => useCarry($)} />
              <Button key="carry-drop" label="지우기" onPress={() => dropCarry($)} />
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
                {(s.known ?? 0) > 0 && <Text size="caption" dimColor>지난번에 아님으로 판정한 {s.known}개는 다시 찾지 않습니다. (--fresh로 다시 찾기)</Text>}
                {s.blocked + s.large > 0 && <Text size="caption" dimColor>제외: 차단 경로 {s.blocked}개, 너무 큰 파일 {s.large}개</Text>}
                {(s.added ?? 0) > 0 && <Text size="caption" dimColor>git에 추가하지 않은 새 파일 {s.added}개는 읽지 않습니다. (git add를 하면 읽습니다)</Text>}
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
              {s.phase === 'ask' && <Button key="scan-start" variant="primary" label="시작" onPress={() => pressScan($)} />}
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
    if (e.agentId !== undefined && isScanner(e.agentId)) {
      const { why, block } = await judgeCall($, e.tool, input)
      if (why !== undefined) return { deny: `bhop 분석: 차단 경로나 프로젝트 폴더 밖(${why})은 읽지 않습니다.` }
      const ran = await next(clean(block))
      if (e.tool === 'Read' && ran.deny === undefined && typeof input.file_path === 'string') noteOpened(e.agentId, input.file_path)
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
  }).catch(($, e, next) => (e.agentId !== undefined && isScanner(e.agentId) ? { deny: 'bhop 분석: 확인하지 못해 막았습니다.' } : next(e)))

  // The model hears of the reader only while the guide stands.
  on('agent.offer', { agent: READER_TYPE }, async ($, e, next) => ((await delegates($)) ? next(e) : { isOffered: false }))

  // At `turn.start` the turn's first request is already made: a row added there
  // goes with the one after.
  on('prompt.submit', async ($, e, next) => {
    // Rewriting such a message changes nothing (2.1.354), so it is dropped.
    if (e.origin?.kind === 'peer' && (await takeReport($, e.text))) return { drop: 'bhop: 분석 에이전트의 보고는 모아서 따로 전달합니다.' }
    await tellGuide($)
    return next(e)
  }).catch(($, e, next) => next(e))

  // Where main stays personal, note each agent that starts with a context of its own; only
  // these go to Ajou (mode.ts).
  on('agent.spawn', async ($, e, next) => {
    if (SCAN_TYPES.includes(e.subagentType ?? '')) {
      const started = await next(e)
      if (started.agentId) addScanner(started.agentId)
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

  on('turn.start', ($, e, next) => {
    if (e.agentId === undefined) {
      markAsked(e.turnId, e.text)
      return beginTurn($).then(() => next(e))
    }
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    const answer = e.reason === 'answer' ? e.answer : undefined
    if (e.agentId !== undefined) await finishScan($, await endScanner($, e.agentId, answer))
    else {
      await endTurn($)
      await keepVerdicts($, e.turnId, answer)
    }
    return result
  })

  // Record which tools come from claude.ai connectors, so a routed request
  // leaves them out (DESIGN.md §3.2).
  on('tool.describe', async ($, e, next) => {
    const server = (e as { mcpServer?: { type?: string } }).mcpServer
    if (server?.type === 'claudeai-proxy') {
      await addConnector($, e.tool)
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
    if (agent !== undefined && isScanner(agent)) {
      const ready = await readyRequest($, e.init?.body)
      if ('problem' in ready) return refused(ready.problem)
      const sent = await next(toGateway(e, url, ready.cred, ready.body))
      if (sent.deny !== undefined) return refused('게이트웨이로 보내지 못했습니다.')
      const why = await stopRefused($, sent.value.status)
      return why === undefined ? sent : refused(why)
    }
    const toPersonal = async () => {
      const sent = await next(e)
      const end = sent.deny === undefined ? await endOf($, sent.value.status, agent) : undefined
      return end === undefined ? sent : answerWith(end)
    }
    if (!(await read($, isOn))) return toPersonal()
    if ((await read($, route)).kind !== 'ajou') return toPersonal()
    if (!goesToAjou(await read($, mode), agent, cleanAgents)) return toPersonal()

    const cred = await loadCred($)
    if ('problem' in cred) {
      await leaveAjou($, { kind: 'no-key', label: cred.label }, `${cred.label} → 개인`, `개인 계정으로 보냅니다. ${cred.problem}`)
      return toPersonal()
    }
    const body = gatewayBody(e.init?.body, await connectors($), await loadRules($), await ownFiles($))
    if (body === undefined) {
      if (Date.now() - unsafeToldAt > UNSAFE_QUIET_MS) {
        unsafeToldAt = Date.now()
        await logSwitch($, '개인 지침 표시가 섞인 요청 → 개인')
        $.ui.toast('bhop: 요청에 개인 지침 표시가 섞여 있어 Ajou 대신 개인 계정으로 보냅니다. 이 내용이 대화에 남아 있는 동안 계속됩니다.')
      }
      return toPersonal()
    }

    const slow = $.clock.after(SLOW_MS, () => {
      if (isTroubleTold) return
      isTroubleTold = true
      $.ui.toast(`bhop: Ajou가 ${SLOW_MS / 1000}초 넘게 답하지 않습니다. 기다리기 어려우면 멈추고 다시 보내 주십시오.`)
    })
    let routed: Awaited<ReturnType<typeof next>>
    try {
      routed = await next(toGateway(e, url, cred, body))
    } catch (err) {
      // Stopped by the person, or never reached.
      if (next.signal.aborted || !(await noteTrouble($, agent))) throw err
      return toPersonal()
    } finally {
      slow.cancel()
    }
    if (routed.deny !== undefined) return toPersonal()

    const status = routed.value.status
    if (isTrouble(status)) return (await noteTrouble($, agent, status, routed.value.headers['retry-after'])) ? toPersonal() : routed
    failures.delete(agent ?? '')
    isTroubleTold = false
    const model = modelOf(e.init?.body)
    if (!FALLBACK.has(status)) {
      if (routed.value.ok) {
        if (agent === undefined && (await read($, unserved)) !== null && model !== undefined && (await isMainModel($, model))) await update($, unserved, () => null)
        if (agent === undefined) await noteMet($)
        else metAgents.add(agent)
        lastRead = refreshBalance($)
      }
      return routed
    }
    // The gateway refuses with 403 for a model, an address or a member too: a key that still reads the balance is good.
    const seen = status === 401 || status === 403 ? await readBalance($) : undefined
    const isOpen = seen !== undefined && 'left' in seen
    if (status === 404 || (status === 403 && isOpen)) {
      await noteUnserved($, status, model ?? '?', agent)
      return toPersonal()
    }
    const mayEnd = !mainStaysPersonal(await read($, mode)) && (await hasMet($)) ? ` ${MAY_END}` : ''
    if (status === 402) await leaveAjou($, { kind: 'exhausted', at: Date.now(), left: await read($, balance) }, 'Ajou 소진(402) → 개인', `Ajou 크레딧이 소진되어 개인 계정으로 전환합니다.${mayEnd}`)
    else {
      const why = seen && 'reason' in seen && seen.reason ? `, ${seen.reason}` : ''
      await leaveAjou($, { kind: 'key-error', status, isOpen }, `Ajou 키 거절(${status}) → 개인`, `Ajou 키가 거절되어(${status}${why}) 개인 계정으로 전환합니다.${mayEnd}`)
    }
    return toPersonal()
  }).catch(($, e, next) => {
    const agent = agentOf(e.init?.headers as Record<string, string> | undefined)
    return agent !== undefined && isScanner(agent) ? refused('요청을 처리하지 못했습니다.') : next(e)
  })
}
