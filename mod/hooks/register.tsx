import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import { bazeRules, gatewayBody, gatewayHeaders, scrub } from './gateway'
import { blockedInHistory, blockedTool, parseRules, type Rule } from './guard'
import { daysToReset, isWide, MONTHLY, percentLeft, perDay, RING, ringSvg } from './view'
import type { Route, RulesInfo, Switch } from '../types'

// bazehop: send the engine's model requests to the Ajou BAZE gateway while
// bhop is on, and the same request to the person's own account when the
// gateway says the credit (402) or the key (401/403) is gone (DESIGN.md §3).
// Ajou requests carry the person's baze.md rules instead of their private
// global instructions (§4).

const DEFAULT_HOST = 'https://factchat-cloud.mindlogic.ai'
/** Statuses that send this one request to the personal account. */
const FALLBACK = new Set([401, 402, 403, 404])
/** Below this balance an exhausted route does not try Ajou again. */
const RESUME_AT = 100
const POLL_MS = 5 * 60 * 1000

const isOn = atom({ plugin: 'bazehop', key: 'isOn' } as const, false)
const route = atom({ plugin: 'bazehop', key: 'route' } as const, { kind: 'ajou' } as Route)
const balance = atom({ plugin: 'bazehop', key: 'balance' } as const, null as number | null)
const connectorTools = atom({ plugin: 'bazehop', key: 'connectorTools' } as const, [] as string[])
const switches = atom({ plugin: 'bazehop', key: 'switches' } as const, [] as Switch[])
const rules = atom({ plugin: 'bazehop', key: 'rules' } as const, null as RulesInfo | null)
/** Blocked paths an ON press found in the conversation, awaiting the pane's answer. */
const confirm = atom({ plugin: 'bazehop', key: 'confirm' } as const, null as string[] | null)

type Cred = { key: string; host: string }
type $ = EngineInterface

/** The key and host `baze login` saved, or BAZE_API_KEY / BAZE_API_BASE. */
async function loadCred($: $): Promise<Cred | undefined> {
  const envKey = (await $.env.get('BAZE_API_KEY'))?.trim()
  const envBase = (await $.env.get('BAZE_API_BASE'))?.trim()
  const home = await homeDir($)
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

async function homeDir($: $): Promise<string | undefined> {
  return (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME'))
}

async function readText($: $, path: string | undefined): Promise<string | undefined> {
  if (!path) return undefined
  try {
    return await $.fs.read(path)
  } catch {
    return undefined
  }
}

type RulePaths = { common?: string; project?: string }

/** Where the common and the project baze.md live (BHOP_DIR moves the common one). */
async function rulePaths($: $): Promise<RulePaths> {
  const home = await homeDir($)
  const dir = (await $.env.get('BHOP_DIR')) ?? (home ? `${home}/.bhop` : undefined)
  return { common: dir && `${dir}/baze.md`, project: `${await $.session.root()}/baze.md` }
}

/** Which baze.md files are in use, kept for the pane and /bhop status. */
async function refreshRules($: $): Promise<RulesInfo> {
  const p = await rulePaths($)
  const info: RulesInfo = {
    common: p.common ?? null,
    hasCommon: Boolean((await readText($, p.common))?.trim()),
    hasProject: Boolean((await readText($, p.project))?.trim()),
  }
  await update($, rules, () => info)
  return info
}

/** Blocked-path rules: the defaults and `~/.bhop/blocked` (DESIGN.md §4). */
async function loadBlock($: $): Promise<Rule[]> {
  const home = await homeDir($)
  const dir = (await $.env.get('BHOP_DIR')) ?? (home ? `${home}/.bhop` : undefined)
  return parseRules(await readText($, dir && `${dir}/blocked`), home)
}

/** Blocked paths the conversation so far already holds, as Ajou would see it. */
async function blockedSoFar($: $): Promise<string[]> {
  try {
    const messages = await $.session.messages({ as: 'api' })
    return blockedInHistory(scrub(messages), await loadBlock($))
  } catch {
    return []
  }
}

/** The baze.md text for this request, read fresh so edits apply at once. */
async function loadRules($: $): Promise<string | undefined> {
  const p = await rulePaths($)
  return bazeRules(await readText($, p.common), await readText($, p.project))
}

const fmt = (n: number) => Math.round(n).toLocaleString('en-US')
const MODE = 'Ajou 먼저 → 소진 시 개인'
const PANE = 'bazehop'
const LOGIN = '`npx @mindlogic-ai/baze login`'

let poll: { cancel: () => void } | undefined

/** Where requests go now, in words. */
function whereText(on_: boolean, r: Route): string {
  if (!on_) return 'OFF · 개인 계정'
  if (r.kind === 'ajou') return 'ON · Ajou'
  if (r.kind === 'exhausted') return 'ON · 개인 (Ajou 소진)'
  if (r.kind === 'no-key') return 'ON · 개인 (Ajou 키 없음)'
  return `ON · 개인 (Ajou 키 오류 ${r.status})`
}

/** The pane's headline. */
function headline(on_: boolean, r: Route): string {
  if (!on_) return '개인 계정 사용 중'
  if (r.kind === 'ajou') return 'Ajou로 보내는 중'
  if (r.kind === 'exhausted') return '개인으로 전환됨 · Ajou 소진'
  if (r.kind === 'no-key') return '개인으로 전환됨 · Ajou 키 없음'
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
      await logSwitch($, `잔액 ${fmt(left)} → 다시 Ajou`)
      $.ui.toast(`bhop: Ajou 잔액이 ${fmt(left)}로 회복되어 다시 Ajou로 보냅니다.`)
    }
  } catch {
    // offline: keep the last figure
  }
}

