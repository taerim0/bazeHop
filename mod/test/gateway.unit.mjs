// Unit checks of the gateway request rewrites. No engine, no network:
//   node --test mod/test/gateway.unit.mjs     (Node 23.6+ strips the TS types)
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { PRIVATE_LABEL, gatewayBody, gatewayHeaders, stripPrivate } from '../hooks/gateway.ts'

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
