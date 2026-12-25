// What the end of the credits means for a conversation, under plain Node:
//   node --test mod/test/credit.unit.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { addMet, isLow, isRefilled, isTrouble, keyReason, LOW_FLOOR, markOf, MET_FOR_MS, MET_MAX, parseMet, REFILL, troubleText } from '../hooks/credit.ts'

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

test('why a key was refused is told where the gateway says it', () => {
  const body = reason => JSON.stringify({ detail: { code: 1, data: { reason } } })
  assert.equal(keyReason(body('expired')), '만료된 키')
  assert.equal(keyReason(body('revoked')), '폐기된 키')
  assert.equal(keyReason(body('disabled')), '사용이 꺼진 키')
  for (const other of [body('x'), body(1), '<html>', '', 'null', '{"detail":"no"}']) assert.equal(keyReason(other), undefined, other)
})

test('trouble is what the engine tries again, and the words say what comes next', () => {
  assert.deepEqual([200, 400, 401, 402, 403, 404, 413, 429, 500, 503, 529].filter(isTrouble), [429, 500, 503, 529])
  assert.match(troubleText(429, '7', false), /429.*7초 뒤에 다시 시도.*넘기지 않습니다/)
  assert.doesNotMatch(troubleText(503, 'Wed, 21 Oct', false), /초 뒤/)
  assert.match(troubleText(undefined, undefined, true), /연결하지 못.*개인 계정으로 보냅니다/)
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
