import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  applyEdit,
  createEmptyLayout,
  LAYOUT_ERROR_CODES,
  LAYOUT_SCHEMA,
  parseLayoutApplyInput,
  resolveBoard,
  touchLayout,
  type ApplyEditContext,
  type Edge,
  type InferredGraph,
  type Layout,
  type LayoutOp,
} from '../src/board/layout.ts'

// Demo-shaped UUIDs (docs/design.md 12.4)
const botId = (n: number): string =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

const BOT_1 = botId(1)
const BOT_2 = botId(2)
const BOT_3 = botId(3)
const BOT_4 = botId(4)
const BOT_5 = botId(5)

const NOW = 1_790_000_000_000
// 30 days in ms, written independently of the product constant
const THIRTY_DAYS_MS = 2_592_000_000

function makeGraph(
  bots: string[],
  parent: Record<string, string | null> = {},
): InferredGraph {
  return { bots, parent, edges: [] }
}

function makeCtx(
  bots: string[],
  parent: Record<string, string | null> = {},
  extra: Partial<ApplyEditContext> = {},
): ApplyEditContext {
  return {
    knownBotIds: bots,
    graph: makeGraph(bots, parent),
    now: NOW,
    ...extra,
  }
}

/** Checks every design 5.3 invariant on a Layout. */
function assertLayoutInvariants(layout: Layout): void {
  const groupIds = new Set<string>()
  for (const g of layout.groups) {
    assert.match(g.id, /^g-[0-9]{1,6}$/, `valid group id: ${g.id}`)
    assert.ok(!groupIds.has(g.id), `unique group id: ${g.id}`)
    groupIds.add(g.id)
    assert.ok(g.name.trim().length >= 1 && [...g.name].length <= 40, `valid group name: ${g.name}`)
  }
  assert.ok(layout.groups.length <= 50, 'group count <= 50')

  const botIds = new Set(Object.keys(layout.bots))
  const siblingOrders = new Map<string, Set<number>>()

  for (const [id, entry] of Object.entries(layout.bots)) {
    // Valid parent reference or null
    if (entry.parent !== null) {
      assert.ok(botIds.has(entry.parent), `parent exists: ${id} -> ${entry.parent}`)
      // Child bots must not have a group (docs/design.md 5.3)
      assert.equal(entry.group, null, `child bot ${id} must have group: null`)
    } else if (entry.group !== null) {
      assert.ok(groupIds.has(entry.group), `root group exists: ${id} -> ${entry.group}`)
    }

    // No cycles in primary hierarchy
    const seen = new Set<string>([id])
    let cur = entry.parent
    while (cur !== null) {
      assert.ok(!seen.has(cur), `cycle detected involving ${id} -> ${cur}`)
      seen.add(cur)
      cur = layout.bots[cur]?.parent ?? null
    }

    // No duplicate sibling order within same parent or same root group
    assert.ok(Number.isInteger(entry.order) && entry.order >= 0, `valid order for ${id}`)
    const bucketKey = entry.parent !== null ? `p:${entry.parent}` : `g:${entry.group ?? ''}`
    let orders = siblingOrders.get(bucketKey)
    if (!orders) {
      orders = new Set<number>()
      siblingOrders.set(bucketKey, orders)
    }
    assert.ok(!orders.has(entry.order), `duplicate order ${entry.order} in bucket ${bucketKey}`)
    orders.add(entry.order)
  }
}

