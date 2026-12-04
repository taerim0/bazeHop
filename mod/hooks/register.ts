import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Route } from '../types'

// bazehop M1: send the engine's model requests to the Ajou BAZE gateway while
// bhop is on, and the same request to the person's own account when the
// gateway says the credit (402) or the key (401/403) is gone. See DESIGN.md §3.

const DEFAULT_HOST = 'https://factchat-cloud.mindlogic.ai'
/** Statuses that send this one request to the personal account. */
const FALLBACK = new Set([401, 402, 403, 404])
/** Below this balance an exhausted route does not try Ajou again. */
const RESUME_AT = 100
const POLL_MS = 5 * 60 * 1000
/** CLAUDE.md sections that must never reach the gateway (DESIGN.md §4). */
const PRIVATE_LABEL = "(user's private global instructions for all projects)"

const isOn = atom({ plugin: 'bazehop', key: 'isOn' } as const, false)
const route = atom({ plugin: 'bazehop', key: 'route' } as const, { kind: 'ajou' } as Route)
const balance = atom({ plugin: 'bazehop', key: 'balance' } as const, null as number | null)
const connectorTools = atom({ plugin: 'bazehop', key: 'connectorTools' } as const, [] as string[])

type Cred = { key: string; host: string }
type $ = EngineInterface
type Json = Record<string, unknown>

/** The key and host `baze login` saved, or BAZE_API_KEY / BAZE_API_BASE. */
async function loadCred($: $): Promise<Cred | undefined> {
  const envKey = (await $.env.get('BAZE_API_KEY'))?.trim()
  const envBase = (await $.env.get('BAZE_API_BASE'))?.trim()
  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME'))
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
function scrub(value: unknown): unknown {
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
export function gatewayBody(raw: unknown, connectors: ReadonlySet<string>): string | undefined {
  if (typeof raw !== 'string') return undefined
  let body: Json
  try {
    body = JSON.parse(raw)
  } catch {
    return undefined
  }
  delete body.metadata // account_uuid, device_id
  // Keep `thread`: the gateway answers it with a 400 and the engine then sends
  // the whole history for the rest of the session. Deleting it made the engine
  // send only the new turn, and the gateway lost the conversation.
  if (Array.isArray(body.tools)) {
    body.tools = body.tools.filter(t => !connectors.has(String((t as Json)?.name)))
  }
  const text = JSON.stringify(scrub(body))
  return text.includes(PRIVATE_LABEL) ? undefined : text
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

const fmt = (n: number) => Math.round(n).toLocaleString('en-US')

let poll: { cancel: () => void } | undefined

async function showStatus($: $) {
  if (!(await read($, isOn))) return $.ui.status(undefined)
  const r = await read($, route)
  const b = await read($, balance)
  const left = b === null ? '' : ` · 잔액 ${fmt(b)}`
  if (r.kind === 'ajou') return $.ui.status(`bhop ● Ajou${left}`)
  if (r.kind === 'exhausted') return $.ui.status(`bhop ○ 개인 (Ajou 소진${left})`)
  return $.ui.status(`bhop ⚠ Ajou 키 오류 ${r.status} → 개인`)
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
    const left = Number(JSON.parse(res.text)?.total?.remaining)
    if (!Number.isFinite(left)) return
    await update($, balance, () => left)
    const r = await read($, route)
    if (r.kind === 'exhausted' && left >= RESUME_AT) {
      await update($, route, () => ({ kind: 'ajou' }) as Route)
      $.ui.toast(`bhop: Ajou 잔액 ${fmt(left)} → 다시 Ajou로`)
    }
  } catch {
    // offline: keep the last figure
  }
  await showStatus($)
}

function startPoll($: $) {
  poll?.cancel()
  poll = $.clock.every(POLL_MS, () => refreshBalance($))
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'bhop',
      description: 'bazehop: Ajou 크레딧 먼저 쓰기 (on | off | status)',
      argumentHint: 'on | off | status',
    })
    const started = await next(e)
    if (await read($, isOn)) {
      startPoll($)
      void refreshBalance($)
    }
    return started
  })

  on('command.run', { command: 'bhop' }, async ($, e) => {
    const arg = e.args.trim().toLowerCase()
    if (arg === 'on') {
      if (!(await loadCred($))) return { text: 'bhop: Ajou 키가 없어. 먼저 `npx @mindlogic-ai/baze login`을 실행해.' }
      await update($, isOn, () => true)
      await update($, route, () => ({ kind: 'ajou' }) as Route)
      startPoll($)
      await refreshBalance($)
      return { text: 'bhop ON: 이 세션의 모델 요청을 Ajou 크레딧으로 보내. 소진되면 개인 계정으로 넘어가. 이미 대화에 있는 내용도 Ajou로 전송돼.' }
    }
    if (arg === 'off') {
      await update($, isOn, () => false)
      poll?.cancel()
      poll = undefined
      await showStatus($)
      return { text: 'bhop OFF: 개인 계정만 써.' }
    }
    if (arg === '' || arg === 'status') {
      if (await read($, isOn)) await refreshBalance($)
      const on_ = await read($, isOn)
      const r = await read($, route)
      const b = await read($, balance)
      const where = !on_ ? 'OFF (개인)' : r.kind === 'ajou' ? 'ON → Ajou' : r.kind === 'exhausted' ? 'ON → 개인 (Ajou 소진)' : `ON → 개인 (키 오류 ${r.status})`
      return { text: `bhop ${where}${b === null ? '' : ` · Ajou 잔액 ${fmt(b)}`}` }
    }
    return { text: '사용법: /bhop on | off | status' }
  })

  // Record which tools come from claude.ai connectors, so a routed request
  // leaves them out (DESIGN.md §3.2).
  on('tool.describe', async ($, e, next) => {
    const server = (e as { mcpServer?: { type?: string } }).mcpServer
    if (server?.type === 'claudeai-proxy') {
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
    if (!(await read($, isOn))) return next(e)
    if ((await read($, route)).kind !== 'ajou') return next(e)

    const cred = await loadCred($)
    if (!cred) {
      $.ui.status('bhop ⚠ baze login 필요 → 개인')
      return next(e)
    }
    const body = gatewayBody(e.init?.body, new Set(await read($, connectorTools)))
    if (body === undefined) return next(e)

    const routed = await next({
      ...e,
      url: `${gateway(cred)}/claude${url.pathname}${url.search}`,
      init: {
        ...e.init,
        headers: gatewayHeaders(e.init?.headers as Record<string, string> | undefined, cred.key),
        body,
        compress: undefined,
      },
    })
    if (routed.deny !== undefined) return next(e)

    const status = routed.value.status
    if (!FALLBACK.has(status)) {
      if (routed.value.ok) void refreshBalance($)
      return routed
    }
    if (status === 402) {
      await update($, route, () => ({ kind: 'exhausted', at: Date.now() }) as Route)
      $.ui.toast('bhop: Ajou 크레딧 소진 → 개인 계정으로 전환')
    } else if (status === 401 || status === 403) {
      await update($, route, () => ({ kind: 'key-error', status }) as Route)
      $.ui.toast(`bhop: Ajou 키 거절(${status}) → 개인 계정으로 전환`)
    }
    void showStatus($)
    return next(e)
  }).catch(($, e, next) => next(e))
}
