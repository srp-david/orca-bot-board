import assert from 'node:assert/strict'
import { test } from 'node:test'
import { childEnv } from '../src/reader/child-env.ts'

// Made-up home folders: a Korean user name with a space-free path, and one with a space.
const WIN_HOME = 'C:\\Users\\사용자'
const WIN_HOME_SPACED = 'D:\\Users\\alice smith'

/** A copy of `env` frozen so any write to the input throws. */
const frozen = (env: Record<string, string>) => Object.freeze({ ...env })

test('on Windows, fills USERPROFILE, APPDATA and LOCALAPPDATA from the home folder when absent', () => {
  const env = frozen({ PATH: 'C:\\Windows' })
  assert.deepEqual(childEnv({ env, platform: 'win32', home: WIN_HOME }), {
    PATH: 'C:\\Windows',
    USERPROFILE: WIN_HOME,
    APPDATA: 'C:\\Users\\사용자\\AppData\\Roaming',
    LOCALAPPDATA: 'C:\\Users\\사용자\\AppData\\Local',
  })
  const spaced = childEnv({ env, platform: 'win32', home: WIN_HOME_SPACED })
  assert.equal(spaced.APPDATA, 'D:\\Users\\alice smith\\AppData\\Roaming')
})

test('on Windows, keeps USERPROFILE, APPDATA and LOCALAPPDATA that are already set', () => {
  const env = frozen({
    USERPROFILE: 'E:\\profile',
    APPDATA: 'E:\\roaming',
    LOCALAPPDATA: 'E:\\local',
  })
  assert.deepEqual(childEnv({ env, platform: 'win32', home: WIN_HOME }), env)
})

test('on Windows, a variable already set in another letter case counts as set', () => {
  const env = frozen({ AppData: 'E:\\roaming', userprofile: 'E:\\profile' })
  const out = childEnv({ env, platform: 'win32', home: WIN_HOME })
  assert.deepEqual(out, {
    AppData: 'E:\\roaming',
    userprofile: 'E:\\profile',
    LOCALAPPDATA: 'C:\\Users\\사용자\\AppData\\Local',
  })
})

test('on Windows, orcaDataDir becomes APPDATA whether or not APPDATA was set', () => {
  const dataDir = 'F:\\Orca 데이터'
  assert.equal(childEnv({ env: frozen({}), platform: 'win32', home: WIN_HOME, orcaDataDir: dataDir }).APPDATA, dataDir)
  const out = childEnv({
    env: frozen({ AppData: 'E:\\roaming' }),
    platform: 'win32',
    home: WIN_HOME,
    orcaDataDir: dataDir,
  })
  assert.equal(out.APPDATA, dataDir)
  assert.ok(!('AppData' in out), 'the old spelling is replaced, not left beside it')
  // An empty setting means "not set".
  assert.equal(childEnv({ env: frozen({}), platform: 'win32', home: WIN_HOME, orcaDataDir: '' }).APPDATA,
    'C:\\Users\\사용자\\AppData\\Roaming')
})

test('keeps ORCA_USER_DATA_PATH as it is', () => {
  const env = frozen({ ORCA_USER_DATA_PATH: 'G:\\orca-data' })
  assert.equal(childEnv({ env, platform: 'win32', home: WIN_HOME }).ORCA_USER_DATA_PATH, 'G:\\orca-data')
  assert.equal(childEnv({ env, platform: 'linux', home: '/home/alice' }).ORCA_USER_DATA_PATH, 'G:\\orca-data')
})

test('removes ELECTRON_RUN_AS_NODE, ORCA_ENVIRONMENT and ORCA_PAIRING_CODE on every platform', () => {
  const env = frozen({
    ELECTRON_RUN_AS_NODE: '1',
    ORCA_ENVIRONMENT: 'remote',
    ORCA_PAIRING_CODE: 'pair-code',
    HOME: '/home/alice',
  })
  for (const platform of ['linux', 'darwin'] as const) {
    assert.deepEqual(childEnv({ env, platform, home: '/home/alice' }), { HOME: '/home/alice' }, platform)
  }
  const win = childEnv({
    env: frozen({ Electron_Run_As_Node: '1', orca_environment: 'x', ORCA_PAIRING_CODE: 'y' }),
    platform: 'win32',
    home: WIN_HOME,
  })
  assert.deepEqual(Object.keys(win).sort(), ['APPDATA', 'LOCALAPPDATA', 'USERPROFILE'])
})

test('off Windows, fills nothing and ignores orcaDataDir', () => {
  const env = frozen({ HOME: '/Users/alice', LANG: 'ko_KR.UTF-8' })
  for (const platform of ['darwin', 'linux'] as const) {
    assert.deepEqual(childEnv({ env, platform, home: '/Users/alice', orcaDataDir: '/data' }), env, platform)
  }
  // On Linux names are case-sensitive: a lower-case look-alike is a different variable.
  const linux = childEnv({ env: frozen({ electron_run_as_node: '1' }), platform: 'linux', home: '/home/a' })
  assert.deepEqual(linux, { electron_run_as_node: '1' })
})

test('drops unset (undefined) entries and never changes the input object', () => {
  const env: Record<string, string | undefined> = { PATH: '/bin', EMPTY: undefined, ELECTRON_RUN_AS_NODE: '1' }
  const before = { ...env }
  const out = childEnv({ env, platform: 'win32', home: WIN_HOME, orcaDataDir: 'F:\\data' })
  assert.deepEqual(env, before)
  assert.ok(!('EMPTY' in out))
  assert.notEqual(out, env)
})
