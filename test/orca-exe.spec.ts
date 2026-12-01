import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { findOrcaExe, isRegularFile, type FindExeInput } from '../src/reader/orca-exe.ts'

// A fake file system: the set of paths that exist as regular files. `asked` records each check.
function fakeFiles(paths: string[]) {
  const files = new Set(paths)
  const asked: string[] = []
  return {
    asked,
    isFile: (path: string) => {
      asked.push(path)
      return files.has(path)
    },
  }
}

// Made-up Windows home with a Korean user name and a space in the app folder.
const WIN_HOME = 'C:\\Users\\사용자'
const WIN_APP = 'C:\\Users\\사용자\\AppData\\Local\\Programs\\오르카 앱\\Orca.exe'
const WIN_BESIDE = 'C:\\Users\\사용자\\AppData\\Local\\Programs\\오르카 앱\\resources\\bin\\orca.exe'
const WIN_DEFAULT = 'C:\\Users\\사용자\\AppData\\Local\\Programs\\orca\\resources\\bin\\orca.exe'

const MAC_APP = '/Applications/Orca.app/Contents/MacOS/Orca'
const MAC_BESIDE = '/Applications/Orca.app/Contents/Resources/bin/orca'

function win(files: string[], extra: Partial<FindExeInput> = {}) {
  const fs = fakeFiles(files)
  const result = findOrcaExe({
    platform: 'win32',
    env: { LOCALAPPDATA: 'C:\\Users\\사용자\\AppData\\Local', Path: 'C:\\Tools;D:\\My Apps\\bin' },
    home: WIN_HOME,
    execPath: WIN_APP,
    isFile: fs.isFile,
    ...extra,
  })
  return { result, asked: fs.asked }
}

test('Windows: tries the setting, beside the app, the default install, then PATH, in that order', () => {
  const orcaCli = 'E:\\도구 모음\\orca.exe'
  const { result, asked } = win([], { orcaCli: undefined })
  assert.equal(result.ok, false)
  assert.deepEqual(asked, [WIN_BESIDE, WIN_DEFAULT, 'C:\\Tools\\orca.exe', 'D:\\My Apps\\bin\\orca.exe'])

  assert.deepEqual(win([orcaCli, WIN_BESIDE], { orcaCli }).result, { ok: true, path: orcaCli })
  assert.deepEqual(win([WIN_BESIDE, WIN_DEFAULT]).result, { ok: true, path: WIN_BESIDE })
  assert.deepEqual(win([WIN_DEFAULT, 'C:\\Tools\\orca.exe']).result, { ok: true, path: WIN_DEFAULT })
  assert.deepEqual(win(['D:\\My Apps\\bin\\orca.exe']).result, { ok: true, path: 'D:\\My Apps\\bin\\orca.exe' })
})

test('Windows: without LOCALAPPDATA the default install is under <home>\\AppData\\Local', () => {
  const { result, asked } = win([WIN_DEFAULT], { env: {} })
  assert.deepEqual(result, { ok: true, path: WIN_DEFAULT })
  assert.deepEqual(asked, [WIN_BESIDE, WIN_DEFAULT])
})

test('Windows: PATH is read in any letter case, skipping empty, quoted-empty and relative folders', () => {
  const { result, asked } = win([], {
    execPath: 'Orca.exe',
    env: { PATH: ';.;bin;"";"C:\\Program Files\\Orca CLI";\\\\server\\share\\tools' },
  })
  assert.equal(result.ok, false)
  assert.deepEqual(asked, [
    WIN_DEFAULT,
    'C:\\Program Files\\Orca CLI\\orca.exe',
    '\\\\server\\share\\tools\\orca.exe',
  ])
})

test('Windows: a set orcaCli that is wrong ends the search as not_found without trying others', () => {
  for (const orcaCli of [
    'E:\\tools\\orca.cmd', 'E:\\tools\\orca.bat', 'E:\\tools\\orca', 'E:\\tools\\other.exe',
    'orca.exe', 'tools\\orca.exe', '.\\orca.exe', '\\tools\\orca.exe', 'E:orca.exe',
  ]) {
    const { result, asked } = win([orcaCli, WIN_BESIDE, WIN_DEFAULT], { orcaCli })
    assert.equal(result.ok, false, orcaCli)
    assert.deepEqual(asked, [], orcaCli)
    if (!result.ok) assert.match(result.message, /orcaCli/, orcaCli)
  }
  const missing = win([WIN_BESIDE], { orcaCli: 'E:\\tools\\orca.exe' })
  assert.equal(missing.result.ok, false)
  assert.deepEqual(missing.asked, ['E:\\tools\\orca.exe'])
  if (!missing.result.ok) assert.match(missing.result.message, /orcaCli/)
})

