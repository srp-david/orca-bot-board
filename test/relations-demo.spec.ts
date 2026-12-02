// Relation inference on the demo scenarios (docs/design.md 6.2, 6.3): each scenario's mail and items
// go through evidenceFrom → ingest → infer, and the result is checked against hand-written pairs.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { emptyRelationsState, evidenceFrom, infer, ingest } from '../src/model/relations.ts'
import { loadRaw, type Scenario } from './snapshot-fixtures.ts'

type Named = { primary: string[]; secondary: string[]; structure: string }

/** The scenario's inferred relations, with bot ids turned into the demo bot names. */
function inferNamed(scenario: Scenario): Named {
  const { raw, baseTime } = loadRaw(scenario)
  const bots = raw.bots!.data!.bots
  const name = new Map(bots.map((b) => [b.id, b.name]))
  const state = ingest(emptyRelationsState(), evidenceFrom(raw), baseTime)
  const { edges, structure } = infer(state, bots.map((b) => b.id), baseTime)
  const label = (e: (typeof edges)[number]) =>
    `${name.get(e.from)}->${name.get(e.to)} ${e.kind}${e.mutual ? ' mutual' : ''}`
  return {
    primary: edges.filter((e) => e.primary).map(label).sort(),
    secondary: edges.filter((e) => !e.primary).map(label).sort(),
    structure,
  }
}

test('hub: the hub is the one parent of the five other bots, with no secondary lines', () => {
  assert.deepEqual(inferNamed('hub'), {
    primary: [
      'hub->bot-a delegates',
      'hub->bot-b delegates',
      'hub->bot-c delegates',
      'hub->bot-d delegates',
      'hub->bot-e delegates',
    ],
    secondary: [],
    structure: 'hub',
  })
})

test('flat: mail between a worker and a run mailbox is no relation, so every bot is a root', () => {
  assert.deepEqual(inferNamed('flat'), { primary: [], secondary: [], structure: 'flat' })
})

test('layered: hub → leads → workers is two levels deep, and the cross-level question is a secondary line', () => {
  assert.deepEqual(inferNamed('layered'), {
    primary: [
      'hub->lead-1 delegates',
      'hub->lead-2 delegates',
      'lead-1->worker-1 delegates',
      'lead-1->worker-2 delegates',
      'lead-2->worker-3 delegates',
      'lead-2->worker-4 delegates',
    ],
    secondary: ['worker-3->hub asks'],
    structure: 'layered',
  })
})

test('mesh: bots handing work to each other alike stay out of the hierarchy as mutual lines', () => {
  assert.deepEqual(inferNamed('mesh'), {
    primary: [],
    secondary: [
      'bot-a->bot-b delegates mutual',
      'bot-a->bot-d delegates mutual',
      'bot-b->bot-c delegates mutual',
      'bot-b->bot-e delegates mutual',
      'bot-c->bot-d delegates mutual',
    ],
    structure: 'mesh',
  })
})

test('isolated is mixed: a small hub over two of the five connected bots (itself included), and one mutual pair', () => {
  assert.deepEqual(inferNamed('isolated'), {
    primary: ['hub->bot-a delegates', 'hub->bot-b delegates'],
    secondary: ['bot-c->bot-d delegates mutual'],
    structure: 'mixed',
  })
})
