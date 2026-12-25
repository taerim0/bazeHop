// The footer item under the prompt and the pane, against the engine's own test kit:
//   claude plugin test mod      (Claude Code 2.1.334+)
import { expect, test } from 'claude-code/testing'

const FOOTER = { plugin: 'bazehop', component: 'SessionMode', props: { modes: [] } } as const
const PANE = {
  plugin: 'bazehop',
  component: 'Pane',
  requestId: 'bazehop',
  props: { title: 'bazehop', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
} as const

const SURFACES = ['terminal', 'desktop'] as const

/** Stands for the engine: a key in the env, an empty disk, a gateway with credit. */
function engine(on: any, opts: { key?: string; history?: unknown[]; saved?: unknown; listing?: string; sizes?: string; isSpawnRefused?: boolean; repo?: boolean; models?: string; tokens?: number; dirs?: string; blocked?: string; realPath?: string; claudeDir?: string; base?: string | null; login?: unknown } = {}) {
  const env: Record<string, string | undefined> = { BAZE_API_KEY: opts.key, BAZE_API_BASE: opts.base === null ? undefined : (opts.base ?? 'http://localhost:1'), HOME: '/home/u', BHOP_DIR: opts.dirs, BAZE_CONFIG_DIR: opts.dirs, CLAUDE_CONFIG_DIR: opts.claudeDir }
  const seen = { toasts: [] as string[], fetched: [] as string[], hasBox: true, draft: '', opened: 0, saved: opts.saved, isOnline: true, remaining: 7000, spawned: [] as any[], sum: 'sum1', onSubmit: (_: string) => {},creditStatus: 200, creditText: '', isBroken: false, isKeyRefused: false, onRecall: undefined as (() => Promise<void>) | undefined }
  on('env.get', (_: unknown, e: { name: string }) => (seen.isBroken ? { deny: 'broken' } : { value: env[e.name] }))
  on('fs.read', (_: unknown, e: any) => {
    const call = JSON.stringify(e)
    if (opts.login && call.includes('credentials.json')) return { value: JSON.stringify(opts.login) }
    const text = opts.blocked && /home\W+u\W+bhop\W+blocked/.test(call) ? opts.blocked : ''
    return { value: call.includes('"bytes"') ? { base64: btoa(String.fromCharCode(...new TextEncoder().encode(text))) } : text }
  })
  on('session.root', () => ({ value: '/proj' }))
  on('session.id', () => ({ value: 's1' }))
  // No test can raise the engine's own model request, so a refused key is put in the state.
  on('state.set', { plugin: 'bazehop', key: 'route' }, (_: unknown, e: any, next: any) => next(seen.isKeyRefused ? { ...e, value: { kind: 'key-error', status: 401 } } : e))
  on('http.fetch', (_: unknown, e: any) => (seen.fetched.push(JSON.stringify(e)), JSON.stringify(e).includes('/models/') ? { value: { ok: opts.models !== undefined, status: 200, headers: {}, text: opts.models ?? '' } } : { value: seen.creditStatus !== 200 ? { ok: false, status: seen.creditStatus, headers: {}, text: seen.creditText } : { ok: seen.isOnline, status: seen.isOnline ? 200 : 500, headers: {}, text: JSON.stringify({ total: { remaining: seen.remaining } }) } }))
  on('session.model', () => ({ value: 'claude-opus-5-6' }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { tokens: opts.tokens, window: 1_000_000 }, rateLimits: [] } }))
  const git = (call: string) => (call.includes('rev-parse') ? (opts.repo ? '/proj/.git\n/proj\n\n' : '') : call.includes('--others') ? 'src/a.ts\0src/b.ts\0' : call.includes('hash-object') ? `${seen.sum}\n` : call.includes('cat-file') ? opts.sizes : opts.listing)
  if (opts.repo) on('fs.stat', () => ({ value: { kind: 'file', size: 1, mtimeMs: 0, isLink: false } }))
  if (opts.realPath) on('fs.stat', () => ({ value: { kind: 'dir', size: 0, mtimeMs: 0, isLink: false, realPath: opts.realPath } }))
  on('process.run', (_: unknown, e: any) => ({ value: { exitCode: 0, stdout: git(JSON.stringify(e)) ?? '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('agent.spawn', (_: unknown, e: any) => {
    seen.spawned.push(e)
    if (opts.isSpawnRefused) return { deny: 'no' }
    const agentId = `a${seen.spawned.length}`
    return { model: 'haiku', agentId, result: { agentId, resolvedModel: 'haiku' } }
  })
  on('ui.toast', (_: unknown, e: any) => {
    seen.toasts.push(JSON.stringify(e))
    return { value: undefined }
  })
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: undefined }))
  on('agent.register', () => ({ value: undefined }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.open', () => {
    seen.opened++
    return { value: { isPlaced: true } }
  })
  on('store.get', async () => {
    await seen.onRecall?.()
    return { value: seen.saved }
  })
  on('turn.start', (_: unknown, e: { turnId: string }) => ({ turnId: e.turnId }))
  on('turn.complete', (_: unknown, e: { answer: string }) => ({ text: e.answer }))
  on('prompt.submit', (_: unknown, e: { text: string }) => {
    seen.onSubmit(e.text)
    return { text: e.text }
  })
  on('store.set', (_: unknown, e: { value: unknown }) => {
    seen.saved = e.value
    return { value: undefined }
  })
  on('store.delete', () => {
    seen.saved = undefined
    return { value: undefined }
  })
  on('prompt.read', () => ({ value: { text: seen.draft, cursor: 0 } }))
  on('prompt.fill', (_: unknown, e: { text: string }) => {
    if (!seen.hasBox) return { isFilled: false }
    seen.draft += e.text
    return { isFilled: true }
  })
  on('clock.now', () => ({ value: Date.UTC(2026, 11, 4, 6, 0) }))
  on('clock.every', () => ({ value: { cancel() {} } }))
  on('session.messages', () => ({ value: opts.history ?? [] }))
  // the engine's own footer labels, drawn after the bhop item
  on('ui.render', ($: any, e: any) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })
  return seen
}

const footerLine = async ($: any) => {
  const ui = await $.ui.mount({ ...FOOTER, surface: 'desktop' })
  const line = (await ui.find({ type: 'Text', text: /BHOP/ }))?.text
  await ui.unmount()
  return line
}

