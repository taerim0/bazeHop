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
  // Not all of ~/.claude: the engine keeps long tool results there for main to read again.
  '~/.claude/.credentials.json',
  '~/.claude/CLAUDE.md',
  '~/.claude/rules',
  '~/.claude.json',
]

/**
 * A path and what is under it (`prefix`), the same under a home folder that is
 * not known (`tail`), the `memory` folder of each project in `projects`, or any
 * file whose name matches. `path` is the place in its own case, to look up on
 * the disk.
 */
export type Rule =
  | { src: string; prefix: string; path?: string }
  | { src: string; tail: string }
  | { src: string; projects: string; path?: string }
  | { src: string; name: RegExp }

/** The rules, and what the paths they judge are relative to. */
export type Block = { rules: Rule[]; home?: string; root?: string }

/** One case and one Unicode form: macOS may hand out a name with its Hangul taken apart. */
const fold = (s: string) => s.toLowerCase().normalize('NFC')
const norm = (p: string) => fold(p.replace(/\\/g, '/').replace(/\/{2,}/g, '/').replace(/\/+$/, ''))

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

/** `path` as one spelling to compare: `foldPath` in lower case and NFC. */
export const resolvePath = (path: string, at: { home?: string; root?: string }): string => fold(foldPath(path.trim(), at))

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
      if (/^(?:\/|[a-z]:)/.test(prefix)) rules.push({ src, prefix, path: foldPath(src, { home, root }) })
      else rules.push({ src, tail: `/${norm(src).replace(/^(?:~|\.)\//, '')}` })
    } else {
      const re = fold(src).replace(/[.+^${}()|[\]]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')
      rules.push({ src, name: new RegExp(`^${re}$`) })
    }
  }
  rules.push(memoryRule('~/.claude', '~/.claude', { home, root }))
  return { rules, home, root }
}

/** What Claude noted of each project, in the Claude folder `dir`. */
function memoryRule(name: string, dir: string, at: { home?: string; root?: string }): Rule {
  const path = foldPath(`${dir}/projects`, at)
  return { src: `${name}/projects/*/memory`, projects: resolvePath(path, {}), path }
}

/** `rule` for `real`, where its `path` leads; undefined when that is the same place. */
export function ledRule(rule: Rule, real: string): Rule | undefined {
  const to = resolvePath(real, {})
  if ('prefix' in rule && to !== rule.prefix) return { src: rule.src, prefix: to }
  if ('projects' in rule && to !== rule.projects) return { src: rule.src, projects: to }
  return undefined
}

/**
 * The rules for the key's folder, bhop's block list and Claude's own files where
 * the environment put them, beside the default ones under the home folder. Named
 * by the variable: the model reads the name. Of a key's folder that holds the
 * project only the key's file is closed.
 */
export function movedRules(moved: { baze?: string; bhop?: string; claude?: string }, at: { home?: string; root?: string }): Rule[] {
  const rules: Rule[] = []
  if (moved.baze) {
    const dir = resolvePath(moved.baze, at)
    const root = at.root === undefined ? undefined : resolvePath(at.root, {})
    const holdsProject = root !== undefined && `${root}/`.startsWith(`${dir}/`)
    rules.push({ src: 'BAZE_CONFIG_DIR', prefix: holdsProject ? `${dir}/credentials.json` : dir })
  }
  if (moved.bhop) rules.push({ src: 'BHOP_DIR/blocked', prefix: `${resolvePath(moved.bhop, at)}/blocked` })
  if (moved.claude) {
    for (const name of ['.credentials.json', 'CLAUDE.md', 'rules', '.claude.json']) {
      const path = foldPath(`${moved.claude}/${name}`, at)
      rules.push({ src: `CLAUDE_CONFIG_DIR/${name}`, prefix: resolvePath(path, {}), path })
    }
    rules.push(memoryRule('CLAUDE_CONFIG_DIR', moved.claude, at))
  }
  return rules
}

/** Whether a rule's path ends in a name that a project's own `.claude` has too. */
const isProjectName = (path: string) => /\/(?:claude\.md|rules)$/.test(path)

