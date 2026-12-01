// tools/probe/summarize-logs.mjs reads `orca plugin logs --json` output and prints one summary per ADR fact.
// The input here is synthetic: a panel whose TypeScript entry never loaded, as tools/probe/panel/index.html logs it.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'

test('the log summary quotes the failure and keeps going when main.ts never loaded', () => {
  const run = spawnSync(process.execPath, ['tools/probe/summarize-logs.mjs', 'test/fixtures/probe-logs-main-not-loaded.json'], {
    encoding: 'utf8',
  })
  assert.equal(run.status, 0, run.stderr)
  assert.match(run.stdout, /^F1F2 boot=1 mainLoaded=0 notLoaded=1 windowError=0$/m)
  assert.match(run.stdout, /^F1F2 quote: main\.ts NOT loaded after 3s$/m)
  for (const fact of ['F3-F6 visibilitychange=', 'F3-F6 boot=1', 'F7 holdStart=', 'F8 pointerdown=']) {
    assert.ok(run.stdout.includes(fact), `prints ${fact}`)
  }
})
