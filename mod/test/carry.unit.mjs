// The note for a new conversation, under plain Node:
//   node --test mod/test/carry.unit.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ANSWER_CHARS, ASK_CHARS, ASKS_MAX, CARRY_FOR_MS, carryNote, FILES_MAX, parseCarry } from '../hooks/carry.ts'

const user = text => ({ role: 'user', text, toolUses: [] })
const said = (text, ...toolUses) => ({ role: 'assistant', text, toolUses })
const edit = (file_path, more = {}) => ({ tool: 'Edit', input: { file_path }, ...more })

test('the note has the requests in order, the last answer and the edited files', () => {
  const { first, text } = carryNote([user('첫 요청'), said('중간 답', edit('C:\\proj\\src\\a.ts')), user('둘째'), said('끝 답', edit('/other/b.ts'))], 'C:/proj', false)
  assert.equal(first, '첫 요청')
  assert.ok(text.indexOf('- 첫 요청') < text.indexOf('- 둘째'))
  assert.ok(text.includes('## 마지막 답\n\n끝 답') && !text.includes('중간 답'))
  assert.ok(text.includes('- src/a.ts') && text.includes('- /other/b.ts'))
})

test('what the person did not type, and errors, stay out', () => {
  const rows = [user('<command-name>/bhop</command-name>'), user('This session is being continued from'), user('[Request interrupted by user]'), user('[Image: source: C:/x.png]'), user('Base directory for this skill: C:/s'), user('<system-reminder>\nPRIVATE\n</system-reminder>\n진짜 요청'), said('답', edit('x.ts', { isError: true })), user(''), said('API Error: 403 no')]
  const { text } = carryNote(rows, '/p', false)
  for (const s of ['/bhop', 'being continued', 'interrupted', 'x.png', 'Base directory', 'PRIVATE', 'API Error', 'x.ts']) assert.ok(!text.includes(s), s)
  assert.ok(text.includes('- 진짜 요청') && text.includes('## 마지막 답\n\n답'))
  assert.equal(carryNote(rows.slice(0, 5), '/p', false), undefined)
})

test('pasted text and requests that begin with markup are kept', () => {
  const { text } = carryNote([user('<pasted_content id="1">\n붙인 글\n</pasted_content>'), user('< 3개만 남겨 줘'), user('<div>가 깨져 보여'), user('The bazehop plugin sent a message:\n후보를 확인해')], '/p', false)
  assert.ok(text.includes('붙인 글') && !text.includes('pasted_content') && text.includes('< 3개만') && text.includes('- <div>가') && text.includes('- 후보를 확인해'))
})

test('a conversation that used a blocked path leaves its answer out', () => {
  const { text } = carryNote([user('a'), said('TOKEN=x')], '/p', true)
  assert.ok(!text.includes('TOKEN=x') && text.includes('마지막 답은 뺐습니다'))
})

test('a long conversation is cut: the first request and the newest stay', () => {
  const rows = Array.from({ length: 30 }, (_, i) => user(`r${i}.`))
  const { text } = carryNote([...rows, said('', ...Array.from({ length: 40 }, (_, i) => edit(`f${i}.ts`)))], '/p', false)
  assert.ok(text.includes('- r0.') && text.includes('- r29.') && !text.includes('- r5.'))
  assert.ok(text.includes(`요청 ${30 - ASKS_MAX}개는 뺌`))
  assert.ok(text.includes('- f39.ts') && text.includes(`외 ${40 - FILES_MAX}개`))
  const long = carryNote([user('x'.repeat(ASK_CHARS - 1) + '😀'), said('y'.repeat(ANSWER_CHARS + 9))], '/p', false).text
  assert.ok(long.isWellFormed() && long.length < ASK_CHARS + ANSWER_CHARS + 500)
})

test('a stored note of another shape, or an old one, is none', () => {
  const c = { from: 's', at: 10, first: 'f', text: 't', hasEnded: true, isTold: false }
  assert.deepEqual(parseCarry(c, 11), c)
  assert.equal(parseCarry(c, 10 + CARRY_FOR_MS), null)
  for (const v of [undefined, null, 'x', [], { from: 's' }]) assert.equal(parseCarry(v, 0), null)
})

test('the note says once, and only where it is so, that requests were left out', () => {
  const asks = n => Array.from({ length: n }, (_, i) => user(`r${i}.`))
  assert.ok(!carryNote(asks(ASKS_MAX), '/p', false).text.includes('뺌'))
  assert.equal(carryNote(asks(ASKS_MAX + 1), '/p', false).text.split('뺌').length, 2)
  for (const key of ['from', 'first', 'text', 'at']) assert.equal(parseCarry({ from: 's', at: 10, first: 'f', text: 't', [key]: undefined }, 11), null, key)
})