test('the footer item says where requests go and opens the pane', async ($, on) => {
  const seen = engine(on, { key: 'K' })
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...FOOTER, surface })
    expect((await ui.find({ type: 'Text', text: /BHOP/ }))?.text).toContain('BHOP')
    await ui.press({ key: 'bhop' })
    await ui.unmount()
  }
  expect(seen.opened).toBe(2)
})

test('the pane ON button routes to Ajou and shows the balance; OFF turns it back', async ($, on) => {
  engine(on, { key: 'K' })
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await pane.press({ key: 'power' })
  expect((await pane.find({ type: 'Text', text: /7,000/ }))?.text).toBe('7,000')
  expect(await pane.find({ type: 'Text', text: /8,000 중 87% 남음/ })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: /^28일 뒤$/ })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: /^250$/ })).toBeDefined()
  expect(await footerLine($)).toContain('BHOP 87%')

  await pane.press({ key: 'power' })
  expect(await footerLine($)).not.toContain('%')
  expect(await pane.find({ type: 'Text', text: /개인 계정 사용 중/ })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: /ON → Ajou/ })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: /OFF → 개인/ })).toBeDefined()
  await pane.unmount()
})

test('without a key the ON button leaves bhop off', async ($, on) => {
  engine(on)
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await pane.press({ key: 'power' })
  expect(await footerLine($)).not.toContain('%')
  await pane.unmount()
})

const ENV_READ = [
  { role: 'assistant', content: [{ type: 'tool_use', id: 't', name: 'Read', input: { file_path: '/proj/.env' } }] },
  { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'TOKEN=x' }] },
]

test('ON with a blocked path in the conversation asks in the pane; no stays off', async ($, on) => {
  engine(on, { key: 'K', history: ENV_READ })
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await pane.find({ key: 'yes' })).toBeUndefined()
  await pane.press({ key: 'power' })
  expect((await pane.find({ type: 'Text', text: /차단 경로/ }))?.text).toContain('.env')
  expect(await footerLine($)).not.toContain('%')

  await pane.press({ key: 'no' })
  expect(await pane.find({ key: 'yes' })).toBeUndefined()
  expect(await footerLine($)).not.toContain('%')
  await pane.unmount()
})

test('the pane question: yes turns it on', async ($, on) => {
  engine(on, { key: 'K', history: ENV_READ })
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await pane.press({ key: 'power' })
  await pane.press({ key: 'yes' })
  expect(await footerLine($)).toContain('87%')
  expect(await pane.find({ key: 'yes' })).toBeUndefined()
  await pane.unmount()
})

test('/bhop on with a blocked path opens the pane and stays off; on force turns it on', async ($, on) => {
  const seen = engine(on, { key: 'K', history: ENV_READ })
  const asked = await $.command.run({ command: 'bhop', args: 'on' })
  expect(asked.text).toContain('아직 켜지 않았습니다')
  expect(seen.opened).toBe(1)
  expect(await footerLine($)).not.toContain('%')

  const forced = await $.command.run({ command: 'bhop', args: 'on force' })
  expect(forced.text).toContain('bhop ON')
  expect(await footerLine($)).toContain('87%')
})

test('while on, a tool call on a blocked path is refused; others pass', async ($, on) => {
  engine(on, { key: 'K' })
  on('tool.call', () => ({ result: { text: 'ran' } }))
  await $.command.run({ command: 'bhop', args: 'on' })
  const denied: any = await $.tool.call({ tool: 'Read', file_path: '/proj/.env' })
  expect(String(denied.deny ?? denied.text)).toContain('차단 경로(.env)')
  const ran: any = await $.tool.call({ tool: 'Read', file_path: '/proj/README.md' })
  expect(ran.deny).toBeUndefined()
})

test('an empty BHOP_DIR leaves the blocked list where it was', async ($, on) => {
  engine(on, { key: 'K', dirs: '', blocked: '/vault\n' })
  on('tool.call', () => ({ result: { text: 'ran' } }))
  await $.command.run({ command: 'bhop', args: 'on' })
  const denied: any = await $.tool.call({ tool: 'Read', file_path: '/vault/note.md' })
  expect(String(denied.deny ?? denied.text)).toContain('차단 경로')
})

test('the list under the home folder counts where BHOP_DIR points elsewhere', async ($, on) => {
  engine(on, { key: 'K', dirs: '/nowhere', blocked: '/vault/**  # mine\n' })
  on('tool.call', () => ({ result: { text: 'ran' } }))
  await $.command.run({ command: 'bhop', args: 'on' })
  const denied: any = await $.tool.call({ tool: 'Read', file_path: '/vault/note.md' })
  expect(String(denied.deny ?? denied.text)).toContain('차단 경로')
})

test('ON tells of a blocked list it cannot read', async ($, on) => {
  const seen = engine(on, { key: 'K', blocked: '~/\uFFFD\uFFFD\n' })
  await $.command.run({ command: 'bhop', args: 'on' })
  expect(seen.toasts.some(t => t.includes('UTF-8로 다시 저장'))).toBe(true)
})

test('ON with a refused key stays off and says why', async ($, on) => {
  const seen = engine(on, { key: 'K', ...ONE })
  seen.creditStatus = 401
  seen.creditText = JSON.stringify({ detail: { data: { reason: 'expired' } } })
  for (const args of ['on', 'on force', 'scan --yes']) expect((await $.command.run({ command: 'bhop', args })).text).toContain('키를 거절했습니다(401, 만료된 키)')
  expect((await $.command.run({ command: 'bhop', args: 'status' })).text).toContain('OFF')
  expect(seen.spawned).toEqual([])
})

test('ON with no credits left says so, asks nothing, and goes to Ajou once there are some', async ($, on) => {
  const seen = engine(on, { key: 'K', ...ONE, history: ENV_READ })
  seen.remaining = 0
  expect((await $.command.run({ command: 'bhop', args: 'on' })).text).toContain('잔액이 없어 지금은 개인 계정으로')
  expect((await $.command.run({ command: 'bhop', args: 'status' })).text).toContain('Ajou 소진')
  expect((await $.command.run({ command: 'bhop', args: 'scan --yes' })).text).toContain('잔액이 없어 분석할 수 없습니다')
  expect(seen.spawned).toEqual([])
  // What the conversation holds is asked about before it goes.
  seen.remaining = 8000
  await $.command.run({ command: 'bhop', args: 'status' })
  expect(seen.toasts.some(t => t.includes('8,000로 회복됐지만 꺼 두었습니다'))).toBe(true)
})

