// Unit checks of the gateway request rewrites. No engine, no network:
//   node --test mod/test/gateway.unit.mjs     (Node 23.6+ strips the TS types)
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { test } from 'node:test'

import { bazeRules, connectorLabel, connectorsUsed, gatewayBody, gatewayHeaders, isConnector, PRIVATE_LABEL, RULES_MAX, stripPrivate, isAjouHost, modelOf } from '../hooks/gateway.ts'

const END = '</' + 'system-reminder>'
const reminder = [
  '<system-reminder>',
  'Contents of /home/u/.claude/CLAUDE.md ' + PRIVATE_LABEL + ':',
  '',
  'SECRET_GLOBAL_RULE',
  '',
  'Contents of /home/u/notes/INDEX.md ' + PRIVATE_LABEL + ':',
  '',
  'SECRET_INDEX',
  '',
  'Contents of /repo/CLAUDE.md (project instructions, checked into the codebase):',
  '',
  'PROJECT_RULE',
  END,
  'the prompt',
].join('\n')

test('stripPrivate drops private sections and keeps the rest', () => {
  const out = stripPrivate(reminder)
  assert.ok(!out.includes(PRIVATE_LABEL))
  assert.ok(!out.includes('SECRET_GLOBAL_RULE'))
  assert.ok(!out.includes('SECRET_INDEX'))
  assert.ok(out.includes('PROJECT_RULE'))
  assert.ok(out.includes('the prompt'))
  assert.ok(out.includes(END))
})

test('stripPrivate drops a private section that runs up to the end of the reminder', () => {
  const text = `<system-reminder>\nContents of /x ${PRIVATE_LABEL}:\n\nSECRET\n${END}\nhi`
  const out = stripPrivate(text)
  assert.ok(!out.includes('SECRET'))
  assert.ok(out.includes(`${END}\nhi`))
})

test('stripPrivate is not cut short by what the private text itself holds', () => {
  const inner = ['', 'Contents of the shelf', 'SECRET_1', '', 'Contents of /x/notes.md:', 'SECRET_2', '', '<system-reminder>', 'quoted', END, 'SECRET_3', `inline ${END} SECRET_4`, ''].join('\n')
  const project = 'Contents of /repo/CLAUDE.md (project instructions, checked into the codebase):\n\nPROJECT_RULE'
  const text = `<system-reminder>\nhead\n\nContents of /home/u/.claude/CLAUDE.md ${PRIVATE_LABEL}:\n${inner}\n\n${project}\n${END}\nUSER_PROMPT`
  const out = stripPrivate(text)
  assert.ok(!/SECRET/.test(out), out)
  assert.ok(out.includes('head') && out.includes(project) && out.endsWith(`${END}\nUSER_PROMPT`), out)
  // As the last section, too.
  const last = stripPrivate(text.replace(`\n\n${project}`, ''))
  assert.ok(!/SECRET/.test(last) && last.endsWith(`${END}\nUSER_PROMPT`), last)
})

test('stripPrivate keeps the other files the engine lists after a private one', () => {
  for (const label of ['project instructions, checked into the codebase', "user's private project instructions, not checked in", "user's auto-memory, persists across conversations"]) {
    const next = `Contents of /repo/x.md (${label}):\n\nNEXT_RULE`
    assert.equal(stripPrivate(`a\n\nContents of /h/CLAUDE.md ${PRIVATE_LABEL}:\n\nSECRET\n\n${next}`).replace(/\s+/g, ' '), `a ${next}`.replace(/\s+/g, ' '))
  }
})

