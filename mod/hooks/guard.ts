// Blocked paths while bhop sends to Ajou (DESIGN.md §4): which paths a tool
// call may not touch, whether the conversation already holds any, and what is
// inside the project. How a path may be spelled is read here alone. Pure, so
// plain Node can test it (mod/test/guard.unit.mjs). A guard against slips,
// not a sandbox: a command can still reach a path it does not spell out.

/** Always blocked; `~/.bhop/blocked` adds more, one per line. */
export const DEFAULT_BLOCK = [
  '.env',
  '.env.*',
  '*.pem',
  '*.key',
  'id_rsa*',
  'id_ed25519*',
  '*.p12',
  '*.pfx',
  '*.tfstate',
  '*.tfstate.*',
  '.npmrc',
  '.netrc',
  '_netrc',
  '.pypirc',
  '.git-credentials',
  '~/.ssh',
  '~/.aws',
  '~/.kube',
  '~/.gnupg',
  '~/.docker/config.json',
  '~/.config/gh',
  '~/AppData/Roaming/GitHub CLI',
  '~/.baze',
  '~/.bhop/blocked',
]

/**
 * A path and what is under it (`prefix`), the same under a home folder that is
 * not known (`tail`), or any file whose name matches.
 */
export type Rule = { src: string; prefix: string } | { src: string; tail: string } | { src: string; name: RegExp }

/** The rules, and what the paths they judge are relative to. */
export type Block = { rules: Rule[]; home?: string; root?: string }

const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/{2,}/g, '/').replace(/\/+$/, '').toLowerCase()

/** The ways a shell or a tool spells the home folder. */
const HOME = String.raw`~|\$\{?HOME\}?|\$\{?env:(?:USERPROFILE|HOME)\}?|%USERPROFILE%|\$\{?USERPROFILE\}?`
const HOME_FIRST = new RegExp(`^(?:${HOME})(?=/|$)`, 'i')
const HOME_IN_TEXT = new RegExp(`(^|[\\s=:(,;|&<>])(?:${HOME})(?=[/\\s;|&)]|$)`, 'gi')

