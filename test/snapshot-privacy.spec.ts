// AC-2: no prompt, tool input, terminal preview, automation prompt or pre-check command, mail body,
// or local path reaches the Snapshot. Every path below is made up (`example` user, fake servers).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { RawInput } from '../src/model/snapshot.ts'
import { build } from '../src/model/snapshot.ts'
import type { Snapshot } from '../src/protocol.ts'
import { SCENARIOS, loadRaw } from './snapshot-fixtures.ts'

/** Keys that would mean a raw CLI field leaked into the Snapshot. */
const FORBIDDEN_KEYS = new Set([
  'prompt', 'toolInput', 'toolName', 'preview', 'lastAssistantMessage', 'precheck', 'command',
  'path', 'worktreeId', 'body', 'payload', 'lastAsked', 'description', 'doneMeans', 'closeNote',
  'context', 'answers', 'images', 'runContext', 'sourceContext', 'paneKey', 'dispatchId',
  'orcaSessionId', 'address', 'conversationName', 'terminal',
])

/**
 * Local path shapes, found whatever comes before them (`-I`, `/I`, `=`, a letter...): a drive
 * letter (`C:\`, or `c:/` not followed by another `/`, so the `s://` of `ssh://` is not one), UNC
 * (`\\server\`, or `//server/` unless right after a URL scheme's colon), a folder under a home
 * (`/home/`, `/Users/`, `\Users\`, `/root/`) and `~/`. Written apart from the product's rule on
 * purpose, so a fault there is caught here.
 */
const PATH_SHAPES: [string, RegExp][] = [
  ['drive', /[A-Za-z]:(?:\\|\/(?!\/))/],
  ['unc', /(?:\\\\|(?<![A-Za-z][A-Za-z0-9+.-]*:)\/\/)[^\s\\/]+[\\/]/],
  ['home', /[\\/](?:Users|home|root)[\\/]/i],
  ['tilde', /~[\\/]/],
]

/** An http(s) URL in text runs to a space, a quote, `)`, `]`, `<`, `>` or a backslash; it is not a local path. */
const HTTP_URL = /https?:\/\/[^\s"'`)\]<>\\]*/gi

/** The path shapes left in a text once its http(s) URLs are taken out. */
function pathShapesIn(text: string): string[] {
  const rest = text.replace(HTTP_URL, ' ')
  return PATH_SHAPES.filter(([, pattern]) => pattern.test(rest)).map(([shape]) => shape)
}

const SAMPLE_PATHS = [
  'C:\\Users\\example\\work\\repo',
  'd:/data/example/notes.txt',
  '\\\\fileserver\\share\\example',
  '//fileserver/share/example',
  '/home/example/project/src',
  '/Users/example/Documents/plan.md',
  '~/example/notes',
]

function walk(value: unknown, visit: (key: string | null, text: string | null, at: string) => void, at = '$'): void {
  if (typeof value === 'string') visit(null, value, at)
  else if (Array.isArray(value)) value.forEach((v, i) => walk(v, visit, `${at}[${i}]`))
  else if (typeof value === 'object' && value !== null) {
    for (const [k, v] of Object.entries(value)) {
      visit(k, null, `${at}.${k}`)
      walk(v, visit, `${at}.${k}`)
    }
  }
}

/** Forbidden keys and path-shaped text (values and keys) found in a Snapshot. */
function leaks(snap: Snapshot): string[] {
  const found: string[] = []
  walk(snap, (key, text, at) => {
    if (key !== null && FORBIDDEN_KEYS.has(key)) found.push(`forbidden key ${at}`)
    for (const shape of pathShapesIn(key ?? text ?? '')) found.push(`${shape} path at ${at}`)
  })
  return found
}

/** Every string field in the raw input, as a path of keys, for planting. */
function stringFields(raw: RawInput): (string | number)[][] {
  const out: (string | number)[][] = []
  const visit = (value: unknown, path: (string | number)[]) => {
    if (typeof value === 'string') out.push(path)
    else if (Array.isArray(value)) value.forEach((v, i) => visit(v, [...path, i]))
    else if (typeof value === 'object' && value !== null) for (const [k, v] of Object.entries(value)) visit(v, [...path, k])
  }
  visit(raw, [])
  return out
}

function setAt(root: unknown, path: (string | number)[], value: string): void {
  let node = root as Record<string | number, unknown>
  for (const key of path.slice(0, -1)) node = node[key] as Record<string | number, unknown>
  node[path[path.length - 1]] = value
}

function getAt(root: unknown, path: (string | number)[]): string {
  let node = root as Record<string | number, unknown>
  for (const key of path) node = node[key] as Record<string | number, unknown>
  return node as unknown as string
}

/** Raw fields typed `string | null` in src/model/guards.ts that the demo data leaves null. */
const OPTIONAL_STRINGS = new Set([
  'answers', 'detail', 'from', 'lastAsked', 'lastSaid', 'nextCursor', 'note', 'outcome', 'payload', 'status', 'text',
  'thread_id', 'to',
])

/**
 * Gives every optional string the demo leaves empty a value, and every decision reply a `detail`,
 * so that planting reaches the fields the demo never fills.
 */
function fillOptionalStrings(value: unknown): void {
  if (Array.isArray(value)) value.forEach(fillOptionalStrings)
  else if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>
    if ('label' in record && typeof record.recommended === 'boolean' && !('detail' in record)) record.detail = 'reply detail'
    for (const [key, v] of Object.entries(record)) {
      if (v === null && OPTIONAL_STRINGS.has(key)) record[key] = `optional ${key}`
      else fillOptionalStrings(v)
    }
  }
}