/** Whether the resolved path `p` is, or is under, what a rule closes by its place. */
function isUnder(p: string, r: Exclude<Rule, { name: RegExp }>, root: string | undefined): boolean {
  if ('prefix' in r) return p === r.prefix || p.startsWith(`${r.prefix}/`)
  if ('projects' in r) return p.startsWith(`${r.projects}/`) && /^[^/]+\/memory(?:\/|$)/.test(p.slice(r.projects.length + 1))
  if (!`/${p}/`.includes(`${r.tail}/`)) return false
  // With no home folder known, the project's own `.claude/CLAUDE.md` is still not the person's.
  return !(isProjectName(r.tail) && root !== undefined && !p.startsWith('~') && p.startsWith(`${resolvePath(root, {})}/`))
}

/** The rule `path` falls under, if any. */
export function blockedBy(path: string, block: Block): string | undefined {
  const p = resolvePath(path, block)
  // Windows opens `.env.` and `.env::$DATA` as `.env`.
  const base = p.slice(p.lastIndexOf('/') + 1)
  const opened = base.replace(/(?!^):.*$/, '').replace(/[. ]+$/, '')
  for (const r of block.rules) {
    if ('name' in r ? r.name.test(base) || r.name.test(opened) : isUnder(p, r, block.root)) return r.src
  }
  return undefined
}

/**
 * The rule a shell's glob is likely after: `.en*`, `id_*`, `server.pe?`. One that
 * says little (`*`, `src/*`, `app.*`) passes, or everyday commands would not.
 */
function blockedGlob(word: string, block: Block): string | undefined {
  const base = fold(word.replace(/\\/g, '/').split('/').at(-1)!)
  if (!/[*?[]/.test(base)) return undefined
  const plain = (s: string) => s.replace(/\[[^\]]*\]?|[*?]/g, '')
  const dot = base.lastIndexOf('.')
  const re = new RegExp(`^${base.replace(/\[[^\]]*\]?/g, '?').replace(/[.+^${}()|\]\\]/g, '\\$&').replace(/\*+/g, '.*').replace(/\?/g, '.')}$`)
  for (const r of block.rules) {
    if (!('name' in r)) continue
    const isKind = r.src.startsWith('*.')
    if (plain(isKind ? base.slice(dot + 1) : base).length < 2) continue
    const stem = dot > 0 ? plain(base.slice(0, dot)) || 'x' : 'x'
    const sample = fold(isKind ? stem + r.src.slice(1) : r.src).replace(/[*?]/g, 'x')
    if (re.test(sample)) return r.src
  }
  return undefined
}

type Input = Record<string, unknown>
const PATH_KEYS = ['file_path', 'notebook_path', 'path', 'filePath', 'paths', 'uri']

