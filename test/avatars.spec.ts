// Avatars (docs/design.md 12.3): which picture a bot has, and the pictures themselves.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, posix, win32 } from 'node:path'
import { test } from 'node:test'
import { createAvatarsStore, isInsideDir, type AvatarFs, type AvatarsStore } from '../src/avatars.ts'
import type { RawBotList, RawWorktreePs } from '../src/model/guards.ts'
import { build, type RawInput } from '../src/model/snapshot.ts'
import { avatarDisplayOf, createPanelAvatarCache, isSafeAvatarDataUri } from '../src/panel/avatars.ts'
import type { Env } from '../src/reader/child-env.ts'
import { readRepoFile, repoFiles } from './guards.ts'

const BOT = '00000000-0000-4000-8000-000000000001'
const OTHER = '00000000-0000-4000-8000-000000000002'

const read = <T>(data: T) => ({ data, lastOkAt: 1, error: null })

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
type Entry = { text: Bytes; realpath?: string } | { dir: true; realpath?: string } | { link: string } | { denied: true }

const codeError = (code: string) => Object.assign(new Error(code), { code })

function fakeFs(platform: NodeJS.Platform, entries: Record<string, Entry>) {
  const path = platform === 'win32' ? win32 : posix
  const keyOf = (p: string) => (platform === 'win32' ? path.normalize(p).toLowerCase() : path.normalize(p))
  const all = new Map<string, { path: string; entry: Entry }>()
  const put = (p: string, entry: Entry) => all.set(keyOf(p), { path: path.normalize(p), entry })
  for (const [p, entry] of Object.entries(entries)) {
    for (let dir = path.dirname(p); !all.has(keyOf(dir)); dir = path.dirname(dir)) put(dir, { dir: true })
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
      if ('realpath' in entry && entry.realpath) return entry.realpath
      for (let at = own; ; at = path.dirname(at)) {
        const here = all.get(keyOf(at))?.entry
        if (here !== undefined && 'link' in here) return path.join(here.link, path.relative(at, own))
        if (at === path.dirname(at)) return own
      }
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
  for (const entry of [{ denied: true }, { dir: true }] as Entry[]) assert.deepEqual(await metaOf('', entry), NONE, JSON.stringify(entry))
  assert.deepEqual(await metaOf('', { text: good, realpath: '/demo/elsewhere/bot.json' }), NONE)
})