/**
 * The hub demo with its optional strings filled and a failure on every source, so error codes and
 * messages are planted too.
 */
function hubWithErrors(): { raw: RawInput; baseTime: number } {
  const { raw, baseTime } = loadRaw('hub')
  fillOptionalStrings(raw)
  const error = () => ({ code: 'timeout', message: 'read timed out' })
  for (const source of ['bots', 'worktrees', 'automations', 'inbox', 'workers'] as const) raw[source]!.error = error()
  for (const source of ['items', 'itemDetails', 'work', 'chats'] as const) {
    for (const read of Object.values(raw[source]!)) read!.error = error()
  }
  return { raw, baseTime }
}

test('the leak check itself finds forbidden keys and each path shape', () => {
  const snap = build(loadRaw('flat').raw, null, 0, null)
  const planted = structuredClone(snap) as Snapshot & { bots: Array<Record<string, unknown>> }
  planted.bots[0].prompt = 'x'
  assert.deepEqual(leaks(planted), ['forbidden key $.bots[0].prompt'])
  for (const sample of SAMPLE_PATHS) {
    const withPath = structuredClone(snap)
    withPath.bots[0].name = `see ${sample} now`
    const found = leaks(withPath)
    assert.ok(found.length > 0 && found.every((l) => l.endsWith('path at $.bots[0].name')), sample)
  }
})

for (const scenario of SCENARIOS) {
  test(`${scenario}: the snapshot has no forbidden key, no path-shaped text and no worktree path`, () => {
    const snap = build(loadRaw(scenario).raw, null, 0, null)
    assert.deepEqual(leaks(snap), [])
    assert.ok(!JSON.stringify(snap).includes('/demo/'), 'worktree paths are not carried over')
  })
}

test('planting reaches the optional strings the demo leaves empty', () => {
  const fields = stringFields(hubWithErrors().raw).map((path) => path.join('.'))
  const reached = (pattern: RegExp) => fields.some((f) => pattern.test(f))
  for (const pattern of [
    /^items\.[^.]+\.data\.items\.\d+\.question\.decisions\.\d+\.replies\.\d+\.detail$/,
    /^items\.[^.]+\.data\.items\.\d+\.links\.\d+\.(state|title)$/,
    /^chats\.[^.]+\.data\.chats\.\d+\.lastSaid$/,
    /^inbox\.data\.messages\.\d+\.payload$/,
    /^workers\.data\.workers\.\d+\.(workspace|outcome)$/,
    /^worktrees\.data\.worktrees\.\d+\.displayName$/,
    /^worktrees\.data\.worktrees\.\d+\.agents\.\d+\.(agentType|taskTitle)$/,
  ]) {
    assert.ok(reached(pattern), String(pattern))
  }
})