test('AC-2: first edit in auto mode materializes inferred layout without moving other bots', () => {
  // Auto graph: BOT_1 -> BOT_2, BOT_1 -> BOT_3; BOT_4 is another root; BOT_5 is under BOT_4
  const bots = [BOT_1, BOT_2, BOT_3, BOT_4, BOT_5]
  const parent: Record<string, string | null> = {
    [BOT_1]: null,
    [BOT_2]: BOT_1,
    [BOT_3]: BOT_1,
    [BOT_4]: null,
    [BOT_5]: BOT_4,
  }
  const initial = createEmptyLayout()
  assert.equal(initial.mode, 'auto')
  assert.equal(initial.locked, true)

  // setLocked in auto mode must NOT switch to manual
  const unlocked = applyEdit(initial, { kind: 'setLocked', locked: false }, makeCtx(bots, parent))
  assert.equal(unlocked.ok, true)
  assert.equal(unlocked.layout.mode, 'auto')
  assert.deepEqual(unlocked.layout.bots, {})

  // First structural edit: move BOT_5 under BOT_1
  const edited = applyEdit(
    unlocked.layout,
    { kind: 'setParent', botId: BOT_5, parentId: BOT_1 },
    makeCtx(bots, parent),
  )
  assert.equal(edited.ok, true)
  const next = edited.layout
  assert.equal(next.mode, 'manual')
  assertLayoutInvariants(next)

  // Unedited bots kept their exact parent, group, and relative sibling order
  assert.equal(next.bots[BOT_1].parent, null)
  assert.equal(next.bots[BOT_4].parent, null)
  assert.ok(next.bots[BOT_1].order < next.bots[BOT_4].order, 'root relative order preserved')
  assert.equal(next.bots[BOT_2].parent, BOT_1)
  assert.equal(next.bots[BOT_3].parent, BOT_1)
  assert.ok(next.bots[BOT_2].order < next.bots[BOT_3].order, 'child relative order preserved')

  // Edited bot moved to end of BOT_1's children
  assert.equal(next.bots[BOT_5].parent, BOT_1)
  assert.equal(next.bots[BOT_5].group, null)
  assert.ok(next.bots[BOT_3].order < next.bots[BOT_5].order)
})

test('AC-2: groupCreate in auto mode materializes auto layout into manual mode', () => {
  const bots = [BOT_1, BOT_2]
  const parent = { [BOT_1]: null, [BOT_2]: BOT_1 }
  const res = applyEdit(
    createEmptyLayout(),
    { kind: 'groupCreate', name: 'Ops' },
    makeCtx(bots, parent),
  )
  assert.equal(res.ok, true)
  assert.equal(res.layout.mode, 'manual')
  assert.equal(res.layout.groups.length, 1)
  assert.equal(res.layout.groups[0].id, 'g-1')
  assert.equal(res.layout.groups[0].name, 'Ops')
  assert.equal(res.layout.bots[BOT_1].parent, null)
  assert.equal(res.layout.bots[BOT_2].parent, BOT_1)
  assertLayoutInvariants(res.layout)
})

test('setGroup accepts child bots and moves them with their subtree to root of target group', () => {
  const bots = [BOT_1, BOT_2, BOT_3]
  const parent = { [BOT_1]: null, [BOT_2]: BOT_1, [BOT_3]: BOT_2 }
  const ctx = makeCtx(bots, parent)

  const g = applyEdit(createEmptyLayout(), { kind: 'groupCreate', name: 'Team' }, ctx)
  assert.equal(g.ok, true)
  const groupId = g.layout.groups[0].id

  const moved = applyEdit(g.layout, { kind: 'setGroup', botId: BOT_2, groupId }, ctx)
  assert.equal(moved.ok, true)
  assert.equal(moved.layout.bots[BOT_2].parent, null)
  assert.equal(moved.layout.bots[BOT_2].group, groupId)
  // BOT_3 remains under BOT_2 with group: null
  assert.equal(moved.layout.bots[BOT_3].parent, BOT_2)
  assert.equal(moved.layout.bots[BOT_3].group, null)
  assertLayoutInvariants(moved.layout)
})

