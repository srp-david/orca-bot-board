// docs/adr/0001-panel-facts.md records one measured fact per row of its results table.
// The table's columns are: ID | 항목 | 기대 | 결과 | 근거 | 고친 설계 절.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readRepoFile } from './guards.ts'

const ADR = 'docs/adr/0001-panel-facts.md'

/** Every fact docs/design.md section 17 and issue #2 ask for, by ADR ID; each must be one row's ID and 항목. */
const REQUIRED: Record<string, string> = {
  F1: 'TypeScript 모듈 로드(빌드 없이)',
  F2: '패널 폴더 밖 모듈(../shared/)',
  F3: 'visibilitychange: 사이드바 접기',
  F4: 'visibilitychange: 창 숨기기',
  F5: 'visibilitychange: 다른 탭으로 바꾸기',
  F6: 'visibilitychange: 패널 닫기',
  F7: '걸어 둔 요청의 signal(패널 닫기)',
  F8: '포인터 이벤트 드래그와 포인터 캡처',
  F9: 'worker의 process.execPath',
  F10: 'worker가 받은 환경 변수 이름 목록',
  F11: 'workspace.list에 봇 홈이 나옴',
  F12: 'workspace.open으로 열림',
  F13: 'workspace.list id와 worktree ps id',
  F14: '프레임 안 복사(execCommand)',
  F15: '결정 대기 question 실제 값',
  F16: '항목 links의 kind 값',
  X1: '매니페스트 events 표기',
  X2: 'backgroundSeconds 범위 표현',
  X3: '여러 개 고르기 질문(--multi)의 JSON 표현',
  X4: '기다리는 중 항목의 status 값',
  X5: '기다리는 중 항목의 wait 모양',
  X6: '다른 봇이 만든 항목의 madeBy 모양',
}

const VERDICT = /^(같음|다름|확인 못 함\((?<reason>[^)]+)\))$/
/** A design section number such as `4.3` or `5.1`, several joined by `, `. */
const SECTIONS = /^\d+(\.\d+)?(, \d+(\.\d+)?)*$/

type Row = { id: string; item: string; expected: string; verdict: string; evidence: string; fixed: string }

function rows(markdown: string): Row[] {
  const lines = markdown.split('\n')
  const header = lines.findIndex((l) => /^\|\s*ID\s*\|\s*항목\s*\|/.test(l))
  assert.ok(header >= 0, 'the results table header is present')
  const body: Row[] = []
  for (const line of lines.slice(header + 2)) {
    if (!line.startsWith('|')) break
    const cells = line.slice(1, -1).split(' | ').map((c) => c.trim())
    assert.equal(cells.length, 6, `six cells: ${line.slice(0, 40)}`)
    const [id, item, expected, verdict, evidence, fixed] = cells
    body.push({ id, item, expected, verdict, evidence, fixed })
  }
  return body
}

const table = () => rows(readRepoFile(ADR))

test('the ADR has a row for every required fact, once, under its ID', () => {
  const body = table()
  for (const [id, item] of Object.entries(REQUIRED)) {
    const found = body.filter((r) => r.item === item)
    assert.equal(found.length, 1, `one row for: ${item}`)
    assert.equal(found[0].id, id, `${item} is row ${id}`)
  }
  const ids = body.map((r) => r.id)
  assert.equal(new Set(ids).size, ids.length, 'IDs are unique')
})

/** ADR IDs named in a cell, with `F3~F6` read as F3, F4, F5, F6. */
function adrIds(cell: string): string[] {
  const ids: string[] = []
  for (const m of cell.matchAll(/\b([FX])(\d+)(?:~\1?(\d+))?\b/g)) {
    const [, kind, from, to] = m
    for (let n = Number(from); n <= Number(to ?? from); n++) ids.push(`${kind}${n}`)
  }
  return ids
}

/** The last cell of each row of the table in docs/design.md section 17. */
function section17Results(design: string): string[] {
  const start = design.indexOf('## 17.')
  assert.ok(start >= 0, 'design section 17 is present')
  const lines = design.slice(start).split('\n')
  const header = lines.findIndex((l) => l.startsWith('| 확인할 것 |'))
  assert.ok(header >= 0, 'section 17 has its table')
  const results: string[] = []
  for (const line of lines.slice(header + 2)) {
    if (!line.startsWith('|')) break
    results.push(line.slice(1, -1).split(' | ').at(-1)!.trim())
  }
  return results
}

test("every ADR ID in design section 17's result column is a required fact and a row of the ADR", () => {
  const rowIds = new Set(table().map((r) => r.id))
  const named = section17Results(readRepoFile('docs/design.md')).flatMap(adrIds)
  assert.ok(named.length > 0, 'section 17 names ADR IDs')
  for (const id of named) {
    assert.ok(id in REQUIRED, `${id} from section 17 is in the required list`)
    assert.ok(rowIds.has(id), `${id} from section 17 is a row of the ADR`)
  }
})

test('every row has an expectation and a verdict of 같음, 다름 or 확인 못 함(이유)', () => {
  for (const r of table()) {
    assert.notEqual(r.expected, '', `${r.id} has an expectation`)
    assert.match(r.verdict, VERDICT, `${r.id} verdict`)
  }
})

test('every row quotes one line of a log or command output as its evidence', () => {
  for (const r of table()) {
    assert.match(r.evidence, /`[^`]+`/, `${r.id} quotes a line in backticks`)
  }
})

test('a row that differs names the design sections it fixed; the others name none', () => {
  const design = readRepoFile('docs/design.md')
  for (const r of table()) {
    if (r.verdict === '다름') {
      assert.match(r.fixed, SECTIONS, `${r.id} names the fixed sections`)
      for (const section of r.fixed.split(', ')) {
        assert.match(design, new RegExp(`^###? ${section.replace('.', '\\.')}\\.? `, 'm'), `section ${section} exists`)
      }
    } else {
      assert.equal(r.fixed, '—', `${r.id} fixed no section`)
    }
  }
})

test('design section 17 points at the ADR', () => {
  const design = readRepoFile('docs/design.md')
  const section17 = design.slice(design.indexOf('## 17.'))
  assert.ok(section17.includes('adr/0001-panel-facts.md'), 'section 17 links the ADR')
})

test('the row parser reads a well-formed table and rejects a malformed verdict', () => {
  const sample = [
    '| ID | 항목 | 기대 | 결과 | 근거 | 고친 설계 절 |',
    '|---|---|---|---|---|---|',
    '| F1 | a | 됨 | 확인 못 함(이유) | `line` | — |',
    '',
  ].join('\n')
  assert.deepEqual(rows(sample), [
    { id: 'F1', item: 'a', expected: '됨', verdict: '확인 못 함(이유)', evidence: '`line`', fixed: '—' },
  ])
  assert.doesNotMatch('확인 못 함', VERDICT)
  assert.doesNotMatch('확인 못 함()', VERDICT)
  assert.doesNotMatch('대체로 같음', VERDICT)
  assert.deepEqual(adrIds('다름(F3~F6): 오지 않음. 같음(F11, F12). X2'), ['F3', 'F4', 'F5', 'F6', 'F11', 'F12', 'X2'])
})