test('AC-5: a bot.json that is not UTF-8 is no picture, and the bot shows the first letter of its name', async () => {
  const withBytes = (bytes: number[]) => Buffer.concat([Buffer.from(`{"id":"${BOT}","avatar":"`), Buffer.from(bytes), Buffer.from('"}')])
  assert.deepEqual(await metaOf('', { text: withBytes([0x41]) }), { avatarKey: null, fallback: 'A' })
  for (const bytes of [[0xff], [0xc3, 0x28], [0xed, 0xa0, 0x80], [0xf0, 0x9f, 0xa6], [0x41, 0x80]]) {
    const { fs } = fakeFs('linux', { [`${HOME}/bot.json`]: { text: withBytes(bytes) } })
    const store = storeOn('linux', fs)
    const raw = rawWith({ [BOT]: [HOME] })
    await store.sync(raw)
    assert.deepEqual(store.current().get(BOT), NONE, String(bytes))
    const [bot] = build(raw, null, 1, null, undefined, store.current()).bots
    assert.deepEqual([bot!.avatarKey, bot!.fallback], [null, 'B'], String(bytes))
  }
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

const DIR = '/demo/orca/assets'
const SAFE_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><path d="M0 0h8v8z"/></svg>'

async function mascotOf(svg: Bytes, name = 'A1-abcDEF_-.svg', key = 'mascot:A1') {
  const { fs } = fakeFs('linux', { [`${DIR}/${name}`]: { text: svg } })
  return (await storeOn('linux', fs, [DIR]).get([key]))[key]
}

test('AC-1: a safe mascot SVG is a base64 data URI of its own bytes', async () => {
  assert.equal(await mascotOf('<svg/>'), 'data:image/svg+xml;base64,PHN2Zy8+')
  const safe = [
    SAFE_SVG, `\n  ${SAFE_SVG}`, `﻿${SAFE_SVG}`, '<SVG></SVG>', '<svg\n/>',
    '<svg><defs><filter id="f1"/></defs><g filter="url(#f1)"/><g filter="url( \'#f1\' )"/></svg>',
    '<svg xmlns:xlink="http://www.w3.org/1999/xlink"><use href="#a-1"/><use xlink:href = \'#b.2\'/></svg>',
    '<svg><desc>description of one subscription on a horizon</desc><title>a &amp; b</title></svg>',
  ]
  for (const svg of safe) {
    const uri = await mascotOf(svg)
    assert.ok(uri?.startsWith('data:image/svg+xml;base64,'), svg)
    assert.equal(Buffer.from(uri!.split(',')[1]!, 'base64').toString('utf8'), svg)
  }
})

test('AC-1: only the references of an SVG must stay inside it: an id, a title or a link to an id may say href', async () => {
  const safe = [
    '<svg><defs><path id="href" d="M0 0"/></defs><use href="#href"/></svg>',
    '<svg><title>href</title><circle r="4"/></svg>',
    '<svg xmlns:xlink="http://www.w3.org/1999/xlink"><g id="xlink:href"/><use xlink:href="#xlink-href"/></svg>',
    '<svg><title>href = "https://example.com"</title><g class="href a>b" data-href="x"/></svg>',
    "<svg><g id='href'\n/><use\thref\r\n=\n'#href' /></svg >",
  ]
  for (const svg of safe) assert.equal(await mascotOf(svg), `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`, svg)
  const bad = [
    '<use href="https://example.com/x.svg#a"/>', '<use id="href" href="https://example.com/x.svg#a"/>', '<use href="#href" xlink:href="http://example.com/a"/>',
    `<g id="a>b" ><use title='"' href="http://example.com"/></g>`, `<g title="<use href='#a'/>"/>`, '<use HREF="http://example.com"/>', '<use any:href="http://example.com"/>',
    '<a href="javascript:alert(1)"/>', '<a &#x68;ref="http://example.com"/>', '<a href="&#x68;ttp://example.com"/>', '<use href="#a&quot; x"/>', '<use href="# "/>', '<use href="#"/>',
    '<use href/>', '<use href = />', '<use href=http://example.com/>', '<use href="http://example.com/>', '<use/href="http://example.com"/>', '<use id="a"href="#a"/>',
    '<use \u00a0href="http://example.com"/>', '<use é:href="http://example.com"/>', '< use href="http://example.com"/>', '<title>1 < 2</title>', '</use href="#a">',
    '<animate attributeName="href" to="#a"/>', '<set ATTRIBUTENAME=" x:HREF " to="a"/>',
  ].map((content) => `<svg>${content}</svg>`)
  for (const svg of bad) assert.equal(await mascotOf(svg), null, svg)
})

test('AC-1: a link to an id inside an SVG may be in any script, but holds letters, digits, marks, _, - and . only', async () => {
  const inside = (content: string) => `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">${content}</svg>`
  const refs = (ref: string) => [
    `<use href="${ref}"/>`, `<use xlink:href='${ref}'/>`,
    `<rect clip-path="url(${ref})" width="8" height="8"/>`, `<rect clip-path="url( '${ref}' )"/>`, `<rect clip-path='URL("${ref}")'/>`,
  ].map(inside)
  const ids = ['별', '\u1107\u1167\u11af', 'é', 'e\u0301', '星', 'नमस्ते', '\u{20000}', '٣', '별_1-가.b', 'star']
  const safe = [
    '<svg xmlns="http://www.w3.org/2000/svg"><defs><rect id="별" width="8" height="8"/></defs><use href="#별"/></svg>',
    inside('<defs><rect id="별" width="8" height="8"/></defs><use xlink:href="#별"/>'),
    inside('<defs><clipPath id="별"><rect width="8" height="8"/></clipPath></defs><rect clip-path="url(#별)" width="8" height="8"/>'),
    ...ids.flatMap((id) => refs(`#${id}`)),
  ]
  for (const svg of safe) assert.equal(await mascotOf(svg), `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`, svg)
  const notIds = [
    ' ', '\t', '\n', '\u00a0', '\u3000', '\u0001', '\u007f', '\u0085', '\u200b', '\u200d', '\u202e', '\ufeff', '\ufffd',
    ':', '/', '\\', '?', '#', '&', '&amp;', ';', '(', '"', "'", '<', '>', '%', '=', ',', '@', '\uff1a', '\uff0f', '\uff03', '★', '⭐',
  ]
  const bad = [
    '#', '별', 'https://example.com/x.svg#별', '//example.com/x.svg#별', '/x.svg#별', 'x.svg#별', '별.svg#별', 'javascript:별', 'javascript:alert(1)#별', 'data:image/svg+xml,별#별', '\uff03별', '#)별',
    ...notIds.flatMap((c) => [`#${c}별`, `#별${c}별`]),
  ].flatMap(refs).concat(inside('<use href="#별)"/>'))
  for (const svg of bad) assert.equal(await mascotOf(svg), null, JSON.stringify(svg))
})

test('AC-1: only the CSS spaces, which are ASCII, may surround the link to an id in a url()', async () => {
  const inside = (content: string) => `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><defs><clipPath id="별"/></defs>${content}</svg>`
  const urls = (before: string, after: string) => [
    `<rect clip-path="url(${before}#별${after})"/>`, `<rect clip-path="url(${before}'#별'${after})"/>`, `<rect clip-path='url(${before}"#별"${after})'/>`,
    `<style>rect{clip-path:url(${before}"#별"${after})}</style>`,
  ].map(inside)
  const hrefs = (before: string, after: string) => [`<use href="${before}#별${after}"/>`, `<use xlink:href='${before}#별${after}'/>`].map(inside)
  const cssSpaces = [' ', '\t', '\r', '\n', '\f', ' \t\r\n\f']
  const safe = [...urls('', ''), ...hrefs('', ''), ...urls('\t', '\n'), ...cssSpaces.flatMap((s) => [...urls(s, ''), ...urls('', s), ...urls(s, s)])]
  for (const svg of safe) assert.equal(await mascotOf(svg), `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`, JSON.stringify(svg))
  const otherSpaces = ['\u00a0', '\u3000', '\ufeff', '\v', '\u0085', '\u1680', '\u2003', '\u200b', '\u2028', '\u2029', '\u202f', '\u205f']
  const around = otherSpaces.flatMap((s) => [[s, ''], ['', s], [` ${s}`, ''], [`${s} `, ''], ['', ` ${s}`], ['', `${s} `]] as const)
  for (const svg of around.flatMap(([before, after]) => [...urls(before, after), ...hrefs(before, after)])) assert.equal(await mascotOf(svg), null, JSON.stringify(svg))
})

test('AC-1: an SVG with a script, handler, javascript:, foreignObject, outside href, @import or outside url() is null', async () => {
  const inside = (content: string) => `<svg xmlns="http://www.w3.org/2000/svg">${content}</svg>`
  const bad = [
    ...[
      '<script>1</script>', '<SCRIPT/>', '<script\n>1</script>', '<s:script/>', '<g><script href="#a"/></g>',
      '<foreignObject/>', '<FOREIGNOBJECT>x</FOREIGNOBJECT>', '<s:foreignObject/>',
      '<g onload="x()"/>', '<g ONLOAD="x()"/>', '<g onclick = \'x()\'/>', '<g x="1"\nonbegin\n=\n"x()"/>',
      '<a href="javascript:x()"/>', '<a href="JavaScript:x()"/>', '<g x="java\nscript:x()"/>', '<set to="javascript:x()"/>',
      '<image href="http://example.com/a.png"/>', '<image xlink:href="https://example.com/a.png"/>', '<use href="//example.com/a#b"/>',
      '<use href="/a.svg#b"/>', '<use href="a.svg#b"/>', '<use href="data:image/svg+xml,x"/>', '<use href=""/>', '<use href=#a/>',
      '<use x:HREF = "file:///a"/>', '<use href\n=\n"http://example.com"/>', '<use href="#a" xlink:href="a"/>',
      '<animate attributeName="href" to="http://example.com"/>', '<set attributeName="xlink:href" to="a"/>', '<g xml:base="http://example.com"/>',
      '<style>@import "a.css";</style>', '<style>@IMPORT url(#a)</style>', '<style>@ import "a"</style>',
      '<g fill="url(http://example.com)"/>', '<g fill="URL(a.svg#b)"/>', '<g fill="url( \'//example.com\' )"/>', '<g fill="url(data:x)"/>',
      '<g fill="url(#a) url(b)"/>', '<style>g{fill:url(/**/http://example.com)}</style>', '<style>g{fill:url\n("x")}</style>',
      '<style>g{background:image-set("http://example.com/a" 1x)}</style>',
      '<iframe xmlns="http://www.w3.org/1999/xhtml" src="http://example.com"/>',
    ].map(inside),
    ...[
      '<a title="&#106;avascript:x"/>', '<g fill="u&#x72;l(http://example.com)"/>', '<g x="&foo;"/>', '<g x="&amp"/>',
      '<style>g{fill:u\\72l(http://example.com)}</style>', '<style>@\\69mport "a"</style>',
      '<style>@im<!-- -->port "a"</style>', '<style>@im<![CDATA[port "a"]]></style>', '<!DOCTYPE svg>', '<!ENTITY a "b">', '<?xml-stylesheet href="#a"?>',
    ].map(inside),
  ]
  for (const svg of bad) assert.equal(await mascotOf(svg), null, svg)
})

test('AC-1: a file that does not start with <svg, or is not UTF-8, is null', async () => {
  const bad: Bytes[] = [
    '', ' ', 'svg', '<svgx/>', '<s vg/>', '< svg/>', `<?xml version="1.0"?>${SAFE_SVG}`, `<!-- a -->${SAFE_SVG}`, `x${SAFE_SVG}`,
    '<html><svg/></html>', '<!DOCTYPE svg><svg/>', '<svg', Buffer.from(SAFE_SVG, 'utf16le'),
    Buffer.concat([Buffer.from('<svg>'), Buffer.from([0xff, 0xfe]), Buffer.from('</svg>')]),
  ]
  for (const svg of bad) assert.equal(await mascotOf(svg), null, String(svg))
})

test('AC-2: a mascot SVG is at most 64 KB, and its name is the id, 8 characters and .svg', async () => {
  const sized = (bytes: number) => `<svg>${' '.repeat(bytes - 11)}</svg>`
  assert.equal(sized(100).length, 100)
  assert.notEqual(await mascotOf(sized(64 * 1024)), null)
  assert.equal(await mascotOf(sized(64 * 1024 + 1)), null)
  assert.notEqual(await mascotOf(SAFE_SVG, 'A1-01234567.svg'), null)
  const names = ['A1.svg', 'A1-.svg', 'A1-0123456.svg', 'A1-012345678.svg', 'A1-0123456!.svg', 'A1-01234567.SVG', 'A1-01234567.svg.bak', 'A1-01234567.png', 'xA1-01234567.svg', 'a1-01234567.svg', 'B1-01234567.svg']
  for (const name of names) assert.equal(await mascotOf(SAFE_SVG, name), null, name)
})

test('AC-2: keys of any other shape are null without a look at the disk', async () => {
  const { fs, asked } = fakeFs('linux', { [`${DIR}/A1-01234567.svg`]: { text: SAFE_SVG } })
  const store = storeOn('linux', fs, [DIR])
  const keys = ['', 'A1', 'mascot:', 'mascot:a1', 'mascot:A12', 'mascot:../A1', 'mascot:A1\n', 'mascot:.*', 'upload:x', `upload:${BOT}`, `upload:${BOT}:a/b`, `upload:${BOT}:..`, '/etc/passwd', '__proto__']
  for (const key of keys) assert.deepEqual(Object.entries(await store.get([key])), [[key, null]], key)
  assert.deepEqual(asked, [])
})

test('AC-2: a mascot folder or file that is a link, not a plain one, or really elsewhere is not used', async () => {
  const file = `${DIR}/A1-01234567.svg`
  const entries: Record<string, Entry>[] = [
    { [file]: { link: '/demo/x.svg' }, '/demo/x.svg': { text: SAFE_SVG } },
    { [file]: { dir: true } },
    { [file]: { denied: true } },
    { [file]: { text: SAFE_SVG, realpath: '/demo/x.svg' } },
    { [file]: { text: SAFE_SVG, realpath: '/demo/orca/assets-2/A1-01234567.svg' } },
    { [file]: { text: SAFE_SVG }, [DIR]: { link: '/demo/x' } },
    { [file]: { text: SAFE_SVG }, [DIR]: { text: 'a file' } },
    { [file]: { text: SAFE_SVG }, [DIR]: { denied: true } },
    {},
  ]
  for (const e of entries) {
    assert.deepEqual(await storeOn('linux', fakeFs('linux', e).fs, [DIR]).get(['mascot:A1']), { 'mascot:A1': null }, JSON.stringify(e))
  }
})

test('AC-5: folders are tried in order until one has a picture that passes', async () => {
  const { fs } = fakeFs('linux', {
    '/demo/bad/A1-01234567.svg': { text: '<svg><script/></svg>' },
    '/demo/good/A1-00000000.svg': { text: 'not a picture' },
    '/demo/good/A1-01234567.svg': { text: '<svg/>' },
    '/demo/later/A1-01234567.svg': { text: SAFE_SVG },
  })
  const dirs = ['/demo/missing', 'relative', '/demo/bad', '/demo/good', '/demo/later']
  assert.deepEqual(await storeOn('linux', fs, dirs).get(['mascot:A1', 'mascot:B2']), {
    'mascot:A1': 'data:image/svg+xml;base64,PHN2Zy8+',
    'mascot:B2': null,
  })
})

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const png = (bytes = 12, fill = 1) => Buffer.concat([Buffer.from(PNG_SIGNATURE), Buffer.alloc(bytes - 8, fill)])
const pngUri = (bytes: Buffer) => `data:image/png;base64,${bytes.toString('base64')}`
const botJson = (avatar: string, id = BOT) => ({ text: JSON.stringify({ id, avatar }) })
const upload = (version: string, id = BOT) => `upload:${id}:${version}`

async function uploadOf(files: Record<string, Entry>, extra: Record<string, Entry> = {}) {
  const inHome = Object.fromEntries(Object.entries(files).map(([name, e]) => [`${HOME}/${name}`, e]))
  const { fs } = fakeFs('linux', { [`${HOME}/bot.json`]: botJson('upload:v1'), ...inHome, ...extra })
  const store = storeOn('linux', fs)
  await store.sync(rawWith({ [BOT]: [HOME] }))
  assert.deepEqual(store.current().get(BOT), { avatarKey: upload('v1') })
  return (await store.get([upload('v1')]))[upload('v1')]
}

test('AC-2: an uploaded avatar.png of 8 bytes to 2 MB with the PNG signature is a data URI of its bytes', async () => {
  assert.equal(await uploadOf({ 'avatar.png': { text: png(8) } }), 'data:image/png;base64,iVBORw0KGgo=')
  const largest = png(2 * 1024 * 1024)
  assert.ok((await uploadOf({ 'avatar.png': { text: largest } })) === pngUri(largest))
})

test('AC-2: an avatar.png that is too large, not a PNG, a link, not a plain file, or really elsewhere is null', async () => {
  const text = png()
  const bad: Entry[] = [
    { text: png(2 * 1024 * 1024 + 1) }, { text: '' }, { text: Buffer.from(PNG_SIGNATURE.slice(0, 7)) }, { text: SAFE_SVG },
    { text: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0]) }, { text: Buffer.concat([Buffer.from([0]), text]) },
    ...PNG_SIGNATURE.map((_, i) => ({ text: Buffer.from(text.map((b, at) => (at === i ? b ^ 1 : b))) })),
    { link: '/demo/x.png' }, { dir: true }, { denied: true },
    { text, realpath: '/demo/x.png' }, { text, realpath: `${HOME}-2/avatar.png` }, { text, realpath: HOME },
  ]
  for (const entry of bad) assert.equal(await uploadOf({ 'avatar.png': entry }, { '/demo/x.png': { text } }), null, JSON.stringify(entry).slice(0, 80))
  assert.equal(await uploadOf({}), null, 'no avatar.png')
})