test('AC-7: rejects invalid UUIDs, unknown bots/groups, invalid group names, and >50 groups', () => {
  const bots = [BOT_1, BOT_2]
  const ctx = makeCtx(bots, { [BOT_1]: null, [BOT_2]: null })

  // Materialize first with a group
  const g1 = applyEdit(createEmptyLayout(), { kind: 'groupCreate', name: 'Alpha' }, ctx)
  assert.equal(g1.ok, true)
  let layout = g1.layout

  // Invalid UUID
  assert.deepEqual(
    applyEdit(layout, { kind: 'setParent', botId: 'not-a-uuid', parentId: null }, ctx),
    { ok: false, reason: LAYOUT_ERROR_CODES.invalid_bot_id },
  )
  assert.deepEqual(
    applyEdit(layout, { kind: 'setParent', botId: BOT_1, parentId: 'bad-id' }, ctx),
    { ok: false, reason: LAYOUT_ERROR_CODES.invalid_bot_id },
  )

  // Unknown bot (valid UUID, not in knownBotIds)
  assert.deepEqual(
    applyEdit(layout, { kind: 'setParent', botId: BOT_3, parentId: null }, ctx),
    { ok: false, reason: LAYOUT_ERROR_CODES.unknown_bot },
  )
  assert.deepEqual(
    applyEdit(layout, { kind: 'setParent', botId: BOT_1, parentId: BOT_3 }, ctx),
    { ok: false, reason: LAYOUT_ERROR_CODES.unknown_bot },
  )

  // Invalid group id format & unknown group
  assert.deepEqual(
    applyEdit(layout, { kind: 'setGroup', botId: BOT_1, groupId: 'group-1' }, ctx),
    { ok: false, reason: LAYOUT_ERROR_CODES.invalid_group_id },
  )
  assert.deepEqual(
    applyEdit(layout, { kind: 'setGroup', botId: BOT_1, groupId: 'g-999' }, ctx),
    { ok: false, reason: LAYOUT_ERROR_CODES.unknown_group },
  )

  // Group name length: 0, whitespace-only, 41 chars rejected; 1 and 40 accepted
  assert.deepEqual(
    applyEdit(layout, { kind: 'groupCreate', name: '' }, ctx),
    { ok: false, reason: LAYOUT_ERROR_CODES.invalid_group_name },
  )
  assert.deepEqual(
    applyEdit(layout, { kind: 'groupCreate', name: '   ' }, ctx),
    { ok: false, reason: LAYOUT_ERROR_CODES.invalid_group_name },
  )
  assert.deepEqual(
    applyEdit(layout, { kind: 'groupCreate', name: 'a'.repeat(41) }, ctx),
    { ok: false, reason: LAYOUT_ERROR_CODES.invalid_group_name },
  )
  const ok1 = applyEdit(layout, { kind: 'groupCreate', name: 'x' }, ctx)
  assert.equal(ok1.ok, true)
  const ok40 = applyEdit(ok1.layout, { kind: 'groupCreate', name: 'b'.repeat(40) }, ctx)
  assert.equal(ok40.ok, true)
  layout = ok40.layout

  // Fill up to 50 groups, then 51st must be rejected
  for (let i = layout.groups.length; i < 50; i++) {
    const r = applyEdit(layout, { kind: 'groupCreate', name: `G${i}` }, ctx)
    assert.equal(r.ok, true)
    layout = r.layout
  }
  assert.equal(layout.groups.length, 50)
  assert.deepEqual(
    applyEdit(layout, { kind: 'groupCreate', name: 'Overflow' }, ctx),
    { ok: false, reason: LAYOUT_ERROR_CODES.group_limit },
  )

  // Cycle rejection (self and descendant)
  const c1 = applyEdit(layout, { kind: 'setParent', botId: BOT_2, parentId: BOT_1 }, ctx)
  assert.equal(c1.ok, true)
  assert.deepEqual(
    applyEdit(c1.layout, { kind: 'setParent', botId: BOT_1, parentId: BOT_1 }, ctx),
    { ok: false, reason: LAYOUT_ERROR_CODES.cycle },
  )
  assert.deepEqual(
    applyEdit(c1.layout, { kind: 'setParent', botId: BOT_1, parentId: BOT_2 }, ctx),
    { ok: false, reason: LAYOUT_ERROR_CODES.cycle },
  )
})

