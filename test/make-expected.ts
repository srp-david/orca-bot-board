// Rewrites test/expected/snapshot-<scenario>.json from the committed demo fixtures:
//   node test/make-expected.ts
// Run it only after a deliberate change to the Snapshot, then review the diff before committing.
// `node --test` only compares against these files and never writes them.
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { build } from '../src/model/snapshot.ts'
import { SCENARIOS, expectedPath, loadRaw } from './snapshot-fixtures.ts'

for (const scenario of SCENARIOS) {
  const { raw, baseTime } = loadRaw(scenario)
  const file = expectedPath(scenario)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(build(raw, null, baseTime, null), null, 2) + '\n', 'utf8')
}
process.stdout.write(`wrote ${SCENARIOS.length} expected snapshots\n`)
