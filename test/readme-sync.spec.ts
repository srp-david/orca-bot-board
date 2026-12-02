// README.md's tables against what they describe (docs/design.md 4.3, 5.4, 12.1), and its pictures
// against docs/screenshots/: a name that is missing, made up or written differently fails here.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { commandArgs, type Query, type QueryKind } from '../src/reader/allowlist.ts'
import { listFiles, readRepoFile, repoRoot } from './guards.ts'

type Setting = { key: string; default: string | number | boolean; enum?: string[]; minimum?: number; maximum?: number }
type Manifest = { capabilities: { kind: string }[]; contributes: { settings: Setting[] } }

const readme = readRepoFile('README.md').replaceAll('\r\n', '\n')
const allowlistSource = readRepoFile('src/reader/allowlist.ts').replaceAll('\r\n', '\n')
const manifest = JSON.parse(readRepoFile('orca-plugin.json')) as Manifest

/** The body rows, as cells, of the one table whose header row is `header`. */
function tableRows(markdown: string, header: string): string[][] {
  const lines = markdown.split('\n').map((line) => line.trim())
  const starts = lines.flatMap((line, i) => (line === header ? [i] : []))
  assert.equal(starts.length, 1, `exactly one table headed ${header}`)
  const rows: string[][] = []
  for (const line of lines.slice(starts[0] + 2)) {
    if (!line.startsWith('|')) break
    rows.push(line.split('|').slice(1, -1).map((cell) => cell.trim()))
  }
  return rows
}

const code = (text: string) => `\`${text}\``

/** Both directions, counting repeats: what only `expected` has is missing, what only `written` has is unknown. */
function differences(written: readonly string[], expected: readonly string[]): string[] {
  const left = [...written]
  const missing = expected.filter((e) => {
    const at = left.indexOf(e)
    if (at >= 0) left.splice(at, 1)
    return at < 0
  })
  return [...missing.map((m) => `missing: ${m}`), ...left.map((u) => `unknown: ${u}`)]
}

function permissionProblems(markdown: string): string[] {
  const rows = tableRows(markdown, '| 권한 | 쓰는 호출 | 쓰지 않는 호출 |')
  const empty = rows.filter((cells) => cells.length !== 3 || cells.some((cell) => /^[-–—]?$/.test(cell)))
  return [
    ...differences(rows.map(([id]) => id), manifest.capabilities.map(({ kind }) => code(kind))),
    ...empty.map(([id]) => `empty cell: ${id}`),
  ]
}

type QueryOf<K extends QueryKind> = Extract<Query, { kind: K }>
type QueryField = { [K in QueryKind]: Exclude<keyof QueryOf<K>, 'kind'> }[QueryKind]

const BOT = '00000000-0000-4000-8000-000000000001'

/** One query of each kind with every field it takes set: strict TypeScript refuses a kind or a field left out. */
const QUERIES: { [K in QueryKind]: Required<QueryOf<K>> } = {
  'bot.list': { kind: 'bot.list' },
  'bot.item.list': { kind: 'bot.item.list', bot: BOT, status: 'needs-you', limit: 7, cursor: 'c:42' },
  'bot.item.show': { kind: 'bot.item.show', item: '42' },
  'bot.work.list': { kind: 'bot.work.list', bot: BOT },
  'bot.chats': { kind: 'bot.chats', bot: BOT },
  'worktree.ps': { kind: 'worktree.ps', limit: 7 },
  'automations.list': { kind: 'automations.list' },
  'orchestration.inbox': { kind: 'orchestration.inbox', limit: 7 },
  'orchestration.workerList': { kind: 'orchestration.workerList', limit: 7 },
  'plugin.list': { kind: 'plugin.list' },
  'plugin.open': { kind: 'plugin.open', key: 'local.bot-board' },
}

/** How README.md writes a field; null is a number, written as the range it takes. */
const WRITTEN: Record<QueryField, string | null> = {
  bot: '<UUID>',
  status: '<상태>',
  limit: null,
  cursor: '<커서>',
  item: '<항목 번호>',
  key: '<이 플러그인의 키>',
}