test('AC-7: group name length counts Unicode code points for both create and rename', () => {
  const ctx = makeCtx([BOT_1], { [BOT_1]: null })
  const supplementary = '\u{20000}' // one character outside the BMP (two UTF-16 units)
  const name40 = supplementary.repeat(40)
  const name41 = supplementary.repeat(41)

  const created = applyEdit(createEmptyLayout(), { kind: 'groupCreate', name: name40 }, ctx)
  assert.equal(created.ok, true, '40 supplementary characters accepted on create')
  assert.equal(created.layout.groups[0].name, name40)
  assert.deepEqual(
    applyEdit(createEmptyLayout(), { kind: 'groupCreate', name: name41 }, ctx),
    { ok: false, reason: LAYOUT_ERROR_CODES.invalid_group_name },
  )

  const groupId = created.layout.groups[0].id
  const base = applyEdit(created.layout, { kind: 'groupRename', groupId, name: 'x' }, ctx)
  assert.equal(base.ok, true)
  const renamed = applyEdit(base.layout, { kind: 'groupRename', groupId, name: name40 }, ctx)
  assert.equal(renamed.ok, true, '40 supplementary characters accepted on rename')
  assert.equal(renamed.layout.groups[0].name, name40)
  assert.deepEqual(
    applyEdit(base.layout, { kind: 'groupRename', groupId, name: name41 }, ctx),
    { ok: false, reason: LAYOUT_ERROR_CODES.invalid_group_name },
  )
})

test('AC-6 (pure): applyEdit rejects all ops when schema is newer than supported', () => {
  const futureLayout: Layout = {
    ...createEmptyLayout(),
    schema: LAYOUT_SCHEMA + 1,
  }
  const ctx = makeCtx([BOT_1], { [BOT_1]: null })
  assert.deepEqual(
    applyEdit(futureLayout, { kind: 'setLocked', locked: false }, ctx),
    { ok: false, reason: LAYOUT_ERROR_CODES.read_only },
  )
  assert.deepEqual(
    applyEdit(futureLayout, { kind: 'groupCreate', name: 'Ops' }, ctx),
    { ok: false, reason: LAYOUT_ERROR_CODES.read_only },
  )
})