test('AC-2: a link is not read even when it points inside its own folder', async () => {
  const { fs } = fakeFs('linux', {
    '/demo/a/bot.json': { link: '/demo/a/real.json' }, '/demo/a/real.json': botJson('mascot:A1'),
    '/demo/b/bot.json': botJson('upload:v1', OTHER), '/demo/b/avatar.png': { link: '/demo/b/real.png' }, '/demo/b/real.png': { text: png() },
    [`${DIR}/A1-01234567.svg`]: { link: `${DIR}/real.svg` }, [`${DIR}/real.svg`]: { text: SAFE_SVG },
  })
  const store = storeOn('linux', fs, [DIR])
  await store.sync(rawWith({ [BOT]: ['/demo/a'], [OTHER]: ['/demo/b'] }))
  const key = upload('v1', OTHER)
  assert.deepEqual([...store.current()], [[BOT, NONE], [OTHER, { avatarKey: key }]])
  assert.deepEqual(await store.get(['mascot:A1', key]), { 'mascot:A1': null, [key]: null })
})

test('AC-2: a file that is too large is not loaded', async () => {
  const { fs } = fakeFs('linux', {
    '/demo/a/bot.json': { text: ' '.repeat(64 * 1024 + 1) }, [`${DIR}/A1-01234567.svg`]: { text: ' '.repeat(64 * 1024 + 1) },
    '/demo/b/bot.json': botJson('upload:v1', OTHER), '/demo/b/avatar.png': { text: png(2 * 1024 * 1024 + 1) },
  })
  const loaded: string[] = []
  const readFile = (p: string) => {
    loaded.push(p)
    return fs.readFile(p)
  }
  const store = storeOn('linux', { ...fs, readFile }, [DIR])
  await store.sync(rawWith({ [BOT]: ['/demo/a'], [OTHER]: ['/demo/b'] }))
  await store.get(['mascot:A1', upload('v1', OTHER)])
  assert.deepEqual(loaded, ['/demo/b/bot.json'])
})

test('AC-2: a bot folder that became a link after the sync is not read', async () => {
  const { fs, put } = fakeFs('linux', { [`${HOME}/bot.json`]: botJson('upload:v1'), [`${HOME}/avatar.png`]: { text: png() } })
  const store = storeOn('linux', fs)
  await store.sync(rawWith({ [BOT]: [HOME] }))
  put(HOME, { link: '/demo/elsewhere' })
  assert.deepEqual(await store.get([upload('v1')]), { [upload('v1')]: null })
})

