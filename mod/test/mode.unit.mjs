// Which requests each mode sends to Ajou, under plain Node:
//   node --test mod/test/mode.unit.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { agentOf, goesToAjou, parseMode, startsClean } from '../hooks/mode.ts'

test('ajou-first sends every request', () => {
  assert.equal(goesToAjou('ajou-first', undefined, new Set([])), true)
  assert.equal(goesToAjou('ajou-first', 'a1', new Set([])), true)
})

test('subagents sends only a known clean agent, never main or an unknown id', () => {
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