test('a path planted in any one string field of the input leaves no path in the snapshot', () => {
  const { raw: base, baseTime } = hubWithErrors()
  const fields = stringFields(base)
  assert.ok(fields.length > 500, `planted ${fields.length} fields`)
  fields.forEach((path, n) => {
    const sample = SAMPLE_PATHS[n % SAMPLE_PATHS.length]
    for (const planted of [`${getAt(base, path)} ${sample} tail`, sample]) {
      const raw = structuredClone(base)
      setAt(raw, path, planted)
      let snap: Snapshot
      try {
        snap = build(raw, null, baseTime, null)
      } catch (error) {
        assert.fail(`${path.join('.')} threw: ${String(error)}`)
      }
      assert.deepEqual(leaks(snap), [], `planted at ${path.join('.')}`)
    }
  })
})

test('paths planted in every string field at once leave no path in the snapshot', () => {
  for (const sample of SAMPLE_PATHS) {
    const { raw, baseTime } = hubWithErrors()
    for (const path of stringFields(raw)) setAt(raw, path, `${getAt(raw, path)} (${sample}) end`)
    assert.deepEqual(leaks(build(raw, null, baseTime, null)), [], sample)
  }
})

test('a path inside text is replaced by ~ and the rest of the text stays', () => {
  const { raw, baseTime } = loadRaw('hub')
  raw.bots!.data!.bots[0].specialty = 'logs in C:\\Users\\example\\logs\\today.txt and /home/example/x, done'
  raw.inbox!.error = { code: 'io', message: 'cannot open \\\\fileserver\\share\\example\\a.json: denied' }
  const snap = build(raw, null, baseTime, null)
  assert.equal(snap.bots[0].specialty, 'logs in ~ and ~, done')
  assert.equal(snap.sources.find((s) => s.source === 'inbox')?.error?.message, 'cannot open ~: denied')
})

test('a link whose ref is a local path is dropped, not masked', () => {
  const { raw, baseTime } = loadRaw('hub')
  const hubItem = raw.items![raw.bots!.data!.bots[0].id]!.data!.items.find((i) => i.number === 7)!
  assert.equal(hubItem.links.length, 1)
  hubItem.links.push({ kind: 'url', ref: 'C:\\Users\\example\\report.html', state: null, title: 'report', active: null })
  hubItem.links.push({ kind: 'url', ref: 'https://example.com/report', state: null, title: 'report', active: null })
  hubItem.links.push({ kind: 'mystery', ref: 'https://example.com/other', state: null, title: null, active: null })
  const links = build(raw, null, baseTime, null).items.find((i) => i.number === 7)!.links
  assert.deepEqual(links.map((l) => [l.kind, l.ref]), [
    ['dispatch', hubItem.links[0].ref],
    ['url', 'https://example.com/report'],
  ])
})

test('only the first non-empty line of a mail body is sent', () => {
  const { raw, baseTime } = loadRaw('hub')
  const message = raw.inbox!.data!.messages[0]
  message.body = '\n\n  first real line  \nsecond line with details\nthird'
  const snap = build(raw, null, baseTime, null)
  const flow = snap.flows.find((f) => f.id === message.id)!
  assert.equal(flow.firstLine, 'first real line')
  assert.ok(!JSON.stringify(snap).includes('second line with details'))
})

for (const [name, body] of [
  ['CR', 'summary\rsecond line'],
  ['CRLF', 'summary\r\nsecond line'],
  ['LF', 'summary\nsecond line'],
  ['blank lines before it, split by CR', '\r\r  \rsummary\rsecond line'],
] as const) {
  test(`a mail body split by ${name} sends only its first non-empty line`, () => {
    const { raw, baseTime } = loadRaw('hub')
    const message = raw.inbox!.data!.messages[0]
    message.body = body
    const snap = build(raw, null, baseTime, null)
    assert.equal(snap.flows.find((f) => f.id === message.id)!.firstLine, 'summary')
    assert.ok(!JSON.stringify(snap).includes('second line'))
  })
}