test('시작 with no credits left sends nothing and says why', async ($, on) => {
  const seen = engine(on, { key: 'K', ...ONE })
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await $.command.run({ command: 'bhop', args: 'scan' })
  seen.remaining = 0
  await pane.press({ key: 'scan-start' })
  expect(seen.spawned).toEqual([])
  expect(seen.toasts.some(t => t.includes('잔액이 없어 분석할 수 없습니다'))).toBe(true)
  await pane.unmount()
})

test('a key that works again brings Ajou back', async ($, on) => {
  const seen = engine(on, { key: 'K' })
  seen.isKeyRefused = true
  await $.command.run({ command: 'bhop', args: 'on' })
  seen.isKeyRefused = false
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  seen.creditStatus = 401
  await pane.press({ key: 'refresh' })
  expect(await pane.find({ type: 'Text', text: /Ajou 키 오류 401/ })).toBeDefined()
  seen.creditStatus = 200
  await pane.press({ key: 'refresh' })
  expect(await pane.find({ type: 'Text', text: /Ajou로 보내는 중/ })).toBeDefined()
  expect(seen.toasts.some(t => t.includes('키를 다시 쓸 수 있어'))).toBe(true)
  await pane.unmount()
})

test('a host that is not BAZE gets neither the key nor a request', async ($, on) => {
  const seen = engine(on, { key: 'K', base: 'https://evil.test' })
  const said = (await $.command.run({ command: 'bhop', args: 'on' })).text
  expect(said).toContain('BAZE의 서버가 아니라서(https://evil.test)')
  expect((await $.command.run({ command: 'bhop', args: 'status' })).text).toContain('OFF')
  expect((await $.command.run({ command: 'bhop', args: 'scan --yes' })).text).toContain('BAZE의 서버가 아니라서')
  expect(seen.fetched).toEqual([])
})

test("the login's host goes with the login's key alone", async ($, on) => {
  const seen = engine(on, { key: 'K', base: null, login: { api_key: 'OTHER', host: 'http://localhost:2' } })
  await $.command.run({ command: 'bhop', args: 'on' })
  expect(seen.fetched.length > 0).toBe(true)
  expect(seen.fetched.filter(f => !f.includes('https://factchat-cloud.mindlogic.ai/'))).toEqual([])
})

test("the login's host is used with its own key", async ($, on) => {
  const seen = engine(on, { base: null, login: { api_key: 'OTHER', host: 'http://localhost:2' } })
  await $.command.run({ command: 'bhop', args: 'on' })
  expect(seen.fetched.length > 0).toBe(true)
  expect(seen.fetched.filter(f => !f.includes('http://localhost:2/'))).toEqual([])
})

test('a call that cannot be judged is refused while on', async ($, on) => {
  const seen = engine(on, { key: 'K' })
  let ran = 0
  on('tool.call', () => {
    ran++
    return { result: { text: 'ran' } }
  })
  await $.command.run({ command: 'bhop', args: 'on' })
  seen.isBroken = true
  const denied: any = await $.tool.call({ tool: 'Read', file_path: '/proj/a.ts' })
  expect(String(denied.deny ?? denied.text)).toContain('확인 실패')
  expect(ran).toBe(0)
})

test('a link the engine cannot follow is refused', async ($, on) => {
  engine(on, { key: 'K' })
  on('fs.stat', () => ({ value: { kind: 'file', size: 1, mtimeMs: 0, isLink: true } }))
  on('tool.call', () => ({ result: { text: 'ran' } }))
  await $.command.run({ command: 'bhop', args: 'on' })
  const denied: any = await $.tool.call({ tool: 'Read', file_path: '/proj/a.ts' })
  expect(String(denied.deny ?? denied.text)).toContain('어디로 이어지는지 모르는 링크')
})

