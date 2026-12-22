// Unit checks of the blocked-path rules. No engine:
//   node --test mod/test/guard.unit.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { blockedBy, blockedInHistory, blockedTool, parseRules, grepGlob } from '../hooks/guard.ts'

const HOME = 'C:\\Users\\me'
const rules = parseRules('# my notes\n~/notes/private\nD:/work/secret\n\nsecrets.*\n', HOME)

test('defaults block env files, keys and credential folders', () => {
  assert.equal(blockedBy('/repo/.env', rules), '.env')
  assert.equal(blockedBy('/repo/.env.local', rules), '.env.*')
  assert.equal(blockedBy('C:\\repo\\server.pem', rules), '*.pem')
  assert.equal(blockedBy('C:/Users/me/.ssh/config', rules), '~/.ssh')
  assert.equal(blockedBy('c:\\users\\ME\\.baze\\credentials.json', rules), '~/.baze')
  assert.equal(blockedBy('/repo/src/env.ts', rules), undefined)
  assert.equal(blockedBy('/repo/.envrc', rules), undefined)
})

test('lines of ~/.bhop/blocked add paths and names', () => {
  assert.equal(blockedBy('C:/Users/me/notes/private/a.md', rules), '~/notes/private')
  assert.equal(blockedBy('C:/Users/me/notes/private', rules), '~/notes/private')
  assert.equal(blockedBy('C:/Users/me/notes/privateer/a.md', rules), undefined)
  assert.equal(blockedBy('d:\\work\\secret\\x', rules), 'D:/work/secret')
  assert.equal(blockedBy('/x/secrets.json', rules), 'secrets.*')
})

test('tool calls: file tools by their path, shells by what the command spells', () => {
  assert.equal(blockedTool('Read', { file_path: 'C:/Users/me/.ssh/known_hosts' }, rules), '~/.ssh')
  assert.equal(blockedTool('Grep', { pattern: 'x', path: 'C:/Users/me/notes/private' }, rules), '~/notes/private')
  assert.equal(blockedTool('Glob', { pattern: '**/.env' }, rules), '.env')
  assert.equal(blockedTool('Bash', { command: 'cat .env | head' }, rules), '.env')
  assert.equal(blockedTool('Bash', { command: 'ls "C:\\Users\\me\\notes\\private"' }, rules), '~/notes/private')
  assert.equal(blockedTool('Bash', { command: 'npm test' }, rules), undefined)
  assert.equal(blockedTool('Read', { file_path: '/repo/README.md' }, rules), undefined)
})

test('history: tool calls on blocked paths and blocked folders spelled out', () => {
  const messages = [
    { role: 'user', content: [{ type: 'text', text: 'hi' }] },
    { role: 'assistant', content: [{ type: 'tool_use', id: 't', name: 'Read', input: { file_path: '/repo/.env' } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'see C:\\Users\\me\\notes\\private\\x.md' }] },
  ]
  assert.deepEqual(blockedInHistory(messages, rules).sort(), ['.env', '~/notes/private'])
  assert.deepEqual(blockedInHistory([{ role: 'user', content: 'a .env file is fine to talk about' }], rules), [])
})

test('a writing tool is judged by its path too', () => {
  const rules = parseRules(undefined, '/home/u')
  for (const tool of ['Write', 'Edit']) assert.equal(blockedTool(tool, { file_path: '/proj/.env' }, rules), '.env')
  assert.equal(blockedTool('NotebookEdit', { notebook_path: '/home/u/.ssh/a.ipynb' }, rules), '~/.ssh')
  assert.equal(blockedTool('Write', { file_path: '/proj/a.ts' }, rules), undefined)
})

test('Grep may not name a blocked file, and a folder search leaves them out', () => {
  const rules = parseRules('/proj/secret notes', '/home/u')
  assert.equal(blockedTool('Grep', { pattern: 'K', glob: '*.ts .env' }, rules), '.env')
  assert.equal(blockedTool('Grep', { pattern: 'K', glob: '**/*.ts,!.env' }, rules), undefined)
  const all = grepGlob({ pattern: 'K' }, rules, '/proj').split(' ')
  assert.ok(all.includes('!.[eE][nN][vV]') && all.includes('!*.[pP][eE][mM]'))
  assert.ok(all.includes('!**/[sS][eE][cC][rR][eE][tT]?[nN][oO][tT][eE][sS]'))
  assert.ok(!all.some(g => g.includes('[sS][sS][hH]'))) // ~/.ssh is not under /proj
  assert.ok(grepGlob({ path: '/home/u' }, rules, '/proj').includes('!**/.[sS][sS][hH]'))
  assert.ok(grepGlob({ path: '../..' }, rules, '/proj').includes('!**/.[sS][sS][hH]'))
  assert.match(grepGlob({ glob: '.en*' }, rules, '/proj'), /^\.en\* !/) // exclusions go last
})