test('stripPrivate knows the own files by their path too, whatever their label', () => {
  const file = (path, body, label = 'project instructions, checked into the codebase') => `Contents of ${path} (${label}):\n\n${body}`
  const own = { dirs: ['C:\\Users\\u\\.claude', '/moved'], root: 'C:/Users/u/proj' }
  const text = ['intro', file('C:\\Users\\u\\.claude\\CLAUDE.md', 'S1'), file('C:\\Users\\u\\notes\\index.md', 'S2'), file('/moved/rules/a.md', 'S3'), file('C:\\Users\\u\\CLAUDE.md', 'ABOVE'), file('C:\\Users\\u\\proj\\.claude\\CLAUDE.md', 'P1'), file('C:\\Users\\u\\proj\\docs\\x.md', 'P2')].join('\n\n')
  const out = stripPrivate(text, own)
  for (const s of ['S1', 'S2', 'S3']) assert.ok(!out.includes(s), s)
  for (const s of ['intro', 'ABOVE', 'P1', 'P2']) assert.ok(out.includes(s), s)
  // Without one of the person's own files, one outside the project is the project's import.
  const alone = file('C:/shared/x.md', 'KEEP')
  assert.equal(stripPrivate(alone, own), alone)
  assert.ok(!gatewayBody(JSON.stringify({ messages: [{ role: 'user', content: [{ type: 'text', text }] }] }), new Set(), undefined, own).includes('S1'))
})

test('stripPrivate leaves text without the label untouched', () => {
  const text = 'Contents of /repo/CLAUDE.md (project instructions):\n\nrule'
  assert.equal(stripPrivate(text), text)
})

test('gatewayBody removes metadata, keeps thread, drops connector tools, scrubs deep', () => {
  const raw = JSON.stringify({
    model: 'claude-haiku-5-5',
    metadata: { user_id: 'account_uuid device_id' },
    thread: { id: 't' },
    tools: [{ name: 'Read' }, { name: 'mcp__claude_ai_Drive__search' }],
    messages: [{ role: 'user', content: [{ type: 'text', text: reminder }] }],
  })
  const out = gatewayBody(raw, new Set(['mcp__claude_ai_Drive__search']))
  assert.ok(out)
  const body = JSON.parse(out)
  assert.equal(body.metadata, undefined)
  assert.deepEqual(body.thread, { id: 't' })
  assert.deepEqual(body.tools, [{ name: 'Read' }])
  assert.ok(!out.includes('SECRET'))
  assert.ok(out.includes('PROJECT_RULE'))
})

test('gatewayBody refuses what it cannot make safe', () => {
  assert.equal(gatewayBody(undefined, new Set()), undefined)
  assert.equal(gatewayBody('not json', new Set()), undefined)
  // the label outside a "Contents of" header cannot be cut out
  assert.equal(gatewayBody(JSON.stringify({ system: `x ${PRIVATE_LABEL} y` }), new Set()), undefined)
})

test('gatewayHeaders swaps credentials for the Ajou key and drops OAuth betas', () => {
  const out = gatewayHeaders(
    {
      Authorization: 'Bearer PERSONAL',
      'x-api-key': 'PERSONAL',
      Cookie: 'session=PERSONAL',
      'anthropic-beta': 'oauth-2025-04-20, prompt-caching-2024-07-31',
      'content-type': 'application/json',
    },
    'AJOU',
  )
  assert.ok(!JSON.stringify(out).includes('PERSONAL'))
  assert.equal(out.authorization, 'Bearer AJOU')
  assert.equal(out['anthropic-beta'], 'prompt-caching-2024-07-31')
  assert.equal(out['content-type'], 'application/json')
})

test('gatewayHeaders drops anthropic-beta when only OAuth betas were there', () => {
  const out = gatewayHeaders({ 'anthropic-beta': 'oauth-2025-04-20' }, 'AJOU')
  assert.equal(out['anthropic-beta'], undefined)
})

test('bazeRules joins the common and the project file, or gives nothing', () => {
  assert.equal(bazeRules(undefined, undefined), undefined)
  assert.equal(bazeRules(' \t ', ''), undefined)
  const both = bazeRules('COMMON_RULE', 'PROJECT_ONLY_RULE')
  assert.ok(both.indexOf('COMMON_RULE') < both.indexOf('PROJECT_ONLY_RULE'))
  assert.ok(bazeRules(undefined, 'P').includes('P'))
})