test("a project's baze.md that leads out of the project is not read", async ($, on) => {
  const seen = engine(on, { key: 'K' })
  on('fs.stat', (_: unknown, e: any) => {
    const call = JSON.stringify(e)
    if (/proj\W+baze\.md"/.test(call)) return { value: { kind: 'file', size: 1, mtimeMs: 0, isLink: true, realPath: '/else/notes.md' } }
    return /proj"/.test(call) ? { value: { kind: 'dir', size: 0, mtimeMs: 0, isLink: false, realPath: '/proj' } } : { deny: 'ENOENT' }
  })
  await $.command.run({ command: 'bhop', args: 'on' })
  expect(seen.toasts.some(t => t.includes('링크라 보내지 않습니다'))).toBe(true)
})

test('an agent started before OFF is not one for Ajou after ON again', async ($, on) => {
  const seen = engine(on, { key: 'K' })
  on('tool.call', () => ({ result: { text: 'ran' } }))
  await $.command.run({ command: 'bhop', args: 'mode subagents' })
  await $.command.run({ command: 'bhop', args: 'on' })
  const read = async (): Promise<any> => $.tool.call({ tool: 'Read', file_path: '/proj/.env', agentId: `a${seen.spawned.length}` })
  await $.agent.spawn({ description: 't', prompt: 'x', subagentType: 'general-purpose' } as any)
  const before = await read()
  expect(String(before.deny ?? before.text)).toContain('차단 경로(.env)')
  await $.command.run({ command: 'bhop', args: 'off' })
  await $.command.run({ command: 'bhop', args: 'on' })
  expect((await read()).deny).toBeUndefined()
})

test('a session that is on keeps its mode when another has saved one', async ($, on) => {
  const seen = engine(on, { key: 'K' })
  await $.command.run({ command: 'bhop', args: 'mode subagents' })
  await $.command.run({ command: 'bhop', args: 'on' })
  seen.saved = 'ajou-first'
  await $.session.start({ cwd: '/proj', surface: 'desktop', isInteractive: true } as any)
  expect((await $.command.run({ command: 'bhop', args: 'status' })).text).toContain('서브에이전트만 Ajou')
})

test('a moved folder that is a link is blocked at its other end too', async ($, on) => {
  engine(on, { key: 'K', dirs: '/link', realPath: '/real/keys' })
  on('tool.call', () => ({ result: { text: 'ran' } }))
  await $.command.run({ command: 'bhop', args: 'on' })
  const denied: any = await $.tool.call({ tool: 'Read', file_path: '/real/keys/credentials.json' })
  expect(String(denied.deny ?? denied.text)).toContain('차단 경로')
})

test('a blocked folder that is a link is blocked at its other end too', async ($, on) => {
  engine(on, { key: 'K', blocked: '/Vault\n' })
  const links: [RegExp, string][] = [[/[\\/]Vault"/, '/mnt/disk/private'], [/\.claude[\\/]+projects"/, '/mnt/disk/claude'], [/\.claude[\\/]+CLAUDE\.md"/, '/mnt/dotfiles/global.md']]
  on('fs.stat', (_: unknown, e: any) => {
    const to = links.find(([at]) => at.test(JSON.stringify(e)))?.[1]
    return to ? { value: { kind: 'dir', size: 0, mtimeMs: 0, isLink: true, realPath: to } } : { deny: 'ENOENT' }
  })
  on('tool.call', () => ({ result: { text: 'ran' } }))
  await $.command.run({ command: 'bhop', args: 'on' })
  for (const file_path of ['/mnt/disk/private/a.md', '/mnt/disk/claude/x/memory/a.md', '/mnt/dotfiles/global.md']) {
    const denied: any = await $.tool.call({ tool: 'Read', file_path })
    expect(String(denied.deny ?? denied.text)).toContain('차단 경로')
  }
  for (const file_path of ['/mnt/disk/a.md', '/mnt/disk/claude/x/s/tool-results/a.txt']) {
    const ran: any = await $.tool.call({ tool: 'Read', file_path })
    expect(ran.deny).toBeUndefined()
  }
})

test("Claude's own files are blocked where CLAUDE_CONFIG_DIR put them", async ($, on) => {
  engine(on, { key: 'K', claudeDir: '/cfg' })
  on('tool.call', () => ({ result: { text: 'ran' } }))
  await $.command.run({ command: 'bhop', args: 'on' })
  const denied: any = await $.tool.call({ tool: 'Read', file_path: '/cfg/.credentials.json' })
  expect(String(denied.deny ?? denied.text)).toContain('차단 경로(CLAUDE_CONFIG_DIR/.credentials.json)')
  const ran: any = await $.tool.call({ tool: 'Read', file_path: '/proj/.claude/CLAUDE.md' })
  expect(ran.deny).toBeUndefined()
})

test('while off, blocked paths are not refused', async ($, on) => {
  engine(on, { key: 'K' })
  on('tool.call', () => ({ result: { text: 'ran' } }))
  const ran: any = await $.tool.call({ tool: 'Read', file_path: '/proj/.env' })
  expect(ran.deny).toBeUndefined()
})

test('the pane draws on each surface, warns only when no baze.md is there', async ($, on) => {
  engine(on, { key: 'K' })
  await $.command.run({ command: 'bhop', args: 'on' })
  for (const surface of SURFACES) {
    const pane = await $.ui.mount({ ...PANE, surface })
    expect(await pane.find({ type: 'Text', text: /Ajou로 보내는 중/ })).toBeDefined()
    expect(await pane.find({ type: 'Text', text: /baze\.md가 없어/ })).toBeDefined()
    await pane.unmount()
  }
})

test('opening the pane while off reads the balance', async ($, on) => {
  engine(on, { key: 'K' })
  await $.command.run({ command: 'bhop', args: 'panel' })
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await pane.find({ type: 'Text', text: /^7,000$/ })).toBeDefined()
  await pane.unmount()
})

test('the pane is one column beside the chat and two under it', async ($, on) => {
  engine(on, { key: 'K' })
  const seats = [
    { bodyColumns: 60, bodyRows: 40, direction: 'column' },
    { bodyColumns: 140, bodyRows: 15, direction: 'row' },
  ]
  for (const surface of SURFACES) {
    for (const { bodyColumns, bodyRows, direction } of seats) {
      const props = { ...PANE.props, bodyColumns, scroll: { offset: 0, bodyRows } }
      const pane = await $.ui.mount({ ...PANE, props, surface })
      expect((await pane.find({ key: 'body' }))?.props?.flexDirection).toBe(direction)
      // tall: a ring, or on a terminal a bar standing up; wide: a bar lying down
      const tall = direction === 'column'
      expect(await pane.find({ key: 'ring' }) !== undefined).toBe(tall && surface === 'desktop')
      expect(await pane.find({ key: 'gauge' }) !== undefined).toBe(tall && surface === 'terminal')
      expect(await pane.find({ key: 'bar' }) !== undefined).toBe(direction === 'row')
      // the tall pane keeps its buttons together below the figures
      expect(await pane.find({ key: 'actions' }) !== undefined).toBe(direction === 'column')
      expect(await pane.find({ key: 'power' })).toBeDefined()
      expect(await pane.find({ key: 'refresh' })).toBeDefined()
      expect(await pane.find({ key: 'mode' })).toBeDefined()
      await pane.unmount()
    }
  }
})

test('the mode picker changes the mode and saves it', async ($, on) => {
  const seen = engine(on, { key: 'K' })
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await pane.find({ key: 'mode' }))?.props?.value).toBe('ajou-first')
  await pane.select({ key: 'mode', value: 'subagents' })
  expect((await pane.find({ key: 'mode' }))?.props?.value).toBe('subagents')
  expect(seen.saved).toBe('subagents')
  await pane.press({ key: 'power' })
  expect(await pane.find({ type: 'Text', text: /서브에이전트만 Ajou로 보내는 중/ })).toBeDefined()
  await pane.unmount()
})

test('subagents mode turns on without asking; going back to ajou-first asks', async ($, on) => {
  engine(on, { key: 'K', history: ENV_READ })
  await $.command.run({ command: 'bhop', args: 'mode subagents' })
  expect((await $.command.run({ command: 'bhop', args: 'on' })).text).toContain('bhop ON')

  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await pane.select({ key: 'mode', value: 'ajou-first' })
  expect(await pane.find({ type: 'Text', text: /모드를 바꾸기 전에/ })).toBeDefined()
  expect((await pane.find({ key: 'mode' }))?.props?.value).toBe('subagents')
  await pane.press({ key: 'no' })
  expect((await pane.find({ key: 'mode' }))?.props?.value).toBe('subagents')
  expect(await pane.find({ type: 'Text', text: /서브에이전트만 Ajou로 보내는 중/ })).toBeDefined()

  await pane.select({ key: 'mode', value: 'ajou-first' })
  await pane.press({ key: 'yes' })
  expect((await pane.find({ key: 'mode' }))?.props?.value).toBe('ajou-first')
  expect(await pane.find({ key: 'yes' })).toBeUndefined()
  await pane.unmount()
})