/** The path a `file:` URI names; anything else as it is. */
function fromUri(v: string): string {
  const m = /^file:(\/\/)?([^?#]*)/i.exec(v)
  if (!m) return v
  let p = m[2]!
  try {
    p = decodeURIComponent(p)
  } catch {
    // a stray %: as it is
  }
  if (m[1]) p = p.replace(/^localhost(?=\/)/i, '')
  // `file:///C:/x` names a drive's path and `file://host/x` a share's.
  if (/^\/?[a-z]:/i.test(p)) return p.replace(/^\//, '')
  return m[1] && !p.startsWith('/') ? `//${p}` : p
}

/** The paths a tool call's input names, whichever tool it is. */
export function pathsOf(input: Input): string[] {
  return PATH_KEYS.flatMap(key => {
    const paths = [input[key]].flat().filter((p): p is string => typeof p === 'string' && p !== '')
    // A URI of another scheme is no file here.
    return (key === 'uri' ? paths.filter(p => !/^(?!file:)[a-z][a-z0-9+.-]+:/i.test(p)) : paths).map(fromUri)
  })
}

/** The rule a tool call's input runs into, if any. */
export function blockedTool(tool: string, input: Input, block: Block): string | undefined {
  for (const path of pathsOf(input)) {
    const hit = blockedBy(path, block)
    if (hit) return hit
  }
  // Whatever the tool is called: Monitor and MCP servers run commands too.
  if (typeof input.command === 'string') {
    const hit = blockedCommand(input.command, block)
    if (hit) return hit
  }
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
  const root = block.root === undefined ? undefined : resolvePath(block.root, {})
  const out = typeof input.glob === 'string' && input.glob.trim() ? [input.glob] : []
  // The search compares bytes, and a name on the disk may be in either form.
  const leaveOut = (before: string, src: string) => {
    for (const form of new Set([src.normalize('NFC'), src.normalize('NFD')])) out.push(`!${before}${anyCase(form)}`)
  }
  for (const r of block.rules) {
    if ('name' in r) {
      leaveOut('', r.src)
      continue
    }
    if ('projects' in r) {
      if (`${r.projects}/`.startsWith(`${base}/`) || base.startsWith(`${r.projects}/`)) out.push(`!**/${anyCase('projects')}/*/${anyCase('memory')}`)
      continue
    }
    if ('prefix' in r && !r.prefix.startsWith(`${base}/`)) continue
    const path = 'tail' in r ? r.tail : r.prefix
    const dir = path.slice(0, path.lastIndexOf('/'))
    if (!isProjectName(path) || dir === base || dir === root) leaveOut('**/', path.slice(dir.length + 1))
    // By its name alone, every project's CLAUDE.md and `rules` would be left out: name the folder too.
    else if ('prefix' in r || root === undefined || !`${base}/`.startsWith(`${root}/`)) leaveOut('**/', path.split('/').slice(-2).join('/'))
  }
  return out.join(' ')
}

/**
 * The rule a command runs into: a blocked folder spelled anywhere in it, or a
 * word that is, or leads to, a blocked file. A guard against slips: a variable
 * or a search of a whole folder (`grep -r`) still gets by.
 */
function blockedCommand(raw: string, block: Block): string | undefined {
  const command = raw.normalize('NFC')
  const bare = command.replace(/["'`]/g, '')
  // The macOS keychain, where Claude Code keeps its login.
  const keychain = /(?:^|[\s;|&(/])security\s+(?:-\S+\s+)*(find-(?:generic|internet)-password)\b/.exec(bare.replace(/\\\r?\n/g, ' '))
  if (keychain) return `security ${keychain[1]}`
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
    const inGit = afterColon(word)
    const hit = blockedBy(word, block) ?? blockedGlob(word, block) ?? (inGit && blockedPart(inGit, block))
    if (hit) return hit
    // `cd ~ && cat .aws/credentials`. Not for the names a project has too, as in
    // `cd ~/proj && cat .claude/CLAUDE.md`: for those `blockedSpread` follows the `cd`.
    if (isAtHome && block.home && !/^[\\/]|^[a-z]:/i.test(word)) {
      const there = blockedBy(word, { ...block, root: block.home, rules: block.rules.filter(r => !('prefix' in r && isProjectName(r.prefix))) })
      if (there) return there
    }
  }
  return blockedSpread(command, block)
}

/** The path in git's `HEAD:.env`. A drive's colon is none, nor is one in `{a:.b}`. */
const afterColon = (word: string) => (/^[a-z]:[\\/]/i.test(word) ? undefined : /^(?:@\{[^}]*\}|[^\s:{}])*:(?:\d:)?(.+)$/s.exec(word)?.[1])

/** The rule a part of a word runs into. `.meta.key` and `$a.key` there are fields, not files. */
function blockedPart(part: string, block: Block): string | undefined {
  const hit = blockedBy(part, block) ?? (/\s/.test(part) ? undefined : blockedGlob(part, block))
  return hit?.startsWith('*.') && /^(?:[^\\/]*:)?\.[^\\/]*$|^[^\\/]*\$[^\\/]*$/.test(part) ? undefined : hit
}

/** What stands for an unquoted `,`, `{` or `}`, to tell it from a quoted one. */
const MARKS: Record<string, string> = { ',': '\uE000', '{': '\uE001', '}': '\uE002' }
const unmark = (s: string) => s.replace(/[\uE000-\uE002]/g, c => ',{}'.charAt(c.charCodeAt(0) - 0xe000))

/** The words of each command in `text`, near enough to how a shell parts them: quotes and `\ ` worked out, MARKS left in. */
function shellWords(text: string): string[][] {
  const all: string[][] = []
  let words: string[] = []
  let word = ''
  let quote = ''
  const endWord = () => {
    if (word) words.push(word)
    word = ''
  }
  for (let i = 0; i < text.length; i++) {
    const c = text.charAt(i)
    const after = text.charAt(i + 1)
    // Any other backslash parts the folders of a Windows path.
    if (c === '\\' && quote !== "'" && (/["']/.test(after) || (!quote && /[ \t]/.test(after)))) word += text.charAt(++i)
    else if (quote) {
      if (c === quote) quote = ''
      else word += c
    } else if (c === '"' || c === "'") quote = c
    else if (/[;|&()`\n]/.test(c)) {
      endWord()
      if (words.length) all.push(words)
      words = []
    } else if (/[\s<>]/.test(c)) endWord()
    else word += MARKS[c] ?? c
  }
  endWord()
  if (words.length) all.push(words)
  return all
}

/** The words `.env{,.local}` stands for, and the parts of PowerShell's `a,b`. */
function spreadWord(word: string): string[] {
  let out = [word]
  // Braces in a row multiply; a few hundred words are enough to look at.
  while (out.length < 200 && out.some(w => /\uE001[^\uE001\uE002]*\uE002/.test(w))) {
    out = out.flatMap(w => {
      const m = /\uE001([^\uE001\uE002]*)\uE002/.exec(w)
      if (!m) return [w]
      const parts = m[1]!.split('\uE000')
      return (parts.length > 1 ? parts : [`{${m[1]}}`]).map(p => w.slice(0, m.index) + p + w.slice(m.index + m[0].length))
    })
  }
  return [...new Set(out.flatMap(w => [w, ...w.split('\uE000')]).map(unmark))].filter(Boolean)
}

/** The rule a command runs into once its words are spread out and each `cd` is followed. */
function blockedSpread(command: string, block: Block): string | undefined {
  // What a heredoc holds is text, not words of a command.
  const text = command.replace(/\\\r?\n/g, ' ').replace(/(<<-?\s*(["']?)(\w+)\2[^\n]*\n)(?:[^\n]*\n)*?[ \t]*\3(?=\r?\n|$)/g, '$1')
  let here = block
  for (const marked of shellWords(text)) {
    const start = marked.findIndex(w => !/^(?:\uE001|then|do|else|!|\w+=.*)$/s.test(w))
    if (start === -1) continue
    const words = marked.slice(start)
    const isShell = words.some(w => /^(?:.*[\\/])?(?:(?:ba|z|da|k)?sh|pwsh|powershell|cmd|eval)(?:\.exe)?$/i.test(w))
    for (const [i, word] of words.entries()) {
      // `bash -c "…"`
      const inner = isShell && /\s/.test(word) ? blockedSpread(unmark(word), here) : undefined
      if (inner) return inner
      // A command's own name is no file of the folder: `cd ~/.config && gh pr list`.
      const at = i ? here : block
      for (const w of spreadWord(word)) {
        if (/^[a-z]+:\/\//i.test(w)) continue
        for (const part of [w, /^[^=\s]+=(.+)$/s.exec(w)?.[1], afterColon(w)]) {
          const hit = part && blockedPart(part, at)
          if (hit) return hit
        }
      }
    }
    if (!/^(?:cd|chdir|pushd|sl|set-location|push-location)$/i.test(words[0]!)) continue
    const args = words.slice(1).map(unmark)
    if (args.includes('-')) continue
    const to = foldPath(args.find(a => !a.startsWith('-') && !(args.length > 1 && /^\/d$/i.test(a))) ?? '~', here)
    // Where another variable leads is not known.
    if (!to.includes('$')) here = { ...block, root: to || '/' }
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