test('AC-1: 1000 seeded random valid and invalid edits preserve all layout invariants', () => {
  // Deterministic Mulberry32 PRNG
  let seed = 0x11_2026
  const nextRand = (): number => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const randInt = (max: number): number => Math.floor(nextRand() * max)
  const pick = <T>(arr: readonly T[]): T => arr[randInt(arr.length)]

  const knownBots = Array.from({ length: 12 }, (_, i) => botId(i + 1))
  const unknownBot = botId(999)
  const initialGraph = makeGraph(knownBots.slice(0, 8), {
    [knownBots[0]]: null,
    [knownBots[1]]: knownBots[0],
    [knownBots[2]]: knownBots[0],
    [knownBots[3]]: knownBots[1],
    [knownBots[4]]: null,
    [knownBots[5]]: knownBots[4],
    [knownBots[6]]: null,
    [knownBots[7]]: null,
  })

  let layout = createEmptyLayout()
  let backup: Layout | null = null
  let appliedCount = 0
  let rejectedCount = 0

  for (let step = 0; step < 1000; step++) {
    const botPool = [...knownBots, unknownBot, 'bad-uuid']
    const groupPool: (string | null)[] = [
      null,
      ...layout.groups.map((g) => g.id),
      'g-999999',
      'invalid-group',
    ]

    const opKind = randInt(11)
    let op: LayoutOp
    switch (opKind) {
      case 0:
        op = {
          kind: 'setParent',
          botId: pick(botPool),
          parentId: nextRand() < 0.25 ? null : pick(botPool),
          ...(nextRand() < 0.5 ? { index: randInt(15) - 1 } : {}),
        }
        break
      case 1:
        op = {
          kind: 'setGroup',
          botId: pick(botPool),
          groupId: pick(groupPool),
          ...(nextRand() < 0.5 ? { index: randInt(10) - 1 } : {}),
        }
        break
      case 2:
        op = {
          kind: 'place',
          botId: pick(botPool),
          target:
            nextRand() < 0.5
              ? { kind: 'parent', parentId: pick(botPool) }
              : { kind: 'group', groupId: pick(groupPool) },
          ...(nextRand() < 0.5 ? { index: randInt(10) } : {}),
        }
        break
      case 3:
        op = {
          kind: 'groupCreate',
          name: nextRand() < 0.15 ? '' : nextRand() < 0.15 ? 'x'.repeat(45) : `Group ${step}`,
        }
        break
      case 4:
        op = {
          kind: 'groupRename',
          groupId: pick(groupPool.filter((g): g is string => g !== null)),
          name: nextRand() < 0.2 ? '   ' : `Renamed ${step}`,
        }
        break
      case 5:
        op = {
          kind: 'groupDelete',
          groupId: pick(groupPool.filter((g): g is string => g !== null)),
        }
        break
      case 6:
        op = {
          kind: 'groupMove',
          groupId: pick(groupPool.filter((g): g is string => g !== null)),
          index: randInt(12) - 1,
        }
        break
      case 7:
        op = {
          kind: 'groupCollapse',
          groupId: pick(groupPool.filter((g): g is string => g !== null)),
          collapsed: nextRand() < 0.5,
        }
        break
      case 8:
        op = { kind: 'setLocked', locked: nextRand() < 0.5 }
        break
      case 9:
        op = { kind: 'reset' }
        break
      default:
        op = { kind: 'restoreBackup' }
        break
    }

    const res = applyEdit(layout, op, {
      knownBotIds: knownBots,
      graph: initialGraph,
      now: NOW + step * 1000,
      backup,
    })

    if (res.ok) {
      appliedCount++
      if (op.kind === 'reset') backup = layout
      if (op.kind === 'restoreBackup') backup = null
      layout = res.layout
    } else {
      rejectedCount++
    }

    assertLayoutInvariants(layout)
  }

  assert.ok(appliedCount > 200, `expected many valid edits, got ${appliedCount}`)
  assert.ok(rejectedCount > 200, `expected many rejected edits, got ${rejectedCount}`)
})