for (const quote of ['"', "'", '`']) {
  test(`a path in ${quote} quotes is hidden up to the closing quote, spaces and all`, () => {
    const { raw, baseTime } = loadRaw('hub')
    raw.bots!.data!.bots[0].specialty = `open ${quote}C:\\Users\\example\\Team Docs\\brief.txt${quote} now`
    raw.inbox!.data!.messages[0].subject = `see ${quote}/home/example/Team Docs/brief.txt${quote}`
    const snap = build(raw, null, baseTime, null)
    assert.equal(snap.bots[0].specialty, `open ${quote}~${quote} now`)
    assert.equal(snap.flows.find((f) => f.id === raw.inbox!.data!.messages[0].id)!.subject, `see ${quote}~${quote}`)
    const all = JSON.stringify(snap)
    for (const part of ['Team', 'Docs', 'brief', 'example']) assert.ok(!all.includes(part), `${part} is not in the snapshot`)
  })
}

test('http and https links are kept even with ~/ in their path, and a file:// link is dropped', () => {
  const { raw, baseTime } = loadRaw('hub')
  const hubItem = raw.items![raw.bots!.data!.bots[0].id]!.data!.items.find((i) => i.number === 7)!
  const link = (ref: string) => ({ kind: 'url', ref, state: null, title: null, active: null })
  hubItem.links = [
    link('https://example.org/~/guide'),
    link('http://example.org/home/example/docs'),
    link('file:///C:/Users/example/x'),
    link('FILE://fileserver/share/example/x'),
  ]
  const links = build(raw, null, baseTime, null).items.find((i) => i.number === 7)!.links
  assert.deepEqual(links.map((l) => l.ref), ['https://example.org/~/guide', 'http://example.org/home/example/docs'])
})

test('a URL inside text is kept whole, while a file:// URL in text is hidden', () => {
  const { raw, baseTime } = loadRaw('hub')
  raw.bots!.data!.bots[0].specialty = 'guide at https://example.org/~/guide, local copy file:///home/example/guide.html end'
  assert.equal(build(raw, null, baseTime, null).bots[0].specialty, 'guide at https://example.org/~/guide, local copy ~ end')
})

test('a UNC path written with forward slashes is hidden like one with backslashes, in quotes or not', () => {
  const { raw, baseTime } = loadRaw('hub')
  raw.inbox!.error = { code: 'io', message: 'cannot open "//fileserver/share/example/brief.txt"' }
  raw.bots!.data!.bots[0].specialty = 'logs at //fileserver/share/example/logs, done'
  const snap = build(raw, null, baseTime, null)
  assert.equal(snap.sources.find((s) => s.source === 'inbox')?.error?.message, 'cannot open "~"')
  assert.equal(snap.bots[0].specialty, 'logs at ~, done')
  const all = JSON.stringify(snap)
  for (const part of ['fileserver', 'share/example', 'brief']) assert.ok(!all.includes(part), `${part} is not in the snapshot`)
})

test('a link whose ref is a forward-slash UNC path is dropped, while the // of http and https URLs is kept', () => {
  const { raw, baseTime } = loadRaw('hub')
  const hubItem = raw.items![raw.bots!.data!.bots[0].id]!.data!.items.find((i) => i.number === 7)!
  const link = (ref: string) => ({ kind: 'url', ref, state: null, title: null, active: null })
  hubItem.links = [
    link('//fileserver/share/example/brief.txt'),
    link('https://example.org/docs//guide'),
    link('http://example.org/a'),
  ]
  raw.bots!.data!.bots[0].specialty = 'see https://example.org/docs//guide and http://example.org/a'
  const snap = build(raw, null, baseTime, null)
  assert.deepEqual(snap.items.find((i) => i.number === 7)!.links.map((l) => l.ref), ['https://example.org/docs//guide', 'http://example.org/a'])
  assert.equal(snap.bots[0].specialty, 'see https://example.org/docs//guide and http://example.org/a')
})

/**
 * A URL in text ends at a space, a quote, `)`, `]`, `>` or `<`, so a Markdown link, a bracket or a
 * quote that closes it also ends it, and a local path right after it is still hidden.
 */
