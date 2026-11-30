import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { checkDenylist, loadDenylist, readRepoFile, repoFiles, repoRoot } from './guards.ts'

// Made-up words; the real list lives only in .local/denylist.txt, which git ignores.
const FAKE_LIST = '  Zebracorn \r\n\nquokkaville\n'

test('loads a denylist: one word per line, blank lines skipped, lower-cased', () => {
  const dir = mkdtempSync(join(tmpdir(), 'denylist-'))
  try {
    const file = join(dir, 'denylist.txt')
    writeFileSync(file, FAKE_LIST)
    assert.deepEqual(loadDenylist(file), ['zebracorn', 'quokkaville'])
    assert.deepEqual(loadDenylist(join(dir, 'missing.txt')), [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('finds denylisted words in any case and reports only file and line', () => {
  const words = ['zebracorn', 'quokkaville']
  const content = 'first line\nmade by ZebraCorn\nok\nsee quokkavilles and zebracorn'
  const found = checkDenylist('src/x.ts', content, words)
  assert.deepEqual(found, [
    { file: 'src/x.ts', line: 2, rule: 'denylist' },
    { file: 'src/x.ts', line: 4, rule: 'denylist' },
  ])
  assert.ok(!/zebracorn|quokkaville/i.test(JSON.stringify(found)), 'the word is not reported')
  assert.deepEqual(checkDenylist('src/x.ts', content, []), [])
})

test('no file git tracks has a word from .local/denylist.txt', (t) => {
  const words = loadDenylist(join(repoRoot, '.local', 'denylist.txt'))
  if (words.length === 0) t.diagnostic('.local/denylist.txt is absent or empty: only the shape rules ran')
  const files = repoFiles()
  assert.ok(files.includes('docs/design.md') && files.includes('test/guards.ts'), 'scans every tracked file')
  assert.deepEqual(files.flatMap((f) => checkDenylist(f, readRepoFile(f), words)), [])
})