test('bazeRules cuts a very long baze.md', () => {
  const out = bazeRules('x'.repeat(RULES_MAX * 2), undefined)
  assert.ok(out.length < RULES_MAX + 500)
  // An emoji on the cut, whatever the heading before it takes up.
  for (const pad of ['', 'x']) assert.ok(bazeRules(pad + '😀'.repeat(RULES_MAX), undefined).isWellFormed())
})

test('gatewayBody puts the rules last in system and keeps cache breakpoints', () => {
  const cached = { type: 'text', text: 'engine prompt', cache_control: { type: 'ephemeral' } }
  const fromArray = JSON.parse(gatewayBody(JSON.stringify({ system: [cached] }), new Set(), 'RULES'))
  assert.deepEqual(fromArray.system[0], cached)
  assert.deepEqual(fromArray.system.at(-1), { type: 'text', text: 'RULES' })

  const fromString = JSON.parse(gatewayBody(JSON.stringify({ system: 'S' }), new Set(), 'RULES'))
  assert.deepEqual(fromString.system, [{ type: 'text', text: 'S' }, { type: 'text', text: 'RULES' }])

  const none = JSON.parse(gatewayBody(JSON.stringify({}), new Set(), 'RULES'))
  assert.deepEqual(none.system, [{ type: 'text', text: 'RULES' }])

  const without = JSON.parse(gatewayBody(JSON.stringify({ system: 'S' }), new Set()))
  assert.equal(without.system, 'S')
})

test('bhop\'s own source may be read through the gateway', () => {
  const root = new URL('../', import.meta.url)
  const files = readdirSync(root, { recursive: true, withFileTypes: true }).filter(f => f.isFile())
  assert.ok(files.length > 5)
  for (const f of files) {
    const content = readFileSync(`${f.parentPath}/${f.name}`, 'utf8')
    const raw = JSON.stringify({ messages: [{ role: 'user', content: [{ type: 'tool_result', content }] }] })
    assert.ok(gatewayBody(raw, new Set()), f.name)
  }
})

test('the address the engine adds is cut, and only that', () => {
  const at = more => `<system-reminder>\nContext:\n# userEmail\nThe user's email address is me@home.test. Use it only to identify.\nNever share it.${more}`
  const out = t => JSON.parse(gatewayBody(JSON.stringify({ messages: [{ role: 'user', content: [{ type: 'text', text: t }] }] }), new Set())).messages[0].content[0].text
  assert.equal(out(at('\n# gitStatus\nbranch main\n</system-reminder>')), '<system-reminder>\nContext:\n# gitStatus\nbranch main\n</system-reminder>')
  assert.equal(out(at('\n\nAttached.\n</system-reminder>')), '<system-reminder>\nContext:\n\nAttached.\n</system-reminder>')
  assert.equal(out(at('\n</system-reminder>')), '<system-reminder>\nContext:\n</system-reminder>')
  assert.equal(out(at('')), '<system-reminder>\nContext:\n')
  assert.equal(out('mail me@home.test about # userEmail'), 'mail me@home.test about # userEmail')
})

test('connector tools added in the conversation are cut too', () => {
  const add = (name, more) => ({ type: 'tool_addition', tool: { type: 'tool_definition', definition: { name } }, ...more })
  const cache = { cache_control: { type: 'ephemeral' } }
  const id = 'mcp__1a59c906-04da-521d-bda7-7f71b9f9e01c__read'
  const body = {
    tools: [{ name: 'Read' }, { name: id }],
    messages: [
      { role: 'user', content: 'hi' },
      { role: 'system', content: [{ type: 'text', text: 'x' }, add('mcp__claude_ai_Docs__read'), add('mcp__known__y', cache)] },
      { role: 'system', content: [add(id)] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: [{ type: 'tool_reference', tool_name: id }] }, add('mcp__github__pr')] },
      { role: 'user', content: [] },
    ],
  }
  const out = JSON.parse(gatewayBody(JSON.stringify(body), new Set(['mcp__known__y'])))
  assert.deepEqual(out.tools, [{ name: 'Read' }])
  assert.deepEqual(out.messages.map(m => m.role), ['user', 'system', 'user', 'user'])
  assert.deepEqual(out.messages[1].content, [{ type: 'text', text: 'x', ...cache }])
  assert.equal(out.messages[2].content[0].content[0].type, 'text')
  assert.equal(out.messages[2].content[1].type, 'tool_addition')
  assert.ok(!/claude_ai|known__y|1a59c906/.test(JSON.stringify(out)))
})

