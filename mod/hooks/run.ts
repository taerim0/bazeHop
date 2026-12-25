import { atom, read, update } from 'claude-code'

import { gatewayBody } from './gateway'
import { blockedBy, type Block, fromRoot, isInside, outsideRoot, unopened } from './guard'
import { type Cred, connectors, type $, FALLBACK, loadBlock, loadCred, ownFiles, realPath, whyBlocked } from './io'
import { askVerdicts, type Dismissed, priorOf, toldBefore } from './memory'
import { type Asked, awaitTurn, forget, forgetAsked, inRepo, noteAsked, recall, type Repo, repoOf } from './recall'
import {
  AT_ONCE,
  candidates,
  estimate,
  groupPrompt,
  type GroupResult,
  GROUPS_MAX,
  handedBack,
  hasMap,
  isRef,
  KINDS,
  oneLine,
  onlyChanged,
  parseAnswer,
  parseArgs,
  parseListing,
  planScan,
  ranked,
  refusalText,
  reportPrompt,
  type ScanArgs,
  type ScanKind,
  type ScanOutcome,
  type ScanPlan,
  type Tracked,
  typeOf,
  unknownText,
  warningPrompt,
  whyEmpty,
  withSizes,
} from './scan'
import type { ScanView } from '../types'

// The run of `/bhop scan` and its kin (DESIGN.md §5.1): what to read, the
// agents at work, their answers. scan.ts holds what needs no engine; register.tsx
// hooks this up and never touches the run itself.

/** How far below the project a scan looks for repositories. */
const REPO_DEPTH = 3
const REPO_DIRS_MAX = 400

/** `/bhop scan` or its kin as the pane shows it; the run itself is in memory. */
const scan = atom({ plugin: 'bazehop', key: 'scan' } as const, null as ScanView | null)

/** A scan waiting for the pane's answer; `isFresh` looks again for what main judged false. */
type Planned = { plan: ScanPlan; repo?: Repo; isFresh: boolean }
let planned: Planned | undefined

