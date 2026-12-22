// End-to-end check of the bazehop mod against two local fake servers: one
// stands for the personal Anthropic API, one for the Ajou gateway. Nothing
// leaves this machine.
//
//   CLAUDE_BIN=<Claude Code 2.1.334+ binary> node mod/test/e2e.mjs
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const MOD = join(dirname(fileURLToPath(import.meta.url)), '..')
const BIN = process.env.CLAUDE_BIN
if (!BIN) throw new Error('set CLAUDE_BIN to a Claude Code 2.1.334+ binary')
const PERSONAL_TOKEN = 'PERSONAL_TOKEN_SECRET'
const AJOU_KEY = 'AJOU_TEST_KEY'
const PRIVATE_LABEL = "(user's private global instructions for all projects)"
const COMMON_RULE = 'COMMON_BAZE_RULE_7f3'
const PROJECT_RULE = 'PROJECT_BAZE_RULE_9c1'
const GLOBAL_SECRET = 'GLOBAL_CLAUDE_MD_SECRET_2b8'
const MAIN_SECRET = 'MAIN_CONVERSATION_SECRET_5d4'
const AGENT_TASK = 'SUBAGENT_TASK_a61'

/** An answer of `text`, or with `inputs` one that calls `tool` with each. */
function sse(res, text, inputs = [], tool = 'Agent') {
  const calls = inputs.flatMap((input, i) => [
    { type: 'content_block_start', index: i + 1, content_block: { type: 'tool_use', id: `toolu_${Date.now()}_${i}`, name: tool, input: {} } },
    { type: 'content_block_delta', index: i + 1, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) } },
    { type: 'content_block_stop', index: i + 1 },
  ])
  const ev = [
    { type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'x', content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
    { type: 'content_block_stop', index: 0 },
    ...calls,
    { type: 'message_delta', delta: { stop_reason: calls.length ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ]
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  for (const e of ev) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)
  res.end()
}

function server(name, answer) {
  const log = []
  const s = http.createServer((req, res) => {
    let body = ''
    req.on('data', d => (body += d))
    req.on('end', () => {
      if (req.url.includes('/credits')) {
        res.writeHead(200, { 'content-type': 'application/json' })
        return res.end(JSON.stringify({ total: { remaining: answer.balance ?? 5000 } }))
      }
      if (!req.url.includes('/messages') || req.url.includes('count_tokens')) {
        res.writeHead(200, { 'content-type': 'application/json' })
        return res.end('{"input_tokens":1,"data":[]}')
      }
      log.push({ url: req.url, headers: req.headers, body })
      const status = answer.status ?? 200
      if (status !== 200) {
        res.writeHead(status, { 'content-type': 'application/json' })
        return res.end(JSON.stringify({ detail: { code: status, message: `fake ${status}` } }))
      }
      const spawns = body.includes(MAIN_SECRET) && !answer.spawned ? answer.spawns : undefined
      if (spawns) answer.spawned = true
      if (answer.reads && body.includes(AGENT_TASK) && !body.includes('tool_result')) return sse(res, '', [{ file_path: answer.reads }], 'Read')
      sse(res, `FROM_${name}`, spawns)
    })
  })
  return new Promise(ok => s.listen(0, '127.0.0.1', () => ok({ log, url: `http://127.0.0.1:${s.address().port}`, close: () => s.close() })))
}

function run(prompts, env) {
  const cwd = mkdtempSync(join(tmpdir(), 'bhop-e2e-'))
  writeFileSync(join(cwd, 'baze.md'), `- ${PROJECT_RULE}
`)
  const line = p => JSON.stringify({ type: 'user', message: { role: 'user', content: p } }) + '\n'
  return new Promise(ok => {
    const child = spawn(BIN, ['--plugin-dir', MOD, '--model', 'claude-haiku-5-5', '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'], { cwd, env })
    const results = []
    let buf = ''
    // One prompt at a time: the next goes once the last one's result is out,
    // so queued prompts are not folded into one turn.
    const send = () => (results.length < prompts.length ? child.stdin.write(line(prompts[results.length])) : child.stdin.end())
    child.stdout.on('data', d => {
      buf += d
      let nl
      while ((nl = buf.indexOf('\n')) !== -1) {
        const l = buf.slice(0, nl)
        buf = buf.slice(nl + 1)
        let m
        try { m = JSON.parse(l) } catch { continue }
        if (m.type === 'result') {
          results.push(m.result)
          send()
        }
      }
    })
    child.stderr.on('data', () => {})
    send()
    const kill = setTimeout(() => child.kill(), 90_000)
    child.on('exit', code => {
      clearTimeout(kill)
      ok({ code, results })
    })
  })
}

const checks = []
const check = (name, ok, extra = '') => checks.push({ name, ok, extra })

const bhopDir = mkdtempSync(join(tmpdir(), 'bhop-e2e-home-'))
writeFileSync(join(bhopDir, 'baze.md'), `- ${COMMON_RULE}
`)

async function scenario(label, gwAnswer, prompts, personalAnswer = {}) {
  // A config folder of its own: the saved mode must not reach the person's.
  const config = mkdtempSync(join(tmpdir(), 'bhop-e2e-config-'))
  writeFileSync(join(config, 'CLAUDE.md'), `- ${GLOBAL_SECRET}\n`)
  const personal = await server('personal', personalAnswer)
  const gw = await server('ajou', gwAnswer)
  const env = { ...process.env }
  for (const k of Object.keys(env)) if (/^(ANTHROPIC|CLAUDE)/.test(k)) delete env[k]
  Object.assign(env, {
    ANTHROPIC_BASE_URL: personal.url,
    ANTHROPIC_AUTH_TOKEN: PERSONAL_TOKEN,
    BAZE_API_KEY: AJOU_KEY,
    BAZE_API_BASE: gw.url,
    BHOP_DIR: bhopDir,
    CLAUDE_CONFIG_DIR: config,
  })
  const r = await run(prompts, env)
  personal.close()
  gw.close()
  return { label, ...r, personal: personal.log, gw: gw.log }
}

function noLeak(s, req) {
  const raw = JSON.stringify(req.headers) + req.body
  check(`${s}: gateway never sees the personal token`, !raw.includes(PERSONAL_TOKEN))
  check(`${s}: gateway gets the Ajou key`, req.headers.authorization === `Bearer ${AJOU_KEY}`)
  const body = JSON.parse(req.body)
  check(`${s}: no metadata (account ids)`, body.metadata === undefined)
  check(`${s}: no private CLAUDE.md sections`, !req.body.includes(PRIVATE_LABEL) && !req.body.includes(GLOBAL_SECRET))
  check(`${s}: body not gzipped`, !req.headers['content-encoding'])
}

// Scenarios share nothing, so a few run at once.
const AT_ONCE = 4
const jobs = []
const job = fn => jobs.push(fn)

// 1. off by default: everything to the personal account
job(async () => {
  const r = await scenario('off', {}, ['hi'])
  check('off: answered by personal', r.results[0] === 'FROM_personal', r.results[0])
  check('off: gateway untouched', r.gw.length === 0)
  check('off: personal never gets baze.md', r.personal.every(q => !q.body.includes(COMMON_RULE) && !q.body.includes(PROJECT_RULE)))
})
// 2. on: to the gateway, scrubbed
job(async () => {
  const r = await scenario('on', {}, ['/bhop on', 'hi', '/bhop status'])
  check('on: answered by Ajou', r.results[1] === 'FROM_ajou', JSON.stringify(r.results))
  check('on: status lists both baze.md files', /공통 ✓ · 프로젝트 ✓/.test(r.results[2] ?? ''), r.results[2])
  check('on: personal untouched', r.personal.length === 0, `${r.personal.length} requests`)
  if (r.gw[0]) {
    noLeak('on', r.gw[0])
    const system = JSON.stringify(JSON.parse(r.gw[0].body).system)
    check('on: common baze.md sent', system.includes(COMMON_RULE))
    check('on: project baze.md sent', system.includes(PROJECT_RULE))
    check('on: common before project', system.indexOf(COMMON_RULE) < system.indexOf(PROJECT_RULE))
  }
  else check('on: gateway got a request', false)
})
// 3. 402: same request to personal, then stays personal
job(async () => {
  const r = await scenario('402', { status: 402, balance: 0 }, ['/bhop on', 'one', 'two'])
  check('402: first prompt answered by personal', r.results[1] === 'FROM_personal', JSON.stringify(r.results))
  check('402: second prompt answered by personal', r.results[2] === 'FROM_personal', JSON.stringify(r.results) + ' personal=' + r.personal.length)
  check('402: gateway tried once only', r.gw.length === 1, `${r.gw.length} requests`)
  check('402: personal never gets baze.md', r.personal.every(q => !q.body.includes(COMMON_RULE) && !q.body.includes(PROJECT_RULE)))
})
// 4. 400 (filter): not handed to personal
job(async () => {
  const r = await scenario('400', { status: 400 }, ['/bhop on', 'hi'])
  check('400: personal untouched', r.personal.length === 0, `${r.personal.length} requests`)
})
// 5. subagents: only the subagents' own requests reach the gateway
job(async () => {
  const agent = n => ({ description: `probe ${n}`, prompt: `${AGENT_TASK} ${n}`, subagent_type: 'general-purpose' })
  const prompts = ['/bhop mode subagents', '/bhop on', MAIN_SECRET, '/compact', 'after']
  const isAgent = q => q.headers['x-claude-code-agent-id'] !== undefined
  job(async () => {
    const r = await scenario('subagents', {}, prompts, { spawns: [agent(1), agent(2), agent(3)] })
    const ids = new Set(r.gw.map(q => q.headers['x-claude-code-agent-id']))
    check('subagents: all three go to Ajou', ids.size === 3 && r.gw.every(isAgent), `${ids.size} agents, ${r.gw.length} requests`)
    check('subagents: main stays personal', r.personal.some(q => q.body.includes(MAIN_SECRET)) && r.results.at(-1) === 'FROM_personal', JSON.stringify(r.results))
    check('subagents: no subagent request goes to personal', !r.personal.some(q => isAgent(q) && !q.body.includes(MAIN_SECRET)))
    check('subagents: the main conversation never reaches Ajou', !r.gw.some(q => q.body.includes(MAIN_SECRET)))
    check('subagents: baze.md goes to the subagents only', r.gw.every(q => q.body.includes(COMMON_RULE)) && !r.personal.some(q => q.body.includes(COMMON_RULE)))
    if (r.gw[0]) noLeak('subagents', r.gw[0])
  })
  job(async () => {
    const r = await scenario('subagents guard', { reads: '/proj/.env' }, prompts, { spawns: [agent(1)] })
    check('subagents: a subagent may not read a blocked path', r.gw.some(q => q.body.includes('차단 경로(.env)')), `${r.gw.length} requests`)
  })
  job(async () => {
    const r = await scenario('fork', {}, prompts, { spawns: [{ description: 'probe', prompt: AGENT_TASK, subagent_type: 'fork' }] })
    check('subagents: a fork, a copy of the main conversation, stays personal', r.gw.length === 0, `${r.gw.length} requests`)
    check('subagents: the fork did run', r.personal.some(isAgent))
  })
  job(async () => {
    const r = await scenario('subagents 402', { status: 402, balance: 0 }, prompts, { spawns: [agent(1)] })
    check('subagents: 402 hands the subagent to personal', r.gw.length === 1 && r.personal.some(isAgent), `${r.gw.length} requests`)
  })
})
// 6. subagents-auto: main is told once to delegate, and told again when it ends
job(async () => {
  const START = '이 모드를 고른 것은 서브에이전트를 쓰라는'
  const END = '안내가 끝났습니다'
  const count = (q, s) => q.body.split(s).length - 1
  const main = r => r.personal.filter(q => q.headers['x-claude-code-agent-id'] === undefined)
  const last = r => main(r).at(-1)
  job(async () => {
    const r = await scenario('auto', {}, ['/bhop mode subagents-auto', '/bhop on', 'one', 'two'])
    check('auto: the first turn has the guide', main(r).length > 0 && count(main(r)[0], START) === 1)
    check('auto: the second turn has it once, not twice', count(last(r), START) === 1, `${count(last(r), START)}`)
    check('auto: main stays personal', r.gw.length === 0, `${r.gw.length} requests`)
    check('auto: the first turn may use the reader', main(r)[0]?.body.split('bazehop:reader').length > 2)
  })
  job(async () => {
    const reader = { description: 'probe', prompt: AGENT_TASK, subagent_type: 'bazehop:reader' }
    const r = await scenario('auto reader', {}, ['/bhop mode subagents-auto', '/bhop on', MAIN_SECRET], { spawns: [reader] })
    const q = r.gw[0]
    check('auto: the reader goes to Ajou', q !== undefined && !r.gw.some(x => x.body.includes(MAIN_SECRET)), `${r.gw.length} requests`)
    if (q) {
      const body = JSON.parse(q.body)
      check('auto: the reader only reads', body.tools.map(t => t.name).sort().join() === 'Glob,Grep,Read', body.tools.map(t => t.name).join())
      check('auto: the reader runs on Haiku', /haiku/.test(body.model), body.model)
      check('auto: the reader stays light', q.body.length < 20_000, `${q.body.length} bytes`)
      noLeak('auto reader', q)
    }
  })
  job(async () => {
    const r = await scenario('auto off', {}, ['/bhop mode subagents-auto', '/bhop on', 'one', '/bhop off', 'two', 'three'])
    check('auto: off takes the guide back once', count(last(r), END) === 1, `${count(last(r), END)}`)
  })
  job(async () => {
    const r = await scenario('auto compact', {}, ['/bhop mode subagents-auto', '/bhop on', 'one', '/compact', 'two'])
    check('auto: the guide is there after a compaction', count(last(r), START) === 1 && !last(r).body.includes('"one"'), `${count(last(r), START)}`)
  })
  job(async () => {
    const agent = { description: 'probe', prompt: AGENT_TASK, subagent_type: 'general-purpose' }
    const r = await scenario('auto 402', { status: 402, balance: 0 }, ['/bhop mode subagents-auto', '/bhop on', MAIN_SECRET, 'two'], { spawns: [agent] })
    check('auto: no credit left takes the guide back', count(last(r), END) === 1, `${count(last(r), END)}`)
  })
  job(async () => {
    const r = await scenario('not auto', {}, ['/bhop mode subagents', '/bhop on', 'one'])
    check('subagents: no guide, no reader', main(r).length > 0 && !main(r).some(q => q.body.includes(START) || q.body.includes('bazehop:reader')))
  })
})

async function worker() {
  for (let fn; (fn = jobs.shift()); ) await fn()
}
await Promise.all(Array.from({ length: AT_ONCE }, worker))

let failed = 0
for (const c of checks) {
  if (!c.ok) failed++
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok || !c.extra ? '' : `  (${c.extra})`}`)
}
console.log(`${checks.length - failed}/${checks.length} passed`)
process.exit(failed ? 1 : 0)
