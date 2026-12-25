// Which requests each mode sends to Ajou, under plain Node:
//   node --test mod/test/mode.unit.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { agentOf, goesToAjou, GUIDE, GUIDE_END, guideChange, MODES, parseMode, READER, READER_TYPE, startsClean, isGuide } from '../hooks/mode.ts'

test('ajou-first sends every request', () => {
  assert.equal(goesToAjou('ajou-first', undefined, new Set([])), true)
  assert.equal(goesToAjou('ajou-first', 'a1', new Set([])), true)
})

test('the subagent modes send only a known clean agent, never main or an unknown id', () => {
  assert.equal(goesToAjou('subagents-auto', 'a1', new Set(['a1'])), true)
  assert.equal(goesToAjou('subagents-auto', undefined, new Set(['a1'])), false)
  assert.equal(goesToAjou('subagents', 'a1', new Set(['a1'])), true)
  assert.equal(goesToAjou('subagents', undefined, new Set(['a1'])), false)
  assert.equal(goesToAjou('subagents', 'compaction', new Set(['a1'])), false)
})

test('a fork or a resumed agent does not start clean', () => {
  assert.equal(startsClean({ fork: false }), true)
  assert.equal(startsClean({ fork: true }), false)
  assert.equal(startsClean({ fork: false, resume: { agentId: 'a1' } }), false)
})

test('the agent header is read whatever its case', () => {
  assert.equal(agentOf({ 'X-Claude-Code-Agent-Id': 'a1' }), 'a1')
  assert.equal(agentOf({ accept: 'x' }), undefined)
  assert.equal(agentOf(undefined), undefined)
})

test('only a mode that exists parses', () => {
  assert.equal(parseMode('subagents'), 'subagents')
  assert.equal(parseMode('scan'), undefined)
  assert.equal(parseMode(undefined), undefined)
})

test('the guide is told once, and taken back once', () => {
  const say = text => ({ role: 'user', content: [{ type: 'text', text: `<system-reminder>${text}</system-reminder>` }] })
  assert.equal(guideChange(true, []), GUIDE)
  assert.equal(guideChange(true, [say(GUIDE)]), undefined)
  assert.equal(guideChange(false, [say(GUIDE)]), GUIDE_END)
  assert.equal(guideChange(false, [say(GUIDE), say(GUIDE_END)]), undefined)
  assert.equal(guideChange(false, []), undefined)
  assert.equal(guideChange(true, [say(GUIDE), say(GUIDE_END)]), GUIDE)
})

test('each mode has a name of its own', () => {
  assert.equal(new Set(MODES.map(m => m.label)).size, MODES.length)
})

test('the reader can only read, and the guide names it', () => {
  assert.deepEqual([...READER.tools], ['Read', 'Grep', 'Glob'])
  assert.equal(READER_TYPE, `bazehop:${READER.name}`)
  assert.ok(GUIDE.includes(READER_TYPE))
})

test('the guide and its end are told from what the person wrote', () => {
  assert.ok(isGuide(GUIDE) && isGuide(GUIDE_END) && !isGuide('서브에이전트로 찾아 줘'))
})
