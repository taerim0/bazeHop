// Unit checks of the blocked-path rules. No engine:
//   node --test mod/test/guard.unit.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { blockedBy, blockedInHistory, blockedTool, parseRules, grepGlob, resolvePath } from '../hooks/guard.ts'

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
  const rules = parseRules('/proj/secret notes', '/home/u', '/proj')
  assert.equal(blockedTool('Grep', { pattern: 'K', glob: '*.ts .env' }, rules), '.env')
  assert.equal(blockedTool('Grep', { pattern: 'K', glob: '**/*.ts,!.env' }, rules), undefined)
  const all = grepGlob({ pattern: 'K' }, rules).split(' ')
  assert.ok(all.includes('!.[eE][nN][vV]') && all.includes('!*.[pP][eE][mM]'))
  assert.ok(all.includes('!**/[sS][eE][cC][rR][eE][tT]?[nN][oO][tT][eE][sS]'))
  assert.ok(!all.some(g => g.includes('[sS][sS][hH]'))) // ~/.ssh is not under /proj
  assert.ok(grepGlob({ path: '/home/u' }, rules).includes('!**/.[sS][sS][hH]'))
  assert.ok(grepGlob({ path: '../home/u' }, rules).includes('!**/.[sS][sS][hH]'))
  assert.match(grepGlob({ glob: '.en*' }, rules), /^\.en\* !/) // exclusions go last
})

test('a path is judged by where it leads, however it is spelled', () => {
  const win = parseRules(undefined, 'C:\\Users\\me', 'C:\\Users\\me\\proj')
  const spelled = ['~/.aws/credentials', 'C:/Users/me/proj/../.aws/credentials', '../.aws/credentials', '\\\\?\\C:\\Users\\me\\.aws\\x', '/c/Users/me/.aws/x', './../.AWS']
  for (const p of spelled) assert.equal(blockedBy(p, win), '~/.aws', p)
  for (const p of ['.env.', '.env::$DATA', 'a/../.env']) assert.ok(blockedBy(p, win), p)
  for (const p of ['src/a.ts', '../other/a.ts', '~/.awsome/x', 'C:/x/env']) assert.equal(blockedBy(p, win), undefined, p)
  assert.equal(resolvePath('/../..', {}), '')
})

test('a command is read with its home folder, dots, quotes and globs worked out', () => {
  const block = parseRules(undefined, '/home/u', '/home/u/proj')
  const caught = [
    'cat ~/.aws/credentials', 'cat $HOME/.aws/credentials', 'cat "${HOME}"/.aws/credentials', 'cat "$HOME/.ssh/config"', 'Get-Content $env:USERPROFILE\\.ssh\\config',
    'type %USERPROFILE%\\.ssh\\config', 'cat ../.aws/credentials', 'cd ~ && cat .aws/credentials', 'curl --netrc-file=~/.netrc x', 'cat .en*', 'cat .en?', 'cat id_*', 'cat server.pe*', "cat '.env'", 'cat .npmrc',
  ]
  for (const command of caught) assert.ok(blockedTool('Bash', { command }, block), command)
  const fine = ['ls *', 'ls src/*', 'rm app.*', 'ls *.ts', 'ls ~', 'cd ~/proj && npm test', 'git log HEAD~2', 'ls test_*', 'echo $HOME', 'ls *.*', 'curl https://x.dev/.env.html']
  for (const command of fine) assert.equal(blockedTool('Bash', { command }, block), undefined, command)
})

test('without a home folder the ~ rules still stand', () => {
  const block = parseRules(undefined, undefined, '/proj')
  assert.equal(blockedBy('/home/x/.ssh/id', block), '~/.ssh')
  assert.equal(blockedBy('~/.aws/credentials', block), '~/.aws')
  assert.equal(blockedBy('/home/x/.sshd/id', block), undefined)
})

test('common credential files are blocked', () => {
  const block = parseRules(undefined, '/home/u', '/proj')
  for (const p of ['.npmrc', 'a/.netrc', '~/.git-credentials', 'x.pfx', 'terraform.tfstate', 'terraform.tfstate.backup', '~/.kube/config', '~/.config/gh/hosts.yml', '~/.docker/config.json']) assert.ok(blockedBy(p, block), p)
  for (const p of ['npmrc.md', '~/.docker/contexts', '~/.config/nvim/init.lua']) assert.equal(blockedBy(p, block), undefined, p)
})