test('AC-3: resolveBoard surfaces unplaced bots with suggestedParent and promotes children of missing parents', () => {
  const edge: Edge = {
    from: BOT_1,
    to: BOT_2,
    kind: 'delegates',
    score: 5,
    mutual: false,
    lastAt: NOW,
  }
  const initialBots = [BOT_1, BOT_2, BOT_3]
  const initialGraph: InferredGraph = {
    bots: initialBots,
    parent: { [BOT_1]: null, [BOT_2]: BOT_1, [BOT_3]: BOT_2 },
    edges: [edge],
  }

  // Create group 'Ops' and put BOT_1 (with subtree BOT_2 -> BOT_3) into it
  let layout = createEmptyLayout()
  const r1 = applyEdit(layout, { kind: 'groupCreate', name: 'Ops' }, {
    knownBotIds: initialBots,
    graph: initialGraph,
    now: NOW,
  })
  assert.equal(r1.ok, true)
  const g1 = r1.layout.groups[0].id
  const r2 = applyEdit(r1.layout, { kind: 'setGroup', botId: BOT_1, groupId: g1 }, {
    knownBotIds: initialBots,
    graph: initialGraph,
    now: NOW,
  })
  assert.equal(r2.ok, true)
  layout = r2.layout

  // 1) New bot BOT_4 arrives (inferred parent BOT_1); BOT_1 disappears temporarily (< 30 days)
  const day10 = NOW + 10 * 24 * 60 * 60 * 1000
  const graphMissingParent: InferredGraph = {
    bots: [BOT_2, BOT_3, BOT_4],
    parent: { [BOT_2]: null, [BOT_3]: BOT_2, [BOT_4]: BOT_2 },
    edges: [edge],
  }
  const viewMissing = resolveBoard(graphMissingParent, layout, day10)
  assert.equal(viewMissing.readOnly, false)
  assert.equal(viewMissing.mode, 'manual')
  assert.deepEqual(viewMissing.unplaced, [{ botId: BOT_4, suggestedParent: BOT_2 }])
  assert.deepEqual(viewMissing.ungrouped, [])
  assert.equal(viewMissing.groups.length, 1)
  // BOT_2's parent (BOT_1) disappeared -> BOT_2 appears as root of BOT_1's group (g1), keeping child BOT_3
  assert.deepEqual(viewMissing.groups[0].roots, [
    { botId: BOT_2, children: [{ botId: BOT_3, children: [] }] },
  ])
  // Stored layout must remain unmodified
  assert.equal(layout.bots[BOT_2].parent, BOT_1)
  assert.equal(layout.bots[BOT_2].group, null)

  // 2) Before 30 days, BOT_1 reappears -> returns to original place with BOT_2 under it
  const day29 = NOW + 29 * 24 * 60 * 60 * 1000
  const touchedBefore30 = touchLayout(layout, [BOT_2, BOT_3], day29)
  assert.equal(touchedBefore30.structuralChange, false)
  assert.ok(Object.hasOwn(touchedBefore30.layout.bots, BOT_1), 'BOT_1 kept before 30 days')

  const graphReturned: InferredGraph = {
    bots: [BOT_1, BOT_2, BOT_3],
    parent: { [BOT_1]: null, [BOT_2]: BOT_1, [BOT_3]: BOT_2 },
    edges: [edge],
  }
  const viewReturned = resolveBoard(graphReturned, touchedBefore30.layout, day29)
  assert.deepEqual(viewReturned.groups[0].roots, [
    {
      botId: BOT_1,
      children: [{ botId: BOT_2, children: [{ botId: BOT_3, children: [] }] }],
    },
  ])

  // 3) Absent for more than 30 days, touchLayout deletes BOT_1 and promotes BOT_2 to root of g1 cleanly
  const day30 = NOW + THIRTY_DAYS_MS + 1
  const pruned = touchLayout(touchedBefore30.layout, [BOT_2, BOT_3], day30)
  assert.equal(pruned.changed, true)
  assert.equal(pruned.structuralChange, true)
  assert.equal(Object.hasOwn(pruned.layout.bots, BOT_1), false)
  assert.equal(pruned.layout.bots[BOT_2].parent, null)
  assert.equal(pruned.layout.bots[BOT_2].group, g1)
  assertLayoutInvariants(pruned.layout)

  // If BOT_1 reappears after being pruned, it is now unplaced
  const viewAfterPrune = resolveBoard(graphReturned, pruned.layout, day30 + 1000)
  assert.deepEqual(viewAfterPrune.unplaced, [{ botId: BOT_1, suggestedParent: null }])
})

test('AC-3: a bot absent exactly 30 days is kept; only more than 30 days deletes it', () => {
  const lastSeen = NOW
  const layout: Layout = {
    ...createEmptyLayout(),
    mode: 'manual',
    groups: [{ id: 'g-1', name: 'Ops', collapsed: false }],
    bots: {
      [BOT_1]: { parent: null, group: 'g-1', order: 0, lastSeenAt: lastSeen },
      [BOT_2]: { parent: BOT_1, group: null, order: 0, lastSeenAt: lastSeen },
    },
  }
  const kept = (now: number) => Object.hasOwn(touchLayout(layout, [BOT_2], now).layout.bots, BOT_1)

  assert.equal(kept(lastSeen + THIRTY_DAYS_MS - 1), true, '30 days - 1ms: kept')
  assert.equal(kept(lastSeen + THIRTY_DAYS_MS), true, 'exactly 30 days: kept')
  assert.equal(kept(lastSeen + THIRTY_DAYS_MS + 1), false, '30 days + 1ms: deleted')

  // Returning at exactly the 30-day instant keeps the original place and the child link
  const back = touchLayout(layout, [BOT_1, BOT_2], lastSeen + THIRTY_DAYS_MS)
  assert.equal(back.structuralChange, false)
  assert.deepEqual(back.layout.bots[BOT_1], {
    parent: null,
    group: 'g-1',
    order: 0,
    lastSeenAt: lastSeen + THIRTY_DAYS_MS,
  })
  assert.equal(back.layout.bots[BOT_2].parent, BOT_1)
})

