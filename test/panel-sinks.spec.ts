import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkPanelSinks, listFiles, panelSourceDirs, readRepoFile } from './guards.ts'

const rulesOf = (content: string) => checkPanelSinks('src/panel/x.ts', content).map((v) => v.rule)

test('catches each banned DOM sink in panel source', () => {
  assert.deepEqual(rulesOf(`el.innerHTML = text`), ['innerHTML'])
  assert.deepEqual(rulesOf(`el.insertAdjacentHTML('beforeend', text)`), ['insertAdjacentHTML'])
  assert.deepEqual(rulesOf(`el.outerHTML = text`), ['outerHTML'])
  assert.deepEqual(rulesOf(`document.write(text)`), ['document.write'])
  assert.deepEqual(rulesOf(`document.writeln(text)`), ['document.write'])
  assert.deepEqual(rulesOf(`eval(text)`), ['eval'])
  assert.deepEqual(rulesOf(`window.eval (text)`), ['eval'])
  assert.deepEqual(rulesOf(`new Function('a', text)`), ['new Function'])
  assert.deepEqual(rulesOf(`new  Function(text)`), ['new Function'])
})

test('reports the line of each sink', () => {
  assert.deepEqual(checkPanelSinks('src/panel/x.ts', `const a = 1\nel.innerHTML = a`), [
    { file: 'src/panel/x.ts', line: 2, rule: 'innerHTML' },
  ])
})

test('does not flag textContent or words that only contain eval', () => {
  assert.deepEqual(rulesOf(`el.textContent = text; const retrieval = evaluate(x)`), [])
})

test('panel source (src/panel/ and the shared modules it loads) has no banned sink', () => {
  const files = panelSourceDirs.flatMap(listFiles)
  assert.ok(files.includes('src/panel/main.ts'), 'scans src/panel/')
  assert.ok(files.includes('src/shared/i18n/index.ts'), 'scans src/shared/')
  assert.deepEqual(files.flatMap((f) => checkPanelSinks(f, readRepoFile(f))), [])
})
