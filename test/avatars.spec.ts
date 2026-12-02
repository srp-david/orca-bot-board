// Avatars (docs/design.md 12.3): which picture a bot has, and the pictures themselves.
import assert from 'node:assert/strict'
import { posix, win32 } from 'node:path'
import { test } from 'node:test'
import { createAvatarsStore, type AvatarFs, type AvatarsStore } from '../src/avatars.ts'
import type { RawBotList, RawWorktreePs } from '../src/model/guards.ts'
import type { RawInput } from '../src/model/snapshot.ts'

const BOT = '00000000-0000-4000-8000-000000000001'
const OTHER = '00000000-0000-4000-8000-000000000002'

const read = <T>(data: T) => ({ data, lastOkAt: 1, error: null })

/** Bots by id, each with the paths of its home worktrees. */
function rawWith(homes: Record<string, string[]>): RawInput {
  const bots = Object.keys(homes).map((id, i) => ({ id, name: `bot-${i}`, agent: 'claude', paused: false, specialty: '', chats: null }))
  const worktrees = Object.entries(homes).flatMap(([bot, paths]) =>
    paths.map((path, i) => ({
      worktreeId: `${bot}-${i}`, displayName: 'ws', path, branch: '', status: null, bot, botHome: true,
      lastActivityAt: null, isArchived: false, agents: [],
    })),
  )
  return {
    bots: read({ bots } as unknown as RawBotList),
    worktrees: read({ totalCount: worktrees.length, truncated: false, worktrees } as RawWorktreePs),
  }
}

type Bytes = string | Uint8Array
type Entry = { text: Bytes; realpath?: string } | { dir: true } | { link: string } | { denied: true }

const codeError = (code: string) => Object.assign(new Error(code), { code })

/** A file system made of `entries` and the folders above them only. Windows paths ignore case. */
function fakeFs(platform: NodeJS.Platform, entries: Record<string, Entry>) {
  const path = platform === 'win32' ? win32 : posix
  const keyOf = (p: string) => (platform === 'win32' ? path.normalize(p).toLowerCase() : path.normalize(p))
  const all = new Map<string, { path: string; entry: Entry }>()
  const put = (p: string, entry: Entry) => all.set(keyOf(p), { path: path.normalize(p), entry })
  for (const [p, entry] of Object.entries(entries)) {
    for (let dir = path.dirname(p); dir !== path.dirname(dir); dir = path.dirname(dir)) {
      if (!all.has(keyOf(dir))) put(dir, { dir: true })
    }
    put(p, entry)
  }
  const asked: string[] = []
  const find = (p: string) => {
    asked.push(p)
    const found = all.get(keyOf(p))
    if (found === undefined) throw codeError('ENOENT')
    if ('denied' in found.entry) throw codeError('EACCES')
    return found
  }
  const fs: AvatarFs = {
    async lstat(p) {
      const { entry } = find(p)
      return {
        size: 'text' in entry ? Buffer.from(entry.text as string).length : 0,
        isFile: () => 'text' in entry,
        isDirectory: () => 'dir' in entry,
        isSymbolicLink: () => 'link' in entry,
      }
    },
    async realpath(p) {
      const { entry, path: own } = find(p)
      if ('link' in entry) return entry.link
      return ('realpath' in entry && entry.realpath) || own
    },
    async readdir(p) {
      const { path: dir } = find(p)
      return [...all.values()].filter((e) => keyOf(path.dirname(e.path)) === keyOf(dir)).map((e) => path.basename(e.path))
    },
    async readFile(p) {
      const { entry } = find(p)
      const target = 'link' in entry ? find(entry.link).entry : entry
      if (!('text' in target)) throw codeError('EISDIR')
      return Buffer.from(target.text as string)
    },
  }
  return { fs, asked, put, drop: (p: string) => all.delete(keyOf(p)) }
}

const storeOn = (platform: NodeJS.Platform, fs: AvatarFs, mascotDirs: string[] = []): AvatarsStore =>
  createAvatarsStore({ platform, fs, mascotDirs })

const HOME = '/demo/hub/home'

/** What the bot at HOME shows with `botJson` as its bot.json. */
async function metaOf(botJson: unknown, entry?: Entry) {
  const text = typeof botJson === 'string' ? botJson : JSON.stringify(botJson)
  const { fs } = fakeFs('linux', { [`${HOME}/bot.json`]: entry ?? { text } })
  const store = storeOn('linux', fs)
  await store.sync(rawWith({ [BOT]: [HOME] }))
  return store.current().get(BOT)
}
const avatarMeta = (avatar: unknown) => metaOf({ id: BOT, avatar })
const NONE = { avatarKey: null }

test('AC-5: bot.json avatar is a mascot key, an upload key with the bot id, or a short text to show', async () => {
  assert.deepEqual(await avatarMeta('mascot:A1'), { avatarKey: 'mascot:A1' })
  assert.deepEqual(await avatarMeta('upload:v-1_Z'), { avatarKey: `upload:${BOT}:v-1_Z` })
  assert.deepEqual(await avatarMeta(`upload:${'x'.repeat(64)}`), { avatarKey: `upload:${BOT}:${'x'.repeat(64)}` })
  assert.deepEqual(await avatarMeta('🦊'), { avatarKey: null, fallback: '🦊' })
  assert.deepEqual(await avatarMeta('  👩‍💻 '), { avatarKey: null, fallback: '👩‍💻' })
  assert.deepEqual(await avatarMeta('12345678'), { avatarKey: null, fallback: '12345678' })
})