const AFTER_URL: [string, string, string][] = [
  ['a local link alone', '[파일](C:/Users/example/private/brief.txt)', '[파일](~)'],
  [
    'a local link right after an https link',
    '[guide](https://example.org/guide)[file](C:/Users/example/private/brief.txt)',
    '[guide](https://example.org/guide)[file](~)',
  ],
  [
    'a quoted local path right after a quoted https URL',
    "'https://example.org/guide','C:/Users/example/private/brief.txt'",
    "'https://example.org/guide','~'",
  ],
  [
    'Korean link labels around an https link and a local link',
    '[도움말](https://example.org/guide)[첨부](C:/Users/example/private/brief.txt)',
    '[도움말](https://example.org/guide)[첨부](~)',
  ],
  [
    'a Markdown image linking to a local path',
    '[![status](https://example.org/status.svg)](C:/Users/example/private/brief.txt)',
    '[![status](https://example.org/status.svg)](~)',
  ],
]

for (const [name, message, shown] of AFTER_URL) {
  test(`${name}: the https target stays and the local path after it becomes ~`, () => {
    const { raw, baseTime } = loadRaw('hub')
    raw.inbox!.error = { code: 'io', message }
    const snap = build(raw, null, baseTime, null)
    assert.equal(snap.sources.find((s) => s.source === 'inbox')?.error?.message, shown)
    assert.deepEqual(leaks(snap), [])
  })
}

test('a URL ends at <, > and ], so a path after them is hidden too', () => {
  const { raw, baseTime } = loadRaw('hub')
  raw.bots!.data!.bots[0].specialty = '<https://example.org/a>/home/example/x [https://example.org/b]C:\\Users\\example\\y'
  assert.equal(build(raw, null, baseTime, null).bots[0].specialty, '<https://example.org/a>~ [https://example.org/b]~')
})

test('a link whose ref is an https URL followed by a local path is dropped', () => {
  const { raw, baseTime } = loadRaw('hub')
  const hubItem = raw.items![raw.bots!.data!.bots[0].id]!.data!.items.find((i) => i.number === 7)!
  const link = (ref: string) => ({ kind: 'url', ref, state: null, title: null, active: null })
  hubItem.links = [link('https://example.org/guide)[file](C:/Users/example/private/brief.txt)'), link('https://example.org/guide')]
  const snap = build(raw, null, baseTime, null)
  assert.deepEqual(snap.items.find((i) => i.number === 7)!.links.map((l) => l.ref), ['https://example.org/guide'])
})

test('the leak check finds a path right after an option or any other text, and not in URLs or plain colons', () => {
  for (const text of ['cc -I/home/example/x', 'cl /IC:\\build\\x', '--out=d:/data/x', 'x~/notes', 'a\\\\fileserver\\share', '-I//fileserver/share/x']) {
    assert.ok(pathShapesIn(text).length > 0, text)
  }
  for (const text of ['https://example.org/~/guide', 'https://example.org/a:/b', 'ssh://host/path', 'a/b', '1:2', 'ratio 3:4', 'at 12:30']) {
    assert.deepEqual(pathShapesIn(text), [], text)
  }
})

/** The review's six cases (a mail's first line in), with the line the panel gets. */
const REVIEW_CASES: [string, string, string][] = [
  ['an https URL and a short slash text', 'see https://example.org/~/guide and a/b', 'see https://example.org/~/guide and a/b'],
  ['a path after an option and a space', 'cc -I /home/example/private/include', 'cc -I ~'],
  ['a POSIX path joined to -I', 'cc -I/home/example/private/include', 'cc -I~'],
  ['a Windows path joined to /I', 'cl /IC:\\build\\private\\include', 'cl /I~'],
  ['a bare Windows path with a bracketed folder', 'C:\\project\\src\\[id]\\billing.ts', '~'],
  ['the same path in quotes', '"C:\\project\\src\\[id]\\billing.ts"', '"~"'],
]

for (const [name, body, shown] of REVIEW_CASES) {
  test(`${name}: a mail's first line becomes ${JSON.stringify(shown)}`, () => {
    const { raw, baseTime } = loadRaw('hub')
    const message = raw.inbox!.data!.messages[0]
    message.body = body
    const snap = build(raw, null, baseTime, null)
    assert.equal(snap.flows.find((f) => f.id === message.id)!.firstLine, shown)
    assert.deepEqual(leaks(snap), [])
  })
}