test('AC-2: a bot folder below a linked folder is not read', async () => {
  for (const [platform, folder, linked] of [
    ['win32', 'D:\\bots\\linked-parent\\bot-a', 'D:\\bots\\linked-parent'], ['win32', 'D:\\bots\\parent\\bot-a', 'D:\\bots'],
    ['win32', '\\\\server\\share\\linked\\bot-a', '\\\\server\\share\\linked'], ['linux', '/bots/linked-parent/bot-a', '/bots/linked-parent'],
    ['linux', '/bots/parent/bot-a', '/bots'],
  ] as const) {
    const at = platform === 'win32' ? win32.join : posix.join
    const { fs, put } = fakeFs(platform, { [at(folder, 'bot.json')]: botJson('upload:v1'), [at(folder, 'avatar.png')]: { text: png() } })
    const store = storeOn(platform, fs)
    await store.sync(rawWith({ [BOT]: [folder] }))
    assert.deepEqual(store.current().get(BOT), { avatarKey: upload('v1') }, folder)
    put(linked, { link: platform === 'win32' ? 'E:\\elsewhere' : '/elsewhere' })
    assert.deepEqual(await store.get([upload('v1')]), { [upload('v1')]: null }, `avatar.png below ${linked}`)
    await store.sync(rawWith({ [BOT]: [folder] }))
    assert.deepEqual(store.current().get(BOT), NONE, `bot.json below ${linked}`)
  }
})

test('AC-2: in .orca/bots of the home folder no folder from the home folder down may be a link, and those above it may', async () => {
  const metaWith = async (folder: string, linked: string) => {
    const { fs } = fakeFs('linux', { [linked]: { link: '/elsewhere' }, [`${folder}/bot.json`]: botJson('mascot:A1') })
    const store = createAvatarsStore({ platform: 'linux', fs, home: '/homes/user/', mascotDirs: [] })
    await store.sync(rawWith({ [BOT]: [folder] }))
    return store.current().get(BOT)
  }
  const folder = '/homes/user/.orca/bots/team/bot-a'
  assert.deepEqual(await metaWith(folder, '/homes'), { avatarKey: 'mascot:A1' })
  for (const linked of ['/homes/user', '/homes/user/.orca', '/homes/user/.orca/bots', '/homes/user/.orca/bots/team', folder]) {
    assert.deepEqual(await metaWith(folder, linked), NONE, linked)
  }
  for (const elsewhere of ['/homes/user/bots/bot-a', '/homes/user/.orca/bots-2/bot-a', '/homes/user/.orca/bots/../bot-a']) {
    assert.deepEqual(await metaWith(elsewhere, '/homes'), NONE, elsewhere)
  }
})

test('AC-2, AC-3: a bot folder that is really outside the folder it was looked for in is not read', async () => {
  const { fs } = fakeFs('win32', {
    'D:\\demo\\hub': { dir: true, realpath: 'E:\\elsewhere' },
    'D:\\demo\\hub\\bot.json': { ...botJson('mascot:A1'), realpath: 'E:\\elsewhere\\bot.json' },
  })
  const store = storeOn('win32', fs)
  await store.sync(rawWith({ [BOT]: ['D:\\demo\\hub'] }))
  assert.deepEqual(store.current().get(BOT), NONE)
})

test('AC-2: only the key a bot has now answers its picture; another version, bot or kind is null', async () => {
  const { fs, asked, put } = fakeFs('linux', {
    [`${HOME}/bot.json`]: botJson('upload:v1'), [`${HOME}/avatar.png`]: { text: png(12, 1) },
    '/demo/other/bot.json': botJson('🦊', OTHER), '/demo/other/avatar.png': { text: png(12, 9) },
  })
  const store = storeOn('linux', fs)
  const raw = rawWith({ [BOT]: [HOME], [OTHER]: ['/demo/other'] })
  assert.deepEqual(await store.get([upload('v1')]), { [upload('v1')]: null }, 'nothing synced yet')
  await store.sync(raw)
  asked.length = 0
  const wrong = [upload('v0'), upload('v2'), upload('v1', OTHER), upload('v1').toUpperCase().replace('UPLOAD', 'upload')]
  assert.deepEqual(await store.get(wrong), Object.fromEntries(wrong.map((key) => [key, null])))
  assert.deepEqual(asked, [])
  assert.deepEqual(await store.get([upload('v1')]), { [upload('v1')]: pngUri(png(12, 1)) })

  put(`${HOME}/bot.json`, botJson('upload:v2'))
  put(`${HOME}/avatar.png`, { text: png(12, 2) })
  await store.sync(raw)
  assert.deepEqual(await store.get([upload('v1'), upload('v2')]), { [upload('v1')]: null, [upload('v2')]: pngUri(png(12, 2)) })
  put(`${HOME}/bot.json`, botJson('upload:v1'))
  await store.sync(raw)
  assert.deepEqual(await store.get([upload('v1')]), { [upload('v1')]: pngUri(png(12, 2)) }, 'the old picture of v1 was let go')
  await store.sync(rawWith({ [OTHER]: ['/demo/other'] }))
  assert.deepEqual(await store.get([upload('v1')]), { [upload('v1')]: null }, 'the bot left')
})

test('AC-2: a picture read while its key was replaced is not answered', { timeout: 10_000 }, async () => {
  const { fs, put } = fakeFs('linux', { [`${HOME}/bot.json`]: botJson('upload:v1'), [`${HOME}/avatar.png`]: { text: png() } })
  const reading = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  const held: AvatarFs = {
    ...fs,
    async readFile(p) {
      if (p.endsWith('.png')) {
        started.resolve()
        await reading.promise
      }
      return await fs.readFile(p)
    },
  }
  const store = storeOn('linux', held)
  const raw = rawWith({ [BOT]: [HOME] })
  await store.sync(raw)
  const asking = store.get([upload('v1')])
  await started.promise
  put(`${HOME}/bot.json`, botJson('upload:v2'))
  put(`${HOME}/avatar.png`, { text: png(12, 2) })
  await store.sync(raw)
  reading.resolve()
  assert.deepEqual(await asking, { [upload('v1')]: null })
  assert.deepEqual(await store.get([upload('v1'), upload('v2')]), { [upload('v1')]: null, [upload('v2')]: pngUri(png(12, 2)) })
})

test('AC-5: pictures and failures are kept by key, so the disk is read once for each', async () => {
  const { fs, asked } = fakeFs('linux', {
    [`${DIR}/A1-01234567.svg`]: { text: '<svg/>' },
    [`${HOME}/bot.json`]: botJson('upload:v1'), [`${HOME}/avatar.png`]: { text: png() },
  })
  const store = storeOn('linux', fs, [DIR])
  const raw = rawWith({ [BOT]: [HOME] })
  await store.sync(raw)
  const keys = ['mascot:A1', 'mascot:B1', upload('v1')]
  const first = await store.get(keys)
  assert.deepEqual(first, { 'mascot:A1': 'data:image/svg+xml;base64,PHN2Zy8+', 'mascot:B1': null, [upload('v1')]: pngUri(png()) })
  await store.sync(raw)
  asked.length = 0
  assert.deepEqual(await store.get(keys), first)
  assert.deepEqual(asked, [])
})