const fieldsOf = (query: Query): string[] => Object.keys(query).filter((field) => field !== 'kind')

/** Untyped on purpose: it is also asked about queries with a field left out or out of range. */
const argsOf = (query: object) => {
  const result = commandArgs(query as Query)
  return result.ok ? result.args : null
}

/** The whole numbers `field` takes, as `<1-100>`; the widest range today ends at 500. */
function writtenRange(query: object, field: string): string {
  const taken = Array.from({ length: 2000 }, (_, n) => n).filter((n) => argsOf({ ...query, [field]: n }) !== null)
  assert.equal(taken.length, taken[taken.length - 1] - taken[0] + 1, `${field} takes a range`)
  return `<${taken[0]}-${taken[taken.length - 1]}>`
}

/** A command as README.md writes it, from what commandArgs makes of a query with every field set. */
function writtenCommand(query: Required<Query>): string {
  const args = argsOf(query)
  assert.ok(args, `${query.kind} is allowed`)
  const words = [...args]
  for (const field of fieldsOf(query)) {
    const at = words.indexOf(String((query as Record<string, unknown>)[field]))
    const written = WRITTEN[field as QueryField] ?? writtenRange(query, field)
    const isOptional = argsOf({ ...query, [field]: undefined }) !== null
    words.splice(isOptional ? at - 1 : at, isOptional ? 2 : 1, isOptional ? `[${words[at - 1]} ${written}]` : written)
  }
  return words.join(' ')
}

const allowedCommands = Object.values(QUERIES).map(writtenCommand)

const signature = (kind: string, fields: readonly string[]) => `${kind}(${[...fields].sort().join(', ')})`

/** The text of `source` from `start` to the first `end` after it. */
function between(source: string, start: string, end: string): string {
  const at = source.indexOf(start)
  const to = source.indexOf(end, at)
  assert.ok(at >= 0 && to >= 0, `${start} is in allowlist.ts`)
  return source.slice(at + start.length, to)
}

