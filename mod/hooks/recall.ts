import { fromRoot } from './guard'
import type { $ } from './io'
import { type Dismissed, mergeKept, parseKept, parseVerdicts, priorOf, recent, restsOn, stillHolds } from './memory'
import type { Finding, ScanKind } from './scan'

// Keeps the candidates main judged false in the plugin's own store, a key for
// each repository (DESIGN.md §5.4). memory.ts holds what needs no engine.
// Where git or the store fails, nothing is remembered and an analysis goes as
// it would without.

/** The repository an analysis reads, and how its paths map to the project's. */
export type Repo = {
  /** Shared by the worktrees of one repository. */
  key: string
  /** Its top folder on this disk. */
  top: string
  /** The listed folder, from the project (`at`) and from the top (`prefix`, ends in `/`), '' for that itself. */
  at: string
  prefix: string
}

/** The repository that holds `at`, a folder of the project. */
export async function repoOf($: $, at: string): Promise<Repo | undefined> {
  const root = await $.session.root()
  const asked = await $.process
    .run(['git', 'rev-parse', '--path-format=absolute', '--git-common-dir', '--show-toplevel', '--show-prefix'], { cwd: at ? `${root}/${at}` : root })
    .catch(() => undefined)
  const [common, top, prefix = ''] = asked?.exitCode === 0 ? asked.stdout.split(/\r?\n/) : []
  return common && top ? { key: `dismissed:${common}`, top, at, prefix } : undefined
}

/** A path of the project as one of the repository. */
export function inRepo(repo: Repo, path: string): string | undefined {
  if (!repo.at) return repo.prefix + path
  return path.startsWith(`${repo.at}/`) ? repo.prefix + path.slice(repo.at.length + 1) : undefined
}