test('AC-5: what is kept is bounded: pictures not asked for lately are read again', async () => {
  const homes = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`00000000-0000-4000-8000-0000000000${10 + i}`, [`/demo/b${i}`]]))
  const files = Object.entries(homes).flatMap(([id, [home]]) => [
    [`${home}/bot.json`, botJson('upload:v1', id)], [`${home}/avatar.png`, { text: png(2 * 1024 * 1024) }],
  ] as [string, Entry][])
  const { fs, asked } = fakeFs('linux', Object.fromEntries(files))
  const store = storeOn('linux', fs)
  await store.sync(rawWith(homes))
  const keys = Object.keys(homes).map((id) => upload('v1', id))
  const pngReads = async (key: string) => {
    asked.length = 0
    assert.notEqual((await store.get([key]))[key], null)
    return asked.filter((p) => p.endsWith('.png')).length > 0
  }
  for (const key of keys) assert.equal(await pngReads(key), true)
  assert.equal(await pngReads(keys.at(-1)!), false, 'the latest is kept')
  assert.equal(await pngReads(keys[0]!), true, 'the first made room')
})

test('AC-3: on Windows a file is inside its folder by path, whatever its case, separators or share', () => {
  const inside: [string, string][] = [
    ['D:\\demo\\hub', 'D:\\demo\\hub\\avatar.png'], ['D:\\demo\\hub', 'd:/DEMO/Hub/avatar.png'], ['d:/demo/hub/', 'D:\\demo\\hub\\a\\b.png'],
    ['D:\\demo\\hub', 'D:\\demo\\hub\\..\\hub\\avatar.png'], ['D:\\demo\\hub', 'D:\\demo\\hub\\..avatar.png'], ['D:\\', 'D:\\avatar.png'],
    ['\\\\server\\share\\hub', '\\\\SERVER\\Share\\hub\\avatar.png'], ['\\\\server\\share\\hub', '//server/share/hub/avatar.png'],
  ]
  for (const [dir, file] of inside) assert.equal(isInsideDir(dir, file, 'win32'), true, `${dir} ${file}`)
  const outside: [string, string][] = [
    ['D:\\demo\\hub', 'D:\\demo\\hub-2\\avatar.png'], ['D:\\demo\\hub', 'D:\\demo\\hubavatar.png'], ['D:\\demo\\hub', 'D:\\demo\\hub'],
    ['D:\\demo\\hub', 'D:\\demo\\hub\\'], ['D:\\demo\\hub', 'D:\\demo'], ['D:\\demo\\hub', 'D:\\demo\\hub\\..\\avatar.png'],
    ['D:\\demo\\hub', 'D:/demo/hub/../../avatar.png'], ['D:\\demo\\hub', 'E:\\demo\\hub\\avatar.png'],
    ['D:\\demo\\hub', '\\\\server\\share\\hub\\avatar.png'], ['\\\\server\\share\\hub', '\\\\server\\other\\hub\\avatar.png'],
    ['\\\\server\\share\\hub', '\\\\other\\share\\hub\\avatar.png'], ['\\\\server\\share\\hub', '\\\\server\\share\\avatar.png'],
    ['D:\\demo\\hub', 'avatar.png'], ['D:\\demo\\hub', 'D:avatar.png'], ['demo', 'demo\\avatar.png'], ['', 'avatar.png'],
    ['D:demo', 'D:demo\\avatar.png'], ['\\demo\\hub', '\\demo\\hub\\avatar.png'], ['\\\\server', '\\\\server\\avatar.png'],
    ['\\\\?\\D:\\demo', '\\\\?\\D:\\demo\\avatar.png'], ['\\\\.\\pipe\\demo', '\\\\.\\pipe\\demo\\avatar.png'],
  ]
  for (const [dir, file] of outside) assert.equal(isInsideDir(dir, file, 'win32'), false, `${dir} ${file}`)
})

test('AC-3: elsewhere a file is inside its folder by path, and case and backslashes count', () => {
  const inside: [string, string][] = [['/demo/hub', '/demo/hub/avatar.png'], ['/demo/hub/', '/demo//hub/./avatar.png'], ['/', '/a'], ['/demo/hub', '/demo/hub/..avatar.png']]
  for (const [dir, file] of inside) assert.equal(isInsideDir(dir, file, 'linux'), true, `${dir} ${file}`)
  const outside: [string, string][] = [
    ['/demo/hub', '/demo/hub-2/avatar.png'], ['/demo/hub', '/demo/hub'], ['/demo/hub', '/demo/hub/../avatar.png'], ['/demo/hub', '/demo'],
    ['/demo/hub', '/demo/HUB/avatar.png'], ['/demo/hub', '/demo/hub\\avatar.png'], ['demo', 'demo/avatar.png'], ['/demo/hub', 'avatar.png'],
  ]
  for (const [dir, file] of outside) for (const platform of ['linux', 'darwin'] as const) assert.equal(isInsideDir(dir, file, platform), false, `${dir} ${file}`)
})

const WIN_HOMES = ['D:\\demo\\hub', 'd:\\DEMO\\Hub\\', 'D:/demo/hub', 'd:\\demo/hub/', 'D:\\demo\\other\\..\\hub']

test('AC-3: on Windows an uploaded picture is read whatever the spelling of the home path', async () => {
  for (const home of WIN_HOMES) {
    const { fs } = fakeFs('win32', { 'D:\\demo\\hub\\bot.json': botJson('upload:v1'), 'D:\\demo\\hub\\avatar.png': { text: png() } })
    const store = storeOn('win32', fs)
    await store.sync(rawWith({ [BOT]: [home] }))
    assert.deepEqual(await store.get([upload('v1')]), { [upload('v1')]: pngUri(png()) }, home)
  }
  const { fs } = fakeFs('win32', { '\\\\server\\share\\hub\\bot.json': botJson('upload:v1'), '\\\\server\\share\\hub\\avatar.png': { text: png() } })
  const store = storeOn('win32', fs)
  await store.sync(rawWith({ [BOT]: ['//SERVER/share/hub'] }))
  assert.deepEqual(await store.get([upload('v1')]), { [upload('v1')]: pngUri(png()) }, 'a share')
})

test('AC-3: on Windows one home path spelled two ways is one; a path not pinned to a drive or share is none', async () => {
  const { fs, asked } = fakeFs('win32', { 'D:\\demo\\hub\\bot.json': botJson('mascot:A1') })
  const store = storeOn('win32', fs)
  await store.sync(rawWith({ [BOT]: WIN_HOMES }))
  assert.deepEqual(store.current().get(BOT), { avatarKey: 'mascot:A1' })
  asked.length = 0
  for (const home of ['D:demo\\hub', '\\demo\\hub', 'demo\\hub', '\\\\server', '\\\\?\\D:\\demo\\hub', '..\\hub']) {
    await store.sync(rawWith({ [BOT]: [home] }))
    assert.deepEqual([store.current().get(BOT), asked], [NONE, []], home)
  }
})

test('AC-2, AC-3: on Windows a file that is really outside the bot folder is not read', async () => {
  for (const realpath of ['D:\\demo\\hub-2\\avatar.png', 'E:\\demo\\hub\\avatar.png', 'D:\\demo\\avatar.png', '\\\\server\\share\\avatar.png']) {
    const { fs } = fakeFs('win32', { 'D:\\demo\\hub\\bot.json': botJson('upload:v1'), 'D:\\demo\\hub\\avatar.png': { text: png(), realpath } })
    const store = storeOn('win32', fs)
    await store.sync(rawWith({ [BOT]: ['D:\\demo\\hub'] }))
    assert.deepEqual(await store.get([upload('v1')]), { [upload('v1')]: null }, realpath)
  }
})

const ASSETS = ['app.asar.unpacked', 'out', 'renderer', 'assets']