test('Windows: only a path under a drive root or a whole \\\\server\\share root is taken', () => {
  // Every path "exists", so only the path rules decide. execPath and home are relative here,
  // so the beside-the-app and default-install candidates never count.
  const run = (extra: Partial<FindExeInput>) =>
    findOrcaExe({ platform: 'win32', env: {}, home: '', execPath: 'Orca.exe', isFile: () => true, ...extra })

  const good: [string, string][] = [
    ['E:\\tools\\orca.exe', 'E:\\tools\\orca.exe'],
    ['e:/tools/orca.exe', 'e:\\tools\\orca.exe'],
    ['\\\\server\\share\\orca.exe', '\\\\server\\share\\orca.exe'],
    ['//server/share/tools/orca.exe', '\\\\server\\share\\tools\\orca.exe'],
  ]
  for (const [orcaCli, path] of good) assert.deepEqual(run({ orcaCli }), { ok: true, path }, orcaCli)

  const bad = [
    'E:orca.exe', 'E:tools\\orca.exe', '\\tools\\orca.exe', '/tools/orca.exe', '/E:/tools/orca.exe',
    '\\\\server\\orca.exe', '\\\\\\server\\share\\orca.exe',
    '\\\\?\\E:\\tools\\orca.exe', '\\\\.\\E:\\tools\\orca.exe', '//?/E:/tools/orca.exe',
    '\\\\?\\UNC\\server\\share\\orca.exe', '\\\\.\\pipe\\orca.exe',
  ]
  for (const orcaCli of bad) assert.equal(run({ orcaCli }).ok, false, orcaCli)

  // The same holds for PATH folders: an incomplete UNC or a device path is skipped.
  for (const folder of ['\\\\server', '\\\\server\\', '\\\\?\\E:\\tools', '\\\\.\\E:\\tools', '\\tools', 'E:tools']) {
    assert.equal(run({ env: { Path: folder } }).ok, false, folder)
  }
  assert.deepEqual(run({ env: { Path: '\\\\server\\share' } }), { ok: true, path: '\\\\server\\share\\orca.exe' })
})

test('Windows: a PATH folder that is not itself under a drive or UNC root is never looked in', () => {
  // execPath and home are relative, so only PATH folders can reach the file check.
  const asked = (Path: string) => {
    const fs = fakeFiles([])
    findOrcaExe({ platform: 'win32', env: { Path }, home: '', execPath: 'Orca.exe', isFile: fs.isFile })
    return fs.asked
  }
  // A drive-relative `Q:` means "the current folder on Q:", not the root of Q:.
  assert.deepEqual(asked('Q:'), [])
  assert.deepEqual(asked('Q:\\'), ['Q:\\orca.exe'])
  for (const folder of ['Q:', 'q:', 'Q:.', '\\\\server', '\\\\server\\', '.', '..\\bin']) {
    assert.deepEqual(asked(folder), [], folder)
  }
  assert.deepEqual(asked('Q:;Q:\\tools;\\\\server;\\\\server\\share'), ['Q:\\tools\\orca.exe', '\\\\server\\share\\orca.exe'])
})

test('Windows: the app folder and LOCALAPPDATA are checked before a name is joined, and skipped when relative', () => {
  const asked = (env: Record<string, string>, execPath: string, home = '') => {
    const fs = fakeFiles([])
    findOrcaExe({ platform: 'win32', env, home, execPath, isFile: fs.isFile })
    return fs.asked
  }
  // A drive-relative or incomplete UNC folder would become a root path once a name is joined
  // (`Q:` → `Q:\Programs\…`, `\\server` → `\\server\Programs\…`), so the candidate is skipped.
  for (const LOCALAPPDATA of ['Q:', '\\\\server', '\\\\server\\', '\\server', 'AppData\\Local']) {
    assert.deepEqual(asked({ LOCALAPPDATA }, 'Orca.exe', WIN_HOME), [], LOCALAPPDATA)
  }
  for (const execPath of ['Q:Orca.exe', 'Orca.exe']) {
    assert.deepEqual(asked({}, execPath), [], execPath)
  }
  // Absolute folders are still looked in.
  assert.deepEqual(asked({ LOCALAPPDATA: 'Q:\\' }, 'Q:\\Orca.exe'), [
    'Q:\\resources\\bin\\orca.exe',
    'Q:\\Programs\\orca\\resources\\bin\\orca.exe',
  ])
  assert.deepEqual(asked({ LOCALAPPDATA: '\\\\server\\share\\Local' }, '\\\\server\\share\\Orca\\Orca.exe'), [
    '\\\\server\\share\\Orca\\resources\\bin\\orca.exe',
    '\\\\server\\share\\Local\\Programs\\orca\\resources\\bin\\orca.exe',
  ])
})

