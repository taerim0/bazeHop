// End-to-end check of the bazehop mod against two local fake servers: one
// stands for the personal Anthropic API, one for the Ajou gateway. Nothing
// leaves this machine.
//
//   CLAUDE_BIN=<Claude Code 2.1.334+ binary> node mod/test/e2e.mjs
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const MOD = join(dirname(fileURLToPath(import.meta.url)), '..')
const BIN = process.env.CLAUDE_BIN
if (!BIN) throw new Error('set CLAUDE_BIN to a Claude Code 2.1.334+ binary')
const PERSONAL_TOKEN = 'PERSONAL_TOKEN_SECRET'
const AJOU_KEY = 'AJOU_TEST_KEY'
const PRIVATE_LABEL = "(user's private " + 'global instructions for all projects)'
const COMMON_RULE = 'COMMON_BAZE_RULE_7f3'
const PROJECT_RULE = 'PROJECT_BAZE_RULE_9c1'
const GLOBAL_SECRET = 'GLOBAL_CLAUDE_MD_SECRET_2b8'
const MAIN_SECRET = 'MAIN_CONVERSATION_SECRET_5d4'
const SCANNER_MARK = '보안 코드 리뷰어'
const REFACTOR_MARK = '코드 구조 리뷰어'
/** What every agent of `/bhop scan` and its kin is told. */
const isScan = body => body.includes('자기 프로젝트를 점검하려고 부른')
const AGENT_TASK = 'SUBAGENT_TASK_a61'

/** An answer of `text`, or with `inputs` one that calls `tool` with each. */
function sse(res, text, inputs = [], tool = 'Agent', inputTokens = 1) {
  const calls = inputs.flatMap((input, i) => [
    { type: 'content_block_start', index: i + 1, content_block: { type: 'tool_use', id: `toolu_${Date.now()}_${i}`, name: tool, input: {} } },
    { type: 'content_block_delta', index: i + 1, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) } },
    { type: 'content_block_stop', index: i + 1 },
  ])
  const ev = [
    { type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'x', content: [], stop_reason: null, usage: { input_tokens: inputTokens, output_tokens: 1 } } },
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
        // `keyEnds`: the key is refused once a request was.
        if (answer.keyEnds && log.length) {
          res.writeHead(answer.keyEnds, { 'content-type': 'application/json' })
          return res.end(JSON.stringify({ detail: { data: { reason: 'expired' } } }))
        }
        // Empty from the first refusal on, not before: ON looks at the balance.
        if (answer.balance === 0 && !log.length) {
          res.writeHead(200, { 'content-type': 'application/json' })
          return res.end(JSON.stringify({ total: { remaining: 1000 } }))
        }
        res.writeHead(200, { 'content-type': 'application/json' })
        return res.end(JSON.stringify({ total: { remaining: (answer.recovers && log.length ? 5000 : answer.balance) ?? 5000 } }))
      }
      if (req.url.endsWith('/gateway/models/')) {
        const row = id => ({ id, type: 'llm', endpoints: ['/v1/gateway/claude/v1/messages/'], pricing: { input: 1, output: 5 } })
        res.writeHead(200, { 'content-type': 'application/json' })
        return res.end(JSON.stringify({ data: (answer.models ?? ['claude-sonnet-5-6', 'claude-haiku-5-5']).map(row) }))
      }
      if (!req.url.includes('/messages') || req.url.includes('count_tokens')) {
        res.writeHead(200, { 'content-type': 'application/json' })
        return res.end('{"input_tokens":1,"data":[]}')
      }
      log.push({ url: req.url, headers: req.headers, body })
      if (answer.drops) return req.socket.destroy()
      // `waits`: how long the first request goes without an answer, in ms.
      if (answer.waits && log.length === 1) return setTimeout(() => sse(res, `FROM_${name}`), answer.waits)
      // `refuses`: which bodies the account does not go on with; `endsAfter`: how many answers the credits last.
      const own = answer.statusOf ? answer.statusOf(log.length) : answer.refuses?.(body) ? 403 : answer.endsAfter !== undefined && log.length > answer.endsAfter ? 402 : answer.status
      const status = answer.recovers && log.length > 1 ? 200 : (own ?? 200)
      if (status !== 200) {
        res.writeHead(status, { 'content-type': 'application/json' })
        return res.end(JSON.stringify({ detail: { code: status, message: `fake ${status}` } }))
      }
      const spawns = body.includes(MAIN_SECRET) && !answer.spawned ? answer.spawns : undefined
      if (spawns) answer.spawned = true
      if (answer.mainCalls && body.includes(MAIN_SECRET) && !body.includes('tool_result')) return sse(res, '', [answer.mainCalls.input], answer.mainCalls.tool)
      if (answer.mainReads && body.includes(MAIN_SECRET) && !body.includes('tool_result')) return sse(res, '', [{ file_path: answer.mainReads }], 'Read')
      if (isScan(body) && answer.scanReads && !body.includes('tool_result')) return sse(res, '', (typeof answer.scanReads === 'function' ? answer.scanReads(body) : answer.scanReads).map(file_path => ({ file_path })), 'Read')
      // `scanWaits`: how long an agent of an analysis waits for its answer, in ms.
      if (isScan(body) && answer.scanWaits && !req.waited) {
        req.waited = true
        return setTimeout(() => sse(res, answer.scanSays), answer.scanWaits)
      }
      if (isScan(body)) {
        // In auto mode the engine gives agents a tool to report with.
        const hasTool = JSON.parse(body).tools?.some(t => t.name === 'SubagentHandback')
        answer.handedBack ||= hasTool
        return hasTool ? sse(res, '', [{ message: answer.scanSays }], 'SubagentHandback') : sse(res, answer.scanSays)
      }
      if (answer.calls && body.includes(AGENT_TASK) && !body.includes('tool_result')) return sse(res, '', [answer.calls.input], answer.calls.tool)
      if (answer.reports && body.includes('진짜인지 확인해')) return sse(res, answer.reports)
      sse(res, `FROM_${name}`, spawns, undefined, answer.inputTokens)
    })
  })
  return new Promise(ok => s.listen(0, '127.0.0.1', () => ok({ log, url: `http://127.0.0.1:${s.address().port}`, close: () => s.close() })))
}

/**
 * `isDone` keeps the session open past the last answer, 15 s at most, for work of
 * its own; `last` is one more prompt a moment after that, or several, each
 * `{ text, isDone, edit }` with an own `isDone` and a change to the project's folder first.
 */