test('text that only looks a little like a path stays as it is', () => {
  const kept = [
    'https://example.org/~/guide',
    'https://example.org/a:/b',
    'ssh://host/path',
    'a/b',
    '1:2',
    'ratio 3:4',
    'and/or 1/2',
    'at 12:30',
  ]
  const { raw, baseTime } = loadRaw('hub')
  const message = raw.inbox!.data!.messages[0]
  message.body = kept.join(' ')
  raw.bots!.data!.bots[0].specialty = kept.join(' ')
  const snap = build(raw, null, baseTime, null)
  assert.equal(snap.flows.find((f) => f.id === message.id)!.firstLine, kept.join(' '))
  assert.equal(snap.bots[0].specialty, kept.join(' '))
})

test('a bracket or parenthesis inside a path is part of it; one that closes from outside is not', () => {
  const { raw, baseTime } = loadRaw('hub')
  const cases: [string, string][] = [
    ['[파일](C:/x/y)', '[파일](~)'],
    ['C:\\p\\[id]\\b.ts', '~'],
    ['(C:\\p\\(1)\\b.ts) and [/home/example/[id]/b.ts]', '(~) and [~]'],
    ['open C:\\p\\b.ts: denied, /home/example/x, done.', 'open ~: denied, ~, done.'],
  ]
  for (const [text, shown] of cases) {
    raw.bots!.data!.bots[0].specialty = text
    assert.equal(build(raw, null, baseTime, null).bots[0].specialty, shown, text)
  }
})

/**
 * A path runs on to a space, a quote, `<`, `>` or the end of the text; only marks and unmatched
 * `)`/`]` at its very end are left out. So an unmatched closer inside a folder name is part of
 * the path, and so is any text joined to the path's end without a space.
 */
const PATH_END_CASES: [string, string, string][] = [
  ['an unmatched ] inside a Windows folder name', 'C:\\demo\\part]two\\notes.txt', '~'],
  ['an unmatched ) inside a POSIX folder name', '/home/example/part)two/notes.txt', '~'],
  ['a path in parentheses before a full stop', '(see C:\\x\\a.txt).', '(see ~).'],
  ['a Markdown link to a local path', '[파일](C:/x/y)', '[파일](~)'],
  ['a second link joined to a local link', '[a](C:/x/y)[b](https://example.org/b)', '[a](~)'],
]

for (const [name, body, shown] of PATH_END_CASES) {
  test(`${name}: a mail's first line becomes ${JSON.stringify(shown)}`, () => {
    const { raw, baseTime } = loadRaw('hub')
    const message = raw.inbox!.data!.messages[0]
    message.body = body
    const snap = build(raw, null, baseTime, null)
    assert.equal(snap.flows.find((f) => f.id === message.id)!.firstLine, shown)
    assert.deepEqual(leaks(snap), [])
  })
}

/**
 * The review's `file:` URL cases (a mail's first line in): a `file:` URL in text ends where a bare
 * path ends, whatever letters its folder and file names are written in, and becomes `~` whole.
 */
const FILE_URL_CASES: [string, string, string][] = [
  ['a file URL to Korean names under a home', '문서 file:///home/example/검토자료/회의록.txt 확인', '문서 ~ 확인'],
  ['a file URL to Korean names on a Windows drive', '문서 file:///C:/Users/example/검토자료/회의록.txt 확인', '문서 ~ 확인'],
  [
    'the same file URL percent-encoded',
    '문서 file:///home/example/%EA%B2%80%ED%86%A0%EC%9E%90%EB%A3%8C/%ED%9A%8C%EC%9D%98%EB%A1%9D.txt 확인',
    '문서 ~ 확인',
  ],
  ['a file URL to Korean names in parentheses before a full stop', '(file:///home/example/검토자료/회의록.txt).', '(~).'],
  ['an https link', '문서 https://example.org/guide 확인', '문서 https://example.org/guide 확인'],
  ['a short slash text', '문서 a/b 확인', '문서 a/b 확인'],
  ['the word file: followed by a space', 'Missing file: 회의록 확인', 'Missing file: 회의록 확인'],
]

