import assert from 'node:assert/strict'
import { test } from 'node:test'
import { errorMessage, maskHome, truncate } from '../src/shared/text.ts'

// Made-up homes; paths are glued from pieces so no committed line holds a whole home path.
const WIN_HOME = 'C:' + '\\Users\\' + '사용자'
const MAC_HOME = '/' + 'Users/' + 'alice'

test('masks this computer\'s home folder in either slash style and any letter case', () => {
  assert.equal(maskHome(`spawn ${WIN_HOME}\\bin\\orca.exe ENOENT`, WIN_HOME), 'spawn ~\\bin\\orca.exe ENOENT')
  assert.equal(maskHome('at c:/users/사용자/AppData/x', WIN_HOME), 'at ~/AppData/x')
  assert.equal(maskHome(`${MAC_HOME}/Library and ${MAC_HOME}`, MAC_HOME), '~/Library and ~')
})

test('masks only the whole home folder name, not a longer folder that starts with it', () => {
  const home = 'D:' + '\\Profiles\\al'
  assert.equal(maskHome('D:' + '\\Profiles\\alice\\x', home), 'D:' + '\\Profiles\\alice\\x')
  assert.equal(maskHome('D:' + '\\Profiles\\al: missing', home), '~: missing')
})

test('masks any user folder in the usual places, up to the user name', () => {
  const cases: [string, string][] = [
    ['in ' + 'E:' + '\\Users\\' + 'bob\\repo', 'in ~\\repo'],
    ['in ' + 'e:' + '/users/' + 'bob/repo', 'in ~/repo'],
    ['in ' + '/' + 'Users/' + 'bob/repo', 'in ~/repo'],
    ['in ' + '/' + 'home/' + 'bob/.config', 'in ~/.config'],
    ['two: ' + '/' + 'home/' + 'a and ' + '/' + 'home/' + 'b', 'two: ~ and ~'],
  ]
  for (const [text, masked] of cases) assert.equal(maskHome(text, '/nowhere'), masked, text)
})

test('truncates to 160 characters, counting a character outside the BMP as one', () => {
  assert.equal(truncate('a'.repeat(200), 160), 'a'.repeat(160))
  assert.equal(truncate('short', 160), 'short')
  const emoji = '😀'.repeat(170)
  assert.equal(Array.from(truncate(emoji, 160)).length, 160)
  assert.ok(truncate(emoji, 160).endsWith('😀'), 'no half surrogate pair at the end')
})

test('an error message is masked first, then cut to 160 characters', () => {
  const long = `${WIN_HOME}\\` + 'x'.repeat(200)
  const message = errorMessage(long, WIN_HOME)
  assert.equal(message, '~\\' + 'x'.repeat(158))
  assert.ok(!message.includes('사용자'))
  // Masking after cutting would leave a piece of the home folder behind.
  const tail = 'y'.repeat(150) + ' ' + WIN_HOME + '\\file'
  const cut = errorMessage(tail, WIN_HOME)
  assert.equal(cut, 'y'.repeat(150) + ' ~\\file')
  const partial = 'z'.repeat(155) + ' ' + WIN_HOME
  assert.ok(!errorMessage(partial, WIN_HOME).includes('Users'))
})