test('AC-2: bot.json avatar of any other shape is no picture and no text of its own', async () => {
  const bad: unknown[] = [
    undefined, null, 1, {}, ['mascot:A1'], '', '   ', '123456789', '🦊'.repeat(9),
    'mascot:a1', 'mascot:A12', 'mascot:AA', 'mascot:A1\n', 'mascot:../A1', 'mascot:', ' mascot:A1',
    'upload:', `upload:${'x'.repeat(65)}`, 'upload:a/b', 'upload:..', 'upload:a.b', 'upload:v1\n', `upload:${OTHER}:v1`,
    'a/b', 'a\\b', 'a:b', '<b>', '"a"', "a'b", '../x',
    'a\u0000', '🦊\n', '\t🦊', 'a\u001fb', 'a\u007f', 'a\u009f',
  ]
  for (const avatar of bad) assert.deepEqual(await avatarMeta(avatar), NONE, JSON.stringify(avatar))
})

test('AC-5: only id and avatar of bot.json count, and only when the id is the bot', async () => {
  const full = { id: BOT, avatar: 'mascot:A1', avatarKey: 'upload:x', fallback: 'X', name: 'other', token: 'secret' }
  assert.deepEqual(await metaOf(full), { avatarKey: 'mascot:A1' })
  assert.deepEqual(await metaOf({ id: OTHER, avatar: 'mascot:A1' }), NONE)
  assert.deepEqual(await metaOf({ avatar: 'mascot:A1' }), NONE)
  assert.deepEqual(await metaOf({ id: [BOT], avatar: 'mascot:A1' }), NONE)
})

test('AC-5: a bot.json that is missing, broken, unreadable, too large or not a plain file is no picture', async () => {
  const good = JSON.stringify({ id: BOT, avatar: 'mascot:A1' })
  for (const text of ['', '{', 'null', '[]', '"mascot:A1"', '1', good.slice(0, -1)]) assert.deepEqual(await metaOf(text), NONE, text)
  const padded = (bytes: number) => good + ' '.repeat(bytes - good.length)
  assert.deepEqual(await metaOf(padded(64 * 1024)), { avatarKey: 'mascot:A1' })
  assert.deepEqual(await metaOf(padded(64 * 1024 + 1)), NONE)
  for (const entry of [{ denied: true }, { dir: true }, { link: `${HOME}/real.json` }] as Entry[]) {
    assert.deepEqual(await metaOf('', entry), NONE, JSON.stringify(entry))
  }
  assert.deepEqual(await metaOf('', { text: good, realpath: '/demo/elsewhere/bot.json' }), NONE)
})

test('AC-2: the bot folder is the one home path, a folder and not a link', async () => {
  const text = JSON.stringify({ id: BOT, avatar: 'mascot:A1' })
  const metaAt = async (paths: string[], entries: Record<string, Entry>) => {
    const { fs, asked } = fakeFs('linux', entries)
    const store = storeOn('linux', fs)
    await store.sync(rawWith({ [BOT]: paths }))
    return { meta: store.current().get(BOT), asked }
  }
  const files = { '/demo/a/bot.json': { text }, '/demo/b/bot.json': { text } }
  assert.deepEqual((await metaAt(['/demo/a'], files)).meta, { avatarKey: 'mascot:A1' })
  assert.deepEqual((await metaAt(['/demo/a', '/demo/a/'], files)).meta, { avatarKey: 'mascot:A1' }, 'one path, listed twice')
  for (const paths of [[], ['/demo/a', '/demo/b'], [''], ['demo/a'], ['.']]) {
    assert.deepEqual(await metaAt(paths, files), { meta: NONE, asked: [] }, JSON.stringify(paths))
  }
  const linked = { ...files, '/demo/link': { link: '/demo/a' }, '/demo/link/bot.json': { text }, '/demo/file': { text } }
  for (const path of ['/demo/link', '/demo/link/', '/demo/link/.', '/demo/file', '/demo/missing']) {
    assert.deepEqual((await metaAt([path], linked)).meta, NONE, path)
  }
})

test('AC-5: current() follows the latest sync: changed avatars, and bots that left the list', async () => {
  const { fs, put } = fakeFs('linux', { [`${HOME}/bot.json`]: { text: JSON.stringify({ id: BOT, avatar: 'mascot:A1' }) } })
  const store = storeOn('linux', fs)
  assert.equal(store.current().size, 0)
  await store.sync(rawWith({ [BOT]: [HOME], [OTHER]: [] }))
  assert.deepEqual([...store.current()], [[BOT, { avatarKey: 'mascot:A1' }], [OTHER, NONE]])
  put(`${HOME}/bot.json`, { text: JSON.stringify({ id: BOT, avatar: '🦊' }) })
  await store.sync(rawWith({ [BOT]: [HOME] }))
  assert.deepEqual([...store.current()], [[BOT, { avatarKey: null, fallback: '🦊' }]])
  await store.sync({})
  assert.equal(store.current().size, 0)
})
