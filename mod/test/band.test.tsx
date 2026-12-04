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
function engine(on: any, opts: { key?: string } = {}) {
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