/** Git's hash of each file as it is on the disk now; a file that is gone has none. */
async function sumsOf($: $, repo: Repo, paths: readonly string[]): Promise<Map<string, string>> {
  // One path a line, and git reads a leading quote as its own quoting.
  const plain = [...new Set(paths)].filter(p => !/^"|[\r\n]/.test(p))
  const there = (await Promise.all(plain.map(async p => ((await $.fs.stat(`${repo.top}/${p}`).catch(() => undefined))?.kind === 'file' ? p : '')))).filter(Boolean)
  if (!there.length) return new Map()
  const hashed = await $.process.run(['git', 'hash-object', '--stdin-paths'], { cwd: repo.top, stdin: there.map(p => `${p}\n`).join('') })
  const sums = hashed.stdout.trim().split(/\s+/)
  return hashed.exitCode === 0 && sums.length === there.length ? new Map(there.map((p, i) => [p, sums[i]!])) : new Map()
}

/** The false candidates of this kind of analysis that still hold. */
export async function recall($: $, repo: Repo | undefined, scan: ScanKind): Promise<Dismissed[]> {
  if (!repo) return []
  try {
    const kept = recent(parseKept(await $.store.get(repo.key)), scan, await $.clock.now())
    const sums = await sumsOf($, repo, kept.flatMap(d => Object.keys(d.sums)))
    return kept.filter(d => stillHolds(d, sums))
  } catch {
    return []
  }
}

/** Clears what is kept of a repository; how many there were. */
export async function forget($: $, repo: Repo): Promise<number> {
  const { length } = parseKept(await $.store.get(repo.key))
  if (length) await $.store.set(repo.key, [])
  return length
}

/** The candidates of one analysis main is to judge, by their number in its report less one. */
export type Asked = {
  repo: Repo
  scan: ScanKind
  /** The repository's files, new ones not yet added too: a reason may rest on one. */
  files: string[]
  found: { finding: Finding; file?: string; sums: Map<string, string>; prior?: Dismissed }[]
  /** What main is asked with, once submitted, and the turn that began with it. */
  prompt?: string
  turnId?: string
}
/** One analysis may end while main still judges another, so there may be several. */
let asked: Asked[] = []

/** What main is about to be asked, with the files as they are now, or nothing where they cannot be told. */
export async function noteAsked($: $, repo: Repo | undefined, scan: ScanKind, found: readonly Finding[], prior: readonly Dismissed[]): Promise<Asked | undefined> {
  if (!repo || !found.length) return undefined
  try {
    const root = await $.session.root()
    const listed = await $.process.run(['git', 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: repo.top })
    const files = listed.stdout.split('\0').filter(Boolean)
    const known = new Set(files)
    const rows = found.map(finding => {
      const path = fromRoot(finding.file, root)
      const file = path === undefined ? undefined : inRepo(repo, path)
      return { finding, file: file !== undefined && known.has(file) ? file : undefined }
    })
    const rests = rows.map(r => (r.file ? restsOn(r.file, [r.finding.how, r.finding.evidence], files) : []))
    const sums = await sumsOf($, repo, rests.flat())
    return {
      repo,
      scan,
      files,
      found: rows.map((r, i) => ({ ...r, sums: new Map(rests[i]!.flatMap(p => (sums.has(p) ? [[p, sums.get(p)!] as const] : []))), prior: r.file ? priorOf(prior, r.file, r.finding.line) : undefined })),
    }
  } catch {
    // Main still reports; its judgement is not kept.
    return undefined
  }
}

/** Waits for the turn that `prompt` begins. */
export function awaitTurn(a: Asked, prompt: string): void {
  a.prompt = prompt
  asked.push(a)
}

/** That prompt did not go out. */
export const forgetAsked = (a: Asked): void => {
  asked = asked.filter(x => x !== a)
}

/** A turn of main's has begun with `text`: notes whose candidates it judges. */
export function markAsked(turnId: string, text: string): void {
  let rest = text
  for (const a of asked) {
    // Cut out, so that the same analysis run twice does not take one prompt for two.
    if (a.turnId !== undefined || !a.prompt || !rest.includes(a.prompt)) continue
    a.turnId = turnId
    rest = rest.replace(a.prompt, () => '')
  }
}

/**
 * Reads the report of the turn that asked: keeps the candidates it lists as
 * false, and drops an earlier judgement it did not repeat. A turn that was cut
 * off has no report and changes nothing. How many it now keeps from this report.
 */
export async function takeVerdicts($: $, turnId: string, report: string | undefined): Promise<number> {
  const judged = asked.filter(a => a.turnId === turnId)
  asked = asked.filter(a => a.turnId !== turnId)
  const a = judged[0]
  // Asked of two at once, a number does not say whose it is.
  if (!a || judged.length > 1 || report === undefined) return 0
  const said = parseVerdicts(report, a.found.length)
  const at = await $.clock.now()
  const named = a.found.map((f, i) => (f.file && said?.has(i + 1) ? restsOn(f.file, [f.finding.how, f.finding.evidence, said.get(i + 1)!], a.files) : []))
  const sums = await sumsOf($, a.repo, named.flat())
  const added = a.found.flatMap(({ finding, file, sums: before }, i): Dismissed[] => {
    const rests = named[i]!
    // A file that could not be read, or changed since main was asked, leaves nothing to hold on to.
    if (!file || !rests.length || rests.some(p => !sums.has(p) || (before.has(p) && before.get(p) !== sums.get(p)))) return []
    return [{ scan: a.scan, file, line: finding.line, kind: finding.kind, how: finding.how.slice(0, 300), why: said!.get(i + 1)!, at, sums: Object.fromEntries(rests.map(p => [p, sums.get(p)!])) }]
  })
  const gone = a.found.flatMap(f => (f.prior ? [f.prior] : []))
  if (!added.length && !gone.length) return 0
  await $.store.set(a.repo.key, mergeKept(parseKept(await $.store.get(a.repo.key)), gone, added, at))
  return added.length
}