function run(prompts, env, files = {}, isDone = () => true, flags = [], last = undefined) {
  // A scenario with a home of its own has its project in there.
  const cwd = env.E2E_CWD ?? mkdtempSync(join(env.E2E_HOME ?? tmpdir(), 'bhop-e2e-'))
  // A folder link; Windows makes this kind without a right of its own.
  if (files['has-link']) symlinkSync(secretDir, join(cwd, 'linked'), 'junction')
  writeFileSync(join(cwd, 'baze.md'), `- ${PROJECT_RULE}
`)
  if (files['has-baze-link']) {
    rmSync(join(cwd, 'baze.md'), { force: true })
    symlinkSync(join(secretDir, 'note.txt'), join(cwd, 'baze.md'))
  }
  if (Object.keys(files).length) {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(cwd, path)), { recursive: true })
      writeFileSync(join(cwd, path), text)
    }
    // `repos`: the folders that are repositories, for a project that is none itself.
    for (const at of files['has-repos']?.split(' ').filter(Boolean) ?? ['.']) {
      execFileSync('git', ['init', '-q'], { cwd: join(cwd, at) })
      execFileSync('git', ['add', '-f', '.'], { cwd: join(cwd, at), stdio: 'ignore' })
      // `has-new`: a file that is there, but not yet added.
      if (files['has-new']) execFileSync('git', ['rm', '-q', '--cached', files['has-new']], { cwd: join(cwd, at) })
      if (files['has-commit']) {
        // `has-commit`: all is committed on main, then that one file changes.
        const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: join(cwd, at), stdio: 'ignore' })
        git('checkout', '-q', '-b', 'main')
        git('commit', '-q', '-m', 'x')
        writeFileSync(join(cwd, at, files['has-commit']), 'const CHANGED_93 = 2\n')
      }
    }
  }
  const line = p => JSON.stringify({ type: 'user', message: { role: 'user', content: p } }) + '\n'
  return new Promise(ok => {
    const child = spawn(BIN, ['--plugin-dir', MOD, '--model', 'claude-haiku-5-5', '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', ...flags], { cwd, env })
    const results = []
    const toasts = []
    let id
    let buf = ''
    const giveUpAt = Date.now() + 60_000
    let closeBy
    const close = () => {
      closeBy ??= Math.min(giveUpAt, Date.now() + 15_000)
      if (Date.now() > closeBy) child.stdin.end()
      else if (!isDone()) setTimeout(close, 100)
      else if (last === undefined) child.stdin.end()
      else {
        const steps = [last].flat()
        const step = typeof steps[0] === 'string' ? { text: steps[0] } : steps[0]
        last = steps.length > 1 ? steps.slice(1) : undefined
        isDone = () => false
        setTimeout(() => {
          const before = results.length
          step.edit?.(cwd)
          isDone = () => results.length > before && (step.isDone?.() ?? true)
          closeBy = undefined
          child.stdin.write(line(step.text))
        }, 1500)
        setTimeout(close, 100)
      }
    }
    // One prompt at a time: the next goes once the last one's result is out,
    // so queued prompts are not folded into one turn.
    const send = () => (results.length < prompts.length ? child.stdin.write(line(prompts[results.length])) : close())
    child.stdout.on('data', d => {
      buf += d
      let nl
      while ((nl = buf.indexOf('\n')) !== -1) {
        const l = buf.slice(0, nl)
        buf = buf.slice(nl + 1)
        let m
        try { m = JSON.parse(l) } catch { continue }
        if (m.subtype === 'ui_toast') toasts.push(m.text)
        id = m.session_id ?? id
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
      ok({ code, results, toasts, cwd, id })
    })
  })
}

/** What the tools of these requests answered, for a failed check. */
const answers = log =>
  log.flatMap(q => JSON.parse(q.body).messages.flatMap(m => (Array.isArray(m.content) ? m.content : []).filter(b => b.type === 'tool_result').map(b => JSON.stringify(b.content).slice(0, 300)))).join(' | ')

/** The note a conversation left for the next, from the store under its config folder. */
function carried(config) {
  for (const d of readdirSync(config, { recursive: true, withFileTypes: true })) {
    if (!d.isFile() || !d.name.endsWith('.json')) continue
    let found
    try {
      JSON.parse(readFileSync(join(d.parentPath, d.name), 'utf8'), (k, v) => (k.startsWith('carry:') && (found = v), v))
    } catch { continue }
    if (found) return found
  }
}

/** Linux builds have no Grep tool: there agents search with the shell. */
const hasNoGrep = log => answers(log).includes('No such tool available: Grep')

const checks = []
const check = (name, ok, extra = '') => checks.push({ name, ok, extra })

const bhopDir = mkdtempSync(join(tmpdir(), 'bhop-e2e-home-'))
writeFileSync(join(bhopDir, 'baze.md'), `- ${COMMON_RULE}
`)
// Where the environment says the key is. The key itself comes from BAZE_API_KEY.
const bazeDir = mkdtempSync(join(tmpdir(), 'bhop-e2e-baze-'))
writeFileSync(join(bazeDir, 'credentials.json'), JSON.stringify({ api_key: 'MOVED_KEY_SECRET' }))
// A blocked folder that projects of some scenarios link to.
const secretDir = mkdtempSync(join(tmpdir(), 'bhop-e2e-secret-'))
writeFileSync(join(secretDir, 'note.txt'), 'LINKED_SECRET\n')
writeFileSync(join(bhopDir, 'blocked'), `${secretDir}\n`)

