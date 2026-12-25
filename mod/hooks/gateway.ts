// Pure request rewrites for the Ajou gateway (DESIGN.md §3.2). No engine
// imports, so plain Node can test them (mod/test/gateway.unit.mjs).

/**
 * CLAUDE.md sections that must never reach the gateway (DESIGN.md §4). Spelled
 * in two parts, here and in the tests: whole, a request that quotes this source
 * would be refused as a leak.
 */
export const PRIVATE_LABEL = "(user's private " + 'global instructions for all projects)'

type Json = Record<string, unknown>

/**
 * How the engine heads the next file. A private one may itself hold a line like
 * it, so only the labels known to follow count: for another, too much is cut.
 */
const NEXT_FILE = /\n\nContents of [^\n]+ \((?:project instructions|user's (?:private|auto-memory))[^\n]*\):[ \t]*(?=\r?\n|$)/

/** Where the private file that `after` begins with ends: at the engine's next file, or the end of the reminder. */
function endOfPrivate(after: string): number {
  const next = NEXT_FILE.exec(after)?.index ?? after.length
  // The engine closes a reminder on a line of its own. One opened in the file is the file's.
  let depth = 0
  for (const m of after.matchAll(/^<(\/?)system-reminder>/gm)) {
    if (m.index >= next) break
    if (!m[1]) depth++
    else if (depth-- === 0) return m.index
  }
  return next
}

/**
 * Whether the key and the conversation may go to `host`: BAZE's own servers over
 * https, or this machine. The environment names the host, and a project's
 * `.claude/settings.json` can set the environment.
 */
export function isAjouHost(host: string): boolean {
  let url: URL
  try {
    url = new URL(host)
  } catch {
    return false
  }
  if (/^(?:localhost|127\.0\.0\.1|\[::1\])$/.test(url.hostname)) return /^https?:$/.test(url.protocol)
  return url.protocol === 'https:' && /(?:^|\.)(?:mindlogic\.ai|baze\.co)$/.test(url.hostname)
}

/** The model a request asks for. A quote inside a text is escaped, so the first plain match is the request's own. */
export const modelOf = (raw: unknown): string | undefined => (typeof raw === 'string' ? /"model":"([^"\\]+)"/.exec(raw)?.[1] : undefined)

/** The folders of the person's own Claude files (`~/.claude`, or where it was moved), and the project's. */
export type Own = { dirs: readonly string[]; root?: string }

const HEADER = /^Contents of (.+?)(?: \(([^\n]*)\))?:\s*$/
const slashed = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()

/** Whether a header names one of the person's own instruction files, whatever its label. */
function isOwnFile(header: string, own: Own): boolean {
  const path = HEADER.exec(header)?.[1]
  if (path === undefined) return false
  const p = slashed(path)
  return own.dirs.some(d => p === `${slashed(d)}/claude.md` || p.startsWith(`${slashed(d)}/rules/`))
}

/**
 * Whether a header names a file the person's own ones may have pulled in: a
 * project's by its label, but outside the project and no CLAUDE.md of a folder above.
 */
function isOutside(header: string, own: Own): boolean {
  const [, path, label] = HEADER.exec(header) ?? []
  if (path === undefined || own.root === undefined || !label?.startsWith('project instructions')) return false
  const p = slashed(path)
  return !p.startsWith(`${slashed(own.root)}/`) && !/\/claude(?:\.local)?\.md$/.test(p)
}

/**
 * Drops every section of the person's private global instructions: by its label,
 * and by its path, as an engine whose config folder was moved calls
 * `~/.claude/CLAUDE.md` a project's (2.1.337).
 */
export function stripPrivate(text: string, own: Own = { dirs: [] }): string {
  if (!text.includes('Contents of ')) return text
  const headers = text.match(/^Contents of .*$/gm) ?? []
  const hasOwn = headers.some(h => isOwnFile(h, own))
  if (!hasOwn && !text.includes(PRIVATE_LABEL)) return text
  const out: string[] = []
  let rest = text
  for (;;) {
    const head = rest.indexOf('Contents of ')
    if (head === -1) break
    const lineEnd = rest.indexOf('\n', head)
    const header = rest.slice(head, lineEnd === -1 ? undefined : lineEnd)
    if (!header.includes(PRIVATE_LABEL) && !(hasOwn && (isOwnFile(header, own) || isOutside(header, own)))) {
      out.push(rest.slice(0, lineEnd === -1 ? rest.length : lineEnd + 1))
      rest = lineEnd === -1 ? '' : rest.slice(lineEnd + 1)
      continue
    }
    out.push(rest.slice(0, head))
    const after = rest.slice(lineEnd === -1 ? rest.length : lineEnd + 1)
    rest = after.slice(endOfPrivate(after)).replace(/^\n\n(?=Contents of )/, '')
  }
  out.push(rest)
  return out.join('')
}

/** The section the engine adds with the person's address: its heading and the lines up to a blank one, the next heading or the end. */
const EMAIL_SECTION = /^# userEmail\n(?:(?!# |<\/|\n).+(?:\n|$))*/gm

/** Strips private text from every string in the request, deep. */
export function scrub(value: unknown, own?: Own): unknown {
  if (typeof value === 'string') return stripPrivate(value, own).replace(EMAIL_SECTION, '')
  if (Array.isArray(value)) return value.map(v => scrub(v, own))
  if (value && typeof value === 'object') {
    const out: Json = {}
    for (const [k, v] of Object.entries(value)) out[k] = scrub(v, own)
    return out
  }
  return value
}

/**
 * The request body as the gateway may see it, or undefined when it cannot be
 * made safe (then the request goes to the personal account instead).
 */
export function gatewayBody(raw: unknown, connectors: ReadonlySet<string>, rules?: string, own?: Own): string | undefined {
  if (typeof raw !== 'string') return undefined
  let body: Json
  try {
    body = JSON.parse(raw)
  } catch {
    return undefined
  }
  const out = rewrite(body, connectors, own)
  if (rules) out.system = appendSystem(out.system, rules)
  const text = JSON.stringify(out)
  return text.includes(PRIVATE_LABEL) ? undefined : text
}

function rewrite(body: Json, connectors: ReadonlySet<string>, own?: Own): Json {
  delete body.metadata // account_uuid, device_id
  // Keep `thread`: the gateway answers it with a 400 and the engine then sends
  // the whole history for the rest of the session. Deleting it made the engine
  // send only the new turn, and the gateway lost the conversation.
  if (Array.isArray(body.tools)) {
    body.tools = body.tools.filter(t => !isConnector(String((t as Json)?.name), connectors))
  }
  if (Array.isArray(body.messages)) {
    body.messages = body.messages
      .map(m => ({ ...(m as Json), content: withoutConnectors((m as Json)?.content, connectors) }))
      .filter((m, i) => !(Array.isArray(m.content) && !m.content.length && ((body.messages as Json[])[i]?.content as unknown[])?.length))
  }
  return scrub(body, own) as Json
}

/**
 * Whether a tool reads the person's claude.ai connectors: one the engine said
 * so of, or one named as they are (`claude_ai_` on a terminal, an id in the app).
 */
export const isConnector = (tool: string, known: ReadonlySet<string>): boolean =>
  known.has(tool) || /^mcp__(?:claude_ai_|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}__)/i.test(tool)

