// What the end of the credits means for a conversation, under plain Node:
//   node --test mod/test/credit.unit.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { addMet, isLow, isRefilled, LOW_FLOOR, markOf, MET_FOR_MS, MET_MAX, parseMet, REFILL } from '../hooks/credit.ts'

test('the conversations Ajou answered are kept once each, the newest, and not for good', () => {
  assert.deepEqual(addMet([{ id: 'a', at: 1 }], 'a', 5), [{ id: 'a', at: 5 }])
  assert.deepEqual(addMet([{ id: 'old', at: 0 }, { id: 'b', at: 10 }], 'c', MET_FOR_MS + 5).map(m => m.id), ['b', 'c'])
  const many = Array.from({ length: MET_MAX }, (_, i) => ({ id: `s${i}`, at: 1 }))
  assert.equal(addMet(many, 'new', 2).length, MET_MAX)
  assert.equal(addMet(many, 'new', 2).at(-1).id, 'new')
})

test('a copy of a conversation has its mark, another that begins alike has not', () => {
  const rows = [{ role: 'user', text: 'hi' }, { role: 'assistant', text: '' }, { role: 'assistant', text: '안녕하세요' }]
  assert.equal(markOf(rows.slice(0, 2)), undefined)
  assert.equal(markOf([...rows, { role: 'user', text: 'more' }]), markOf(rows))
  assert.notEqual(markOf([rows[0], { role: 'assistant', text: '안녕!' }]), markOf(rows))
  assert.equal(addMet([{ id: 'a', at: 1, mark: 'm' }], 'a', 5)[0].mark, 'm')
})

test('a store of another shape is no list', () => {
  for (const v of [undefined, null, 'subagents', {}, [null, 'x', { id: 1, at: 1 }, { id: 'a' }]]) assert.deepEqual(parseMet(v), [])
  assert.deepEqual(parseMet([{ id: 'a', at: 1 }]), [{ id: 'a', at: 1 }])
})

test('a balance is low when two more such turns may not fit, or under the floor', () => {
  assert.ok(isLow(LOW_FLOOR - 1, 0))
  assert.ok(!isLow(LOW_FLOOR, 0))
  assert.ok(isLow(999, 500))
  assert.ok(!isLow(1000, 500))
})

test('only a gain since the refusal counts as a refill', () => {
  assert.ok(!isRefilled(2000, 2000)) // refused with credits left: not back at once
  assert.ok(isRefilled(2000 + REFILL, 2000))
  assert.ok(isRefilled(8000, 2000))
  assert.ok(!isRefilled(50, null))
  assert.ok(isRefilled(REFILL, null))
})