function startPoll($: $) {
  poll?.cancel()
  poll = $.clock.every(POLL_MS, () => refreshBalance($))
}

/**
 * Turns bhop on; the message to show, or why it stayed off. When the
 * conversation already holds a blocked path it stays off and leaves the
 * question in `confirm` for the pane, unless `force`.
 */
async function turnOn($: $, force = false): Promise<string> {
  if (!(await loadCred($))) return `bhop: Ajou 키가 없습니다. 먼저 ${LOGIN}을 실행해 주십시오.`
  const hits = force ? [] : await blockedSoFar($)
  if (hits.length) {
    await update($, confirm, () => hits)
    return `bhop: 아직 켜지 않았습니다. 이 대화에 차단 경로(${hits.join(', ')})의 내용이 있어, 켜면 그 내용도 Ajou로 전송됩니다. bhop 패널에서 확인하거나 /bhop on force를 입력해 주십시오.`
  }
  await update($, confirm, () => null)
  await update($, isOn, () => true)
  await update($, route, () => ({ kind: 'ajou' }) as Route)
  await logSwitch($, 'ON → Ajou')
  startPoll($)
  await Promise.all([refreshBalance($), refreshRules($)])
  return 'bhop ON: 이 세션의 모델 요청을 Ajou 크레딧으로 보냅니다. 소진되면 개인 계정으로 넘어갑니다. 이미 대화에 있는 내용도 Ajou로 전송됩니다.'
}

async function turnOff($: $): Promise<string> {
  await update($, confirm, () => null)
  await update($, isOn, () => false)
  await logSwitch($, 'OFF → 개인')
  poll?.cancel()
  poll = undefined
  return 'bhop OFF: 개인 계정만 사용합니다.'
}

/** A button's press: switch, and say so in one short toast. */
async function togglePower($: $) {
  if (await read($, isOn)) {
    await turnOff($)
    $.ui.toast('bhop OFF → 개인 계정')
    return
  }
  const said = await turnOn($)
  if (await read($, isOn)) $.ui.toast('bhop ON → Ajou')
  else if (await read($, confirm)) await openPane($)
  else $.ui.toast(said)
}

/** The pane's answer to the blocked-path question. */
async function answerConfirm($: $, yes: boolean) {
  if (!yes) {
    await update($, confirm, () => null)
    $.ui.toast('bhop: 켜지 않았습니다.')
    return
  }
  const said = await turnOn($, true)
  $.ui.toast((await read($, isOn)) ? 'bhop ON → Ajou' : said)
}