test('AC-6 (pure): resolveBoard shows readOnly auto layout when schema is newer', () => {
  const graph = makeGraph([BOT_1, BOT_2], { [BOT_1]: null, [BOT_2]: BOT_1 })
  const futureLayout: Layout = {
    ...createEmptyLayout(),
    schema: LAYOUT_SCHEMA + 2,
    mode: 'manual',
    locked: false,
    groups: [{ id: 'g-1', name: 'Ignored', collapsed: false }],
    bots: {},
  }
  const view = resolveBoard(graph, futureLayout, NOW)
  assert.equal(view.readOnly, true)
  assert.equal(view.mode, 'auto')
  assert.equal(view.locked, true)
  assert.deepEqual(view.groups, [])
  assert.deepEqual(view.unplaced, [])
  assert.deepEqual(view.ungrouped, [
    { botId: BOT_1, children: [{ botId: BOT_2, children: [] }] },
  ])
})

test('place, groupRename, groupMove, groupCollapse, and groupDelete maintain expected board view', () => {
  const ctx = makeCtx([BOT_1, BOT_2, BOT_3], { [BOT_1]: null, [BOT_2]: null })
  // Initial graph only has BOT_1 and BOT_2; BOT_3 is a newly discovered unplaced bot.
  const ctxWithUnplaced: ApplyEditContext = {
    knownBotIds: [BOT_1, BOT_2, BOT_3],
    graph: makeGraph([BOT_1, BOT_2], { [BOT_1]: null, [BOT_2]: null }),
    now: NOW,
  }

  let res = applyEdit(createEmptyLayout(), { kind: 'groupCreate', name: 'Alpha' }, ctxWithUnplaced)
  assert.equal(res.ok, true)
  res = applyEdit(res.layout, { kind: 'groupCreate', name: 'Beta' }, ctxWithUnplaced)
  assert.equal(res.ok, true)

  // Move BOT_1 into Alpha (g-1), place unplaced BOT_3 under BOT_1, rename & collapse & reorder groups
  res = applyEdit(res.layout, { kind: 'setGroup', botId: BOT_1, groupId: 'g-1' }, ctxWithUnplaced)
  assert.equal(res.ok, true)
  res = applyEdit(
    res.layout,
    { kind: 'place', botId: BOT_3, target: { kind: 'parent', parentId: BOT_1 }, index: 0 },
    ctxWithUnplaced,
  )
  assert.equal(res.ok, true)
  // Placing an already placed bot is rejected
  assert.deepEqual(
    applyEdit(
      res.layout,
      { kind: 'place', botId: BOT_3, target: { kind: 'group', groupId: null } },
      ctxWithUnplaced,
    ),
    { ok: false, reason: LAYOUT_ERROR_CODES.bot_already_placed },
  )

  res = applyEdit(res.layout, { kind: 'groupRename', groupId: 'g-1', name: 'Operations' }, ctx)
  assert.equal(res.ok, true)
  res = applyEdit(res.layout, { kind: 'groupCollapse', groupId: 'g-1', collapsed: true }, ctx)
  assert.equal(res.ok, true)
  res = applyEdit(res.layout, { kind: 'groupMove', groupId: 'g-2', index: 0 }, ctx)
  assert.equal(res.ok, true)
  assert.deepEqual(
    res.layout.groups.map((g) => ({ id: g.id, name: g.name, collapsed: g.collapsed })),
    [
      { id: 'g-2', name: 'Beta', collapsed: false },
      { id: 'g-1', name: 'Operations', collapsed: true },
    ],
  )

  // Delete g-1 -> BOT_1 moves to ungrouped (bots are not deleted), BOT_3 stays child of BOT_1
  res = applyEdit(res.layout, { kind: 'groupDelete', groupId: 'g-1' }, ctx)
  assert.equal(res.ok, true)
  assert.equal(res.layout.groups.length, 1)
  assert.equal(res.layout.bots[BOT_1].group, null)
  assert.equal(res.layout.bots[BOT_3].parent, BOT_1)
  assert.equal(res.layout.bots[BOT_3].group, null)
  assertLayoutInvariants(res.layout)
})