test('in subagents mode the main conversation may use a blocked path', async ($, on) => {
  engine(on, { key: 'K' })
  on('tool.call', () => ({ result: { text: 'ran' } }))
  await $.command.run({ command: 'bhop', args: 'mode subagents' })
  await $.command.run({ command: 'bhop', args: 'on' })
  const ran: any = await $.tool.call({ tool: 'Read', file_path: '/proj/.env' })
  expect(ran.deny).toBeUndefined()
})

test('/bhop mode refuses a name it does not know', async ($, on) => {
  const seen = engine(on, { key: 'K' })
  expect((await $.command.run({ command: 'bhop', args: 'mode scan' })).text).toContain('사용법')
  expect(seen.saved).toBeUndefined()
})

test('/bhop mode says the mode, and takes the names on the screen', async ($, on) => {
  const seen = engine(on, { key: 'K' })
  const bhop = async (args: string) => (await $.command.run({ command: 'bhop', args })).text
  expect(await bhop('mode')).toContain('지금 모드: 전부 Ajou')
  expect(await bhop('mode 서브에이전트만')).toContain('하나로 정해지지')
  expect(seen.saved).toBeUndefined()
  await bhop('mode 알아서')
  expect(seen.saved).toBe('subagents-auto')
  await bhop('mode 전부')
  expect(seen.saved).toBe('ajou-first')
  expect(await bhop('status')).toContain('모드: 전부 Ajou (켜면 적용)')
  expect(await bhop('hlep')).toContain('hlep은(는) 없는 명령')
  expect(await bhop('help')).toContain('/bhop bugs [경로]: 버그 분석')
})

test('a mistyped analysis says what is wrong, and forgets nothing', async ($, on) => {
  const seen = engine(on, { key: 'K' })
  const bhop = async (args: string) => (await $.command.run({ command: 'bhop', args })).text
  expect(await bhop('scan --chnaged')).toContain('--chnaged은(는) 없는 옵션')
  expect(await bhop('scan nowhere')).toContain('nowhere을(를) 찾지 못했습니다. 경로를')
  expect(await bhop('scan --changed main')).toContain('--changed=main처럼')
  seen.saved = 'kept'
  expect(await bhop('forget --all')).toContain('아무것도 지우지 않았습니다')
  expect(seen.saved).toBe('kept')
})

test('the picker takes the automatic mode', async ($, on) => {
  const seen = engine(on, { key: 'K' })
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await pane.select({ key: 'mode', value: 'subagents-auto' })
  expect((await pane.find({ key: 'mode' }))?.props?.value).toBe('subagents-auto')
  expect(seen.saved).toBe('subagents-auto')
  await pane.unmount()
})

test('refresh reads the balance again; a failed read keeps the last figure', async ($, on) => {
  const seen = engine(on, { key: 'K' })
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await pane.find({ type: 'Text', text: /조회하지 못함/ })).toBeDefined()
  await pane.press({ key: 'refresh' })
  expect(await pane.find({ type: 'Text', text: /^7,000$/ })).toBeDefined()
  seen.remaining = 6000
  await pane.press({ key: 'refresh' })
  expect(await pane.find({ type: 'Text', text: /^6,000$/ })).toBeDefined()
  // no figure is not a balance of none
  seen.remaining = null as any
  await pane.press({ key: 'refresh' })
  expect(await pane.find({ type: 'Text', text: /^6,000$/ })).toBeDefined()
  seen.isOnline = false
  await pane.press({ key: 'refresh' })
  expect(await pane.find({ type: 'Text', text: /^6,000$/ })).toBeDefined()
  await pane.unmount()
})

const LISTING = ['100644 a1 0\tsrc/a.ts', '100644 b2 0\tsrc/b.ts', '100644 c3 0\t.env', ''].join('\0')
const SIZES = '90000\n90000\n10\n'

test('/bhop scan asks in the pane; cancel sends nothing', async ($, on) => {
  const seen = engine(on, { key: 'K', listing: LISTING, sizes: SIZES })
  expect((await $.command.run({ command: 'bhop', args: 'scan src' })).text).toContain('시작을 누르기 전에는')
  expect(seen.opened).toBe(1)
  for (const surface of SURFACES) {
    const pane = await $.ui.mount({ ...PANE, surface })
    expect(await pane.find({ type: 'Text', text: /파일 2개를 에이전트 2개가/ })).toBeDefined()
    expect(await pane.find({ type: 'Text', text: /차단 경로 1개/ })).toBeDefined()
    expect(await pane.find({ type: 'Text', text: /Ajou 게이트웨이로 전송됩니다/ })).toBeDefined()
    await pane.unmount()
  }
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await pane.press({ key: 'scan-cancel' })
  expect(await pane.find({ key: 'scan' })).toBeUndefined()
  expect(seen.spawned.length).toBe(0)
  await pane.unmount()
})

test('the pane counts what main judged false before; --fresh and forget look again', async ($, on) => {
  const row = { scan: 'scan', file: 'src/a.ts', line: 1, kind: 'k', how: 'HOW_31', why: 'WHY_31', at: Date.UTC(2026, 11, 3), sums: { 'src/a.ts': 'sum1' } }
  const seen = engine(on, { key: 'K', listing: LISTING, sizes: SIZES, repo: true, saved: [row, { ...row, scan: 'bugs' }] })
  const said = { type: 'Text', text: /아님으로 판정한 1개는 다시 찾지 않습니다/ } as const
  await $.command.run({ command: 'bhop', args: 'scan --fresh' })
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await pane.find(said)).toBeUndefined()
  await $.command.run({ command: 'bhop', args: 'scan' })
  expect(await pane.find(said)).toBeDefined()
  await pane.press({ key: 'scan-start' })
  const told = seen.spawned.map(e => e.prompt).filter(p => p.includes('HOW_31'))
  expect(told.length).toBe(1)
  expect(told[0]).not.toContain('WHY_31')
  expect((await $.command.run({ command: 'bhop', args: 'forget' })).text).toContain('2개를 잊었습니다')
  expect(seen.saved).toEqual([])
  expect((await $.command.run({ command: 'bhop', args: 'forget' })).text).toContain('기억한 후보가 없습니다')
  await pane.unmount()
})