test('Windows: without LOCALAPPDATA the home is checked before AppData is joined, and skipped when relative', () => {
  // execPath is relative and PATH is empty, so only the default install can reach the file check.
  const asked = (home: string) => {
    const fs = fakeFiles([])
    findOrcaExe({ platform: 'win32', env: {}, home, execPath: 'Orca.exe', isFile: fs.isFile })
    return fs.asked
  }
  assert.deepEqual(asked('Q:\\Users\\Sample'), ['Q:\\Users\\Sample\\AppData\\Local\\Programs\\orca\\resources\\bin\\orca.exe'])
  assert.deepEqual(asked('\\\\sample\\profiles\\Sample'), [
    '\\\\sample\\profiles\\Sample\\AppData\\Local\\Programs\\orca\\resources\\bin\\orca.exe',
  ])
  // A server with no share would take AppData as its share (`\\sample\AppData\…`), a drive-relative
  // `Q:` would become the root of Q:, and a relative home is no place at all.
  for (const home of ['\\\\sample', '\\\\sample\\', 'Q:', 'Q:Users\\Sample', 'Users\\Sample', '']) {
    assert.deepEqual(asked(home), [], home)
  }
})

test('Windows: the file name is matched without letter case and the path comes back normalized', () => {
  const orcaCli = 'E:/Tools/./CLI/../ORCA.EXE'
  assert.deepEqual(win(['E:\\Tools\\ORCA.EXE'], { orcaCli }).result, { ok: true, path: 'E:\\Tools\\ORCA.EXE' })
  // Only orca.exe is taken from PATH: an orca.cmd beside it is never looked at.
  const { asked } = win([], { env: { Path: 'C:\\npm' } })
  assert.ok(asked.every((path) => path.endsWith('\\orca.exe')))
})

test('macOS: beside the app is Contents/Resources/bin/orca, then /Applications, then PATH', () => {
  const run = (files: string[], extra: Partial<FindExeInput> = {}) => {
    const fs = fakeFiles(files)
    const result = findOrcaExe({
      platform: 'darwin',
      env: { PATH: '/opt/homebrew/bin:/usr/local/bin' },
      home: '/Users/alice',
      execPath: '/Users/alice/Apps/Orca.app/Contents/MacOS/Orca',
      isFile: fs.isFile,
      ...extra,
    })
    return { result, asked: fs.asked }
  }
  const { result, asked } = run([])
  assert.equal(result.ok, false)
  assert.deepEqual(asked, [
    '/Users/alice/Apps/Orca.app/Contents/Resources/bin/orca',
    MAC_BESIDE,
    '/opt/homebrew/bin/orca',
    '/usr/local/bin/orca',
  ])
  assert.deepEqual(run([MAC_BESIDE], { execPath: MAC_APP }).result, { ok: true, path: MAC_BESIDE })
  assert.deepEqual(run(['/usr/local/bin/orca']).result, { ok: true, path: '/usr/local/bin/orca' })
  assert.deepEqual(run(['/x/orca'], { orcaCli: '/x/orca' }).result, { ok: true, path: '/x/orca' })
  for (const orcaCli of ['/x/orca.exe', '/x/orca.sh', 'x/orca', './orca']) {
    const wrong = run(['/x/orca', MAC_BESIDE], { orcaCli })
    assert.equal(wrong.result.ok, false, orcaCli)
    assert.deepEqual(wrong.asked, [], orcaCli)
  }
})

test('Linux: beside the app, then PATH; there is no default install folder', () => {
  const fs = fakeFiles(['/usr/bin/orca'])
  const result = findOrcaExe({
    platform: 'linux',
    env: { PATH: '/home/alice/.local/bin::relative/bin:/usr/bin' },
    home: '/home/alice',
    execPath: '/opt/Orca/orca-app',
    isFile: fs.isFile,
  })
  assert.deepEqual(result, { ok: true, path: '/usr/bin/orca' })
  assert.deepEqual(fs.asked, ['/opt/Orca/resources/bin/orca', '/home/alice/.local/bin/orca', '/usr/bin/orca'])
})

test('a candidate that is not a regular file is skipped, and nothing found is not_found', () => {
  const fs = fakeFiles([])
  const result = findOrcaExe({
    platform: 'linux',
    env: {},
    home: '/home/alice',
    execPath: '/opt/Orca/orca-app',
    isFile: fs.isFile,
  })
  assert.equal(result.ok, false)
  if (!result.ok) assert.ok(result.message.length > 0)
})

test('the real file check says yes only for a regular file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-exe-'))
  try {
    const file = join(dir, 'orca.exe')
    writeFileSync(file, '')
    assert.equal(isRegularFile(file), true)
    assert.equal(isRegularFile(dir), false)
    assert.equal(isRegularFile(join(dir, 'missing.exe')), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
