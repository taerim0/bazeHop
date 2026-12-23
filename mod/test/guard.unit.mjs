// Unit checks of the blocked-path rules. No engine:
//   node --test mod/test/guard.unit.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { blockedBy, blockedInHistory, blockedTool, fromRoot, grepGlob, isInside, movedRules, outsideRoot, parseRules, resolvePath, unopened } from '../hooks/guard.ts'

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

test('a relative line of ~/.bhop/blocked is a path of the project', () => {
  for (const line of ['private/keys.txt', './private', 'private/', 'private\\keys.txt']) {
    const block = parseRules(line, HOME, 'C:\\Users\\me\\proj')
    for (const p of ['private/keys.txt', 'C:/Users/me/proj/private/keys.txt', './src/../private/keys.txt']) assert.equal(blockedBy(p, block), line, `${line}: ${p}`)
    for (const p of ['C:/Users/me/other/private/keys.txt', 'privateer/a', 'src/private.ts']) assert.equal(blockedBy(p, block), undefined, `${line}: ${p}`)
    assert.equal(blockedTool('Bash', { command: 'cat private/keys.txt' }, block), line)
    // The word alone, in another place, is no path of it.
    assert.equal(blockedTool('Bash', { command: 'git commit -m "make it private/internal"' }, parseRules('private/keys.txt', HOME, 'C:/Users/me/proj')), undefined)
    assert.equal(blockedTool('Bash', { command: 'npm run privately' }, block), undefined)
  }
  // Without a project to start from, it is that path anywhere.
  assert.equal(blockedBy('/x/private/keys.txt', parseRules('private/keys.txt', HOME)), 'private/keys.txt')
})

