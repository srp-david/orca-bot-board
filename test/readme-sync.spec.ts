// README.md's tables against what they describe (docs/design.md 4.3, 5.4, 12.1): a name that is
// missing, made up or written differently fails here.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readRepoFile } from './guards.ts'

type Manifest = { capabilities: { kind: string }[] }

const readme = readRepoFile('README.md').replaceAll('\r\n', '\n')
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

/** `markdown` with `from`, which is in it exactly once, replaced. */
function edited(markdown: string, from: string | RegExp, to: string): string {
  assert.equal(markdown.split(from).length, 2, `${from} is in README.md once`)
  return markdown.replace(from, () => to)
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