async function openPane($: $) {
  await Promise.all([refreshRules($), refreshBalance($)])
  await $.ui.open({ id: PANE, title: 'bazehop' })
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'bhop',
      description: 'bazehop: Ajou 크레딧을 먼저 사용합니다 (on | off | status | panel)',
      argumentHint: 'on | off | status | panel',
    })
    $.ui.status(undefined) // the footer item replaced the status line
    const started = await next(e)
    void refreshRules($)
    if (await read($, isOn)) {
      startPoll($)
      void refreshBalance($)
    }
    return started
  })

  on('command.run', { command: 'bhop' }, async ($, e) => {
    const arg = e.args.trim().toLowerCase()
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
    if (arg === '' || arg === 'status') {
      if (await read($, isOn)) await refreshBalance($)
      const info = await refreshRules($)
      const b = await read($, balance)
      const where = whereText(await read($, isOn), await read($, route))
      return { text: `bhop ${where}${b === null ? '' : ` · Ajou 잔액 ${fmt(b)}`}\nbaze.md: ${rulesText(info)} (${info.common ?? '?'})` }
    }
    return { text: '사용법: /bhop on | off | status | panel' }
  })

  // One item in the footer under the prompt, beside the engine's own labels;
  // a press opens the pane, where everything else lives (DESIGN.md §6).
  // A desktop clips the bottom of this row, so the label is in capitals (no
  // tail to lose), the text is small and the dot a low glyph.
  on('ui.render', { component: 'SessionMode' }, async ($, e, next) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    const on_ = await read($, isOn)
    const r = await read($, route)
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
    const { Box, Button, Text } = $.ui.resolve(e)
    // Every surface but the terminal draws Svg.
    const Svg = e.surface === 'terminal' ? undefined : $.ui.resolve(e).Svg
    const on_ = await read($, isOn)
    const r = await read($, route)
    const b = await read($, balance)
    const info = await read($, rules)
    const log = await read($, switches)
    const ask = await read($, confirm)
    const now = await $.clock.now()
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
    const refresh = <Button key="refresh" plain dimColor label="새로고침" onPress={() => Promise.all([refreshBalance($), refreshRules($)])} />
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
        <Text>{MODE}</Text>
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
        {ask && (
          <Box flexDirection="column" marginBottom={1}>
            <Text bold>⚠ 켜기 전에 확인해 주십시오</Text>
            <Text>이 대화에 차단 경로({ask.join(', ')})의 내용이 있습니다.</Text>
            <Text>켜면 지금까지의 대화 전체가 Ajou 게이트웨이로 전송됩니다.</Text>
            <Box marginTop={1}>
              <Button key="no" variant="primary" label="켜지 않기" onPress={() => answerConfirm($, false)} />
              <Text> </Text>
              <Button key="yes" label="그래도 켜기" onPress={() => answerConfirm($, true)} />
            </Box>
          </Box>
        )}
        <Box flexDirection="row" justifyContent="space-between" alignItems="center">
          <Text weight="semibold">
            <Text color={color}>{dot}</Text> {headline(on_, r)}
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
  // it read would go to the gateway with the next request (DESIGN.md §4).
  on('tool.call', async ($, e, next) => {
    if (!(await read($, isOn)) || (await read($, route)).kind !== 'ajou') return next(e)
    const hit = blockedTool(e.tool, e as unknown as Record<string, unknown>, await loadBlock($))
    if (!hit) return next(e)
    await logSwitch($, `차단: ${e.tool} (${hit})`)
    return {
      deny: `bhop: Ajou로 보내는 중에는 차단 경로(${hit})를 다루지 않습니다. 필요하면 사용자에게 /bhop off 후 다시 요청해 달라고 안내해 주십시오.`,
    }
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
      await update($, route, () => ({ kind: 'no-key' }) as Route)
      await logSwitch($, 'Ajou 키 없음 → 개인')
      $.ui.toast(`bhop: Ajou 키가 없어 개인 계정으로 보냅니다. ${LOGIN} 후 다시 켜 주십시오.`)
      return next(e)
    }
    const body = gatewayBody(e.init?.body, new Set(await read($, connectorTools)), await loadRules($))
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
      await logSwitch($, 'Ajou 소진(402) → 개인')
      $.ui.toast('bhop: Ajou 크레딧이 소진되어 개인 계정으로 전환합니다.')
    } else if (status === 401 || status === 403) {
      await update($, route, () => ({ kind: 'key-error', status }) as Route)
      await logSwitch($, `Ajou 키 거절(${status}) → 개인`)
      $.ui.toast(`bhop: Ajou 키가 거절되어(${status}) 개인 계정으로 전환합니다.`)
    }
    return next(e)
  }).catch(($, e, next) => next(e))
}