test('parseLayoutApplyInput rejects malformed boundary payloads and accepts valid shapes', () => {
  assert.equal(parseLayoutApplyInput(null).ok, false)
  assert.equal(parseLayoutApplyInput({ baseRev: -1, op: { kind: 'reset' } }).ok, false)
  assert.equal(parseLayoutApplyInput({ baseRev: 1.5, op: { kind: 'reset' } }).ok, false)
  assert.equal(parseLayoutApplyInput({ baseRev: 0, op: { kind: 'nope' } }).ok, false)
  assert.equal(
    parseLayoutApplyInput({ baseRev: 0, op: { kind: 'setLocked', locked: 'yes' } }).ok,
    false,
  )
  assert.equal(
    parseLayoutApplyInput({ baseRev: 0, op: { kind: 'groupCreate', name: 'a'.repeat(300) } }).ok,
    false,
  )
  assert.equal(
    parseLayoutApplyInput({
      baseRev: 0,
      op: { kind: 'place', botId: BOT_1, target: { kind: 'both' } },
    }).ok,
    false,
  )

  const parsed = parseLayoutApplyInput({
    baseRev: 2,
    op: { kind: 'place', botId: BOT_1, target: { kind: 'group', groupId: null }, index: 0 },
  })
  assert.equal(parsed.ok, true)
  assert.deepEqual(parsed.value, {
    baseRev: 2,
    op: { kind: 'place', botId: BOT_1, target: { kind: 'group', groupId: null }, index: 0 },
  })
})



test('parseLayoutApplyInput rejects an unknown own key on every op kind, place target, and envelope', () => {
  const valid: Record<string, unknown>[] = [
    { kind: 'setParent', botId: BOT_1, parentId: null, index: 0 },
    { kind: 'setGroup', botId: BOT_1, groupId: null, index: 0 },
    { kind: 'place', botId: BOT_1, target: { kind: 'parent', parentId: BOT_2 }, index: 0 },
    { kind: 'groupCreate', name: 'Ops' },
    { kind: 'groupRename', groupId: 'g-1', name: 'Ops' },
    { kind: 'groupDelete', groupId: 'g-1' },
    { kind: 'groupMove', groupId: 'g-1', index: 0 },
    { kind: 'groupCollapse', groupId: 'g-1', collapsed: true },
    { kind: 'setLocked', locked: true },
    { kind: 'reset' },
    { kind: 'restoreBackup' },
  ]
  for (const op of valid) {
    assert.equal(parseLayoutApplyInput({ baseRev: 0, op }).ok, true, `${op.kind} accepted as is`)
    for (const key of ['extra', '__proto__', 'constructor', 'prototype']) {
      const withKey = JSON.parse(JSON.stringify(op).replace(/^\{/, `{"${key}":1,`))
      assert.equal(
        parseLayoutApplyInput({ baseRev: 0, op: withKey }).ok,
        false,
        `${op.kind} with own key ${key} rejected`,
      )
    }
  }
  for (const target of [
    { kind: 'parent', parentId: BOT_2, extra: 1 },
    { kind: 'group', groupId: null, groupID: 'g-1' },
    JSON.parse('{"kind":"group","groupId":null,"__proto__":{}}'),
  ]) {
    assert.equal(
      parseLayoutApplyInput({ baseRev: 0, op: { kind: 'place', botId: BOT_1, target } }).ok,
      false,
    )
  }
  assert.equal(
    parseLayoutApplyInput(JSON.parse('{"baseRev":0,"op":{"kind":"reset"},"__proto__":{}}')).ok,
    false,
  )
  assert.equal(parseLayoutApplyInput({ baseRev: 0, op: { kind: 'reset' }, opts: {} }).ok, false)
})