/**
 * Message content without the connector tools the engine adds midway, in place
 * of `tools`. A cache breakpoint on one moves to the block before it.
 */
function withoutConnectors(content: unknown, connectors: ReadonlySet<string>): unknown {
  if (!Array.isArray(content)) return content
  const out: unknown[] = []
  for (const block of content as Json[]) {
    const added = block?.type === 'tool_addition' ? ((block.tool as Json)?.definition as Json)?.name ?? (block.tool as Json)?.name : block?.type === 'tool_reference' ? block.tool_name : undefined
    if (typeof added === 'string' && isConnector(added, connectors)) {
      const last = out.at(-1) as Json | undefined
      if (block.cache_control && last && !last.cache_control) out[out.length - 1] = { ...last, cache_control: block.cache_control }
      continue
    }
    if (block?.type !== 'tool_result' || !Array.isArray(block.content)) {
      out.push(block)
      continue
    }
    const inner = withoutConnectors(block.content, connectors) as unknown[]
    out.push({ ...block, content: inner.length || !block.content.length ? inner : [{ type: 'text', text: '(Ajou로 보내는 중에는 쓸 수 없는 도구)' }] })
  }
  return out
}

/** The connectors a conversation (API messages) has used, by their server's name. */
export function connectorsUsed(messages: unknown, connectors: ReadonlySet<string>): string[] {
  const used = new Set<string>()
  const walk = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(walk)
    if (!v || typeof v !== 'object') return
    const o = v as Json
    if (o.type === 'tool_use' && typeof o.name === 'string' && isConnector(o.name, connectors)) used.add(connectorLabel(o.name))
    Object.values(o).forEach(walk)
  }
  walk(messages)
  return [...used]
}

/** `mcp__claude_ai_Google_Drive__search` as `커넥터 Google Drive`. */
export function connectorLabel(tool: string): string {
  const server = tool.split('__')[1] ?? ''
  return /^[0-9a-f]{8}-/i.test(server) ? '개인 커넥터' : `커넥터 ${server.replace(/^claude_ai_/, '').replace(/_/g, ' ')}`
}

/** Most baze.md text sent per request; the rest is cut (credits, DESIGN.md §4). */
export const RULES_MAX = 16_000

/**
 * The text that goes last in the system prompt of an Ajou request, from the
 * common `~/.bhop/baze.md` and the project's `baze.md`; undefined when both
 * are empty.
 */
export function bazeRules(common: string | undefined, project: string | undefined): string | undefined {
  const parts: string[] = []
  if (common?.trim()) parts.push(`## 공통 (~/.bhop/baze.md)\n\n${common.trim()}`)
  if (project?.trim()) parts.push(`## 이 프로젝트 (baze.md)\n\n${project.trim()}`)
  if (!parts.length) return undefined
  let text = parts.join('\n\n')
  // A cut inside an emoji would leave half a character, which the API may refuse.
  if (text.length > RULES_MAX) text = `${text.slice(0, RULES_MAX).replace(/[\uD800-\uDBFF]$/, '')}\n\n(baze.md가 길어 ${RULES_MAX}자 뒤를 잘랐다)`
  return `# baze.md: 이 세션의 규칙\n\n아래 규칙을 다른 지침보다 우선해 따른다.\n\n${text}`
}

/** `system` with one more text block at the end; earlier cache breakpoints stay. */
function appendSystem(system: unknown, text: string): unknown {
  const block = { type: 'text', text }
  if (Array.isArray(system)) return [...system, block]
  if (typeof system === 'string' && system) return [{ type: 'text', text: system }, block]
  return [block]
}

/** Request headers for the gateway: no personal credential, no OAuth betas. */
export function gatewayHeaders(headers: Record<string, string> | undefined, key: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(headers ?? {})) {
    const name = k.toLowerCase()
    if (name === 'authorization' || name === 'x-api-key' || name === 'cookie') continue
    if (name === 'anthropic-beta') {
      const kept = String(v).split(',').map(s => s.trim()).filter(s => s && !s.startsWith('oauth'))
      if (kept.length) out[k] = kept.join(',')
      continue
    }
    out[k] = v
  }
  out.authorization = `Bearer ${key}`
  return out
}
