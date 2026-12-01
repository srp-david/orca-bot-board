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
    ['two: ' + '/' + 'home/' + 'a/x and ' + '/' + 'home/' + 'b', 'two: ~/x and ~'],
    // A name may have spaces, so without a separator after it the words up to the next user
    // folder go too: more is masked than needed, but no piece of a name is left.
    ['two: ' + '/' + 'home/' + 'a and ' + '/' + 'home/' + 'b', 'two: ~~'],
  ]
  for (const [text, masked] of cases) assert.equal(maskHome(text, '/nowhere'), masked, text)
})

test('masks another user\'s folder whose name has spaces, up to the next separator, quote or line end', () => {
  const name = 'Pat Example'
  const cases: [string, string][] = [
    ['open "' + 'E:' + '\\Users\\' + name + '\\repo" failed', 'open "~\\repo" failed'],
    ['open "' + 'e:' + '/Users/' + name + '/repo" failed', 'open "~/repo" failed'],
    ["open '" + '/' + 'Users/' + name + "/repo' failed", "open '~/repo' failed"],
    ['open `' + '/' + 'home/' + name + '/.config` failed', 'open `~/.config` failed'],
    ['cannot read ' + '/' + 'home/' + name + '\nnext line', 'cannot read ~\nnext line'],
    ['cannot read ' + 'E:' + '\\Users\\' + name + '\r\nnext line', 'cannot read ~\r\nnext line'],
    ['cannot read ' + '/' + 'Users/' + name, 'cannot read ~'],
  ]
  for (const [text, masked] of cases) {
    // This computer's home is a different user under the same folder, so only the general rule applies.
    for (const home of ['/nowhere', 'E:' + '\\Users\\' + 'Pat', '/' + 'Users/' + 'Pat']) {
      const out = maskHome(text, home)
      assert.equal(out, masked, `${text} (home ${home})`)
      assert.ok(!out.includes('Pat') && !out.includes('Example'), out)
    }
  }
  // Masked before cutting, so no piece of the name survives at the 160-character edge.
  const message = errorMessage('w'.repeat(150) + ' ' + '/' + 'home/' + name + '/file', '/nowhere')
  assert.equal(message, 'w'.repeat(150) + ' ~/file')
})

test('masks this computer\'s whole home when it sits below a user folder, spaces and all', () => {
  // [home, text, masked]: the home is one level deeper than `<folder>\Users\<name>`, so the
  // general rule alone would stop at `team` and leave the user name behind.
  const cases: [string, string, string][] = [
    [
      'D:' + '\\Users\\' + 'team\\Pat Example',
      'open "' + 'D:' + '\\Users\\' + 'team\\Pat Example\\repo" failed',
      'open "~\\repo" failed',
    ],
    [
      'D:' + '\\Users\\' + 'team\\Pat Example',
      'open "' + 'd:' + '/users/' + 'TEAM/pat example/repo" failed',
      'open "~/repo" failed',
    ],
    ['/' + 'Users/' + 'team/Pat Example', 'open "' + '/' + 'Users/' + 'team/Pat Example/repo" failed', 'open "~/repo" failed'],
    ['/' + 'home/' + 'team/Pat Example', 'open "' + '/' + 'home/' + 'team/Pat Example/repo" failed', 'open "~/repo" failed'],
    ['/' + 'home/' + 'team/Pat Example/', 'cannot read ' + '/' + 'home/' + 'team/Pat Example', 'cannot read ~'],
  ]
  for (const [home, text, masked] of cases) {
    const out = maskHome(text, home)
    assert.equal(out, masked, `${text} (home ${home})`)
    assert.ok(!/pat|example|team/i.test(out), out)
  }
  // Masked before cutting, here too.
  const home = '/' + 'home/' + 'team/Pat Example'
  assert.equal(errorMessage('w'.repeat(150) + ' ' + home + '/file', home), 'w'.repeat(150) + ' ~/file')
})

test('another user whose name starts with this computer\'s home name is masked whole', () => {
  // [home, the home's file, another user's file]
  const cases: [string, string, string][] = [
    ['C:' + '\\Users\\' + 'pat', 'C:' + '\\Users\\' + 'pat\\a', 'C:' + '\\Users\\' + 'patrick\\b'],
    ['/' + 'Users/' + 'pat', '/' + 'Users/' + 'pat/a', '/' + 'Users/' + 'patrick/b'],
    ['/' + 'home/' + 'pat', '/' + 'home/' + 'pat/a', '/' + 'home/' + 'patrick/b'],
  ]
  for (const [home, mine, theirs] of cases) {
    const sep = home.includes('\\') ? '\\' : '/'
    const out = maskHome(`${theirs} and ${mine}`, home)
    assert.equal(out, `~${sep}b and ~${sep}a`, `${theirs} and ${mine} (home ${home})`)
    assert.ok(!/pat/i.test(out), out)
  }
})

test('truncates to 160 characters ending in …, counting a character outside the BMP as one', () => {
  assert.equal(truncate('a'.repeat(200), 160), 'a'.repeat(159) + '…')
  assert.equal(truncate('a'.repeat(160), 160), 'a'.repeat(160))
  assert.equal(truncate('short', 160), 'short')
  const emoji = '😀'.repeat(170)
  assert.equal(Array.from(truncate(emoji, 160)).length, 160)
  assert.equal(truncate(emoji, 160), '😀'.repeat(159) + '…', 'no half surrogate pair before the mark')
})

test('an error message is masked first, then cut to 160 characters', () => {
  const long = `${WIN_HOME}\\` + 'x'.repeat(200)
  const message = errorMessage(long, WIN_HOME)
  assert.equal(message, '~\\' + 'x'.repeat(157) + '…')
  assert.ok(!message.includes('사용자'))
  // Masking after cutting would leave a piece of the home folder behind.
  const tail = 'y'.repeat(150) + ' ' + WIN_HOME + '\\file'
  const cut = errorMessage(tail, WIN_HOME)
  assert.equal(cut, 'y'.repeat(150) + ' ~\\file')
  const partial = 'z'.repeat(155) + ' ' + WIN_HOME
  assert.ok(!errorMessage(partial, WIN_HOME).includes('Users'))
})