async function mascotInstalledAt(dir: string, where: { platform: NodeJS.Platform; env?: Env; home?: string; execPath: string }, extra: Record<string, Entry> = {}) {
  const at = where.platform === 'win32' ? win32.join : posix.join
  const { fs } = fakeFs(where.platform, { [at(dir, ...ASSETS, 'A1-01234567.svg')]: { text: '<svg/>' }, ...extra })
  return (await createAvatarsStore({ env: {}, home: '', ...where, fs }).get(['mascot:A1']))['mascot:A1']
}

test('AC-5: mascots are found beside the running app or in the default install of each system', async () => {
  const svg = 'data:image/svg+xml;base64,PHN2Zy8+'
  const win = { platform: 'win32', execPath: 'D:\\demo\\orca\\Orca.exe', home: 'D:\\demo\\home' } as const
  assert.equal(await mascotInstalledAt('D:\\demo\\orca\\resources', win), svg)
  assert.equal(await mascotInstalledAt('D:\\demo\\home\\AppData\\Local\\Programs\\orca\\resources', win), svg)
  assert.equal(await mascotInstalledAt('E:\\local\\Programs\\orca\\resources', { ...win, env: { LocalAppData: 'E:\\local' } }), svg)
  assert.equal(await mascotInstalledAt('/demo/orca/resources', { platform: 'linux', execPath: '/demo/orca/orca' }), svg)
  const mac = { platform: 'darwin', execPath: '/demo/Orca.app/Contents/MacOS/Orca' } as const
  assert.equal(await mascotInstalledAt('/demo/Orca.app/Contents/Resources', mac), svg)
  assert.equal(await mascotInstalledAt('/Applications/Orca.app/Contents/Resources', mac), svg)
})

test('AC-2: of an installed Orca no folder from its own down to the mascots may be a link, and those above it may', async () => {
  const win = { platform: 'win32', execPath: 'D:\\demo\\orca\\Orca.exe', home: 'D:\\demo\\home' } as const
  const mac = { platform: 'darwin', execPath: '/demo/Orca.app/Contents/MacOS/Orca' } as const
  const installs = [
    ['D:\\demo', ['orca', 'resources'], win],
    ['E:\\local\\Programs', ['orca', 'resources'], { ...win, env: { LOCALAPPDATA: 'E:\\local' } }],
    ['D:\\demo\\home\\AppData\\Local\\Programs', ['orca', 'resources'], win],
    ['/demo', ['orca', 'resources'], { platform: 'linux', execPath: '/demo/orca/orca' }],
    ['/demo', ['Orca.app', 'Contents', 'Resources'], mac],
    ['/Applications', ['Orca.app', 'Contents', 'Resources'], mac],
  ] as const
  for (const [above, below, where] of installs) {
    const path = where.platform === 'win32' ? win32 : posix
    const resources = path.join(above, ...below)
    const withLink = (linked: string) => mascotInstalledAt(resources, where, { [linked]: { link: path.parse(linked).root + 'elsewhere' } })
    assert.equal(await withLink(above), 'data:image/svg+xml;base64,PHN2Zy8+', above)
    const parts = [...below, ...ASSETS]
    for (const i of parts.keys()) {
      const linked = path.join(above, ...parts.slice(0, i + 1))
      assert.equal(await withLink(linked), null, linked)
    }
  }
  const assets = win32.join('D:\\demo\\orca\\resources', ...ASSETS)
  const moved = { [assets]: { dir: true, realpath: 'E:\\x' }, [win32.join(assets, 'A1-01234567.svg')]: { text: '<svg/>', realpath: 'E:\\x\\A1-01234567.svg' } } as const
  assert.equal(await mascotInstalledAt('D:\\demo\\orca\\resources', win, moved), null, 'really outside the install')
})

test('AC-5: with Orca nowhere to be found, or its place not pinned down, mascots are null', async () => {
  assert.equal(await mascotInstalledAt('/demo/elsewhere', { platform: 'linux', execPath: '/demo/orca/orca' }), null)
  assert.equal(await mascotInstalledAt('/Applications/Orca.app/Contents/Resources', { platform: 'linux', execPath: '/demo/orca/orca' }), null)
  assert.equal(await mascotInstalledAt('/demo/elsewhere', { platform: 'darwin', execPath: '' }), null)
  const { fs, asked } = fakeFs('win32', {})
  for (const [execPath, home] of [['', ''], ['Orca.exe', 'home'], ['D:Orca.exe', 'D:home'], ['\\Orca.exe', '\\\\server']]) {
    assert.deepEqual(await createAvatarsStore({ platform: 'win32', env: {}, home, execPath, fs }).get(['mascot:A1']), { 'mascot:A1': null })
  }
  assert.deepEqual(asked, [])
})

async function withTempDir(run: (dir: string) => Promise<void>) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'avatars-')))
  try {
    await run(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('AC-2, AC-3: on the real file system bot.json, avatar.png and a mascot are read', async () => {
  await withTempDir(async (dir) => {
    const home = join(dir, '봇 폴더')
    const assets = join(dir, 'assets')
    mkdirSync(home)
    mkdirSync(assets)
    writeFileSync(join(home, 'bot.json'), JSON.stringify({ id: BOT, avatar: 'upload:v1' }))
    writeFileSync(join(home, 'avatar.png'), png())
    writeFileSync(join(assets, 'A1-01234567.svg'), '<svg/>')
    const spelled = process.platform === 'win32' ? home.toUpperCase().replaceAll('\\', '/') : home
    const store = createAvatarsStore({ platform: process.platform, mascotDirs: [assets] })
    await store.sync(rawWith({ [BOT]: [spelled] }))
    assert.deepEqual(await store.get([upload('v1'), 'mascot:A1']), {
      [upload('v1')]: pngUri(png()),
      'mascot:A1': 'data:image/svg+xml;base64,PHN2Zy8+',
    })
    const missing = createAvatarsStore({ platform: process.platform, mascotDirs: [join(dir, 'no such folder')] })
    await missing.sync(rawWith({ [BOT]: [join(dir, 'gone')] }))
    assert.deepEqual([missing.current().get(BOT), await missing.get([upload('v1'), 'mascot:A1'])], [NONE, { [upload('v1')]: null, 'mascot:A1': null }])
  })
})

test('AC-2: on the real file system a linked bot folder or mascot folder is not read', async () => {
  await withTempDir(async (dir) => {
    const real = join(dir, 'real')
    const link = join(dir, 'link')
    mkdirSync(real)
    writeFileSync(join(real, 'bot.json'), JSON.stringify({ id: BOT, avatar: 'mascot:A1' }))
    writeFileSync(join(real, 'A1-01234567.svg'), '<svg/>')
    symlinkSync(real, link, 'junction')
    for (const [folder, meta, svg] of [[real, { avatarKey: 'mascot:A1' }, 'data:image/svg+xml;base64,PHN2Zy8+'], [link, NONE, null], [`${link}/`, NONE, null]] as const) {
      const store = createAvatarsStore({ platform: process.platform, mascotDirs: [folder] })
      await store.sync(rawWith({ [BOT]: [folder] }))
      assert.deepEqual([store.current().get(BOT), await store.get(['mascot:A1'])], [meta, { 'mascot:A1': svg }])
    }
  })
})

test('AC-2: on the real file system a bot folder or mascot folder below a linked folder is not read', async () => {
  await withTempDir(async (dir) => {
    const real = join(dir, 'real')
    const parent = join(dir, 'parent')
    const folder = join(parent, 'bot-a')
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'bot.json'), JSON.stringify({ id: BOT, avatar: 'upload:v1' }))
    writeFileSync(join(folder, 'avatar.png'), png())
    writeFileSync(join(folder, 'A1-01234567.svg'), '<svg/>')
    const newStore = () => createAvatarsStore({ platform: process.platform, mascotDirs: [folder] })
    const keys = [upload('v1'), 'mascot:A1']
    const raw = rawWith({ [BOT]: [folder] })

    const before = newStore()
    await before.sync(raw)
    const syncedOnly = newStore()
    await syncedOnly.sync(raw)
    assert.deepEqual(await before.get(keys), { [upload('v1')]: pngUri(png()), 'mascot:A1': 'data:image/svg+xml;base64,PHN2Zy8+' })

    renameSync(parent, real)
    symlinkSync(real, parent, 'junction')
    assert.deepEqual(await syncedOnly.get(keys), { [upload('v1')]: null, 'mascot:A1': null })
    const after = newStore()
    await after.sync(raw)
    assert.deepEqual(after.current().get(BOT), NONE)
  })
})

