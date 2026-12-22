// Pure request rewrites for the Ajou gateway (DESIGN.md §3.2). No engine
// imports, so plain Node can test them (mod/test/gateway.test.ts).

/**
 * CLAUDE.md sections that must never reach the gateway (DESIGN.md §4). Spelled
 * in two parts, here and in the tests: whole, a request that quotes this source
 * would be refused as a leak.
 */
export const PRIVATE_LABEL = "(user's private " + 'global instructions for all projects)'

type Json = Record<string, unknown>

/** Drops every section labelled as the person's private global instructions. */
export function stripPrivate(text: string): string {
  if (!text.includes(PRIVATE_LABEL)) return text
  const out: string[] = []
  let rest = text
  for (;;) {
    const head = rest.indexOf('Contents of ')
    if (head === -1) break
    const lineEnd = rest.indexOf('\n', head)
    const header = rest.slice(head, lineEnd === -1 ? undefined : lineEnd)
    if (!header.includes(PRIVATE_LABEL)) {
      out.push(rest.slice(0, lineEnd === -1 ? rest.length : lineEnd + 1))
      rest = lineEnd === -1 ? '' : rest.slice(lineEnd + 1)
      continue
    }
    out.push(rest.slice(0, head))
    const after = rest.slice(lineEnd === -1 ? rest.length : lineEnd + 1)
    const ends = [after.indexOf('\n\nContents of '), after.indexOf('</system-reminder>')].filter(i => i !== -1)
    const cut = ends.length ? Math.min(...ends) : after.length
    rest = after.slice(cut).replace(/^\n\n(?=Contents of )/, '')
  }
  out.push(rest)
  return out.join('')
}

/** Strips private text from every string in the request, deep. */
export function scrub(value: unknown): unknown {
  if (typeof value === 'string') return stripPrivate(value)
  if (Array.isArray(value)) return value.map(scrub)
  if (value && typeof value === 'object') {
    const out: Json = {}
    for (const [k, v] of Object.entries(value)) out[k] = scrub(v)
    return out
  }
  return value
}

/**
 * The request body as the gateway may see it, or undefined when it cannot be
 * made safe (then the request goes to the personal account instead).
 */
export function gatewayBody(raw: unknown, connectors: ReadonlySet<string>, rules?: string): string | undefined {
  if (typeof raw !== 'string') return undefined
  let body: Json
  try {
    body = JSON.parse(raw)
  } catch {
    return undefined
  }
  const out = rewrite(body, connectors)
  if (rules) out.system = appendSystem(out.system, rules)
  const text = JSON.stringify(out)
  return text.includes(PRIVATE_LABEL) ? undefined : text
}

function rewrite(body: Json, connectors: ReadonlySet<string>): Json {
  delete body.metadata // account_uuid, device_id
  // Keep `thread`: the gateway answers it with a 400 and the engine then sends
  // the whole history for the rest of the session. Deleting it made the engine
  // send only the new turn, and the gateway lost the conversation.
  if (Array.isArray(body.tools)) {
    body.tools = body.tools.filter(t => !connectors.has(String((t as Json)?.name)))
  }
  return scrub(body) as Json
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
  if (text.length > RULES_MAX) text = `${text.slice(0, RULES_MAX)}\n\n(baze.md가 길어 ${RULES_MAX}자 뒤를 잘랐다)`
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