test('a scan of too many groups is refused, not asked about', async ($, on) => {
  const paths = Array.from({ length: 60 }, (_, i) => `src/big${i}.ts`)
  const seen = engine(on, { key: 'K', listing: paths.map((p, i) => `100644 ${i} 0\t${p}\0`).join(''), sizes: '130000\n'.repeat(paths.length) })
  expect((await $.command.run({ command: 'bhop', args: 'scan --yes' })).text).toContain('너무 넓습니다')
  expect(seen.spawned.length).toBe(0)
})

test('시작 starts one scanner a group and shows the progress; 중지 stops it', async ($, on) => {
  const seen = engine(on, { key: 'K', listing: LISTING, sizes: SIZES })
  await $.command.run({ command: 'bhop', args: 'scan' })
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await pane.press({ key: 'scan-start' })
  expect(seen.spawned.map(e => e.subagent_type)).toEqual(['bazehop:scanner', 'bazehop:scanner'])
  expect(seen.spawned[0].prompt).toContain('src/a.ts')
  expect(await pane.find({ type: 'Text', text: /읽는 중 0\/2/ })).toBeDefined()
  expect((await $.command.run({ command: 'bhop', args: 'scan' })).text).toContain('이미')
  await pane.press({ key: 'scan-stop' })
  expect(await pane.find({ type: 'Text', text: /멈추는 중/ })).toBeDefined()
  await pane.unmount()
})

test('a scan whose agents all fail does not read as a clean one', async ($, on) => {
  engine(on, { key: 'K', listing: LISTING, sizes: SIZES, isSpawnRefused: true })
  await $.command.run({ command: 'bhop', args: 'scan --yes' })
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await pane.find({ type: 'Text', text: /분석하지 못했습니다/ })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: /읽지 못한 파일 2개 · 에이전트를 시작하지 못함/ })).toBeDefined()
  await pane.press({ key: 'scan-close' })
  expect(await pane.find({ key: 'scan' })).toBeUndefined()
  await pane.unmount()
})

test('/bhop refactor asks and runs like a scan, with its own agent and words', async ($, on) => {
  const seen = engine(on, { key: 'K', listing: LISTING, sizes: SIZES })
  await $.command.run({ command: 'bhop', args: 'refactor src' })
  for (const surface of SURFACES) {
    const pane = await $.ui.mount({ ...PANE, surface })
    expect(await pane.find({ type: 'Text', text: /구조 분석 · src/ })).toBeDefined()
    expect(await pane.find({ type: 'Text', text: /코드는 바꾸지 않습니다/ })).toBeDefined()
    expect(await pane.find({ type: 'Text', text: /Ajou 게이트웨이로 전송됩니다/ })).toBeDefined()
    await pane.unmount()
  }
  expect(seen.spawned.length).toBe(0)
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await pane.press({ key: 'scan-start' })
  expect(seen.spawned.map(e => e.subagent_type)).toEqual(['bazehop:refactorer', 'bazehop:refactorer'])
  expect(seen.spawned[0].prompt).toContain('구조 문제 후보')
  expect((await $.command.run({ command: 'bhop', args: 'scan' })).text).toContain('이미 구조 분석을')
  await pane.unmount()
})

test('each kind asks in its own words; map counts no candidates', async ($, on) => {
  const seen = engine(on, { key: 'K', listing: LISTING, sizes: SIZES })
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  for (const [kind, label] of [['bugs', '버그 분석'], ['tests', '테스트 점검'], ['docs', '문서 점검'], ['map', '코드 안내 작성']]) {
    await $.command.run({ command: 'bhop', args: kind! })
    expect(await pane.find({ type: 'Text', text: new RegExp(`${label} · 프로젝트 전체`) })).toBeDefined()
  }
  await pane.press({ key: 'scan-start' })
  expect(seen.spawned[0].subagent_type).toBe('bazehop:mapper')
  expect(await pane.find({ type: 'Text', text: /후보/ })).toBeUndefined()
  await pane.unmount()
})

test('--changed refuses what is no commit, and says when nothing changed', async ($, on) => {
  engine(on, { key: 'K', listing: LISTING, sizes: SIZES })
  expect((await $.command.run({ command: 'bhop', args: 'bugs --changed=--output=x' })).text).toContain('하나만')
  expect((await $.command.run({ command: 'bhop', args: 'bugs --changed=v9' })).text).toContain('바뀐 파일이 없습니다')
})

test('/bhop scan says why it cannot run', async ($, on) => {
  engine(on, { key: 'K' })
  expect((await $.command.run({ command: 'bhop', args: 'scan' })).text).toContain('추적하는 파일이 없습니다. 아직 git에 추가하지 않은 새 파일이 2개')
})

test('the subagent model is picked from what Ajou serves, and saved', async ($, on) => {
  const row = (id: string, input: number, output: number) => ({ id, type: 'llm', endpoints: ['/v1/gateway/claude/v1/messages/'], pricing: { input, output } })
  const seen = engine(on, { key: 'K', models: JSON.stringify({ data: [row('claude-opus-5-6', 4, 20), row('claude-haiku-5-5', 0.1, 0.5)] }) })
  await $.command.run({ command: 'bhop', args: 'panel' })
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const props = async () => (await pane.find({ key: 'model' }))?.props as any
  expect((await props()).options.map((o: any) => o.label)).toEqual(['그대로', 'Haiku 5.5 · 0.1/0.5', 'Opus 5.6 · 4/20'])
  expect((await props()).value).toBe('none')
  await pane.select({ key: 'model', value: 'claude-haiku-5-5' })
  expect((await props()).value).toBe('claude-haiku-5-5')
  expect(seen.saved).toBe('claude-haiku-5-5')
  expect((await $.command.run({ command: 'bhop', args: 'model opus 5.6' })).text).toContain('Opus 5.6')
  expect((await props()).value).toBe('claude-opus-5-6')
  expect((await $.command.run({ command: 'bhop', args: 'model gpt' })).text).toContain('목록에 없습니다')
  await pane.select({ key: 'model', value: 'none' })
  expect(seen.saved).toBe('none')
  await pane.unmount()
})

