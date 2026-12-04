// The row above the prompt and the pane, against the engine's own test kit:
//   claude plugin test mod      (Claude Code 2.1.334+)
import { expect, test } from 'claude-code/testing'

const BAND = {
  plugin: 'bazehop',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 20,
    bodyColumns: 80,
    scroll: { offset: 0, bodyRows: 20 },
    view: {},
    rows: [],
  },
} as const

const SURFACES = ['terminal', 'desktop'] as const

/** Stands for the engine: a key in the env, an empty disk, a gateway with credit. */
function engine(on: any, opts: { key?: string; history?: unknown[]; answer?: string } = {}) {
  const env: Record<string, string | undefined> = { BAZE_API_KEY: opts.key, BAZE_API_BASE: 'http://gw.test', HOME: '/home/u' }
  on('env.get', (_: unknown, e: { name: string }) => ({ value: env[e.name] }))
  on('fs.read', () => ({ value: '' }))
  on('session.root', () => ({ value: '/proj' }))
  on('http.fetch', () => ({ value: { ok: true, status: 200, headers: {}, text: '{"total":{"remaining":7000}}' } }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('clock.now', () => ({ value: Date.UTC(2026, 11, 4, 6, 0) }))
  on('clock.every', () => ({ value: { cancel() {} } }))
  on('session.messages', () => ({ value: opts.history ?? [] }))
  // $.ui.ask is an AskUserQuestion call: answer it as the person would.
  on('tool.call', { tool: 'AskUserQuestion' }, (_: unknown, e: any) =>
    opts.answer === undefined
      ? { deny: 'no one to ask' }
      : { result: { answers: { [e.questions?.[0]?.question ?? '']: opts.answer } } },
  )
}

test('off: one line, opens into a card with an ON button', async ($, on) => {
  engine(on, { key: 'K' })
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect((await ui.find({ type: 'Text', text: /OFF/ }))?.text).toContain('OFF · 개인 계정')
    expect(await ui.find({ key: 'power' })).toBeUndefined()

    await ui.press({ key: 'expand' })
    expect(await ui.find({ key: 'power' })).toBeDefined()
    expect((await ui.find({ type: 'Text', text: /모드/ }))?.text).toContain('Ajou 먼저')

    await ui.press({ key: 'collapse' })
    expect(await ui.find({ key: 'power' })).toBeUndefined()
    expect(await ui.find({ key: 'expand' })).toBeDefined()
    await ui.unmount()
  }
})

test('the ON button routes to Ajou and shows the balance; OFF turns it back', async ($, on) => {
  engine(on, { key: 'K' })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await ui.press({ key: 'expand' })
  await ui.press({ key: 'power' })
  expect((await ui.find({ type: 'Text', text: /ON · Ajou/ }))?.text).toContain('ON · Ajou')
  expect((await ui.find({ type: 'Text', text: /잔액/ }))?.text).toContain('7,000')

  await ui.press({ key: 'power' })
  expect((await ui.find({ type: 'Text', text: /OFF/ }))?.text).toContain('OFF · 개인 계정')
  await ui.unmount()
})

test('without a key the ON button leaves bhop off', async ($, on) => {
  engine(on)
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await ui.press({ key: 'expand' })
  await ui.press({ key: 'power' })
  expect((await ui.find({ type: 'Text', text: /OFF/ }))?.text).toContain('OFF · 개인 계정')
  await ui.unmount()
})

test('the band steps aside for a survey', async ($, on) => {
  engine(on, { key: 'K' })
  on('ui.render', ($: any, e: any) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })
  const ui = await $.ui.mount({ ...BAND, props: { ...BAND.props, hasSurvey: true }, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /bhop/ })).toBeUndefined()
  await ui.unmount()
})

test('the pane lists the switch log', async ($, on) => {
  engine(on, { key: 'K' })
  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await band.press({ key: 'expand' })
  await band.press({ key: 'power' })
  await band.press({ key: 'power' })
  await band.unmount()

  const pane = await $.ui.mount({
    plugin: 'bazehop',
    component: 'Pane',
    requestId: 'bazehop',
    surface: 'desktop',
    props: { title: 'bazehop', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
  })
  expect(await pane.find({ type: 'Text', text: /ON → Ajou/ })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: /OFF → 개인/ })).toBeDefined()
  await pane.unmount()
})

const ENV_READ = [
  { role: 'assistant', content: [{ type: 'tool_use', id: 't', name: 'Read', input: { file_path: '/proj/.env' } }] },
  { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'TOKEN=x' }] },
]

async function pressOn($: any) {
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await ui.press({ key: 'expand' })
  await ui.press({ key: 'power' })
  const line = (await ui.find({ type: 'Text', text: /bhop/ }))?.text
  await ui.unmount()
  return line
}

test('ON asks first when the conversation holds a blocked path; no stays off', async ($, on) => {
  engine(on, { key: 'K', history: ENV_READ, answer: '켜지 않기' })
  expect(await pressOn($)).toContain('OFF')
})

test('ON asks first; yes turns it on', async ($, on) => {
  engine(on, { key: 'K', history: ENV_READ, answer: '그래도 켜기' })
  expect(await pressOn($)).toContain('ON · Ajou')
})

test('ON with no one to ask stays off', async ($, on) => {
  engine(on, { key: 'K', history: ENV_READ })
  expect(await pressOn($)).toContain('OFF')
})

test('while on, a tool call on a blocked path is refused; others pass', async ($, on) => {
  engine(on, { key: 'K' })
  on('tool.call', () => ({ result: { text: 'ran' } }))
  await pressOn($)
  const denied: any = await $.tool.call({ tool: 'Read', file_path: '/proj/.env' })
  expect(String(denied.deny ?? denied.text)).toContain('차단 경로(.env)')
  const ran: any = await $.tool.call({ tool: 'Read', file_path: '/proj/README.md' })
  expect(ran.deny).toBeUndefined()
})

test('while off, blocked paths are not refused', async ($, on) => {
  engine(on, { key: 'K' })
  on('tool.call', () => ({ result: { text: 'ran' } }))
  const ran: any = await $.tool.call({ tool: 'Read', file_path: '/proj/.env' })
  expect(ran.deny).toBeUndefined()
})
