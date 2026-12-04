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

function sse(res, text) {
  const ev = [
    { type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'x', content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } },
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
      sse(res, `FROM_${name}`)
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

async function scenario(label, gwAnswer, prompts) {
  const personal = await server('personal', {})
  const gw = await server('ajou', gwAnswer)
  const env = { ...process.env }
  for (const k of Object.keys(env)) if (/^(ANTHROPIC|CLAUDE)/.test(k)) delete env[k]
  Object.assign(env, {
    ANTHROPIC_BASE_URL: personal.url,
    ANTHROPIC_AUTH_TOKEN: PERSONAL_TOKEN,
    BAZE_API_KEY: AJOU_KEY,
    BAZE_API_BASE: gw.url,
    BHOP_DIR: bhopDir,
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
  check(`${s}: no private CLAUDE.md sections`, !req.body.includes(PRIVATE_LABEL))
  check(`${s}: body not gzipped`, !req.headers['content-encoding'])
}

// 1. off by default: everything to the personal account
{
  const r = await scenario('off', {}, ['hi'])
  check('off: answered by personal', r.results[0] === 'FROM_personal', r.results[0])
  check('off: gateway untouched', r.gw.length === 0)
  check('off: personal never gets baze.md', r.personal.every(q => !q.body.includes(COMMON_RULE) && !q.body.includes(PROJECT_RULE)))
}
// 2. on: to the gateway, scrubbed
{
  const r = await scenario('on', {}, ['/bhop on', 'hi', '/bhop status'])
  check('on: answered by Ajou', r.results[1] === 'FROM_ajou', JSON.stringify(r.results))
  check('on: status lists both baze.md files', /공통 있음.*프로젝트 있음/.test(r.results[2] ?? ''), r.results[2])
  check('on: personal untouched', r.personal.length === 0, `${r.personal.length} requests`)
  if (r.gw[0]) {
    noLeak('on', r.gw[0])
    const system = JSON.stringify(JSON.parse(r.gw[0].body).system)
    check('on: common baze.md sent', system.includes(COMMON_RULE))
    check('on: project baze.md sent', system.includes(PROJECT_RULE))
    check('on: common before project', system.indexOf(COMMON_RULE) < system.indexOf(PROJECT_RULE))
  }
  else check('on: gateway got a request', false)
}
// 3. 402: same request to personal, then stays personal
{
  const r = await scenario('402', { status: 402, balance: 0 }, ['/bhop on', 'one', 'two'])
  check('402: first prompt answered by personal', r.results[1] === 'FROM_personal', JSON.stringify(r.results))
  check('402: second prompt answered by personal', r.results[2] === 'FROM_personal', JSON.stringify(r.results) + ' personal=' + r.personal.length)
  check('402: gateway tried once only', r.gw.length === 1, `${r.gw.length} requests`)
  check('402: personal never gets baze.md', r.personal.every(q => !q.body.includes(COMMON_RULE) && !q.body.includes(PROJECT_RULE)))
}
// 4. 400 (filter): not handed to personal
{
  const r = await scenario('400', { status: 400 }, ['/bhop on', 'hi'])
  check('400: personal untouched', r.personal.length === 0, `${r.personal.length} requests`)
}

let failed = 0
for (const c of checks) {
  if (!c.ok) failed++
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok || !c.extra ? '' : `  (${c.extra})`}`)
}
console.log(`${checks.length - failed}/${checks.length} passed`)
process.exit(failed ? 1 : 0)