test('ON over a long conversation says what it takes and asks first', async ($, on) => {
  const opus = { id: 'claude-opus-5-6', type: 'llm', endpoints: ['/v1/gateway/claude/v1/messages/'], pricing: { input: 4, output: 20, cache_write: 5, cache_write_1h: 8 } }
  engine(on, { key: 'K', models: JSON.stringify({ data: [opus] }), tokens: 324_000 })
  const asked = await $.command.run({ command: 'bhop', args: 'on' })
  expect(asked.text).toContain('아직 켜지 않았습니다')
  expect(asked.text).toContain('1,620~2,592크레딧')
  expect(asked.text).not.toContain('차단 경로')
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await pane.find({ type: 'Text', text: /1,620~2,592크레딧/ })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: /차단 경로/ })).toBeUndefined()
  await pane.press({ key: 'no' })
  expect(await footerLine($)).not.toContain('%')
  // where only subagents go there is nothing to ask, until the mode sends it all
  await pane.select({ key: 'mode', value: 'subagents' })
  expect((await $.command.run({ command: 'bhop', args: 'on' })).text).toContain('bhop ON')
  expect((await $.command.run({ command: 'bhop', args: 'mode ajou-first' })).text).toContain('아직 바꾸지 않았습니다')
  await pane.press({ key: 'yes' })
  expect((await pane.find({ key: 'mode' }))?.props?.value).toBe('ajou-first')
  // already there: its cache is too
  expect((await $.command.run({ command: 'bhop', args: 'on' })).text).toContain('bhop ON')
  await pane.unmount()
})

test('ON again after a refused key asks as ON does, and yes goes back to Ajou', async ($, on) => {
  const seen = engine(on, { key: 'K', history: ENV_READ })
  seen.isKeyRefused = true
  await $.command.run({ command: 'bhop', args: 'on force' })
  seen.isKeyRefused = false
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await pane.find({ type: 'Text', text: /개인으로 전환됨 · Ajou 키 오류 401/ })).toBeDefined()
  expect((await $.command.run({ command: 'bhop', args: 'on' })).text).toContain('아직 켜지 않았습니다')
  expect((await pane.find({ key: 'yes' }))?.props?.label).toBe('그래도 켜기')
  expect(await pane.find({ type: 'Text', text: /모드를 바꾸기 전에/ })).toBeUndefined()
  await pane.press({ key: 'yes' })
  expect(await pane.find({ type: 'Text', text: /Ajou로 보내는 중/ })).toBeDefined()
  expect(await pane.find({ key: 'yes' })).toBeUndefined()
  await pane.unmount()
})

test('a scan stopped before its first agent ends, and another may start', async ($, on) => {
  const seen = engine(on, { key: 'K', listing: LISTING, sizes: SIZES, repo: true })
  await $.command.run({ command: 'bhop', args: 'scan' })
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  let release = () => {}
  const held = new Promise<void>(ok => (release = ok))
  const reached = new Promise<void>(ok => (seen.onRecall = () => (ok(), held)))
  const started = pane.press({ key: 'scan-start' })
  await reached
  await pane.press({ key: 'scan-cancel' })
  release()
  await started
  expect(seen.spawned.length).toBe(0)
  expect(await pane.find({ type: 'Text', text: /멈추는 중/ })).toBeUndefined()
  expect(await pane.find({ type: 'Text', text: /읽지 못한 파일 2개 · 취소함/ })).toBeDefined()
  expect((await $.command.run({ command: 'bhop', args: 'scan' })).text).toContain('시작을 누르기 전에는')
  await pane.unmount()
})

test('취소 right after 시작 sends nothing', async ($, on) => {
  const seen = engine(on, { key: 'K', listing: LISTING, sizes: SIZES })
  await $.command.run({ command: 'bhop', args: 'scan' })
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await Promise.all([pane.press({ key: 'scan-start' }), pane.press({ key: 'scan-cancel' })])
  expect(seen.spawned.length).toBe(0)
  await pane.unmount()
})

const ONE = { listing: '100644 a1 0\tsrc/a.ts\0', sizes: '900\n', repo: true }
const found = (how: string) => `\`\`\`json\n${JSON.stringify({ findings: [{ file: 'src/a.ts', line: 1, kind: 'k', severity: 'high', how, evidence: 'e' }] })}\n\`\`\``
const verdict = (why: string) => `보고\n\n### 다음부터 찾지 않을 후보\n- #1 ${why}`
const turnEnd = (turnId: string, answer: string, rest: object = {}) => ({ turnId, answer, durationMs: 1, isAborted: false, reason: 'answer', ...rest }) as any

/** Runs an analysis of one file to its end; the prompt that hands it to main. */
async function analyse($: any, seen: ReturnType<typeof engine>, kind: string, how: string): Promise<string> {
  await $.command.run({ command: 'bhop', args: `${kind} --yes` })
  const handed = new Promise<string>(ok => (seen.onSubmit = ok))
  await $.turn.complete(turnEnd(`agent-${how}`, found(how), { agentId: `a${seen.spawned.length}` }))
  expect(await handed).toContain(how)
  return handed
}
const judged = (seen: { saved: unknown }) => (seen.saved as any[]).map(d => `${d.scan} ${d.how} ${d.why}`).sort()

test('a report is read for its own analysis, though another ended meanwhile', async ($, on) => {
  const seen = engine(on, { key: 'K', ...ONE })
  const first = await analyse($, seen, 'scan', 'HOW_A')
  await $.turn.start({ text: first, turnId: 't1' })
  const second = await analyse($, seen, 'bugs', 'HOW_B')
  await $.turn.complete(turnEnd('t1', verdict('WHY_A')))
  expect(judged(seen)).toEqual(['scan HOW_A WHY_A'])
  await $.turn.start({ text: second, turnId: 't2' })
  await $.turn.complete(turnEnd('t2', verdict('WHY_B')))
  expect(judged(seen)).toEqual(['bugs HOW_B WHY_B', 'scan HOW_A WHY_A'])
})

const KEPT = { scan: 'scan', file: 'src/a.ts', line: 1, kind: 'k', how: 'OLD', why: 'WHY_OLD', at: Date.UTC(2026, 11, 3), sums: { 'src/a.ts': 'sum1' } }

