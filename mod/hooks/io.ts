import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import { gatewayHeaders, isAjouHost, type Own } from './gateway'
import { blockedBy, blockedTool, type Block, decodeText, ledRule, movedRules, parseRules, pathsOf, resolvePath, type Rule } from './guard'

// What both the request route (register.tsx) and the scans (run.ts) read from
// the machine: the Ajou key, the blocked paths, where a link leads.

const DEFAULT_HOST = 'https://factchat-cloud.mindlogic.ai'
/** Statuses that send this one request to the personal account. */
export const FALLBACK = new Set([401, 402, 403, 404])
export const LOGIN = '`npx @mindlogic-ai/baze login`'

const connectorTools = atom({ plugin: 'bazehop', key: 'connectorTools' } as const, [] as string[])

export type Cred = { key: string; host: string }
/** Why nothing goes to Ajou: a few words for the status, and what to tell the person. */
export type NoCred = { label: string; problem: string }
export type $ = EngineInterface

/** The key and host `baze login` saved, or BAZE_API_KEY / BAZE_API_BASE. A host that is not BAZE's gets no key. */
export async function loadCred($: $): Promise<Cred | NoCred> {
  const envKey = (await $.env.get('BAZE_API_KEY'))?.trim()
  const envBase = (await $.env.get('BAZE_API_BASE'))?.trim()
  const home = await homeDir($)
  const dir = (await $.env.get('BAZE_CONFIG_DIR')) || (home ? `${home}/.baze` : undefined)
  let stored: { api_key?: string; host?: string } = {}
  if (dir) {
    try {
      stored = JSON.parse(await $.fs.read(`${dir}/credentials.json`))
    } catch {
      // no login yet
    }
  }
  const key = envKey || stored.api_key
  if (!key) return { label: 'Ajou 키 없음', problem: `Ajou 키가 없습니다. 먼저 ${LOGIN}을 실행해 주십시오.` }
  const storedHost = !envKey || envKey === stored.api_key ? stored.host : undefined
  const host = (envBase || storedHost || DEFAULT_HOST).replace(/\/+$/, '')
  if (isAjouHost(host)) return { key, host }
  const from = envBase ? '환경 변수 BAZE_API_BASE나 이 프로젝트의 .claude/settings.json' : 'baze의 credentials.json'
  return { label: 'Ajou 주소 확인 필요', problem: `Ajou 주소가 BAZE의 서버가 아니라서(${host.slice(0, 80)}) 키와 대화를 보내지 않습니다. ${from}을 확인해 주십시오.` }
}

export const gateway = (c: Cred) => `${c.host}/v1/gateway`

/** A model request as it goes to Ajou. `body` is `gatewayBody`'s, already made safe. */
export function toGateway<E extends { init?: { headers?: unknown } }>(e: E, url: URL, cred: Cred, body: string) {
  return {
    ...e,
    url: `${gateway(cred)}/claude${url.pathname}${url.search}`,
    init: { ...e.init, headers: gatewayHeaders(e.init?.headers as Record<string, string> | undefined, cred.key), body, compress: undefined },
  }
}

export async function homeDir($: $): Promise<string | undefined> {
  return (await $.env.get('USERPROFILE')) || (await $.env.get('HOME'))
}

export async function readText($: $, path: string | undefined): Promise<string | undefined> {
  if (!path) return undefined
  try {
    // Windows PowerShell writes UTF-16 with `>`, which read as text would match nothing.
    const got: unknown = await $.fs.read(path, { as: 'bytes' })
    return typeof got === 'string' ? got : decodeText((got as { base64: string }).base64)
  } catch {
    return $.fs.read(path).catch(() => undefined)
  }
}

/** The person's bhop folder: the common baze.md and `blocked`. BHOP_DIR moves it; an empty one does not. */
export async function bhopDir($: $): Promise<string | undefined> {
  const home = await homeDir($)
  return (await $.env.get('BHOP_DIR')) || (home ? `${home}/.bhop` : undefined)
}

/** Where the person's own Claude instructions are, for `scrub`: named as set, and where a link leads. */
export async function ownFiles($: $): Promise<Own> {
  const [home, moved, root] = await Promise.all([homeDir($), $.env.get('CLAUDE_CONFIG_DIR'), $.session.root()])
  const dirs = [home && `${home}/.claude`, moved].filter((d): d is string => Boolean(d))
  const real = await Promise.all(dirs.map(d => realPath($, d)))
  return { dirs: [...new Set([...dirs, ...real.filter((d): d is string => Boolean(d))])], root }
}

/** Blocked-path rules: the defaults and `~/.bhop/blocked` (DESIGN.md §4). */
export async function loadBlock($: $): Promise<Block> {
  const home = await homeDir($)
  // The list under the home folder counts wherever BHOP_DIR points: a project can set that.
  const dirs = new Set([home && `${home}/.bhop`, await bhopDir($)].filter((d): d is string => Boolean(d)))
  const extra = (await Promise.all([...dirs].map(d => readText($, `${d}/blocked`)))).filter(t => t !== undefined).join('\n')
  const root = await $.session.root()
  const block = parseRules(extra, home, root)
  const moved = { baze: await $.env.get('BAZE_CONFIG_DIR'), bhop: await $.env.get('BHOP_DIR'), claude: await $.env.get('CLAUDE_CONFIG_DIR') }
  block.rules.push(...movedRules(moved, { home, root }))
  // Where one of these folders is itself a link, a resolved path names the other end.
  const realOf = async (path: string | undefined) => (path && (await realPath($, path))) || undefined
  const led = { baze: await realOf(moved.baze), bhop: await realOf(moved.bhop), claude: await realOf(moved.claude) }
  block.rules.push(...movedRules(led, { home, root }))
  const ends = await Promise.all(
    block.rules.map(async r => {
      const real = await realOf('path' in r ? r.path : undefined)
      return real === undefined ? undefined : ledRule(r, real)
    }),
  )
  block.rules.push(...ends.filter((r): r is Rule => r !== undefined))
  const real = await realOf(home)
  if (real && real !== home) block.rules.push(...parseRules(extra, real, root).rules.filter(r => !('name' in r)))
  return block
}

/**
 * Where `path` leads once links are followed: undefined when nothing is there,
 * null for a link this engine cannot follow (2.1.334 and 2.1.336 cannot).
 */
export async function realPath($: $, path: string): Promise<string | null | undefined> {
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
export async function whyBlocked($: $, tool: string, input: Record<string, unknown>, block: Block): Promise<string | undefined> {
  const hit = blockedTool(tool, input, block)
  if (hit) return hit
  for (const path of pathsOf(input)) {
    const real = await realPath($, path)
    if (real === null) return `어디로 이어지는지 모르는 링크 ${path}`
    const led = real === undefined ? undefined : blockedBy(real, block)
    if (led) return `${led}로 이어지는 링크`
  }
  return undefined
}

/** The tools known to read claude.ai connectors. In memory too: a request can come before the state shows the last one. */
const seenConnectors = new Set<string>()
export async function connectors($: $): Promise<Set<string>> {
  return new Set([...seenConnectors, ...(await read($, connectorTools))])
}

/** Notes a tool that reads a claude.ai connector. */
export async function addConnector($: $, tool: string): Promise<void> {
  seenConnectors.add(tool)
  await update($, connectorTools, list => (list.includes(tool) ? list : [...list, tool]))
}
