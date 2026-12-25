// The subagent model list (mod/hooks/models.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { costText, findModel, firstCost, modelName, parseModelId, parseModels, priceText, takesPick } from '../hooks/models.ts'

const claude = ['/v1/gateway/chat/completions/', '/v1/gateway/claude/v1/messages/']
const row = (id, input, output, created = 1, more = {}) => ({ id, type: 'llm', created, endpoints: claude, pricing: { input, output }, ...more })
const answer = JSON.stringify({ data: [
  row('claude-opus-5-6', 4, 20, 9), row('claude-sonnet-5-5', 2, 10, 5), row('claude-sonnet-5-6', 2, 10, 8), row('claude-haiku-4-5-20251001', 1, 5), row('claude-haiku-5-5', 0.1, 0.5),
  row('claude-new-1', undefined, undefined), row('gpt-6-luna', 0.1, 0.5, 1, { endpoints: ['/v1/gateway/responses/'] }), row('claude-audio-1', 1, 1, 1, { type: 'audio' }), { id: 7 }, null,
] })

test('only what Claude Code can run, cheapest first and newer before older', () => {
  assert.deepEqual(parseModels(answer).map(m => m.name), ['Haiku 5.5', 'Haiku 4.5', 'Sonnet 5.6', 'Sonnet 5.5', 'Opus 5.6', 'New 1'])
  assert.deepEqual(parseModels(answer).map(priceText).slice(0, 2), ['0.1/0.5', '1/5'])
  assert.equal(priceText(parseModels(answer).at(-1)), '')
  assert.deepEqual(parseModels('{"data":{}}'), [])
})

test('a model is found by its id or its name', () => {
  const list = parseModels(answer)
  for (const typed of ['claude-haiku-4-5-20251001', 'haiku 4.5', 'Haiku-4-5', 'claude-haiku-4-5']) assert.equal(findModel(typed, list)?.id, 'claude-haiku-4-5-20251001', typed)
  for (const typed of ['haiku', 'gpt-6-luna', '']) assert.equal(findModel(typed, list), undefined, typed)
  assert.equal(modelName('claude-fable-5'), 'Fable 5')
  assert.equal(parseModelId('subagents'), undefined)
  assert.equal(parseModelId('claude-x y'), undefined)
})

test('a pick goes only to agents that surely name no model', () => {
  const engine = { plugin: 'engine' }
  assert.ok(takesPick({ subagentType: 'general-purpose', provider: engine }, 'bazehop:reader'))
  assert.ok(takesPick({ subagentType: 'bazehop:reader', provider: { plugin: 'bazehop' } }, 'bazehop:reader'))
  assert.ok(!takesPick({ subagentType: 'general-purpose', provider: engine, model: 'opus' }, 'bazehop:reader'))
  assert.ok(!takesPick({ subagentType: 'mine', provider: { plugin: 'user' } }, 'bazehop:reader'))
  assert.ok(!takesPick({ subagentType: 'mine' }, 'bazehop:reader'))
})

test('a first request is asked about when it takes much', () => {
  const opus = { id: 'o', name: 'Opus', input: 4, output: 20, cacheWrite: 5, cacheWrite1h: 8 }
  const haiku = { id: 'h', name: 'Haiku', input: 0.1, output: 0.5, cacheWrite: 0.125, cacheWrite1h: 0.2 }
  const real = firstCost(324_000, opus)
  assert.ok(real.low < 2105 && 2105 < real.high)
  assert.equal(costText(real), '대화가 깁니다(약 32만 토큰). 첫 요청에 약 1,620~2,592크레딧이 듭니다.')
  assert.equal(firstCost(30_000, opus), null)
  assert.equal(firstCost(900_000, haiku), null)
  assert.equal(firstCost(undefined, opus), null)
  assert.equal(firstCost(50_000, undefined), null)
  assert.deepEqual(firstCost(200_000, undefined), { tokens: 200_000, low: null, high: null })
  assert.deepEqual(firstCost(200_000, { ...opus, cacheWrite: null, cacheWrite1h: null }), { tokens: 200_000, low: 1000, high: 1600 })
})

test('a model of another kind or without the Claude path is not offered, and one without a price shows none', () => {
  const row = (id, more) => ({ id, type: 'llm', endpoints: ['/v1/gateway/claude/v1/messages/'], ...more })
  const list = parseModels(JSON.stringify({ data: [row('claude-a-1', { type: 'image' }), row('claude-b-1', { endpoints: null }), row('claude-c-1', { endpoints: ['/other/'] }), row('claude-d-1', { pricing: { input: 1, output: 'x' } })] }))
  assert.deepEqual(list.map(m => m.id), ['claude-d-1'])
  assert.equal(priceText(list[0]), '')
  assert.ok(!costText({ tokens: 200000, low: 5, high: null }).includes('null'))
})