/** `path` as one spelling: absolute where it can be, `.` and `..` folded, in its own case. */
function foldPath(path: string, at: { home?: string; root?: string }): string {
  // `\\?\C:\x` is a drive's path and `\\?\UNC\host\x` a share's; any other device stays as it is, outside.
  let p = path.replace(/\\/g, '/').replace(/^\/\/[?.]\/(?=[a-z]:)/i, '').replace(/^\/\/[?.]\/UNC\//i, '//')
  if (at.home) p = p.replace(HOME_FIRST, () => at.home!.replace(/\\/g, '/'))
  p = p.replace(/^\/(?:mnt\/|cygdrive\/)?([a-z])(?=\/|$)/i, '$1:')
  if (!/^(?:\/|[a-z]:)/i.test(p) && at.root && !HOME_FIRST.test(p)) p = `${foldPath(at.root, {})}/${p}`
  const out: string[] = []
  for (const part of p.split('/')) {
    if (part === '.' || (part === '' && out.length)) continue
    if (part === '..' && out.length && out.at(-1) !== '..') {
      // Above the top, of a drive too, is the top still.
      if (out.length > 1 || !/^(?:[a-z]:)?$/i.test(out[0]!)) out.pop()
    } else out.push(part)
  }
  return out.join('/')
}

/** `path` as one spelling to compare: `foldPath` in lower case. */
export const resolvePath = (path: string, at: { home?: string; root?: string }): string => foldPath(path.trim(), at).toLowerCase()

/** Whether `path`, as a tool call spells it, stays under `root`. One with `..` does not: past a link it leads elsewhere. */
export function isInside(path: string, root: string): boolean {
  if (path.startsWith('~') || path.split(/[\\/]/).includes('..')) return false
  const p = foldPath(path, { root }).toLowerCase()
  const base = foldPath(root, {}).toLowerCase()
  return p === base || p.startsWith(`${base}/`)
}

/** `path` as one from the project folder, `.` for that itself; undefined outside it. */
export function fromRoot(path: string, root: string): string | undefined {
  if (!isInside(path, root)) return undefined
  return foldPath(path, { root }).slice(foldPath(root, {}).length + 1) || '.'
}

/** The files of `group` no Read opened, whatever the agent says it read. */
export function unopened(group: readonly string[], opened: Iterable<string>, root: string): string[] {
  const at = (p: string) => foldPath(p, { root }).toLowerCase()
  const seen = new Set([...opened].map(at))
  return group.filter(p => !seen.has(at(p)))
}

/** The path that takes a scanner's call out of `root`, if any. */
export function outsideRoot(tool: string, input: Record<string, unknown>, root: string): string | undefined {
  // Grep's `pattern` is a regular expression; Glob's is a path.
  const keys = tool === 'Glob' ? ['path', 'pattern'] : ['file_path', 'path']
  return keys.map(k => input[k]).find((v): v is string => typeof v === 'string' && v !== '' && !isInside(v, root))
}

/**
 * Rules from DEFAULT_BLOCK and the lines of `~/.bhop/blocked` (`#` comments). A
 * line with a relative path is one of the project, whichever that is.
 */
export function parseRules(extra: string | undefined, home: string | undefined, root?: string): Block {
  const lines = [...DEFAULT_BLOCK, ...(extra ?? '').split(/\r?\n/)]
  const rules: Rule[] = []
  for (const raw of lines) {
    const src = raw.trim()
    if (!src || src.startsWith('#')) continue
    if (src.includes('/') || src.includes('\\')) {
      const prefix = resolvePath(src, { home, root })
      if (/^(?:\/|[a-z]:)/.test(prefix)) rules.push({ src, prefix })
      else rules.push({ src, tail: `/${norm(src).replace(/^(?:~|\.)\//, '')}` })
    } else {
      const re = src.toLowerCase().replace(/[.+^${}()|[\]]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')
      rules.push({ src, name: new RegExp(`^${re}$`) })
    }
  }
  return { rules, home, root }
}

/**
 * The rules for the key's folder and bhop's block list where the environment
 * put them, beside the default `~/.baze` and `~/.bhop/blocked`. Named by the
 * variable: the model reads the name. Of a folder that holds the project only
 * the key's file is closed.
 */
export function movedRules(moved: { baze?: string; bhop?: string }, at: { home?: string; root?: string }): Rule[] {
  const rules: Rule[] = []
  if (moved.baze) {
    const dir = resolvePath(moved.baze, at)
    const root = at.root === undefined ? undefined : resolvePath(at.root, {})
    const holdsProject = root !== undefined && `${root}/`.startsWith(`${dir}/`)
    rules.push({ src: 'BAZE_CONFIG_DIR', prefix: holdsProject ? `${dir}/credentials.json` : dir })
  }
  if (moved.bhop) rules.push({ src: 'BHOP_DIR/blocked', prefix: `${resolvePath(moved.bhop, at)}/blocked` })
  return rules
}

/** The rule `path` falls under, if any. */
export function blockedBy(path: string, block: Block): string | undefined {
  const p = resolvePath(path, block)
  // Windows opens `.env.` and `.env::$DATA` as `.env`.
  const base = p.slice(p.lastIndexOf('/') + 1)
  const opened = base.replace(/(?!^):.*$/, '').replace(/[. ]+$/, '')
  for (const r of block.rules) {
    if ('prefix' in r ? p === r.prefix || p.startsWith(`${r.prefix}/`) : 'tail' in r ? `/${p}/`.includes(`${r.tail}/`) : r.name.test(base) || r.name.test(opened)) return r.src
  }
  return undefined
}

/**
 * The rule a shell's glob is likely after: `.en*`, `id_*`, `server.pe?`. One that
 * says little (`*`, `src/*`, `app.*`) passes, or everyday commands would not.
 */
function blockedGlob(word: string, block: Block): string | undefined {
  const base = word.replace(/\\/g, '/').split('/').at(-1)!.toLowerCase()
  if (!/[*?[]/.test(base)) return undefined
  const plain = (s: string) => s.replace(/\[[^\]]*\]?|[*?]/g, '')
  const dot = base.lastIndexOf('.')
  const re = new RegExp(`^${base.replace(/\[[^\]]*\]?/g, '?').replace(/[.+^${}()|\]\\]/g, '\\$&').replace(/\*+/g, '.*').replace(/\?/g, '.')}$`)
  for (const r of block.rules) {
    if (!('name' in r)) continue
    const isKind = r.src.startsWith('*.')
    if (plain(isKind ? base.slice(dot + 1) : base).length < 2) continue
    const stem = dot > 0 ? plain(base.slice(0, dot)) || 'x' : 'x'
    const sample = (isKind ? stem + r.src.slice(1) : r.src).toLowerCase().replace(/[*?]/g, 'x')
    if (re.test(sample)) return r.src
  }
  return undefined
}

type Input = Record<string, unknown>
export const PATH_KEYS = ['file_path', 'notebook_path', 'path']
const SHELLS = new Set(['Bash', 'PowerShell'])

/** The rule a tool call's input runs into, if any. */
export function blockedTool(tool: string, input: Input, block: Block): string | undefined {
  for (const key of PATH_KEYS) {
    const v = input[key]
    if (typeof v === 'string' && v) {
      const hit = blockedBy(v, block)
      if (hit) return hit
    }
  }
  if (SHELLS.has(tool) && typeof input.command === 'string') return blockedCommand(input.command, block)
  if (typeof input.pattern === 'string' && tool === 'Glob') return blockedBy(input.pattern, block)
  if (typeof input.glob === 'string' && tool === 'Grep') {
    for (const glob of input.glob.split(/[\s,]+/)) {
      const hit = glob && !glob.startsWith('!') ? blockedBy(glob, block) : undefined
      if (hit) return hit
    }
  }
  return undefined
}

/**
 * Whether `text` spells the path `prefix`, or one under it: `~/.baze` is not in
 * `~/.bazehop`. A full stop or a Korean particle right after it still counts.
 */
function spells(text: string, prefix: string): boolean {
  for (let i = text.indexOf(prefix); i !== -1; i = text.indexOf(prefix, i + 1)) {
    if (!/^(?:[a-z0-9_-]|\.[a-z0-9])/.test(text.slice(i + prefix.length, i + prefix.length + 2))) return true
  }
  return false
}

/** `src` as a glob of any case, with no character that parts or groups globs. */
const anyCase = (src: string) => src.replace(/[\s,[\]{}!]/g, '?').replace(/[a-z]/gi, c => `[${c.toLowerCase()}${c.toUpperCase()}]`)

/**
 * The `glob` a Grep runs with so that a search of a whole folder leaves blocked
 * files out. The exclusions go last: the last glob that matches a file decides,
 * and one naming a file finds it even when git ignores it.
 */
export function grepGlob(input: Input, block: Block): string {
  const base = resolvePath(typeof input.path === 'string' && input.path ? input.path : '.', block)
  const out = typeof input.glob === 'string' && input.glob.trim() ? [input.glob] : []
  for (const r of block.rules) {
    const path = 'name' in r ? undefined : 'tail' in r ? r.tail : r.prefix.startsWith(`${base}/`) ? r.prefix : undefined
    if ('name' in r) out.push(`!${anyCase(r.src)}`)
    else if (path) out.push(`!**/${anyCase(path.slice(path.lastIndexOf('/') + 1))}`)
  }
  return out.join(' ')
}

/**
 * The rule a command runs into: a blocked folder spelled anywhere in it, or a
 * word that is, or leads to, a blocked file. A guard against slips: a variable
 * or a search of a whole folder (`grep -r`) still gets by.
 */
function blockedCommand(command: string, block: Block): string | undefined {
  const bare = command.replace(/["'`]/g, '')
  const home = block.home?.replace(/\\/g, '/')
  const spelled = norm(bare)
    .replace(/(^|[\s=:(,;|&<>])\/(?:mnt\/|cygdrive\/)?([a-z])\//g, '$1$2:/')
    .replace(HOME_IN_TEXT, (_, before: string) => `${before}${home ? resolvePath(home, {}) : '~'}`)
  const isAtHome = spelled !== norm(bare) || (home !== undefined && spelled.includes(resolvePath(home, {})))
  for (const r of block.rules) {
    if ('prefix' in r && spells(spelled, r.prefix)) return r.src
  }
  const words = [command.split(/[\s"'`;|&<>()=]+/), bare.split(/[\s;|&<>()=]+/)].flat()
  for (const word of new Set(words)) {
    if (!word || /^[a-z]+:\/\//i.test(word)) continue
    const hit = blockedBy(word, block) ?? blockedGlob(word, block)
    if (hit) return hit
    // `cd ~ && cat .aws/credentials`
    if (isAtHome && block.home && !/^[\\/]|^[a-z]:/i.test(word)) {
      const there = blockedBy(word, { ...block, root: block.home })
      if (there) return there
    }
  }
  return undefined
}

/**
 * What already in the conversation (API messages) touches a blocked path: tool
 * calls on one, and a blocked directory spelled out anywhere. Each rule once.
 */
export function blockedInHistory(messages: unknown, block: Block): string[] {
  const hits = new Set<string>()
  const walk = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(walk)
    if (!v || typeof v !== 'object') return
    const o = v as Input
    if (o.type === 'tool_use' && typeof o.name === 'string' && o.input && typeof o.input === 'object') {
      const hit = blockedTool(o.name, o.input as Input, block)
      if (hit) hits.add(hit)
    }
    Object.values(o).forEach(walk)
  }
  walk(messages)
  const hit = blockedTextAll(JSON.stringify(messages ?? null), block.rules)
  hit.forEach(h => hits.add(h))
  return [...hits]
}

function blockedTextAll(text: string, rules: readonly Rule[]): string[] {
  const t = norm(text)
  return rules.filter((r): r is Rule & { prefix: string } => 'prefix' in r && spells(t, r.prefix)).map(r => r.src)
}