test('connectors used so far are named once', () => {
  const use = name => ({ role: 'assistant', content: [{ type: 'tool_use', name, input: {} }] })
  assert.deepEqual(connectorsUsed([use('mcp__claude_ai_Google_Drive__search'), use('mcp__claude_ai_Google_Drive__read'), use('mcp__github__pr'), use('Read')], new Set()), ['커넥터 Google Drive'])
  assert.equal(connectorLabel('mcp__1a59c906-04da-521d-bda7-7f71b9f9e01c__read'), '개인 커넥터')
  assert.ok(!isConnector('mcp__github__pr', new Set()))
})

test('a tool result of plain text, and an empty one, go as they are', () => {
  const content = [{ type: 'tool_result', tool_use_id: 'a', content: 'text' }, { type: 'tool_result', tool_use_id: 'b', content: [] }, { type: 'tool_result', tool_use_id: 'c', content: [{ type: 'text', text: 'x' }] }]
  assert.deepEqual(JSON.parse(gatewayBody(JSON.stringify({ messages: [{ role: 'user', content }] }), new Set())).messages[0].content, content)
})

test('a cache breakpoint of the block before a cut connector stays', () => {
  const tool = { type: 'tool_reference', tool_name: 'mcp__claude_ai_Drive__x', cache_control: { type: 'ephemeral' } }
  const out = content => JSON.parse(gatewayBody(JSON.stringify({ messages: [{ role: 'user', content }] }), new Set())).messages[0].content
  assert.deepEqual(out([{ type: 'text', text: 'a', cache_control: { type: 'ephemeral', ttl: '1h' } }, tool])[0].cache_control, { type: 'ephemeral', ttl: '1h' })
  assert.equal(out([{ type: 'text', text: 'a' }, { ...tool, cache_control: undefined }])[0].cache_control, undefined)
})

test('an empty system prompt is replaced by the rules, not kept beside them', () => {
  assert.deepEqual(JSON.parse(gatewayBody(JSON.stringify({ system: '' }), new Set(), 'RULES')).system, [{ type: 'text', text: 'RULES' }])
})

test('with no project folder known, only the own files themselves are cut', () => {
  const file = (path, body) => `Contents of ${path} (project instructions):\n\n${body}`
  const out = stripPrivate([file('/h/.claude/CLAUDE.md', 'OWN'), file('/h/x.md', 'KEEP')].join('\n\n'), { dirs: ['/h/.claude'] })
  assert.ok(!out.includes('OWN') && out.includes('KEEP'))
})

test('the key goes to BAZE over https or to this machine, nowhere else', () => {
  for (const host of ['https://factchat-cloud.mindlogic.ai', 'https://api.baze.co', 'http://127.0.0.1:8080', 'http://localhost:1', 'http://[::1]:1']) assert.ok(isAjouHost(host), host)
  for (const host of ['http://api.baze.co', 'https://evil.test', 'https://api.baze.co.evil.test', 'https://api.baze.co@evil.test', 'https://notbaze.co', 'http://localhost.evil.test', 'https://evil.test/#api.baze.co', 'file://localhost/x', 'api.baze.co', '']) assert.ok(!isAjouHost(host), host)
})

test("a request's model is its own, not one spoken of in a text", () => {
  const said = [{ role: 'user', content: 'say "model":"x"' }]
  assert.equal(modelOf(JSON.stringify({ messages: said, model: 'claude-opus-5-6' })), 'claude-opus-5-6')
  assert.equal(modelOf(JSON.stringify({ messages: said })), undefined)
  assert.equal(modelOf(undefined), undefined)
})