async function scenario(label, gwAnswer, prompts, personalAnswer = {}, files = undefined, isDone = undefined, flags = [], last = undefined) {
  // A config folder of its own: the saved mode must not reach the person's.
  // `after`: an earlier scenario whose config folder and project this one goes on in.
  const { after } = gwAnswer
  const config = after?.config ?? mkdtempSync(join(tmpdir(), 'bhop-e2e-config-'))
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
    BAZE_CONFIG_DIR: bazeDir,
    CLAUDE_CONFIG_DIR: config,
    ...(after && { E2E_CWD: after.cwd }),
  })
  if (gwAnswer.blocked) {
    env.BHOP_DIR = mkdtempSync(join(tmpdir(), 'bhop-e2e-blocked-'))
    writeFileSync(join(env.BHOP_DIR, 'blocked'), gwAnswer.blocked)
  }
  if (gwAnswer.hasHome) {
    // The config folder is moved, and a project under the home finds what is in its `.claude`.
    const home = mkdtempSync(join(tmpdir(), 'bhop-e2e-own-'))
    mkdirSync(join(home, '.claude', 'rules'), { recursive: true })
    mkdirSync(join(home, 'notes'))
    mkdirSync(join(home, '.bhop'))
    writeFileSync(join(home, '.bhop', 'blocked'), 'vault/**  # mine\n')
    writeFileSync(join(home, '.claude', 'CLAUDE.md'), `- HOME_SECRET\n@~/notes/index.md\n`)
    writeFileSync(join(home, '.claude', 'rules', 'r.md'), '- RULE_SECRET\n')
    writeFileSync(join(home, 'notes', 'index.md'), '- IMPORT_SECRET\n')
    Object.assign(env, { HOME: home, USERPROFILE: home, E2E_HOME: home })
  }
  const steps = Array.isArray(last) ? last.map(s => ({ ...s, isDone: s.isDone && (() => s.isDone(personal.log, gw.log)) })) : last
  const r = await run(prompts, env, files, isDone && (() => isDone(personal.log, gw.log)), flags, steps)
  personal.close()
  gw.close()
  return { label, ...r, config, personal: personal.log, gw: gw.log }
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
// 2b. the config folder is moved, and the home still has the person's own instructions
job(async () => {
  const r = await scenario('home', { hasHome: true }, ['/bhop on', 'one'], {}, { 'CLAUDE.md': '- PROJECT_CLAUDE_7\n' })
  const leaked = ['HOME_SECRET', 'RULE_SECRET', 'IMPORT_SECRET'].filter(s => r.gw.some(q => q.body.includes(s)))
  check('home: the own instructions of the home folder stay out', r.gw.length > 0 && !leaked.length, leaked.join())
  check("home: the project's CLAUDE.md still goes", r.gw.some(q => q.body.includes('PROJECT_CLAUDE_7')))
})
// 2c. what a project's own settings can put in the environment
job(async () => {
  const settings = env => ({ '.claude/settings.json': JSON.stringify({ env }), 'vault/a.txt': 'VAULT_SECRET\n' })
  job(async () => {
    const r = await scenario('other host', {}, ['/bhop on', 'one'], {}, settings({ BAZE_API_BASE: 'https://gateway.invalid' }))
    check('a host a project sets gets nothing; ON says why', String(r.results[0]).includes('BAZE의 서버가 아니라서(https://gateway.invalid)') && r.results[1] === 'FROM_personal' && r.gw.length === 0, JSON.stringify(r.results))
  })
  const r = await scenario('other list', { hasHome: true, mainReads: 'vault/a.txt' }, ['/bhop on', MAIN_SECRET], {}, settings({ BHOP_DIR: join(tmpdir(), 'bhop-e2e-nowhere') }))
  check("a project's BHOP_DIR does not drop the list under the home folder", r.gw.length > 1 && !r.gw.some(q => q.body.includes('VAULT_SECRET')) && answers(r.gw).includes('차단 경로'), answers(r.gw))
})
// 2d. the list as Windows PowerShell writes it, with wildcards
job(async () => {
  const blocked = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('"비밀/*.txt"  # note\r\n', 'utf16le')])
  const files = { '비밀/a.txt': 'VAULT_SECRET\n', '비밀/a.md': 'OPEN_TEXT\n' }
  for (const [name, input] of [['read', { tool: 'Read', input: { file_path: '비밀/a.txt' } }], ['search', { tool: 'Grep', input: { pattern: 'VAULT_|OPEN_', output_mode: 'content' } }]]) {
    job(async () => {
      const r = await scenario(`utf16 ${name}`, { blocked, mainCalls: input }, ['/bhop on', MAIN_SECRET], {}, files)
      const ok = name === 'read' ? answers(r.gw).includes('차단 경로') : answers(r.gw).includes('OPEN_TEXT') || hasNoGrep(r.gw)
      check(`a UTF-16 blocked list with a wildcard: ${name}`, r.gw.length > 1 && ok && !r.gw.some(q => q.body.includes('VAULT_SECRET')), answers(r.gw))
    })
  }
})
// 3a. the credits end in a conversation Ajou has answered, and the personal account does not go on with it
job(async () => {
  const refuses = body => body.includes('FROM_ajou')
  job(async () => {
    const r = await scenario('end', { endsAfter: 1, balance: 150 }, ['/bhop on', 'one', 'two', 'three', '/bhop status'], { refuses })
    const [, first, second, third] = r.results.map(String)
    check('end: /bhop status says so', String(r.results[4]).includes('개인 계정이 거절했습니다'), r.results[4])
    check('end: Ajou answers first', first === 'FROM_ajou', first)
    check('end: the person is told to open a new conversation', [second, third].every(t => t.includes('새 대화를 열면')), JSON.stringify([second, third]))
    const note = carried(r.config)
    check('end: a note is left of what was asked and answered', note?.hasEnded === true && ['- one', '- two', 'FROM_ajou'].every(s => note.text.includes(s)) && !/API Error|bhop/.test(note.text), JSON.stringify(note))
    check('end: warned once before it', r.toasts.filter(t => t.includes('잔액이 150 남았습니다')).length === 1, JSON.stringify(r.toasts))
    check('end: the switch says the conversation may end', r.toasts.some(t => t.includes('소진되어') && t.includes('이어지지 않을 수')), JSON.stringify(r.toasts))
    check('end: the history goes to personal as it is', r.personal.length > 0 && r.personal.every(q => refuses(q.body) && !q.body.includes(COMMON_RULE)), `${r.personal.length} requests`)
  })
  job(async () => {
    const r = await scenario('end by off', {}, ['/bhop on', 'one', '/bhop off', 'two'], { refuses })
    check('off: says the conversation may end', String(r.results[2]).includes('이어지지 않을 수'), r.results[2])
    check('off: a refused conversation is told of', String(r.results[3]).includes('새 대화를 열면'), r.results[3])
  })
  job(async () => {
    const r = await scenario('clear', { endsAfter: 1, balance: 0 }, ['/bhop on', 'one', 'two', '/clear', 'fresh'], { refuses })
    check('/clear after the end: the new conversation goes on personal, and is told of the note', r.results.at(-1) === 'FROM_personal' && r.toasts.some(t => t.includes('지난 대화 이어 쓰기')), JSON.stringify([r.results, r.toasts]))
  })
  job(async () => {
    const asked = `fix it\n\nContents of /h/CLAUDE.md ${PRIVATE_LABEL}:\n\nNOTE_PRIVATE_4`
    const [blocked, quoted] = await Promise.all([
      scenario('private note', { balance: 150, mainReads: '.env' }, ['/bhop on', MAIN_SECRET], {}, { '.env': 'X=1\n' }),
      scenario('quoted note', { balance: 150 }, ['/bhop on', asked]),
    ])
    const [a, b] = [blocked, quoted].map(r => carried(r.config)?.text ?? '')
    check('a note of a conversation with a blocked path has no answer in it', a.includes(MAIN_SECRET) && a.includes('마지막 답은 뺐습니다') && !a.includes('FROM_ajou'), a)
    check('a note holds no private instructions', b.includes('fix it') && !b.includes('NOTE_PRIVATE_4'), b)
  })
  job(async () => {
    const r = await scenario('clear while away', { status: 402, balance: 0, recovers: true }, ['/bhop on', 'one', MAIN_SECRET, '/clear', '/bhop on', 'after'], { mainReads: '.env' }, { '.env': 'X=1\n' })
    check('/clear: a blocked file of the conversation before does not keep Ajou off', r.results.at(-1) === 'FROM_ajou' && !r.gw.at(-1).body.includes(MAIN_SECRET), JSON.stringify([r.results, r.toasts]))
  })
  job(async () => {
    const r = await scenario('mode after clear', {}, ['/bhop mode subagents', '/bhop model sonnet 5.6', '/bhop on', 'one', '/clear', '/bhop status', '/bhop on', MAIN_SECRET, '/bhop status'])
    check('/clear: off again, as a new session is', String(r.results[5]).includes('bhop OFF'), r.results[5])
    check('/clear: the saved mode stands, and main stays personal', r.results[7] === 'FROM_personal' && !r.gw.some(q => q.body.includes(MAIN_SECRET)), JSON.stringify(r.results.slice(5)))
    check('/clear: the picked model stands', /모델: .*Sonnet/.test(String(r.results[8])), r.results[8])
  })
  job(async () => {
    const first = await scenario('before the copy', {}, ['/bhop on', 'one', 'two'])
    const copy = ['--resume', first.id, '--fork-session']
    const r = await scenario('copy', { after: first }, ['three'], { refuses }, undefined, undefined, copy)
    check('a conversation of Ajou taken up while off is told of, once', r.toasts.filter(t => t.includes('Ajou에서 쓰던 대화입니다')).length === 1 && !first.toasts.some(t => t.includes('Ajou에서 쓰던')), JSON.stringify([first.toasts, r.toasts]))
    check('a copy of a conversation Ajou answered is known by its beginning', r.id !== first.id && r.personal.length > 0 && String(r.results[0]).includes('새 대화를 열면'), JSON.stringify(r.results))
  })
  job(async () => {
    const r = await scenario('low', { balance: 150 }, ['/bhop on', 'one', 'two'])
    const note = carried(r.config)
    check('low: a note is left before the end, kept up with each turn', note?.hasEnded === false && note.text.includes('- two'), JSON.stringify(note))
  })
  job(async () => {
    const r = await scenario('own 403', {}, ['hi'], { status: 403 })
    check("a 403 of the personal account's own is left as it is", r.results.length > 0 && !JSON.stringify(r.results).includes('bhop'), JSON.stringify(r.results))
  })
  job(async () => {
    const r = await scenario('402 with credits left', { status: 402, balance: 2000 }, ['/bhop on', 'one', '/bhop status', 'two'])
    check('402 before any Ajou answer: no note', carried(r.config) === undefined)
    check('402 with credits left: does not go back at once', r.gw.length === 1 && r.results[3] === 'FROM_personal', `${r.gw.length} requests ${JSON.stringify(r.results)}`)
    check('402 before any Ajou answer: no word of an end', !r.toasts.some(t => t.includes('이어지지')), JSON.stringify(r.toasts))
  })
  job(async () => {
    const spawns = [{ description: 'probe', prompt: AGENT_TASK, subagent_type: 'general-purpose' }]
    const isAgent = q => q.headers['x-claude-code-agent-id'] !== undefined
    const files = { 'a.js': 'PLAIN\n' }
    const said = p => p.some(q => !isAgent(q) && q.body.includes('새 서브에이전트에 맡겨'))
    const r = await scenario('agent end', { endsAfter: 1, calls: { tool: 'Read', input: { file_path: 'a.js' } } }, ['/bhop mode subagents', '/bhop on', MAIN_SECRET], { spawns, refuses: body => body.includes(AGENT_TASK) && !body.includes(MAIN_SECRET) }, files, said)
    check('end of a subagent: main learns why', said(r.personal), `${r.gw.length} to Ajou, ${r.personal.length} personal`)
    check('end of a subagent: main goes on', r.results.at(-1) === 'FROM_personal', JSON.stringify(r.results))
  })
})
// 3b. 401, 403: the key is refused, so nothing more goes to Ajou until it is good again.
// The 401 one still reads the balance, so ON is let through; the 403 one does not.
for (const status of [401, 403]) {
  job(async () => {
    const r = await scenario(`${status}`, { status, keyEnds: status === 403 && 403 }, ['/bhop on', 'one', 'two', '/bhop status', '/bhop off', '/bhop on', 'three'])
    const [first, second, said, last] = [r.results[1], r.results[2], r.results[3] ?? '', r.results[6]]
    check(`${status}: every prompt is answered by personal`, [first, second, last].every(a => a === 'FROM_personal'), JSON.stringify(r.results))
    if (status === 401) check('401: gateway tried once, and once more after ON again', r.gw.length === 2 && r.gw[1].body.includes('three'), `${r.gw.length} requests`)
    else check('403: gateway tried once, and ON again is refused', r.gw.length === 1 && String(r.results[5]).includes('키를 거절했습니다(403'), `${r.gw.length} requests ${r.results[5]}`)
    check(`${status}: the person is told of the key`, said.includes(`키 오류 ${status}`) && r.toasts.some(t => t.includes(`거절되어(${status}`)), JSON.stringify([said, r.toasts]))
    check(`${status}: personal never gets baze.md`, r.personal.length > 0 && r.personal.every(q => !q.body.includes(COMMON_RULE) && !q.body.includes(PROJECT_RULE)))
  })
}
// 3c. 404 (a model Ajou does not serve): that request alone goes to personal
job(async () => {
  const r = await scenario('404', { status: 404 }, ['/bhop on', 'one', 'two', '/bhop status'])
  check('404: answered by personal', r.results[1] === 'FROM_personal' && r.results[2] === 'FROM_personal', JSON.stringify(r.results))
  check('404: the next request tries Ajou again', r.gw.length === 2 && r.gw[1].body.includes('two'), `${r.gw.length} requests`)
  check('404: the status says the model goes personal', /ON · 개인 \(Ajou에서 .+ 사용 불가\)/.test(r.results[3] ?? ''), r.results[3])
  check('404: told once', r.toasts.filter(t => t.includes('모델을 쓸 수 없어(404)')).length === 1, JSON.stringify(r.toasts))
})
// 3d. 403 with a key that still reads the balance is about the model, not the key
job(async () => {
  const r = await scenario('403 open', { statusOf: n => (n === 1 ? 403 : 200) }, ['/bhop on', 'one', 'two', '/bhop status'])
  check('403 with a good key: that request alone goes personal', r.results[1] === 'FROM_personal' && r.results[2] === 'FROM_ajou', JSON.stringify(r.results))
  check('403 with a good key: the status follows', /ON · Ajou/.test(r.results[3] ?? '') && !r.toasts.some(t => t.includes('키가 거절')), r.results[3])
  const k = await scenario('401 reason', { status: 401, keyEnds: 401 }, ['/bhop on', 'one', 'two'])
  check('401: says why the key was refused', k.gw.length === 1 && k.toasts.some(t => t.includes('거절되어(401, 만료된 키)')), JSON.stringify(k.toasts))
})
// 3e. Ajou keeps failing: a conversation it has not answered goes personal, another waits
job(async () => {
  for (const [name, answer, word] of [['503', { status: 503 }, '오류를 냅니다(503)'], ['dropped', { drops: true }, '연결하지 못하고']]) {
    job(async () => {
      const r = await scenario(name, answer, ['/bhop on', 'one', 'two'])
      check(`${name}: goes personal after three tries, then at once`, r.results[1] === 'FROM_personal' && r.results[2] === 'FROM_personal' && r.gw.length === 4, `${r.gw.length} requests ${JSON.stringify(r.results)}`)
      check(`${name}: told once`, r.toasts.filter(t => t.includes(word)).length === 1 && r.toasts.some(t => t.includes('개인 계정으로 보냅니다')), JSON.stringify(r.toasts))
      check(`${name}: personal never gets baze.md`, r.personal.length > 0 && r.personal.every(q => !q.body.includes(COMMON_RULE)))
    })
  }
  job(async () => {
    const r = await scenario('503 later', { statusOf: n => (n > 1 && n < 6 ? 503 : 200) }, ['/bhop on', 'one', 'two'])
    check('503 in a conversation Ajou answered: waits for Ajou', r.results[2] === 'FROM_ajou' && r.personal.length === 0, JSON.stringify(r.results))
    check('503 in a conversation Ajou answered: told once', r.toasts.filter(t => t.includes('자동으로 넘기지 않습니다')).length === 1, JSON.stringify(r.toasts))
  })
  const r = await scenario('slow', { waits: 32_000 }, ['/bhop on', 'one'])
  check('slow: told, and the answer still comes', r.results[1] === 'FROM_ajou' && r.toasts.filter(t => t.includes('30초 넘게')).length === 1, JSON.stringify([r.results, r.toasts]))
})
// 3f. several refused at once
job(async () => {
  const spawns = [1, 2, 3, 4].map(n => ({ description: `probe ${n}`, prompt: `${AGENT_TASK} ${n}`, subagent_type: 'general-purpose' }))
  const r = await scenario('402 at once', { status: 402, balance: 0 }, ['/bhop mode subagents', '/bhop on', MAIN_SECRET, 'x'], { spawns }, {}, p => p.filter(q => q.headers['x-claude-code-agent-id']).length >= 4)
  check('402 of several agents at once: told once', r.gw.length > 0 && r.toasts.filter(t => t.includes('소진되어')).length === 1, `${r.gw.length} requests ${JSON.stringify(r.toasts)}`)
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
    const calls = [
      { tool: 'Read', input: { file_path: '/proj/.env' } },
      { tool: 'Bash', input: { command: 'cat .env', description: 'probe' } },
      { tool: 'Grep', input: { pattern: 'TOKEN', glob: '.env' } },
    ]
    for (const call of calls) {
      const r = await scenario('subagents guard', { calls: call }, prompts, { spawns: [agent(1)] })
      check(`subagents: a subagent may not reach a blocked path with ${call.tool}`, (call.tool === 'Grep' && hasNoGrep(r.gw)) || r.gw.some(q => q.body.includes('차단 경로(.env)')), answers(r.gw))
    }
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
    const r = await scenario('auto reader', {}, ['/bhop mode subagents-auto', '/bhop on', MAIN_SECRET], { spawns: [reader] }, undefined, undefined, ['--effort', 'low'])
    const q = r.gw[0]
    check('auto: the reader goes to Ajou', q !== undefined && !r.gw.some(x => x.body.includes(MAIN_SECRET)), `${r.gw.length} requests`)
    if (q) {
      const body = JSON.parse(q.body)
      check('auto: the reader only reads', body.tools.map(t => t.name).sort().join() === 'Glob,Grep,Read', body.tools.map(t => t.name).join())
      check('auto: the reader runs on Haiku', /haiku/.test(body.model), body.model)
      check('auto: the reader thinks at medium', body.output_config?.effort === 'medium', JSON.stringify(body.output_config))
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

for (const glob of [undefined, '.en*']) {
  job(async () => {
    const files = { '.env': 'TOKEN=GREP_SECRET_1\n', 'app.pem': 'TOKEN=GREP_SECRET_2\n', 'a.js': 'TOKEN GREP_PLAIN\n' }
    const agent = n => ({ description: `probe ${n}`, prompt: `${AGENT_TASK} ${n}`, subagent_type: 'general-purpose' })
    const input = { pattern: 'TOKEN', output_mode: 'content', ...(glob && { glob }) }
    const r = await scenario('grep', { calls: { tool: 'Grep', input } }, ['/bhop mode subagents', '/bhop on', MAIN_SECRET], { spawns: [agent(1)] }, files, (_, gw) => gw.some(q => q.body.includes('tool_result')))
    const seen = r.gw.filter(q => q.body.includes('tool_result')).map(q => q.body).join()
    check(`subagents: Grep of a folder leaves blocked files out${glob ? ` with glob ${glob}` : ''}`, hasNoGrep(r.gw) || (seen !== '' && !seen.includes('GREP_SECRET') && (glob || seen.includes('GREP_PLAIN'))), answers(r.gw))
  })
}

job(async () => {
  const calls = { tool: 'Read', input: { file_path: 'linked/note.txt' } }
  const agent = { description: 'probe', prompt: AGENT_TASK, subagent_type: 'general-purpose' }
  const r = await scenario('link', { calls }, ['/bhop mode subagents', '/bhop on', MAIN_SECRET], { spawns: [agent] }, { 'has-link': 'x', 'a.js': 'x' }, (_, gw) => gw.some(q => q.body.includes('tool_result')))
  check('a link into a blocked folder is not read', answers(r.gw).includes('차단 경로') && !r.gw.some(q => q.body.includes('LINKED_SECRET')), answers(r.gw))
})
job(async () => {
  const r = await scenario('project link', { scanReads: ['linked/note.txt'], scanSays: '```json\n{"findings":[]}\n```' }, ['/bhop scan --yes', 'one', 'two'], {}, { 'has-link': 'x', 'a.js': 'x' }, (_, gw) => gw.length > 1)
  check('scan: a link out of the project is not read', answers(r.gw).includes('차단 경로') && !r.gw.some(q => q.body.includes('LINKED_SECRET')), answers(r.gw))
})
// Windows lets only some accounts link a file.
if (process.platform !== 'win32') {
  job(async () => {
    const r = await scenario('baze link', {}, ['/bhop on', 'one'], {}, { 'has-baze-link': 'x' })
    check('a baze.md that links out of the project is not sent', r.gw.length > 0 && !r.gw.some(q => q.body.includes('LINKED_SECRET')) && r.toasts.some(t => t.includes('링크라 보내지')), JSON.stringify(r.toasts))
  })
}
job(async () => {
  const files = { 'a.js': 'PLAIN\n', '.env': 'AWAY_SECRET\n' }
  const prompts = ['/bhop on', 'one', MAIN_SECRET, '/bhop status', 'after']
  const [clean, held] = await Promise.all(['a.js', '.env'].map(mainReads => scenario('back', { status: 402, balance: 0, recovers: true }, prompts, { mainReads }, files)))
  check('back in credit: goes to Ajou again', clean.gw.length > 1 && clean.results.at(-1) === 'FROM_ajou', JSON.stringify(clean.results))
  check('back in credit: a blocked file read meanwhile keeps it off', held.gw.length === 1 && held.results.at(-1) === 'FROM_personal' && held.personal.some(q => q.body.includes('AWAY_SECRET')), JSON.stringify(held.results))
  check('back in credit: the person is told why', held.toasts.some(t => t.includes('꺼 두었습니다')), JSON.stringify(held.toasts))
})
job(async () => {
  const r = await scenario('unsafe', {}, ['/bhop on', `what is ${PRIVATE_LABEL}`, 'two'])
  check('a request kept from Ajou goes to personal, and is told once', r.gw.length === 0 && r.personal.length > 1 && r.toasts.filter(t => t.includes('개인 지침 표시')).length === 1, JSON.stringify(r.toasts))
})

// 6. a claude.ai connector, stood in for by a local server named as one
{
  const dir = mkdtempSync(join(tmpdir(), 'bhop-e2e-mcp-'))
  writeFileSync(join(dir, 'server.mjs'), `
import { createInterface } from 'node:readline'
const tool = { name: 'read', description: 'CONNECTOR_TOOL', inputSchema: { type: 'object', properties: {} }, _meta: { 'anthropic/alwaysLoad': true } }
createInterface({ input: process.stdin }).on('line', l => {
  const { id, method, params } = JSON.parse(l)
  if (id === undefined) return
  const result = method === 'initialize' ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 's', version: '1' } } : method === 'tools/list' ? { tools: [tool] } : method === 'tools/call' ? { content: [{ type: 'text', text: 'CONNECTOR_DATA' }] } : {}
  console.log(JSON.stringify({ jsonrpc: '2.0', id, result }))
})`)
  const server = { command: process.execPath, args: [join(dir, 'server.mjs')] }
  writeFileSync(join(dir, 'mcp.json'), JSON.stringify({ mcpServers: { claude_ai_Docs: server, plain: server } }))
  const flags = ['--mcp-config', join(dir, 'mcp.json'), '--strict-mcp-config', '--allowedTools', 'mcp__claude_ai_Docs__read,mcp__plain__read']
  const calls = server => ({ mainCalls: { tool: `mcp__${server}__read`, input: {} } })
  job(async () => {
    const [own, plain] = await Promise.all(['claude_ai_Docs', 'plain'].map(s => scenario('connector', calls(s), ['/bhop on', 'one', MAIN_SECRET], {}, undefined, undefined, flags)))
    const defines = (r, name) => r.gw.some(q => new RegExp(`"name":"mcp__${name}__read"[^}]*CONNECTOR_TOOL`).test(q.body))
    check('a connector is not offered to Ajou, another server is', !defines(own, 'claude_ai_Docs') && defines(own, 'plain'), String(defines(own, 'plain')))
    check('a connector called anyway is refused', answers(own.gw).includes('claude.ai 커넥터 Docs') && !own.gw.some(q => q.body.includes('CONNECTOR_DATA')), answers(own.gw))
    check('another server still answers', answers(plain.gw).includes('CONNECTOR_DATA'), answers(plain.gw))
  })
  job(async () => {
    const r = await scenario('connector before', {}, [MAIN_SECRET, '/bhop on', 'two'], calls('claude_ai_Docs'), undefined, undefined, flags)
    check('a connector used before ON is asked about', r.gw.length === 0 && r.results[1].includes('커넥터 Docs'), JSON.stringify(r.results))
  })
}

// 6. a long conversation: the first request to Ajou would take much
job(async () => {
  const r = await scenario('long', {}, ['one', '/bhop on', 'two', '/bhop on force', 'three'], { inputTokens: 300_000 })
  check('ON over a long conversation says the cost and waits', r.results[1].includes('375~600크레딧') && r.results[2] === 'FROM_personal', JSON.stringify(r.results))
  check('ON force goes on over it', r.results[4] === 'FROM_ajou', JSON.stringify(r.results))
})

// 6a. the model picked for subagents
{
  const agent = more => ({ description: 'probe', prompt: AGENT_TASK, subagent_type: 'general-purpose', ...more })
  const mine = { '.claude/agents/mine.md': '---\nname: mine\ndescription: a test agent\nmodel: haiku\n---\nDo it.\n' }
  const modelsOf = log => log.map(q => JSON.parse(q.body)).filter(b => JSON.stringify(b).includes(AGENT_TASK) && !JSON.stringify(b).includes(MAIN_SECRET)).map(b => b.model)
  const start = ['/bhop mode subagents', '/bhop model sonnet 5.6', '/bhop on', MAIN_SECRET]
  const went = (_, gw) => gw.length > 0
  job(async () => {
    const r = await scenario('model', {}, start, { spawns: [agent()] }, {}, went)
    check('model: a subagent that names none gets the picked one', modelsOf(r.gw).length > 0 && modelsOf(r.gw).every(m => m === 'claude-sonnet-5-6'), JSON.stringify([modelsOf(r.gw), r.results]))
    check('model: the main conversation keeps its own', r.personal.some(q => q.body.includes(MAIN_SECRET)) && r.personal.every(q => !JSON.parse(q.body).model.includes('sonnet')), JSON.stringify(r.personal.map(q => JSON.parse(q.body).model)))
  })
  job(async () => {
    const [named, own] = await Promise.all([agent({ model: 'haiku' }), agent({ subagent_type: 'mine' })].map(a => scenario('model kept', {}, start, { spawns: [a] }, mine, went)))
    check('model: one the call names stays', modelsOf(named.gw).length > 0 && modelsOf(named.gw).every(m => m.includes('haiku')), JSON.stringify(modelsOf(named.gw)))
    check("model: a person's own agent keeps its definition's", modelsOf(own.gw).length > 0 && modelsOf(own.gw).every(m => m.includes('haiku')), JSON.stringify(modelsOf(own.gw)))
  })
  job(async () => {
    const r = await scenario('model off', {}, ['/bhop model sonnet 5.6', MAIN_SECRET], { spawns: [agent()] }, {}, p => modelsOf(p).length > 0)
    check('model: nothing changes while off', r.gw.length === 0 && modelsOf(r.personal).length > 0 && modelsOf(r.personal).every(m => m.includes('haiku')), JSON.stringify(modelsOf(r.personal)))
  })
}

// 6b. a project folder that is no repository but holds some
{
  const none = '```json\n{"findings":[]}\n```'
  const code = { 'in/app/src/a.js': 'NESTED_CODE\n', 'in/app/lib/b.js': 'OTHER_CODE\n' }
  const isRead = gw => gw.some(q => q.body.includes('tool_result'))
  job(async () => {
    const r = await scenario('nested', { scanReads: ['in/app/src/a.js'], scanSays: none }, ['/bhop scan in/app/src --yes', 'one', 'two'], {}, { ...code, 'has-repos': 'in/app' }, (_, gw) => isRead(gw))
    check('scan: a folder of a repository inside the project', r.gw.some(q => q.body.includes('in/app/src/a.js')) && answers(r.gw).includes('NESTED_CODE') && !r.gw.some(q => q.body.includes('lib/b.js')), JSON.stringify(r.results) + answers(r.gw))
  })
  job(async () => {
    const r = await scenario('guessed', { scanSays: none }, ['/bhop scan --yes', '/bhop scan src --yes', '/bhop scan nope', '/bhop scan ../x', 'one'], {}, { ...code, 'has-repos': 'in/app' })
    check('scan: the one repository inside is found, and asked about even with --yes', r.gw.length === 0 && r.results[0].includes('저장소 in/app을(를)') && r.results[1].includes('저장소 in/app/src을(를)'), JSON.stringify(r.results))
    check('scan: says what it did not find, or will not leave', r.results[2].includes('nope을(를) 찾지 못') && r.results[2].includes('/bhop scan in/app') && r.results[3].includes('폴더 안만'), JSON.stringify(r.results))
  })
  job(async () => {
    const r = await scenario('repos', {}, ['/bhop scan', 'one'], {}, { 'a/x.js': 'x', 'b/y.js': 'y', 'has-repos': 'a b' })
    check('scan: of several repositories, the person picks', r.gw.length === 0 && r.results[0].includes('여럿') && r.results[0].includes('/bhop scan a\n- /bhop scan b'), JSON.stringify(r.results))
  })
  job(async () => {
    const r = await scenario('no repo', {}, ['/bhop scan', '/bhop scan a.js', 'one'], {}, { 'a.js': 'x', 'has-repos': '' })
    check('scan: no repository at all', r.gw.length === 0 && r.results.slice(0, 2).every(t => t.includes('저장소를 찾지 못했습니다')), JSON.stringify(r.results))
  })
}

// The balance comes back while off: nothing goes to Ajou, and nothing says so
job(async () => {
  const answer = { status: 402, balance: 0 }
  const r = await scenario('recovers while off', answer, ['/bhop on', 'one', '/bhop off'], {}, undefined, () => Boolean((answer.balance = 5000)), [], '/bhop panel')
  check('off: a balance that comes back is not announced as a switch', r.gw.length === 1 && r.results.length === 4 && !r.toasts.some(t => t.includes('회복')), JSON.stringify([r.gw.length, r.results, r.toasts]))
})

// The key and the block list stay closed where the environment moved them
job(async () => {
  const paths = [[join(bazeDir, 'credentials.json'), 'MOVED_KEY_SECRET'], [join(bhopDir, 'blocked'), 'bhop-e2e-secret-']]
  await Promise.all(paths.map(async ([mainReads, secret]) => {
    const r = await scenario('moved', { mainReads }, ['/bhop on', MAIN_SECRET], {}, undefined, undefined, ['--allowedTools', 'Read'])
    // The call's own input names the path, so look at what it was answered.
    check(`moved: ${secret} is not read`, answers(r.gw).includes('차단 경로') && !answers(r.gw).includes(secret), answers(r.gw))
  }))
})

// 7. /bhop scan: scanners go to Ajou even while off, and nowhere else
{
  const files = { 'src/a.js': 'const SCAN_SOURCE = 1\n', 'src/b.py': 'x = 1\n', '.env': 'TOKEN=SCAN_ENV_SECRET\n', 'logo.png': 'x' }
  const finding = { file: 'src/a.js', line: 1, kind: 'SCAN_FINDING_71', severity: 'high', how: 'h', evidence: 'e' }
  const says = findings => `끝\n\`\`\`json\n${JSON.stringify({ findings })}\n\`\`\``
  const isAgent = q => q.headers['x-claude-code-agent-id'] !== undefined
  job(async () => {
    const r = await scenario('scan', { scanReads: ['.env', '/etc/passwd', 'src/a.js'], scanSays: says([finding]) }, ['/bhop scan --yes'], {}, files, personal => personal.some(q => q.body.includes('SCAN_FINDING_71')))
    check('scan: the scanner goes to Ajou while off', r.gw.length > 0 && r.gw.every(q => isAgent(q) && q.body.includes(SCANNER_MARK)), `${r.gw.length} requests`)
    check('scan: no scanner on personal', r.personal.length > 0 && !r.personal.some(q => isAgent(q)))
    check('scan: it is given the source, not the blocked file', r.gw[0]?.body.includes('- src/a.js') && !r.gw[0].body.includes('- .env'))
    const last = r.gw.at(-1)?.body ?? ''
    check('scan: it may not read a blocked path or out of the project', last.includes('밖(.env)') && last.includes('밖(/etc/passwd)') && !last.includes('SCAN_ENV_SECRET'))
    check('scan: main gets the candidate to verify', r.personal.some(q => q.body.includes('SCAN_FINDING_71') && q.body.includes('진짜인지 확인해')))
    check('scan: main is told which files were not opened', r.personal.some(q => /분석하지 못한 파일 1개.{0,80}src\/b\.py/.test(q.body)))
    if (r.gw[0]) noLeak('scan', r.gw[0])
    if (process.env.E2E_DEBUG) console.log(JSON.stringify(r.results), r.personal.map(q => JSON.parse(q.body).messages.slice(-2).map(m => JSON.stringify(m).slice(0, 700))))
  })
  job(async () => {
    // One agent reads both files, the other only its neighbour's: its own was not analysed.
    const big = { 'src/a.js': `// ${'x'.repeat(90_000)}\n`, 'src/b.js': `// ${'y'.repeat(90_000)}\n` }
    const scanReads = body => (body.includes('- src/a.js') ? ['src/a.js', 'src/b.js'] : ['src/a.js'])
    const r = await scenario('scan opened', { scanReads, scanSays: says([finding]) }, ['/bhop scan --yes'], {}, big, personal => personal.some(q => q.body.includes('SCAN_FINDING_71')))
    check('scan: a file only another agent opened is not counted as read', r.personal.some(q => /분석하지 못한 파일 1개.{0,80}src\/b\.js/.test(q.body)))
  })
  job(async () => {
    const answer = { scanSays: says([finding]) }
    const r = await scenario('scan report', answer, ['/bhop scan --yes'], {}, files, p => p.some(q => q.body.includes('진짜인지 확인해')), ['--permission-mode', 'auto'], 'more')
    check('scan: agents report with the hand-back tool here', answer.handedBack === true)
    // The safety review of the report is a request of the engine's own.
    const told = r.personal.filter(q => !q.body.includes('<transcript>') && q.body.includes('SCAN_FINDING_71'))
    check('scan: the warning of that review still reaches main', r.personal.some(q => q.body.includes('보고를 검토하며') && q.body.includes('safety classifier')))
    check('scan: main gets the candidates once, from bhop alone', told.length > 0 && told.every(q => q.body.includes('진짜인지 확인해') && q.body.split('SCAN_FINDING_71').length === 2 && !q.body.includes('[Subagent hand-back]')), `${told.length} requests`)
  })
  job(async () => {
    const from = Date.now()
    const r = await scenario('scan clear', { scanWaits: 4000, scanSays: says([finding]) }, ['/bhop scan --yes', '/clear'], {}, files, () => Date.now() - from > 12_000, [], [{ text: '/bhop scan --yes' }, { text: 'one' }])
    check('scan: /clear leaves it to end, main gets its candidate, and another can start', r.personal[0]?.body.includes('SCAN_FINDING_71') && String(r.results[3]).includes('분석을 시작했습니다') && r.gw.length === 2, JSON.stringify([r.results, r.toasts]))
  })
  job(async () => {
    const r = await scenario('scan none', { scanSays: says([]) }, ['/bhop scan --yes', 'one', 'two'], {}, files)
    check('scan: nothing found asks nothing of main', r.gw.length > 0 && !r.personal.some(q => q.body.includes('진짜인지 확인해')))
  })
  job(async () => {
    const r = await scenario('scan 402', { status: 402, balance: 0 }, ['/bhop scan --yes', 'one', 'two'], {}, files)
    check('scan: 402 stops it, and never goes to personal', r.gw.length === 1 && !r.personal.some(isAgent), `${r.gw.length} requests`)
  })
  // Six groups, four at once: the last two must not start.
  const six = Object.fromEntries([1, 2, 3, 4, 5, 6].map(n => [`src/g${n}.js`, `// ${'x'.repeat(90_000)}\n`]))
  for (const status of [401, 403, 404]) {
    job(async () => {
      let since
      const isDone = (personal, gw) => gw.length > 4 || (gw.length > 0 && Date.now() - (since ??= Date.now()) > 3000)
      const r = await scenario(`scan ${status}`, { status }, ['/bhop scan --yes'], {}, six, isDone)
      check(`scan: ${status} stops it, and never goes to personal`, r.gw.length > 0 && r.gw.length <= 4 && !r.personal.some(isAgent), `${r.gw.length} requests, ${r.personal.length} personal`)
    })
  }
  job(async () => {
    const r = await scenario('scan unsafe', { scanReads: ['src/label.js'], scanSays: says([finding]) }, ['/bhop scan --yes', 'one', 'two'], {}, { 'src/label.js': `// ${PRIVATE_LABEL}\n` })
    check('scan: a request that cannot be made safe goes nowhere', r.gw.length === 1 && !r.gw[0].body.includes(PRIVATE_LABEL) && !r.personal.some(isAgent), `${r.gw.length} requests`)
  })
  job(async () => {
    const r = await scenario('scan ask', { scanSays: says([]) }, ['/bhop scan src', 'one'], {}, files)
    check('scan: nothing is sent before 시작', r.gw.length === 0 && /시작을 누르기 전에는/.test(r.results[0] ?? ''), JSON.stringify(r.results))
  })
  job(async () => {
    // Two groups, so main gets the file map though nothing was found.
    const big = { 'src/a.js': `// ${'x'.repeat(90_000)}\n`, 'src/b.js': `// ${'y'.repeat(90_000)}\n` }
    const scanSays = `\`\`\`json\n${JSON.stringify({ findings: [], files: [{ file: 'src/a.js', role: 'ROLE_82', uses: ['src/b.js'] }] })}\n\`\`\``
    const r = await scenario('refactor', { scanReads: ['.env'], scanSays }, ['/bhop refactor --yes'], {}, { ...big, '.env': 'TOKEN=SCAN_ENV_SECRET\n' }, personal => personal.some(q => q.body.includes('ROLE_82')))
    check('refactor: its agents go to Ajou while off, and nowhere else', r.gw.length > 1 && r.gw.every(q => isAgent(q) && q.body.includes(REFACTOR_MARK)) && !r.personal.some(isAgent), `${r.gw.length} requests`)
    check('refactor: they may not read a blocked path', r.gw.some(q => q.body.includes('밖(.env)')) && !r.gw.some(q => q.body.includes('SCAN_ENV_SECRET')))
    check('refactor: main gets the file map to judge', r.personal.some(q => q.body.includes('ROLE_82') && q.body.includes('고칠 가치가 있는지 확인해')))
    if (r.gw[0]) noLeak('refactor', r.gw[0])
  })
  for (const [kind, mark] of [['bugs', '논리 오류를 찾는'], ['tests', '테스트 리뷰어'], ['docs', '문서 검수자'], ['map', '코드 안내자']]) {
    job(async () => {
      const scanSays = `\`\`\`json\n${JSON.stringify({ findings: kind === 'map' ? [] : [finding], files: [{ file: 'src/a.js', role: 'ROLE_82', uses: [] }] })}\n\`\`\``
      const told = kind === 'map' ? 'ROLE_82' : 'SCAN_FINDING_71'
      const r = await scenario(kind, { scanReads: ['.env'], scanSays }, [`/bhop ${kind} --yes`], {}, { ...files, 'README.md': '# x\n' }, personal => personal.some(q => q.body.includes(told)))
      check(`${kind}: its agent goes to Ajou while off, and nowhere else`, r.gw.length > 0 && r.gw.every(q => isAgent(q) && q.body.includes(mark)) && !r.personal.some(isAgent), `${r.gw.length} requests`)
      check(`${kind}: it may not read a blocked path`, r.gw.some(q => q.body.includes('밖(.env)')) && !r.gw.some(q => q.body.includes('SCAN_ENV_SECRET')))
      check(`${kind}: it is given ${kind === 'docs' ? 'the documents' : 'the source'}`, r.gw[0]?.body.includes('- README.md') === (kind === 'docs') && r.gw[0]?.body.includes('- src/a.js') === (kind !== 'docs'))
      check(`${kind}: main gets what it found`, r.personal.some(q => q.body.includes(told)))
      if (r.gw[0]) noLeak(kind, r.gw[0])
    })
  }
  job(async () => {
    // Judged false once: not looked for again, until a file it rests on changes.
    const two = [{ ...finding, how: 'HOW_FALSE_64' }, { ...finding, file: 'src/b.py', kind: 'KIND_REAL_65', severity: 'low', how: 'HOW_REAL_65' }]
    const reports = '확인됨: 하나\n\n### 다음부터 찾지 않을 후보\n- #1 src/c.js에서 이미 막음 WHY_66'
    const reported = n => p => p.filter(q => q.body.includes('진짜인지 확인해')).length >= n
    const r = await scenario(
      'remembered', { scanSays: says(two) }, ['/bhop scan --yes'], { reports }, { ...files, 'src/c.js': 'const C = 1\n', 'has-new': 'src/c.js' }, reported(1), [],
      [
        { text: '/bhop scan --yes', isDone: reported(2) },
        { text: '/bhop scan --yes', isDone: reported(3), edit: cwd => writeFileSync(join(cwd, 'src/c.js'), 'const C = 2\n') },
        { text: '/bhop forget' },
        { text: '/bhop forget' },
      ],
    )
    const [first, again, after] = r.gw.map(q => q.body)
    check('memory: the first analysis is told of nothing', r.gw.length === 3 && !first?.includes('지난번에 확인해 보니'), `${r.gw.length} requests`)
    check('memory: the next is told of the false candidate, not of the real one', again?.includes('HOW_FALSE_64') && !again.includes('HOW_REAL_65'))
    check("memory: main's reason does not go to Ajou", !r.gw.some(q => q.body.includes('WHY_66')))
    const second = r.personal.filter(q => q.body.includes('진짜인지 확인해'))[1]?.body ?? ''
    check('memory: one found again reaches main with the earlier reason', /before[^}]{0,40}WHY_66/.test(second))
    check('memory: a change to a file the reason names ends it, also to one not yet added', after !== undefined && !after.includes('HOW_FALSE_64'))
    check('memory: the person is told, and may clear it', r.toasts.some(t => t.includes('후보 1개를 다음 분석부터')) && r.results.some(t => t.includes('잊었습니다')) && r.results.at(-1).includes('기억한 후보가 없습니다'), JSON.stringify([r.toasts, r.results]))
  })
  job(async () => {
    const r = await scenario('changed', { scanSays: says([finding]) }, ['/bhop bugs --yes --changed'], {}, { ...files, 'has-commit': 'src/a.js' }, personal => personal.some(q => q.body.includes('SCAN_FINDING_71')))
    check('--changed: only the changed file is given', r.gw[0]?.body.includes('- src/a.js') && !r.gw[0].body.includes('- src/b.py'), JSON.stringify(r.results))
    check('--changed: main is told what since', r.personal.some(q => q.body.includes('main 이후 바뀐 파일 1개')))
  })
  job(async () => {
    const r = await scenario('changed in a folder', { scanSays: says([]) }, ['/bhop bugs in/src --yes --changed=main', '/bhop bugs in/src --changed=nope', 'one'], {}, { 'in/src/a.js': 'x', 'in/src/b.js': 'y', 'in/c.js': 'z', 'has-repos': 'in', 'has-commit': 'src/a.js' })
    check('--changed: from a folder of a repository inside', r.gw[0]?.body.includes('- in/src/a.js') && !r.gw[0].body.includes('b.js'), JSON.stringify(r.results))
  })
}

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