/** QUERIES against the Query type and the SHAPES table as allowlist.ts writes them; what it cannot read is a problem too. */
function queryProblems(source: string): string[] {
  const text = source.replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, '')
  const notRead: string[] = []
  const inType: string[] = []
  for (const [branch] of between(text, 'export type Query =', '\nexport ').matchAll(/\{[^}]*\}|[^\s|{][^|{]*/g)) {
    const kind = /\bkind\s*:\s*(['"`])([\w.]+)\1/.exec(branch)?.[2]
    const fields = Array.from(branch.matchAll(/[{;,\n]\s*(?:readonly\s+)?['"]?(\w+)['"]?\??\s*:/g), ([, field]) => field)
    if (kind === undefined) notRead.push(`not read: ${branch.trim()}`)
    else inType.push(signature(kind, fields.filter((field) => field !== 'kind')))
  }
  const table = between(text, 'const SHAPES', '\n}\n')
  const inShapes: string[] = []
  for (const [, entry] of table.matchAll(/^ {2}([^\s}].*)$/gm)) {
    const kind = /^(['"]?)([\w.]+)\1\s*:/.exec(entry)?.[2]
    if (kind === undefined) notRead.push(`not read: ${entry}`)
    else inShapes.push(kind)
  }
  const inTable = Object.values(QUERIES).map((query) => signature(query.kind, fieldsOf(query)))
  return [
    ...notRead,
    ...differences(inTable, inType),
    ...differences(Object.keys(QUERIES).map((kind) => `shape ${kind}`), inShapes.map((kind) => `shape ${kind}`)),
  ]
}

function commandProblems(markdown: string): string[] {
  const rows = tableRows(markdown, '| 명령 | 읽는 것과 쓰는 때 |')
  return differences(rows.map(([command]) => command), allowedCommands.map(code))
}

/** The key, default and range cells of a setting. */
function writtenSetting({ key, default: value, enum: words, minimum, maximum }: Setting): string {
  const range = words?.map(code).join(', ') ?? (minimum === undefined ? '—' : `${minimum}~${maximum}`)
  return [code(key), value === '' ? '비움' : code(String(value)), range].join(' | ')
}

function settingProblems(markdown: string): string[] {
  const rows = tableRows(markdown, '| 설정 | 기본 | 범위 | 뜻 |')
  return [
    ...differences(rows.map((cells) => cells.slice(0, 3).join(' | ')), manifest.contributes.settings.map(writtenSetting)),
    ...rows.filter((cells) => !cells[3]).map(([key]) => `empty cell: ${key}`),
  ]
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const bytesOf = (file: string): Buffer => readFileSync(join(repoRoot, file))

/** Every local picture is one of docs/screenshots/, each shown once, described, and a PNG with something in it. */
function pictureProblems(markdown: string, read: (file: string) => Buffer = bytesOf): string[] {
  const pictures = Array.from(markdown.matchAll(/!\[([^\]]*)\]\(([^)\s]+)\)/g), ([, alt, file]) => ({ alt, file }))
  const local = pictures.filter(({ file }) => !/^https?:/.test(file))
  const files = listFiles('docs/screenshots')
  const isPng = (bytes: Buffer) =>
    bytes.length > PNG_SIGNATURE.length && bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)
  return [
    ...differences(local.map(({ file }) => file), files),
    ...local.filter(({ alt }) => alt.trim() === '').map(({ file }) => `not described: ${file}`),
    ...files.filter((file) => !isPng(read(file))).map((file) => `not a PNG: ${file}`),
  ]
}

const UNFINISHED = /아직 없|아직 .*(?:그림|측정값)|(?:둘|적을|채울) 자리|초안|TODO|TBD/

const unfinishedLines = (markdown: string): string[] => markdown.split('\n').filter((line) => UNFINISHED.test(line))

/** `text` with `from`, which is in it exactly once, replaced. */
function edited(text: string, from: string | RegExp, to: string): string {
  assert.equal(text.split(from).length, 2, `${from} is in the text once`)
  return text.replace(from, () => to)
}

test('the README permission table is the manifest capabilities, each with what it is used for and not used for', () => {
  assert.equal(manifest.capabilities.length, 6)
  assert.deepEqual(permissionProblems(readme), [])
})

test('a permission left out, made up, written twice or not explained is found', () => {
  const row = /^\| `agent:read` \|.*\n/m
  const problemsWith = (to: string) => permissionProblems(edited(readme, row, to))
  assert.deepEqual(problemsWith(''), ['missing: `agent:read`'])
  assert.deepEqual(problemsWith('| `agent:read` | a | b |\n| `agent:launch` | a | b |\n'), ['unknown: `agent:launch`'])
  assert.deepEqual(problemsWith('| `agent:read` | a | b |\n| `agent:read` | a | b |\n'), ['unknown: `agent:read`'])
  assert.deepEqual(problemsWith('| `agent:read` | a | |\n'), ['empty cell: `agent:read`'])
  assert.deepEqual(problemsWith('| `agent:read` | — | b |\n'), ['empty cell: `agent:read`'])
  assert.deepEqual(problemsWith('| `agent:read` | a |\n'), ['empty cell: `agent:read`'])
})

test('the README command table is the commands allowlist.ts makes, argument by argument', () => {
  assert.deepEqual(queryProblems(allowlistSource), [])
  assert.deepEqual(commandProblems(readme), [])
})

test('a command left out, made up or written with other arguments is found', () => {
  const problemsWith = (from: string | RegExp, to: string) => commandProblems(edited(readme, from, to))
  assert.deepEqual(problemsWith(/^\| `bot chats .*\n/m, ''), ['missing: `bot chats --bot <UUID> --json`'])
  assert.deepEqual(problemsWith(/^(?=\| `bot chats )/m, '| `bot delete --json` | x |\n'), ['unknown: `bot delete --json`'])
  assert.deepEqual(problemsWith('--panel board --json`', '--panel other --json`'), [
    'missing: `plugin open <이 플러그인의 키> --panel board --json`',
    'unknown: `plugin open <이 플러그인의 키> --panel other --json`',
  ])
  const changed: [string, string][] = [
    [' --full --json`', ' --json`'],
    ['[--status <상태>]', '--status <상태>'],
    ['[--cursor <커서>] ', ''],
    ['bot chats --bot <UUID>', 'bot chats --bot <이름>'],
    ['bot chats --bot <UUID> --json', 'bot chats --bot <UUID>'],
    ['worktree ps --limit <1-500>', 'worktree ps --limit <1-501>'],
    ['worktree ps --limit <1-500>', 'worktree ps [--limit <1-500>]'],
    ['worker-list [--limit <1-100>]', 'worker-list [--limit <0-100>]'],
  ]
  for (const [from, to] of changed) assert.equal(problemsWith(from, to).length, 2, `${from} → ${to}`)
})

/** What queryProblems reads of allowlist.ts, for QUERIES and in one known way of writing. */
const sampleSource = [
  'export type Query =',
  ...Object.values(QUERIES).map((query) => `  | { ${[`kind: '${query.kind}'`, ...fieldsOf(query).map((f) => `${f}: string`)].join('; ')} }`),
  '',
  "export type QueryKind = Query['kind']",
  'const SHAPES: Shapes = {',
  ...Object.keys(QUERIES).map((kind) => `  '${kind}': {\n    fields: {},\n  },`),
  '}',
  '',
].join('\n')

test('a command that only allowlist.ts has is found, however it is written there', () => {
  assert.deepEqual(queryProblems(sampleSource), [])
  const problemsWith = (from: string, to: string) => queryProblems(edited(sampleSource, from, to))
  const list = "  | { kind: 'plugin.list' }\n"
  const added: [string, string][] = [
    ["  | { kind: 'bot.extra' }\n", 'bot.extra()'],
    ['  | { kind: "bot.extra" }\n', 'bot.extra()'],
    ['  | { kind: `bot.extra` }\n', 'bot.extra()'],
    ['  | {\n      kind: "bot.extra"\n      bot: string\n      limit?: number\n    }\n', 'bot.extra(bot, limit)'],
    ['  | {readonly bot: string, kind: "bot.extra"}\n', 'bot.extra(bot)'],
    ['  | { kind: "bot.extra"; "bot": string; status: \'a\' | "b" }\n', 'bot.extra(bot, status)'],
  ]
  for (const [type, missing] of added) assert.deepEqual(problemsWith(list, list + type), [`missing: ${missing}`], type)
  assert.deepEqual(problemsWith(list, `${list}  | ExtraQuery\n`), ['not read: ExtraQuery'])
  assert.deepEqual(problemsWith(list, `${list}  | { kind: Extra }\n`), ['not read: { kind: Extra }'])
  assert.deepEqual(problemsWith(list, ''), ['unknown: plugin.list()'])
  assert.deepEqual(problemsWith("kind: 'plugin.open'; key: string", "kind: 'plugin.open'; key: string; panel?: string"), [
    'missing: plugin.open(key, panel)',
    'unknown: plugin.open(key)',
  ])
  const shapes = "  'plugin.list': {"
  assert.deepEqual(problemsWith(shapes, `  ...EXTRA,\n${shapes}`), ['not read: ...EXTRA,'])
  for (const key of ["'bot.extra'", '"bot.extra"', 'extra', "'bot.extra' "]) {
    const shape = `  ${key}: { fields: {}, args: () => ['bot', 'extra', '--json'] },\n`
    assert.deepEqual(problemsWith(shapes, shape + shapes), [`missing: shape ${key.replace(/['" ]/g, '')}`])
  }
})

test('quotes, spaces and comments in allowlist.ts that change no command are no problem', () => {
  const problemsWith = (from: string, to: string) => queryProblems(edited(sampleSource, from, to))
  assert.deepEqual(problemsWith("  | { kind: 'bot.list' }\n", '  | { kind: "bot.list" }\n'), [])
  assert.deepEqual(problemsWith("  | { kind: 'bot.list' }\n", "  | {kind:'bot.list'} // the bots | { kind: 'x' }\n"), [])
  assert.deepEqual(problemsWith("  'bot.list': {", '  "bot.list": {'), [])
  assert.deepEqual(queryProblems(allowlistSource.replaceAll("'", '"')), [])
})

test('the README settings table is the manifest settings, with their defaults and ranges', () => {
  assert.equal(manifest.contributes.settings.length, 10)
  assert.deepEqual(settingProblems(readme), [])
})

test('a setting left out, made up, not explained or written with another default or range is found', () => {
  const problemsWith = (from: string | RegExp, to: string) => settingProblems(edited(readme, from, to))
  assert.deepEqual(problemsWith(/^\| `demoData` .*\n/m, ''), ['missing: `demoData` | `false` | —'])
  assert.deepEqual(problemsWith(/^(?=\| `demoData` )/m, '| `demo` | `false` | — | x |\n'), ['unknown: `demo` | `false` | —'])
  assert.deepEqual(problemsWith(/^\| `demoData` .*\n/m, '| `demoData` | `false` | — | |\n'), ['empty cell: `demoData`'])
  assert.deepEqual(problemsWith('| `visibleSeconds` | `20` |', '| `visibleSeconds` | `30` |'), [
    'missing: `visibleSeconds` | `20` | 15~120',
    'unknown: `visibleSeconds` | `30` | 15~120',
  ])
  assert.equal(problemsWith('| 15~120 |', '| 10~120 |').length, 2)
  assert.equal(problemsWith('| `ko`, `en`, `auto` |', '| `ko`, `en` |').length, 2)
})

test('the README shows every picture of docs/screenshots, and each is a PNG', () => {
  assert.equal(listFiles('docs/screenshots').length, 4)
  assert.deepEqual(pictureProblems(readme), [])
})

test('a picture left out, shown twice, not there, not described or not a PNG is found', () => {
  const flows = 'docs/screenshots/flows-dark.png'
  const picture = new RegExp(`!\\[[^\\]]+\\]\\(${flows}\\)`)
  const problemsWith = (to: string) => pictureProblems(edited(readme, picture, to))
  assert.deepEqual(problemsWith(''), [`missing: ${flows}`])
  assert.deepEqual(problemsWith(`![a](${flows}) ![a](${flows})`), [`unknown: ${flows}`])
  assert.deepEqual(problemsWith('![a](docs/screenshots/gone.png)'), [`missing: ${flows}`, 'unknown: docs/screenshots/gone.png'])
  assert.deepEqual(problemsWith(`![ ](${flows})`), [`not described: ${flows}`])
  const problemsOf = (bytes: Buffer) => pictureProblems(readme, (file) => (file === flows ? bytes : bytesOf(file)))
  const whole = bytesOf(flows)
  assert.deepEqual(problemsOf(whole), [])
  const lineEndsChanged = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0a, 0x1a, 0x0a]), whole.subarray(8)])
  for (const bytes of [Buffer.alloc(0), whole.subarray(0, 8), Buffer.from('GIF89a-and-more'), lineEndsChanged]) {
    assert.deepEqual(problemsOf(bytes), [`not a PNG: ${flows}`])
  }
})

test('the README has no place left to fill in', () => {
  assert.deepEqual(unfinishedLines(readme), [])
  const left = [
    '아직 없음', '아직 그림이 없습니다.', '아직 측정값이 없습니다.', '화면을 둘 자리입니다.', '결과를 적을 자리입니다.',
    'Orca 플러그인입니다(초안).', 'TODO', 'TBD',
  ]
  for (const line of left) assert.deepEqual(unfinishedLines(`앞줄\n${line}\n뒷줄`), [line])
})