test('a report cut off leaves the earlier judgement, and no later answer drops it', async ($, on) => {
  const seen = engine(on, { key: 'K', ...ONE, saved: [KEPT] })
  await $.turn.start({ text: await analyse($, seen, 'scan', 'HOW_C'), turnId: 't1' })
  await $.turn.complete(turnEnd('t1', '', { reason: 'aborted', isAborted: true }))
  await $.turn.start({ text: '다른 질문', turnId: 't2' })
  await $.turn.complete(turnEnd('t2', '다른 답'))
  expect(seen.saved).toEqual([KEPT])
})

test('a report that no longer lists a candidate drops its earlier judgement', async ($, on) => {
  const seen = engine(on, { key: 'K', ...ONE, saved: [KEPT] })
  await $.turn.start({ text: await analyse($, seen, 'scan', 'HOW_D'), turnId: 't1' })
  await $.turn.complete(turnEnd('t1', '확인됨: 하나'))
  expect(seen.saved).toEqual([])
})

test('a file changed since main was asked leaves no judgement', async ($, on) => {
  const seen = engine(on, { key: 'K', ...ONE })
  await $.turn.start({ text: await analyse($, seen, 'scan', 'HOW_E'), turnId: 't1' })
  seen.sum = 'sum2'
  await $.turn.complete(turnEnd('t1', verdict('WHY_E')))
  expect(seen.saved).toBeUndefined()
})

test("a scanner's tool call that cannot be judged is refused", async ($, on) => {
  const seen = engine(on, { key: 'K', ...ONE })
  let ran = 0
  on('tool.call', () => {
    ran++
    return { result: { text: 'ran' } }
  })
  await $.command.run({ command: 'bhop', args: 'scan --yes' })
  seen.isBroken = true
  const denied: any = await $.tool.call({ tool: 'Read', file_path: '/proj/src/a.ts', agentId: 'a1' })
  expect(String(denied.deny ?? denied.text)).toContain('확인하지 못해 막았습니다')
  expect(ran).toBe(0)
})

test('OFF in a conversation Ajou has answered, known from the store, says it may end', async ($, on) => {
  const seen = engine(on, { key: 'K' })
  await $.command.run({ command: 'bhop', args: 'on' })
  expect((await $.command.run({ command: 'bhop', args: 'off' })).text).not.toContain('이어지지')
  await $.command.run({ command: 'bhop', args: 'on' })
  seen.saved = [{ id: 's1', at: 1 }]
  expect((await $.command.run({ command: 'bhop', args: 'off' })).text).toContain('이어지지 않을 수')
})

test('the pane warns when the credits are about to end, and not of a new conversation', async ($, on) => {
  const seen = engine(on, { key: 'K' })
  seen.remaining = 150
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await pane.press({ key: 'power' })
  expect(await pane.find({ type: 'Text', text: /얼마 남지 않았습니다/ })).toBeUndefined()
  seen.saved = [{ id: 's1', at: 1 }]
  await pane.press({ key: 'refresh' })
  expect(await pane.find({ type: 'Text', text: /얼마 남지 않았습니다/ })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: /잔액이 150 남았습니다/ })).toBeDefined()
  await pane.unmount()
})

const CARRY = { from: 's0', at: Date.UTC(2026, 11, 4, 5, 0), first: '첫 요청', text: 'NOTE', hasEnded: true, isTold: false }

test('a new conversation puts the note of an earlier one in the prompt box, once', async ($, on) => {
  const seen = engine(on, { key: 'K' })
  seen.saved = CARRY
  await $.command.run({ command: 'bhop', args: 'panel' })
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ type: 'Text', text: /첫 요청/ })).toBeDefined()
    await ui.unmount()
  }
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await pane.find({ type: 'Text', text: /보내면 이 내용이 Ajou/ })).toBeUndefined()
  seen.hasBox = false
  await pane.press({ key: 'carry-use' })
  expect(await pane.find({ key: 'carry-use' })).toBeDefined()
  expect(seen.saved).toBeDefined()
  seen.hasBox = true
  seen.draft = '쓰던 글'
  await pane.press({ key: 'carry-use' })
  expect(seen.draft).toBe('쓰던 글\n\nNOTE')
  expect(await pane.find({ key: 'carry-use' })).toBeUndefined()
  expect(seen.saved).toBeUndefined()
  await pane.unmount()
})

test('the note says when it would go to Ajou, and 지우기 drops it unsent', async ($, on) => {
  const seen = engine(on, { key: 'K' })
  seen.saved = CARRY
  await $.command.run({ command: 'bhop', args: 'on' })
  await $.command.run({ command: 'bhop', args: 'panel' })
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await pane.find({ type: 'Text', text: /보내면 이 내용이 Ajou/ })).toBeDefined()
  await pane.press({ key: 'carry-drop' })
  expect(await pane.find({ key: 'carry-drop' })).toBeUndefined()
  expect(seen.draft).toBe('')
  expect(seen.saved).toBeUndefined()
  await pane.unmount()
})

test('지우기 leaves a newer note of another conversation', async ($, on) => {
  const seen = engine(on, { key: 'K' })
  seen.saved = CARRY
  await $.command.run({ command: 'bhop', args: 'panel' })
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const newer = { ...CARRY, from: 's9', at: CARRY.at + 5 }
  seen.saved = newer
  await pane.press({ key: 'carry-drop' })
  expect(seen.saved).toEqual(newer)
  await pane.unmount()
})

test('the conversation that left the note is not offered it, nor is an old note', async ($, on) => {
  const seen = engine(on, { key: 'K' })
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  for (const saved of [{ ...CARRY, from: 's1' }, { ...CARRY, at: 0 }]) {
    seen.saved = saved
    await $.command.run({ command: 'bhop', args: 'panel' })
    expect(await pane.find({ key: 'carry-use' })).toBeUndefined()
  }
  await pane.unmount()
})

test('a new conversation is told once of one that was refused, and not of one that only ran low', async ($, on) => {
  const seen = engine(on, { key: 'K' })
  const told = async () => {
    seen.toasts = []
    await $.session.start({ cwd: '/proj', surface: 'desktop', isInteractive: true })
    await new Promise(ok => setTimeout(ok, 100))
    return seen.toasts.filter(t => t.includes('지난 대화 이어 쓰기')).length
  }
  seen.saved = { ...CARRY, hasEnded: false }
  expect(await told()).toBe(0)
  seen.saved = CARRY
  expect(await told()).toBe(1)
  expect(await told()).toBe(0)
})