/** One run, while it goes and, once over, as `handOver` takes it. */
export type Run = {
  plan: ScanPlan
  root: string
  repo?: Repo
  /** What main judged false before and still holds; the agents are told unless `isFresh`. */
  prior: Dismissed[]
  isFresh: boolean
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

const viewOf = (plan: ScanPlan, phase: ScanView['phase'], r?: Run, known = 0): ScanView => {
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
    added: plan.added ?? 0,
    known,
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

/** The pane's scan, if any. An atom is read only in the file that makes it. */
export async function scanView($: $): Promise<ScanView | null> {
  return read($, scan)
}

/** A view kept from before 0.8.0 names no kind. */
export const kindOf = (s: ScanView) => KINDS[s.kind ?? 'scan']

/** How a scan ended. One that read little must not sound like a clean bill. */
export function doneText(s: ScanView): string {
  const { candidate } = kindOf(s)
  if (s.kind === 'map' && (s.found || s.hasMap)) return '읽은 내용을 모아 메인 대화가 안내를 씁니다.'
  if (s.found) return `${candidate} ${s.found}개를 메인 대화가 확인합니다.`
  if (s.unread >= s.files) return `분석하지 못했습니다. ${s.stopped ?? s.problem ?? '읽은 파일이 없습니다'}.`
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

/** The files at `spec` git neither tracks nor ignores; none where it does not say. */
async function listAdded($: $, at: string, spec: string, isLiteral: boolean): Promise<string[]> {
  const root = await $.session.root()
  try {
    const { exitCode, stdout } = await $.process.run(['git', ...(isLiteral ? ['--literal-pathspecs'] : []), 'ls-files', '-z', '--others', '--exclude-standard', '--', spec], { cwd: at ? `${root}/${at}` : root })
    return exitCode === 0 ? stdout.split('\0').filter(Boolean).map(p => (at ? `${at}/${p}` : p)) : []
  } catch {
    return []
  }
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
 * the project is no repository but holds one, that one is meant and `guessed`,
 * as the person did not name it.
 */
export async function planTarget($: $, { target: asked, since, isFresh = false, unknown }: ScanArgs, kind: ScanKind): Promise<{ problem?: string; guessed?: string }> {
  if (unknown) return { problem: unknownText(unknown) }
  if (run) return { problem: `bhop: 이미 ${KINDS[run.plan.kind].label}을 하고 있습니다.` }
  const cred = await loadCred($)
  if ('problem' in cred) return { problem: `bhop: ${cred.problem}` }
  const root = await $.session.root()
  let target = fromRoot(asked, root)
  if (target === undefined) return { problem: 'bhop: 이 세션의 폴더 안만 분석할 수 있습니다. 다른 폴더는 그 폴더에서 새 세션을 열어 주십시오.' }
  let isGuessed = false
  let listed: Listed
  let at = ''
  let spec: string | undefined
  try {
    const place = await placeOf($, target)
    at = place?.at ?? ''
    spec = place?.spec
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
      spec = there.spec
      listed = await listTracked($, there.at, there.spec, true)
    }
  } catch {
    return { problem: 'bhop: git을 실행하지 못했습니다.' }
  }
  if (listed.exitCode !== 0) return { problem: 'bhop: git이 파일 목록을 주지 않았습니다. 그 폴더에서 git status가 되는지 확인해 주십시오.' }
  if (listed.isCut) return { problem: `bhop: 파일이 너무 많습니다. /bhop ${kind} src처럼 폴더를 지정해 주십시오.` }
  if (spec === undefined && !listed.tracked.length) {
    const isBase = since === '' && isRef(target)
    return { problem: `bhop: ${oneLine(target)}을(를) 찾지 못했습니다.${isBase ? ` 비교할 기준이라면 --changed=${target}처럼 붙여 적어 주십시오.` : ' 경로를 확인해 주십시오.'}` }
  }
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
  const plan = planScan(target, files, p => blockedBy(`${root}/${p}`, block) !== undefined, kind, await listAdded($, at, spec ?? target, spec !== undefined))
  plan.since = from
  if (!plan.files) return { problem: `bhop: ${whyEmpty(plan, listed.tracked.length)}` }
  if (plan.groups.length > GROUPS_MAX) {
    return { problem: `bhop: 범위가 너무 넓습니다(파일 ${plan.files}개, 예상 ${estimate(plan).join('~')}크레딧). /bhop ${kind} src처럼 폴더를 지정해 주십시오.` }
  }
  const repo = kind === 'map' ? undefined : await repoOf($, at)
  const known = isFresh ? 0 : knownIn(plan.groups.flat(), repo, await recall($, repo, kind)).length
  planned = { plan, repo, isFresh }
  await update($, scan, () => viewOf(plan, 'ask', undefined, known))
  return isGuessed ? { guessed: plan.target } : {}
}

/** `/bhop forget [경로]`: forgets what main judged false in that repository; the message to show. */
export async function forgetCommand($: $, args: string): Promise<string> {
  const { target, unknown } = parseArgs(args)
  if (unknown) return `bhop: ${oneLine(unknown)}은(는) 없는 옵션이라 아무것도 지우지 않았습니다. /bhop forget 폴더처럼 적어 주십시오.`
  const place = await placeOf($, fromRoot(target, await $.session.root()) ?? '..').catch(() => undefined)
  const repo = place && (await repoOf($, place.at))
  if (!repo) return 'bhop: git 저장소를 찾지 못했습니다. /bhop forget 폴더처럼 저장소 폴더를 지정해 주십시오.'
  try {
    const gone = await forget($, repo)
    return gone ? `bhop: 이 저장소에서 아님으로 판정한 후보 ${gone}개를 잊었습니다. 다음 분석부터 다시 찾습니다.` : 'bhop: 이 저장소에는 기억한 후보가 없습니다.'
  } catch {
    return 'bhop: 기억을 지우지 못했습니다. 다시 실행해 주십시오.'
  }
}

/** Those of `prior` about `files`, by their path from the project. */
const knownIn = (files: readonly string[], repo: Repo | undefined, prior: readonly Dismissed[]): Dismissed[] =>
  repo ? files.flatMap(p => prior.filter(d => d.file === inRepo(repo, p)).map(d => ({ ...d, file: p }))) : []

/** Starts the planned scan; the run, if it is over already. */
export async function startScan($: $): Promise<Run | undefined> {
  // Before the plan is taken: until `run` is set, `stopScan` stops nothing but the plan.
  const root = await $.session.root()
  const p = planned
  planned = undefined
  if (!p || run) {
    if (!run) await update($, scan, () => null)
    return undefined
  }
  const { plan, repo, isFresh } = p
  const r: Run = { plan, root, repo, prior: [], isFresh, next: 0, starting: 0, live: new Map(), early: new Map(), results: [], opened: new Map(), unread: [], done: 0, stopped: null, problem: null }
  run = r
  warned.clear()
  // Read again: files may have changed while the pane asked.
  r.prior = await recall($, repo, plan.kind)
  await update($, scan, () => viewOf(plan, 'run', r))
  const ended = await Promise.all(Array.from({ length: Math.min(AT_ONCE, plan.groups.length) }, () => launch($, r)))
  // Stopped before its first agent, it has none whose end would end it.
  return ended.find(over => over !== undefined) ?? endIfOver($, r)
}

/** Ends the run where no agent is at work and none is to start; the run, if this ended it. */
async function endIfOver($: $, r: Run): Promise<Run | undefined> {
  if (run !== r || r.live.size || r.starting || (r.stopped === null && r.next < r.plan.groups.length)) return undefined
  run = undefined
  r.unread.push(...r.plan.groups.slice(r.next).flat())
  await update($, scan, () => viewOf(r.plan, 'done', r))
  return r
}

/** Starts the next group's agent, if the run still goes; the run, if that ended it. */
async function launch($: $, r: Run): Promise<Run | undefined> {
  const group = r.stopped === null ? r.plan.groups[r.next] : undefined
  if (!group) return undefined
  const nth = ++r.next
  r.starting++
  let id: string | undefined
  try {
    const { kind } = r.plan
    const started = await $.agent.spawn({ subagentType: typeOf(kind), prompt: groupPrompt(r.root, group, kind) + (r.isFresh ? '' : toldBefore(knownIn(group, r.repo, r.prior))), description: `${KINDS[kind].label} ${nth}/${r.plan.groups.length}` })
    id = started.agentId
  } catch {
    // counted as unread below
  }
  if (!id) r.problem ??= '에이전트를 시작하지 못함'
  if (id) scanners.add(id)
  if (id && !r.early.has(id)) {
    r.live.set(id, group)
    r.starting--
    return undefined
  }
  r.starting--
  return settle($, r, group, id, id ? r.early.get(id) : undefined)
}

/** Takes one group's answer, or none when its agent failed, and goes on; the run, if this ended it. */
async function settle($: $, r: Run, group: string[], id: string | undefined, answer: string | undefined): Promise<Run | undefined> {
  if (answer === undefined) r.unread.push(...group)
  else {
    r.results.push(parseAnswer(answer))
    r.unread.push(...unopened(group, (id && r.opened.get(id)) || [], r.root))
  }
  r.done++
  const ended = await launch($, r)
  if (run !== r) return ended
  const over = await endIfOver($, r)
  if (!over && run === r) await update($, scan, () => viewOf(r.plan, 'run', r))
  return over
}

/** Says how a run ended and gives main what it found. */
export async function handOver($: $, r: Run): Promise<void> {
  const outcome: ScanOutcome = { plan: r.plan, results: r.results, unread: r.unread }
  const found = ranked(outcome)
  let asked: Asked | undefined
  if (r.repo && found.length) {
    asked = await noteAsked($, r.repo, r.plan.kind, found, r.prior)
    if (asked) outcome.ending = askVerdicts(KINDS[r.plan.kind].most)
    if (asked && !r.isFresh) outcome.before = asked.found.map(({ file }, i) => (file ? priorOf(r.prior, file, found[i]!.line)?.why : undefined))
  }
  $.ui.toast(`bhop: ${doneText(viewOf(r.plan, 'done', r))}`)
  if (!candidates(outcome) && !hasMap(outcome)) return
  const text = reportPrompt(outcome)
  if (asked) awaitTurn(asked, text)
  // Resolves only once its turn starts, so it is not awaited here.
  void $.prompt.submit({ text }).catch(() => {
    if (asked) forgetAsked(asked)
    $.ui.toast(`bhop: ${KINDS[r.plan.kind].label} 결과를 메인 대화에 넘기지 못했습니다. 다시 실행해 주십시오.`)
  })
}

/** Stops a run: its agents' next requests are refused, so they end at once. */
export async function stopScan($: $, why: string): Promise<void> {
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

/** Whether an agent is a scanner of this session. */
export const isScanner = (id: string) => scanners.has(id)

/** Notes a scanner as soon as it starts, before its first request. */
export const addScanner = (id: string) => void scanners.add(id)

/** Why a scanner's tool call may not run, if so, and the rules it was judged by. */
export async function judgeCall($: $, tool: string, input: Record<string, unknown>): Promise<{ why?: string; block: Block }> {
  const root = await $.session.root()
  const block = await loadBlock($)
  const path = input.file_path ?? input.path
  const real = typeof path === 'string' && path ? await realPath($, path) : undefined
  const isOut = typeof real === 'string' && !isInside(real, (await realPath($, root)) ?? root)
  return { why: (await whyBlocked($, tool, input, block)) ?? outsideRoot(tool, input, root) ?? (isOut ? String(path) : undefined), block }
}

/** Notes a file a scanner opened with Read. */
export function noteOpened(id: string, path: string): void {
  run?.opened.set(id, (run.opened.get(id) ?? new Set()).add(path))
}

/**
 * Whether `text`, from another agent, is a scanner's report. In auto mode the
 * engine gives main each one as it came; `settle` hands them over once. The
 * engine's warning on it is passed on by itself.
 */
export async function takeReport($: $, text: string): Promise<boolean> {
  const report = handedBack(text)
  if (!report || !scanners.has(report.id)) return false
  if (report.warning && !warned.has(report.warning)) {
    warned.add(report.warning)
    // A row for main's next request: a prompt cannot be submitted from here.
    await $.session.append({ message: { type: 'user', content: [{ type: 'text', text: warningPrompt(report.warning) }] } })
  }
  return true
}

/** A scanner is done, with its answer or, on an error, none; the run, if it was the last. */
export async function endScanner($: $, id: string, answer: string | undefined): Promise<Run | undefined> {
  const r = run
  if (!r || !scanners.has(id)) return undefined
  if (answer === undefined) r.problem ??= '에이전트가 오류로 끝남'
  const group = r.live.get(id)
  if (group) {
    r.live.delete(id)
    return settle($, r, group, id, answer)
  }
  r.early.set(id, answer)
  return undefined
}

/** What a scanner's request goes to Ajou with, or why it does not go. */
export async function readyRequest($: $, body: Parameters<typeof gatewayBody>[0]): Promise<{ cred: Cred; body: string } | { problem: string }> {
  if (!run || run.stopped !== null) return { problem: '분석이 끝났습니다.' }
  const cred = await loadCred($)
  const isKeyed = !('problem' in cred)
  const safe = isKeyed ? gatewayBody(body, await connectors($), undefined, await ownFiles($)) : undefined
  if (isKeyed && safe !== undefined) return { cred, body: safe }
  const problem = isKeyed ? '개인 지침 표시가 섞여 있어 보내지 않음' : cred.label
  run.problem ??= problem
  return { problem }
}

/** Stops the run where Ajou refused a scanner's request; why, if it did. */
export async function stopRefused($: $, status: number): Promise<string | undefined> {
  if (!FALLBACK.has(status)) return undefined
  const why = refusalText(status)
  await stopScan($, why)
  return why
}
