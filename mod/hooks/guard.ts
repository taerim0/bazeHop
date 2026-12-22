// Blocked paths while bhop sends to Ajou (DESIGN.md §4): which paths a tool
// call may not touch, and whether the conversation already holds any. Pure, so
// plain Node can test it (mod/test/gateway.unit.mjs). A guard against slips,
// not a sandbox: a command can still reach a path it does not spell out.

/** Always blocked; `~/.bhop/blocked` adds more, one per line. */
export const DEFAULT_BLOCK = [
  '.env',
  '.env.*',
  '*.pem',
  '*.key',
  'id_rsa*',
  'id_ed25519*',
  '~/.ssh',
  '~/.aws',
  '~/.baze',
  '~/.bhop/blocked',
]

/** A path and what is under it, or any file whose name matches. */
export type Rule = { src: string; prefix: string } | { src: string; name: RegExp }

const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/{2,}/g, '/').replace(/\/+$/, '').toLowerCase()

/** Rules from DEFAULT_BLOCK and the lines of `~/.bhop/blocked` (`#` comments). */
export function parseRules(extra: string | undefined, home: string | undefined): Rule[] {
  const lines = [...DEFAULT_BLOCK, ...(extra ?? '').split(/\r?\n/)]
  const rules: Rule[] = []
  for (const raw of lines) {
    const src = raw.trim()
    if (!src || src.startsWith('#')) continue
    if (src.includes('/') || src.includes('\\')) {
      if (src.startsWith('~/') && !home) continue
      const path = src.startsWith('~/') ? `${home}/${src.slice(2)}` : src
      rules.push({ src, prefix: norm(path) })
    } else {
      const re = src.toLowerCase().replace(/[.+^${}()|[\]]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')
      rules.push({ src, name: new RegExp(`^${re}$`) })
    }
  }
  return rules
}

/** The rule `path` falls under, if any. */
export function blockedBy(path: string, rules: readonly Rule[]): string | undefined {
  const p = norm(path)
  const base = p.slice(p.lastIndexOf('/') + 1)
  for (const r of rules) {
    if ('prefix' in r ? p === r.prefix || p.startsWith(`${r.prefix}/`) : r.name.test(base)) return r.src
  }
  return undefined
}

type Input = Record<string, unknown>
const PATH_KEYS = ['file_path', 'notebook_path', 'path']
const SHELLS = new Set(['Bash', 'PowerShell'])

/** The rule a tool call's input runs into, if any. */
export function blockedTool(tool: string, input: Input, rules: readonly Rule[]): string | undefined {
  for (const key of PATH_KEYS) {
    const v = input[key]
    if (typeof v === 'string' && v) {
      const hit = blockedBy(v, rules)
      if (hit) return hit
    }
  }
  if (SHELLS.has(tool) && typeof input.command === 'string') return blockedText(input.command, rules, true)
  if (typeof input.pattern === 'string' && tool === 'Glob') return blockedBy(input.pattern, rules)
  if (typeof input.glob === 'string' && tool === 'Grep') {
    for (const glob of input.glob.split(/[\s,]+/)) {
      const hit = glob && !glob.startsWith('!') ? blockedBy(glob, rules) : undefined
      if (hit) return hit
    }
  }
  return undefined
}

/** `src` as a glob of any case, with no character that parts or groups globs. */
const anyCase = (src: string) => src.replace(/[\s,[\]{}!]/g, '?').replace(/[a-z]/gi, c => `[${c.toLowerCase()}${c.toUpperCase()}]`)

/**
 * The `glob` a Grep runs with so that a search of a whole folder leaves blocked
 * files out. The exclusions go last: the last glob that matches a file decides,
 * and one naming a file finds it even when git ignores it.
 */
export function grepGlob(input: Input, rules: readonly Rule[], root: string): string {
  const path = typeof input.path === 'string' ? input.path : ''
  const isClear = !/(^|[\\/])\.\.([\\/]|$)|^~/.test(path)
  const base = norm(/^([\\/]|[a-z]:)/i.test(path) ? path : `${root}/${path}`).replace(/\/\.$/, '')
  const out = typeof input.glob === 'string' && input.glob.trim() ? [input.glob] : []
  for (const r of rules) {
    if ('name' in r) out.push(`!${anyCase(r.src)}`)
    else if (!isClear || r.prefix.startsWith(`${base}/`)) out.push(`!**/${anyCase(r.prefix.slice(r.prefix.lastIndexOf('/') + 1))}`)
  }
  return out.join(' ')
}

/**
 * The rule some text runs into: a blocked path spelled anywhere in it, or, with
 * `words`, a word naming a blocked file (`cat .env`).
 */
function blockedText(text: string, rules: readonly Rule[], words: boolean): string | undefined {
  const t = norm(text)
  for (const r of rules) {
    if ('prefix' in r && t.includes(r.prefix)) return r.src
  }
  if (!words) return undefined
  for (const word of text.split(/[\s"'`;|&<>()=]+/)) {
    if (word && !/^[a-z]+:\/\//i.test(word)) {
      const hit = blockedBy(word, rules)
      if (hit) return hit
    }
  }
  return undefined
}

/**
 * What already in the conversation (API messages) touches a blocked path: tool
 * calls on one, and a blocked directory spelled out anywhere. Each rule once.
 */
export function blockedInHistory(messages: unknown, rules: readonly Rule[]): string[] {
  const hits = new Set<string>()
  const walk = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(walk)
    if (!v || typeof v !== 'object') return
    const o = v as Input
    if (o.type === 'tool_use' && typeof o.name === 'string' && o.input && typeof o.input === 'object') {
      const hit = blockedTool(o.name, o.input as Input, rules)
      if (hit) hits.add(hit)
    }
    Object.values(o).forEach(walk)
  }
  walk(messages)
  const hit = blockedTextAll(JSON.stringify(messages ?? null), rules)
  hit.forEach(h => hits.add(h))
  return [...hits]
}

function blockedTextAll(text: string, rules: readonly Rule[]): string[] {
  const t = norm(text)
  return rules.filter((r): r is Rule & { prefix: string } => 'prefix' in r && t.includes(r.prefix)).map(r => r.src)
}