test('AC-2: on the real file system a linked avatar.png, bot.json or mascot is not read', async (t) => {
  await withTempDir(async (dir) => {
    const home = join(dir, 'home')
    const outside = join(dir, 'outside')
    mkdirSync(home)
    mkdirSync(outside)
    writeFileSync(join(outside, 'bot.json'), JSON.stringify({ id: BOT, avatar: 'upload:v1' }))
    writeFileSync(join(outside, 'avatar.png'), png())
    writeFileSync(join(outside, 'A1-01234567.svg'), '<svg/>')
    const link = (name: string) => symlinkSync(join(outside, name), join(home, name), 'file')
    try {
      for (const name of ['bot.json', 'avatar.png', 'A1-01234567.svg']) link(name)
    } catch (error) {
      if (!['EPERM', 'EACCES', 'ENOSYS'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
      t.skip('this account may not make file links; the made-up file systems above cover them')
      return
    }
    const store = createAvatarsStore({ platform: process.platform, mascotDirs: [home] })
    await store.sync(rawWith({ [BOT]: [home] }))
    assert.deepEqual([store.current().get(BOT), await store.get(['mascot:A1'])], [NONE, { 'mascot:A1': null }])
    rmSync(join(home, 'bot.json'))
    writeFileSync(join(home, 'bot.json'), JSON.stringify({ id: BOT, avatar: 'upload:v1' }))
    await store.sync(rawWith({ [BOT]: [home] }))
    assert.deepEqual([store.current().get(BOT), await store.get([upload('v1')])], [{ avatarKey: upload('v1') }, { [upload('v1')]: null }])
  })
})

const SVG_URI = 'data:image/svg+xml;base64,PHN2Zy8+'
const mascots = (count: number) => Array.from({ length: count }, (_, i) => `mascot:${'ABCDEFGHIJ'[Math.floor(i / 10)]}${i % 10}`)

function panelCache(answer: (keys: readonly string[]) => unknown, options: { maxEntries?: number } = {}) {
  const calls: (readonly string[])[] = []
  const cache = createPanelAvatarCache({
    ...options,
    async fetchAvatars(keys) {
      calls.push(keys)
      return (await answer(keys)) as { avatars: Record<string, string | null> }
    },
  })
  return { cache, calls }
}
const allAs = (picture: unknown) => (keys: readonly string[]) => ({ avatars: Object.fromEntries(keys.map((key) => [key, picture])) })

test('AC-6: only data:image/png or svg+xml with whole standard base64 is safe', () => {
  for (const uri of [SVG_URI, 'data:image/png;base64,iVBORw0KGgo=', 'data:image/png;base64,AA==', 'data:image/png;base64,AAA=', 'data:image/png;base64,AAAA', 'data:image/png;base64,ab+/']) {
    assert.equal(isSafeAvatarDataUri(uri), true, uri)
  }
  const bad: unknown[] = [
    '', 'data:', 'data:image/png;base64,', 'data:image/svg+xml;base64,', 'data:image/png,AAAA', 'data:image/png;base64;x,AAAA', 'data:image/png;charset=utf-8;base64,AAAA',
    ...['A', 'AA', 'AAA', 'A===', 'AAAAA', 'AAAA=', 'AA=A', '====', 'A=AA', 'AA==AAAA', 'AAA-', 'AAA_', 'AA A', 'AAA\n', 'AAAA\n', ' AAAA', 'AAA"', 'AAAé'].map((b) => `data:image/png;base64,${b}`),
    'data:image/gif;base64,AAAA', 'data:image/jpeg;base64,AAAA', 'data:text/html;base64,AAAA', 'data:image/svg+xml;utf8,<svg/>', 'data:image/svgxxml;base64,AAAA',
    'DATA:image/png;base64,AAAA', ' data:image/png;base64,AAAA', 'xdata:image/png;base64,AAAA', 'http://example.com/a.png', 'https://example.com/a.png',
    'javascript:data:image/png;base64,AAAA', 'blob:x', 'file:///demo/a.png', null, undefined, 1, {}, [SVG_URI], new String(SVG_URI),
  ]
  for (const uri of bad) assert.equal(isSafeAvatarDataUri(uri), false, String(uri))
  assert.equal(isSafeAvatarDataUri(`data:image/png;base64,${'A'.repeat(2_800_000)}`), true, 'the largest picture')
})

test('AC-6: a key is fetched once and kept, a picture or known absent', async () => {
  const { cache, calls } = panelCache((keys) => ({ avatars: Object.fromEntries(keys.map((key) => [key, key === 'mascot:A1' ? SVG_URI : null])) }))
  assert.equal(cache.get('mascot:A1'), undefined)
  assert.equal(await cache.ensure(['mascot:A1', 'mascot:B1', 'mascot:A1']), true)
  assert.deepEqual([cache.get('mascot:A1'), cache.get('mascot:B1'), cache.get('mascot:C1')], [SVG_URI, null, undefined])
  assert.equal(await cache.ensure(['mascot:A1', 'mascot:B1']), false)
  assert.equal(await cache.ensure([]), false)
  assert.deepEqual(calls, [['mascot:A1', 'mascot:B1']])
})

test('AC-6: keys go out 8 at a time, and a key on its way is not asked for again', async () => {
  const gate = Promise.withResolvers<void>()
  const { cache, calls } = panelCache(async (keys) => {
    await gate.promise
    return allAs(SVG_URI)(keys)
  })
  const keys = mascots(19)
  const first = cache.ensure(keys)
  const second = cache.ensure([...keys.slice(0, 3), 'mascot:J9'])
  gate.resolve()
  assert.deepEqual([await first, await second], [true, true])
  assert.deepEqual(calls.map((c) => c.length).sort(), [1, 3, 8, 8])
  assert.deepEqual(calls.flat().sort(), [...keys, 'mascot:J9'].sort(), 'each key once')
  assert.ok([...keys, 'mascot:J9'].every((key) => cache.get(key) === SVG_URI))
})

test('AC-6: whoever waits on keys another call asked for hears when they arrive', async () => {
  const gate = Promise.withResolvers<void>()
  const { cache, calls } = panelCache(async (keys) => {
    await gate.promise
    return allAs(SVG_URI)(keys)
  })
  const first = cache.ensure(['mascot:A1'])
  const second = cache.ensure(['mascot:A1'])
  gate.resolve()
  assert.deepEqual([await first, await second, calls.length], [true, true, 1])
})

test('AC-6: an unsafe picture is kept as absent', async () => {
  for (const bad of ['http://example.com/a.png', 'javascript:x', 'data:text/html;base64,AAAA', 'data:image/png;base64,A===', '', 1, {}, []]) {
    const { cache, calls } = panelCache(allAs(bad))
    await cache.ensure(['mascot:A1'])
    assert.equal(cache.get('mascot:A1'), null, String(bad))
    await cache.ensure(['mascot:A1'])
    assert.equal(calls.length, 1)
  }
})

test('AC-6: a failed call or an answer of another shape throws nothing, keeps nothing and may be tried again', async () => {
  let answer: (keys: readonly string[]) => unknown
  const { cache, calls } = panelCache((keys) => answer(keys))
  const failures: ((keys: readonly string[]) => unknown)[] = [
    () => Promise.reject(new Error('timeout')),
    () => {
      throw new Error('unavailable')
    },
    () => undefined, () => null, () => ({}), () => ({ avatars: null }), () => ({ avatars: 'x' }), () => ({ avatars: [] }),
  ]
  for (const [i, failure] of failures.entries()) {
    answer = failure
    assert.equal(await cache.ensure(['mascot:A1']), false)
    assert.deepEqual([cache.get('mascot:A1'), calls.length], [undefined, i + 1])
  }
  answer = allAs(SVG_URI)
  assert.equal(await cache.ensure(['mascot:A1']), true)
  assert.equal(cache.get('mascot:A1'), SVG_URI)

  const sync = createPanelAvatarCache({
    fetchAvatars() {
      throw new Error('no frame')
    },
  })
  assert.equal(await sync.ensure(['mascot:A1']), false)
})

test('AC-6: one failed batch does not lose the others', async () => {
  const keys = mascots(16)
  const { cache } = panelCache((asked) => (asked.includes(keys[0]!) ? Promise.reject(new Error('timeout')) : allAs(SVG_URI)(asked)))
  assert.equal(await cache.ensure(keys), true)
  assert.deepEqual(keys.filter((key) => cache.get(key) === SVG_URI), keys.slice(8))
})

test('AC-6: keys the worker left out are asked for again, until a call answers none of them', async () => {
  const keys = mascots(8)
  const { cache, calls } = panelCache((asked) => allAs(SVG_URI)(asked.slice(0, 3)))
  assert.equal(await cache.ensure(keys), true)
  assert.deepEqual(calls, [keys, keys.slice(3), keys.slice(6)])
  assert.ok(keys.every((key) => cache.get(key) === SVG_URI))

  let answers = 1
  const stuck = panelCache((asked) => allAs(SVG_URI)(answers-- > 0 ? asked.slice(0, 1) : []))
  assert.equal(await stuck.cache.ensure(keys.slice(0, 3)), true, 'the first one came')
  assert.deepEqual(stuck.calls, [keys.slice(0, 3), keys.slice(1, 3)])
  assert.deepEqual(keys.slice(0, 3).map((key) => stuck.cache.get(key)), [SVG_URI, undefined, undefined])
  assert.equal(await stuck.cache.ensure(keys.slice(0, 3)), false)
  assert.equal(stuck.calls.length, 3)
})

test('AC-6: keys nobody asked for are not kept', async () => {
  const { cache } = panelCache(() => ({ avatars: { 'mascot:B1': SVG_URI, 'mascot:A1': SVG_URI } }))
  await cache.ensure(['mascot:A1'])
  assert.deepEqual([cache.get('mascot:A1'), cache.get('mascot:B1')], [SVG_URI, undefined])
  const inherited = panelCache(() => ({ avatars: {} }))
  await inherited.cache.ensure(['constructor', '__proto__'])
  assert.deepEqual([inherited.cache.get('constructor'), inherited.cache.get('__proto__')], [undefined, undefined])
})

test('AC-6: prune drops keys out of use only once there are more than maxEntries', async () => {
  const { cache } = panelCache(allAs(SVG_URI), { maxEntries: 3 })
  const [a, b, c, d] = mascots(4) as [string, string, string, string]
  const kept = () => [a, b, c, d].filter((key) => cache.get(key) !== undefined)
  await cache.ensure([a, b, c])
  cache.prune(new Set([a]))
  assert.deepEqual(kept(), [a, b, c])
  await cache.ensure([d])
  cache.prune(new Set([a, d]))
  assert.deepEqual(kept(), [a, d])
})

test('AC-6: a bot shows its picture when there is a safe one, otherwise its fallback, otherwise the first letter of its name', () => {
  const display = (bot: { avatarKey: string | null; fallback: string; name: string }, picture?: string | null) => avatarDisplayOf(bot, { get: () => picture })
  const bot = { avatarKey: 'mascot:A1', fallback: '🦊', name: 'hub' }
  assert.deepEqual(display(bot, SVG_URI), { kind: 'image', src: SVG_URI })
  const text = { kind: 'text', text: '🦊' }
  for (const picture of [undefined, null, '', 'http://example.com/a.png', 'javascript:x', 'data:image/png;base64,A===']) {
    assert.deepEqual(display(bot, picture), text, String(picture))
  }
  assert.deepEqual(display({ ...bot, avatarKey: null }, SVG_URI), text)
  assert.deepEqual(display({ ...bot, fallback: '' }), { kind: 'text', text: 'H' })
  assert.deepEqual(display({ ...bot, fallback: ' ', name: '허브' }), { kind: 'text', text: '허' })
  assert.deepEqual(display({ ...bot, fallback: '', name: '𝒜b' }), { kind: 'text', text: '𝒜' })
  assert.deepEqual(display({ ...bot, fallback: '', name: '' }), { kind: 'text', text: '' })
})

test('AC-6: the panel module and what it loads import no Node module', () => {
  const seen = new Set<string>()
  const visit = (file: string) => {
    if (seen.has(file)) return
    seen.add(file)
    const source = readRepoFile(file)
    assert.ok(!/\bimport\s*\(|\brequire\s*\(|\bprocess\.|\bBuffer\b/.test(source), file)
    for (const [, types, from] of source.matchAll(/^(?:import|export)\s+(type\s)?(?:[^'"]*?\sfrom\s+)?['"]([^'"]+)['"]/gm)) {
      if (types) continue
      assert.match(from!, /^\.\.?\//, `${file} imports ${from}`)
      visit(posix.join(posix.dirname(file), from!))
    }
  }
  visit('src/panel/avatars.ts')
  assert.ok(seen.has('src/panel/avatars.ts'))
})

test('AC-4: no mascot or uploaded picture is in the repository', () => {
  const files = repoFiles()
  assert.ok(files.includes('src/avatars.ts'))
  // The README's screens of demo data (#21), by name: any other picture is still refused.
  const demoScreens = [
    'docs/screenshots/board-narrow-dark.png', 'docs/screenshots/board-wide-light.png',
    'docs/screenshots/decisions-light.png', 'docs/screenshots/flows-dark.png',
  ]
  const refused = (paths: string[]) => paths.filter((f) => /\.(?:svg|png|webp|jpe?g|gif|bmp|avif|ico|tiff?|heic|heif|jfif)$/i.test(f) && !demoScreens.includes(f))
  assert.deepEqual(refused(files), [])

  const pictures = [
    ...['svg', 'png', 'webp', 'jpg', 'jpeg', 'gif', 'bmp', 'avif', 'ico', 'tif', 'tiff', 'heic', 'heif', 'jfif'].flatMap((type) =>
      [`docs/portrait.${type}`, `src/panel/A1.${type.toUpperCase()}`, `docs/screenshots/extra.${type}`],
    ),
    'docs/icon.avif', 'docs/flows-dark.png', 'docs/screenshots/sub/flows-dark.png', 'docs/screenshots/Flows-dark.png',
    'docs/screenshots/flows-dark.png.bmp',
  ]
  assert.deepEqual(refused([...files, ...demoScreens, ...pictures]), pictures)
  assert.deepEqual(refused(['src/icons.ts', 'docs/ico.md', 'docs/bmp', 'demo/fixtures/hub.json']), [])
})