for (const [name, body, shown] of FILE_URL_CASES) {
  test(`${name}: a mail's first line becomes ${JSON.stringify(shown)}`, () => {
    const { raw, baseTime } = loadRaw('hub')
    const message = raw.inbox!.data!.messages[0]
    message.body = body
    const snap = build(raw, null, baseTime, null)
    assert.equal(snap.flows.find((f) => f.id === message.id)!.firstLine, shown)
    assert.deepEqual(leaks(snap), [])
  })
}

/** Made-up names in the generated paths; none may reach the Snapshot. */
const NAMES: { folder: string; file: string }[] = [
  { folder: 'privdir', file: 'billing' },
  { folder: '검토자료', file: 'billing' },
  { folder: 'privdir', file: '회의록' },
  { folder: 'box📁', file: 'memo📝' },
]
const INNER_FOLDERS = ['[slugid]', 'rev(1)', 'v1.2.3', 'my-dir', '문서함', 'part)two', 'part]two']
const PATH_FORMS: ((name: { folder: string; file: string }, f: string) => string)[] = [
  (n, f) => `C:\\Users\\example\\${n.folder}\\${f}\\${n.file}.ts`,
  (n, f) => `d:/data/example/${n.folder}/${f}/${n.file}.ts`,
  (n, f) => `\\\\fileserver\\example\\${n.folder}\\${f}\\${n.file}.ts`,
  (n, f) => `//fileserver/example/${n.folder}/${f}/${n.file}.ts`,
  (n, f) => `/home/example/${n.folder}/${f}/${n.file}.ts`,
  (n, f) => `/Users/example/${n.folder}/${f}/${n.file}.ts`,
  (n, f) => `\\Users\\example\\${n.folder}\\${f}\\${n.file}.ts`,
  (n, f) => `~/example/${n.folder}/${f}/${n.file}.ts`,
  (n, f) => `file:///home/example/${n.folder}/${f}/${n.file}.ts`,
  (n, f) => `file:///C:/Users/example/${n.folder}/${f}/${n.file}.ts`,
]
const BEFORE_PATH = ['', '-I', '/I', '--include=', '=', ':', '(', '[', '"', 'x']
const AFTER_PATH = ['', ':', ',', '.', '?', ')', ']', ').', '.)', '])', ')]:', '!)?']

test('a generated path is hidden whatever comes before it, whatever it holds and whatever punctuation follows it', () => {
  const { raw, baseTime } = loadRaw('hub')
  const botId = raw.bots!.data!.bots[0].id
  const item = raw.items![botId]!.data!.items[0]
  const message = raw.inbox!.data!.messages[0]
  let combos = 0
  for (const form of PATH_FORMS) {
    for (const name of NAMES) {
      for (const folder of INNER_FOLDERS) {
        for (const before of BEFORE_PATH) {
          for (const after of AFTER_PATH) {
            const text = `see ${before}${form(name, folder)}${after} now`
            const shown = `see ${before}~${after} now`
            message.body = text
            item.title = text
            raw.automations!.error = { code: 'io', message: text }
            raw.bots!.data!.bots[0].specialty = text
            const snap = build(raw, null, baseTime, null)
            const at = JSON.stringify(text)
            assert.equal(snap.flows.find((f) => f.id === message.id)!.firstLine, shown, at)
            assert.equal(snap.items.find((i) => i.uid === item.uid)!.title, shown, at)
            assert.equal(snap.sources.find((s) => s.source === 'automations')!.error!.message, shown, at)
            assert.equal(snap.bots[0].specialty, shown, at)
            const all = JSON.stringify(snap)
            for (const part of ['example', 'fileserver', name.folder, name.file, folder]) {
              assert.ok(!all.includes(part), `${part} left by ${at}`)
            }
            assert.deepEqual(leaks(snap), [], at)
            combos++
          }
        }
      }
    }
  }
  assert.equal(combos, PATH_FORMS.length * NAMES.length * INNER_FOLDERS.length * BEFORE_PATH.length * AFTER_PATH.length)
  assert.equal(combos, 33600)
})