test('a blocked folder spelled out ends where its name does', () => {
  const says = text => blockedInHistory([{ role: 'user', content: text }], rules)
  for (const text of ['C:/Users/me/.baze', 'C:\\Users\\me\\.baze\\x', 'C:/Users/me/.baze를 보면', '(C:/Users/me/.baze)', 'in C:/Users/me/.baze.', 'C:/Users/me/.baze\nnext', 'C:/Users/me/.bazehop and C:/Users/me/.baze/x']) assert.deepEqual(says(text), ['~/.baze'], text)
  for (const text of ['C:/Users/me/.bazehop/x', 'C:/Users/me/.baze-old', 'C:/Users/me/.baze.bak', 'C:/Users/me/.baze_1']) assert.deepEqual(says(text), [], text)
  assert.equal(blockedTool('Bash', { command: 'ls ~/.bazehop' }, rules), undefined)
  for (const command of ['ls ~/.baze', 'ls ~/.baze*', 'cat "$HOME/.baze/credentials.json"', 'cd ~/.baze;ls', 'ls ~/.baze && x']) assert.equal(blockedTool('Bash', { command }, rules), '~/.baze', command)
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

test('a scanner stays inside the project', () => {
  const root = 'C:\\Users\\u\\proj'
  for (const p of ['src/a.ts', 'C:/Users/u/proj/a.ts', '/c/Users/u/proj/a.ts', 'c:\\users\\u\\proj']) assert.ok(isInside(p, root), p)
  for (const p of ['../a.ts', 'src/../../a.ts', 'C:/Users/u/proj2/a.ts', '/etc/passwd', '~/x', 'D:/x']) assert.ok(!isInside(p, root), p)
  assert.equal(outsideRoot('Read', { file_path: '/etc/passwd' }, '/proj'), '/etc/passwd')
  assert.equal(outsideRoot('Glob', { pattern: '../**' }, '/proj'), '../**')
  assert.equal(outsideRoot('Grep', { pattern: '/etc/..', path: 'src' }, '/proj'), undefined)
})

test('a file counts as read only when it was opened', () => {
  const opened = ['C:\\Users\\u\\proj\\src\\A.ts', 'src/b.ts', './c.ts']
  assert.deepEqual(unopened(['src/A.ts', 'src/b.ts', 'c.ts', 'd.ts'], opened, 'C:\\Users\\u\\proj'), ['d.ts'])
})

test('a target is read as a path from the project', () => {
  const root = 'C:\\Users\\me\\My-App'
  for (const [asked, to] of [['.', '.'], ['./src/', 'src'], ['src\\Ui', 'src/Ui'], ['C:/Users/me/My-App/src/A.ts', 'src/A.ts'], ['c:\\users\\me\\my-app', '.'], ['/c/Users/me/My-App/src', 'src']]) assert.equal(fromRoot(asked, root), to, asked)
  for (const asked of ['..', '../x', 'src/../../x', '~/x', 'C:/Users/me/My-App2', 'D:/x']) assert.equal(fromRoot(asked, root), undefined, asked)
  assert.equal(fromRoot('/proj/a', '/proj'), 'a')
})

test('a long Windows path is the one it stands for, and another device is outside', () => {
  const root = 'C:\\Users\\u\\proj'
  assert.ok(isInside('\\\\?\\C:\\Users\\u\\proj\\a.ts', root))
  assert.equal(fromRoot('\\\\?\\C:\\Users\\u\\proj\\A.ts', root), 'A.ts')
  for (const p of ['\\\\?\\C:\\Users\\u\\x', '\\\\?\\UNC\\host\\share\\a.ts', '\\\\?\\Volume{1}\\a.ts', '\\\\.\\pipe\\x', '\\\\host\\share\\a.ts']) assert.ok(!isInside(p, root), p)
  assert.ok(isInside('\\\\?\\UNC\\host\\share\\a.ts', '\\\\host\\share'))
  const share = parseRules('//host/share/private', 'C:/Users/u', root)
  assert.equal(blockedBy('\\\\?\\UNC\\host\\share\\private\\x', share), '//host/share/private')
})

test('a path is judged by where it leads, however it is spelled', () => {
  const win = parseRules(undefined, 'C:\\Users\\me', 'C:\\Users\\me\\proj')
  const spelled = ['~/.aws/credentials', 'C:/Users/me/proj/../.aws/credentials', '../.aws/credentials', '\\\\?\\C:\\Users\\me\\.aws\\x', '/c/Users/me/.aws/x', './../.AWS']
  for (const p of spelled) assert.equal(blockedBy(p, win), '~/.aws', p)
  for (const p of ['.env.', '.env::$DATA', 'a/../.env']) assert.ok(blockedBy(p, win), p)
  for (const p of ['src/a.ts', '../other/a.ts', '~/.awsome/x', 'C:/x/env']) assert.equal(blockedBy(p, win), undefined, p)
  assert.equal(resolvePath('/../..', {}), '')
  // Above a drive's top is that top still, as Windows opens it.
  assert.equal(resolvePath('C:\\..\\..\\x', {}), 'c:/x')
  const pc = parseRules('', 'C:/Users/me', 'C:/proj')
  for (const path of ['C:/../Users/me/.ssh/config', 'c:\\x\\..\\..\\Users\\me\\.ssh\\config', '/c/../Users/me/.ssh/config', '../../Users/me/.ssh/config']) {
    assert.equal(blockedBy(path, pc), '~/.ssh', path)
    assert.equal(blockedTool('Bash', { command: `cat ${path.replace(/\\/g, '/')}` }, pc), '~/.ssh', path)
  }
})

test('the key and the rules are blocked where the environment moved them', () => {
  const at = { home: 'C:/Users/me', root: 'D:/proj' }
  const block = { ...parseRules('', at.home, at.root), ...at }
  block.rules.push(...movedRules({ baze: 'D:\\tools\\baze\\', bhop: 'D:/tools/bhop' }, at))
  for (const path of ['D:/tools/baze/credentials.json', 'd:\\tools\\baze\\x', '../tools/baze/credentials.json']) assert.equal(blockedBy(path, block), 'BAZE_CONFIG_DIR', path)
  assert.equal(blockedBy('D:/tools/bhop/blocked', block), 'BHOP_DIR/blocked')
  assert.equal(blockedTool('Bash', { command: 'cat D:/tools/baze/credentials.json' }, block), 'BAZE_CONFIG_DIR')
  // The rules file is not the whole folder: baze.md is there to be edited.
  for (const path of ['D:/tools/bhop/baze.md', 'D:/tools/bazehop/a.ts', 'src/a.ts']) assert.equal(blockedBy(path, block), undefined, path)
  assert.deepEqual(movedRules({}, at), [])
  // A folder that holds the project is not closed as a whole.
  const above = { ...at, rules: movedRules({ baze: 'D:/' }, at) }
  assert.equal(blockedBy('src/a.ts', above), undefined)
  assert.equal(blockedBy('D:/credentials.json', above), 'BAZE_CONFIG_DIR')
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
