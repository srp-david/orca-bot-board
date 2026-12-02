// Layout edits in the panel: shown at once, taken back when refused, undone from memory
// (docs/design.md 7.4, 7.5).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyEdit, createEmptyLayout, type Layout, type LayoutBot, type LayoutOp } from '../src/board/layout.ts'
import { createBoardEdit, type Undoable } from '../src/panel/board-edit.ts'
import { bots } from './schedule-fakes.ts'

const ids = bots(4)
const [A, B, C, D] = ids
const graph = { bots: ids, parent: { [A]: null, [B]: A, [C]: A, [D]: null }, edges: [] }

const refused = (code: string) => Object.assign(new Error(code), { code })

const entry = (order: number, change: Partial<LayoutBot> = {}): LayoutBot => ({ parent: null, group: null, order, lastSeenAt: 0, ...change })

function manual(change: Partial<Layout> = {}): Layout {
  return {
    ...createEmptyLayout(), rev: 5, mode: 'manual',
    groups: [{ id: 'g-1', name: 'one', collapsed: false }, { id: 'g-2', name: 'two', collapsed: true }],
    bots: { [A]: entry(0), [B]: entry(0, { parent: A }), [C]: entry(1, { parent: A }), [D]: entry(0, { group: 'g-1' }) },
    ...change,
  }
}

type Request = { name: 'get' } | { name: 'apply'; baseRev: number; op: LayoutOp }

function open(first: Layout = manual()) {
  let stored = first
  let backup: { layout: Layout; atRev: number } | null = null
  let held: (() => void)[] | null = null
  const requests: Request[] = []
  const refuse: string[] = []
  const seen = { layouts: [] as Layout[], undoable: null as Undoable, saved: 0, failed: [] as unknown[], readFailed: [] as unknown[] }
  const context = { knownBotIds: ids, graph, now: 100 }

  async function answer<T>(work: () => T): Promise<T> {
    if (held !== null) await new Promise<void>((resolve) => held!.push(resolve))
    else await null
    const code = refuse.shift()
    if (code !== undefined) throw refused(code)
    return structuredClone(work())
  }

  const edits = createBoardEdit({
    get: () => {
      requests.push({ name: 'get' })
      return answer(() => stored)
    },
    apply: (baseRev, op) => {
      requests.push({ name: 'apply', baseRev, op })
      return answer(() => {
        if (baseRev !== stored.rev) throw refused('conflict')
        const live = backup !== null && backup.atRev === stored.rev ? backup.layout : null
        const res = applyEdit(stored, op, { ...context, now: 200, backup: live })
        if (!res.ok) throw refused('invalid_params')
        const rev = stored.rev + 1
        if (op.kind === 'reset') backup = { layout: stored, atRev: rev }
        stored = { ...res.layout, rev }
        return stored
      })
    },
    context: () => context,
    changed: (layout, undoable) => {
      seen.layouts.push(layout)
      seen.undoable = undoable
    },
    saved: () => void seen.saved++,
    failed: (error) => void seen.failed.push(error),
    readFailed: (error) => void seen.readFailed.push(error),
  })
  const settle = () => new Promise<void>((resolve) => setImmediate(resolve))
  return {
    edits, requests, refuse, seen, settle, context,
    stored: () => stored,
    elsewhere: (op: LayoutOp) => {
      const res = applyEdit(stored, op, context)
      assert.ok(res.ok)
      stored = { ...res.layout, rev: stored.rev + 1 }
    },
    replace: (layout: Layout) => void (stored = layout),
    shown: () => seen.layouts.at(-1)!,
    applied: () => requests.flatMap((r) => (r.name === 'apply' ? [r.op] : [])),
    hold: () => void (held = []),
    release: async () => {
      const those = held ?? []
      held = null
      for (const go of those) go()
      await settle()
    },
    releaseOne: async () => {
      held?.shift()?.()
      await settle()
    },
    do: async (...ops: LayoutOp[]) => {
      for (const op of ops) {
        assert.equal(edits.edit(op), true, JSON.stringify(op))
        await settle()
      }
    },
    undo: async () => {
      edits.undo()
      await settle()
    },
  }
}

async function ready(first?: Layout) {
  const p = open(first)
  await p.edits.pull()
  return p
}

const visiblePartOf = ({ mode, groups, bots }: Layout) => ({
  mode, groups,
  bots: Object.fromEntries(Object.entries(bots).map(([id, { parent, group, order }]) => [id, { parent, group, order }])),
})

test('an edit is shown before the worker answers, and what the worker answered is kept', async () => {
  const p = await ready()
  p.hold()
  assert.equal(p.edits.edit({ kind: 'setParent', botId: B, parentId: D }), true)
  assert.equal(p.shown().bots[B].parent, D)
  assert.deepEqual(p.requests.at(-1), { name: 'apply', baseRev: 5, op: { kind: 'setParent', botId: B, parentId: D } })
  assert.equal(p.stored().bots[B].parent, A, 'the worker has not answered yet')
  await p.release()
  assert.deepEqual(p.shown(), p.stored())
  assert.equal(p.shown().rev, 6)
  assert.equal(p.seen.saved, 1)
})

test('an edit the panel can tell is not possible is not sent, and nothing changes', async () => {
  const p = await ready()
  const before = p.seen.layouts.length
  assert.equal(p.edits.edit({ kind: 'setParent', botId: A, parentId: B }), false, 'under its own child')
  assert.equal(p.edits.edit({ kind: 'groupRename', groupId: 'g-1', name: '' }), false)
  assert.equal(p.edits.edit({ kind: 'groupDelete', groupId: 'g-9' }), false)
  await p.settle()
  assert.deepEqual(p.applied(), [])
  assert.equal(p.seen.layouts.length, before)
})

test('nothing can be edited before the layout was read', async () => {
  const p = open()
  assert.equal(p.edits.edit({ kind: 'groupCreate', name: 'x' }), false)
  await p.settle()
  assert.deepEqual(p.requests, [])
})

test('edits made while one is being sent go after it, one at a time, each over the rev before it', async () => {
  const p = await ready()
  p.hold()
  p.edits.edit({ kind: 'groupCreate', name: 'three' })
  p.edits.edit({ kind: 'groupCreate', name: 'four' })
  p.edits.edit({ kind: 'setGroup', botId: A, groupId: 'g-3' })
  assert.deepEqual(p.shown().groups.map((g) => g.name), ['one', 'two', 'three', 'four'])
  assert.equal(p.shown().bots[A].group, 'g-3', 'an edit can go on from one that is not saved yet')
  assert.equal(p.applied().length, 1)
  await p.releaseOne()
  assert.equal(p.applied().length, 2)
  assert.deepEqual(p.shown().groups.map((g) => g.name), ['one', 'two', 'three', 'four'])
  await p.release()
  assert.deepEqual(p.requests.flatMap((r) => (r.name === 'apply' ? [r.baseRev] : [])), [5, 6, 7])
  assert.deepEqual(p.shown(), p.stored())
})

test('a conflict takes the edit back and shows the latest layout', async () => {
  const p = await ready()
  p.elsewhere({ kind: 'groupRename', groupId: 'g-1', name: 'theirs' })
  p.hold()
  p.edits.edit({ kind: 'groupRename', groupId: 'g-1', name: 'mine' })
  p.edits.edit({ kind: 'groupCreate', name: 'after' })
  assert.equal(p.shown().groups[0].name, 'mine')
  await p.releaseOne()
  assert.deepEqual(p.shown().groups.map((g) => g.name), ['one', 'two'], 'taken back before the latest one is here')
  assert.deepEqual(p.requests.at(-1), { name: 'get' })
  await p.release()
  assert.deepEqual(p.shown().groups.map((g) => g.name), ['theirs', 'two'])
  assert.equal(p.applied().length, 1, 'what was to follow the refused edit is not sent')
  assert.deepEqual(p.seen.failed, [])
})

test('a conflict whose reading again fails says so', async () => {
  const p = await ready()
  p.refuse.push('conflict', 'unavailable')
  p.edits.edit({ kind: 'groupCreate', name: 'x' })
  await p.settle()
  assert.deepEqual(p.seen.readFailed.map((e) => (e as { code: string }).code), ['unavailable'])
  assert.deepEqual(p.shown().groups.map((g) => g.name), ['one', 'two'])
})

for (const code of ['invalid_params', 'unavailable', 'action_failed']) {
  test(`an edit refused with ${code} is taken back and told; the next one can be saved`, async () => {
    const p = await ready()
    p.hold()
    p.refuse.push(code)
    p.edits.edit({ kind: 'groupCreate', name: 'x' })
    p.edits.edit({ kind: 'setGroup', botId: A, groupId: 'g-3' })
    await p.release()
    assert.deepEqual(visiblePartOf(p.shown()), visiblePartOf(manual()))
    assert.deepEqual(p.seen.failed.map((e) => (e as { code: string }).code), [code])
    assert.equal(p.applied().length, 1, 'what was to follow it is not sent')
    await p.do({ kind: 'groupCreate', name: 'y' })
    assert.deepEqual(p.shown().groups.map((g) => g.name), ['one', 'two', 'y'])
    assert.equal(p.seen.saved, 1)
  })
}

test('a layout read while an edit is being sent waits for it, so the edit is not shown twice', async () => {
  const p = await ready()
  p.hold()
  p.edits.edit({ kind: 'groupCreate', name: 'three' })
  const pulled = p.edits.pull()
  assert.equal(p.requests.filter((r) => r.name === 'get').length, 1)
  await p.release()
  await pulled
  assert.deepEqual(p.shown().groups.map((g) => g.name), ['one', 'two', 'three'])
  assert.ok(p.seen.layouts.every((l) => l.groups.filter((g) => g.name === 'three').length <= 1))
})

test('a layout that could not be read rejects, and keeps what is shown', async () => {
  const p = await ready()
  p.refuse.push('timeout')
  await assert.rejects(p.edits.pull(), { code: 'timeout' })
  assert.deepEqual(p.shown(), p.stored())
  await p.do({ kind: 'groupCreate', name: 'x' })
})

test('undo takes the last edits back, the newest first, to where each bot and group stood', async () => {
  const p = await ready()
  const steps: LayoutOp[] = [
    { kind: 'setParent', botId: B, parentId: D },
    { kind: 'setGroup', botId: C, groupId: 'g-2' },
    { kind: 'setParent', botId: C, parentId: A, index: 0 },
    { kind: 'setGroup', botId: D, groupId: null, index: 0 },
    { kind: 'groupRename', groupId: 'g-1', name: 'renamed' },
    { kind: 'groupMove', groupId: 'g-2', index: 0 },
    { kind: 'groupCollapse', groupId: 'g-2', collapsed: false },
    { kind: 'groupCreate', name: 'three' },
  ]
  const looks = [visiblePartOf(p.shown())]
  for (const op of steps) {
    await p.do(op)
    looks.push(visiblePartOf(p.shown()))
  }
  assert.equal(p.seen.undoable, 'edit')
  for (const before of looks.slice(0, -1).reverse()) {
    await p.undo()
    assert.deepEqual(visiblePartOf(p.shown()), before)
    assert.deepEqual(p.shown(), p.stored())
  }
  assert.equal(p.seen.undoable, null)
  const sent = p.applied().length
  await p.undo()
  assert.equal(p.applied().length, sent, 'an undo is not itself undone, and there is nothing left')
})

test('undo of the first edit of an automatic layout goes back to automatic', async () => {
  const p = await ready({ ...createEmptyLayout(), rev: 2 })
  await p.do({ kind: 'setParent', botId: B, parentId: D })
  assert.equal(p.shown().mode, 'manual')
  await p.undo()
  assert.deepEqual(p.applied().at(-1), { kind: 'reset' })
  assert.deepEqual(visiblePartOf(p.shown()), { mode: 'auto', groups: [], bots: {} })
  assert.equal(p.seen.undoable, null, 'this reset is an undo, not one to restore')
})

test('placing an unplaced bot and setting the lock are not undone: there is no opposite edit', async () => {
  const { [D]: _, ...placed } = manual().bots
  const p = await ready(manual({ bots: placed }))
  await p.do({ kind: 'groupRename', groupId: 'g-1', name: 'renamed' })
  await p.do({ kind: 'place', botId: D, target: { kind: 'parent', parentId: A } })
  await p.do({ kind: 'setLocked', locked: false })
  await p.undo()
  assert.deepEqual(p.applied().at(-1), { kind: 'groupRename', groupId: 'g-1', name: 'one' })
  assert.equal(p.shown().bots[D].parent, A)
  assert.equal(p.seen.undoable, null)
})

test('the last 20 edits are kept', async () => {
  const p = await ready()
  for (let i = 1; i <= 21; i++) await p.do({ kind: 'groupRename', groupId: 'g-1', name: `name ${i}` })
  for (let i = 0; i < 25; i++) await p.undo()
  assert.equal(p.shown().groups[0].name, 'name 1')
  assert.equal(p.applied().length, 41)
})

test('undo of a deleted group makes it again: name, order, fold and its root bots, in their order', async () => {
  const p = await ready(manual({
    bots: { [A]: entry(0, { group: 'g-1' }), [B]: entry(0, { parent: A }), [C]: entry(1, { group: 'g-1' }), [D]: entry(0) },
    groups: [{ id: 'g-1', name: 'one', collapsed: true }, { id: 'g-2', name: 'two', collapsed: false }],
  }))
  await p.do({ kind: 'groupDelete', groupId: 'g-1' })
  assert.deepEqual([p.shown().bots[A].group, p.shown().bots[C].group], [null, null])
  await p.undo()
  assert.deepEqual(p.shown().groups, [{ id: 'g-3', name: 'one', collapsed: true }, { id: 'g-2', name: 'two', collapsed: false }])
  assert.deepEqual(visiblePartOf(p.shown()).bots, {
    [A]: { parent: null, group: 'g-3', order: 0 }, [B]: { parent: A, group: null, order: 0 },
    [C]: { parent: null, group: 'g-3', order: 1 }, [D]: { parent: null, group: null, order: 0 },
  })
  assert.equal(p.seen.undoable, null)
})

const folded = () => manual({
  bots: { [A]: entry(0, { group: 'g-1' }), [B]: entry(1, { group: 'g-1' }), [C]: entry(2, { group: 'g-1' }), [D]: entry(0) },
  groups: [{ id: 'g-1', name: 'one', collapsed: true }, { id: 'g-2', name: 'two', collapsed: false }],
})
const RESTORED = {
  mode: 'manual', groups: [{ id: 'g-3', name: 'one', collapsed: true }, { id: 'g-2', name: 'two', collapsed: false }],
  bots: {
    [A]: { parent: null, group: 'g-3', order: 0 }, [B]: { parent: null, group: 'g-3', order: 1 },
    [C]: { parent: null, group: 'g-3', order: 2 }, [D]: { parent: null, group: null, order: 0 },
  },
}

for (const code of ['timeout', 'action_failed', 'invalid_params']) {
  for (const [failing, sentBefore] of [['groupMove', 1], ['groupCollapse', 2], ['the first setGroup', 3], ['the last setGroup', 5]] as const) {
    test(`undo of a deleted group that stops at ${failing} (${code}) goes on from there when undone again`, async () => {
      const p = await ready(folded())
      await p.do({ kind: 'groupDelete', groupId: 'g-1' })
      p.hold()
      p.edits.undo()
      for (let i = 0; i < sentBefore; i++) await p.releaseOne()
      p.refuse.push(code)
      await p.release()
      assert.equal(p.applied().length, 1 + sentBefore + 1, 'nothing after the refused step is sent')
      assert.deepEqual([p.seen.failed.length, p.seen.undoable], [1, 'edit'])
      assert.deepEqual(p.shown(), p.stored())
      await p.undo()
      assert.deepEqual(visiblePartOf(p.shown()), RESTORED)
      assert.deepEqual(p.applied().slice(1).map((op) => op.kind).filter((kind) => kind === 'groupCreate'), ['groupCreate'])
      assert.equal(p.applied().length, 1 + 6 + 1, 'each step once, and the refused one again')
      assert.equal(p.seen.undoable, null)
      const sent = p.applied().length
      await p.undo()
      assert.equal(p.applied().length, sent)
    })
  }
}

test('a group only partly made again can be deleted and made again before the rest is undone', async () => {
  const p = await ready(folded())
  await p.do({ kind: 'groupRename', groupId: 'g-1', name: 'renamed' }, { kind: 'groupDelete', groupId: 'g-1' })
  p.hold()
  p.edits.undo()
  for (let i = 0; i < 3; i++) await p.releaseOne()
  p.refuse.push('timeout')
  await p.release()
  await p.do({ kind: 'groupCreate', name: 'other' }, { kind: 'groupDelete', groupId: 'g-3' })
  for (let i = 0; i < 4; i++) await p.undo()
  assert.deepEqual(p.shown().groups.map(({ name, collapsed }) => [name, collapsed]), [['one', true], ['two', false]])
  const [{ id }] = p.shown().groups
  assert.deepEqual([A, B, C].map((bot) => p.shown().bots[bot].group), [id, id, id])
  assert.deepEqual([p.seen.failed.length, p.seen.undoable], [1, null])
})

test('older edits of a group that was made again go to the new one', async () => {
  const p = await ready()
  await p.do(
    { kind: 'groupRename', groupId: 'g-1', name: 'renamed' }, { kind: 'setGroup', botId: D, groupId: null }, { kind: 'groupDelete', groupId: 'g-1' },
  )
  for (let i = 0; i < 3; i++) await p.undo()
  assert.deepEqual(p.shown().groups, [{ id: 'g-3', name: 'one', collapsed: false }, { id: 'g-2', name: 'two', collapsed: true }])
  assert.equal(p.shown().bots[D].group, 'g-3')
})

test('two groups made again do not mix up their older edits, also when one gets an id the other had', async () => {
  const p = await ready(manual({
    groups: [
      { id: 'g-1', name: 'one', collapsed: false }, { id: 'g-2', name: 'two', collapsed: false }, { id: 'g-3', name: 'three', collapsed: false },
    ],
    bots: { [A]: entry(0), [B]: entry(1), [C]: entry(2), [D]: entry(3) },
  }))
  await p.do(
    { kind: 'groupRename', groupId: 'g-1', name: 'one renamed' }, { kind: 'groupRename', groupId: 'g-3', name: 'three renamed' },
    { kind: 'groupDelete', groupId: 'g-3' }, { kind: 'groupDelete', groupId: 'g-1' },
  )
  for (let i = 0; i < 4; i++) await p.undo()
  assert.deepEqual(p.shown().groups.map((g) => g.name), ['one', 'two', 'three'])
})

test('an undo asked for while an edit is being sent undoes that edit', async () => {
  const p = await ready()
  p.hold()
  p.edits.edit({ kind: 'groupRename', groupId: 'g-1', name: 'x' })
  p.edits.undo()
  await p.release()
  await p.settle()
  assert.deepEqual(p.applied().map((op) => (op as { name: string }).name), ['x', 'one'])
  assert.equal(p.seen.undoable, null)
})

test('a reset can be restored once; it leaves nothing older to undo', async () => {
  const p = await ready()
  await p.do({ kind: 'groupRename', groupId: 'g-1', name: 'x' })
  const before = visiblePartOf(p.shown())
  await p.do({ kind: 'reset' })
  assert.deepEqual([p.shown().mode, p.seen.undoable], ['auto', 'reset'])
  p.hold()
  p.edits.undo()
  assert.deepEqual(visiblePartOf(p.shown()), before, 'shown before the worker answers')
  await p.release()
  assert.deepEqual(p.applied().at(-1), { kind: 'restoreBackup' })
  assert.deepEqual(visiblePartOf(p.shown()), before)
  assert.equal(p.seen.undoable, null)
})

test('a new reset takes the place of the one before it', async () => {
  const p = await ready()
  await p.do({ kind: 'reset' }, { kind: 'groupCreate', name: 'x' }, { kind: 'reset' })
  await p.undo()
  assert.deepEqual(p.shown().groups.map((g) => g.name), ['x'])
  assert.equal(p.seen.undoable, null)
})

for (const op of [{ kind: 'groupCreate', name: 'x' }, { kind: 'setLocked', locked: false }] as LayoutOp[]) {
  test(`${op.kind} after a reset ends the restoring, as the worker drops the backup then`, async () => {
    const p = await ready()
    await p.do({ kind: 'reset' }, op)
    assert.equal(p.seen.undoable, op.kind === 'setLocked' ? null : 'edit')
    for (let i = 0; i < 3; i++) await p.undo()
    assert.ok(!p.applied().some((o) => o.kind === 'restoreBackup'))
    assert.equal(p.shown().mode, 'auto')
    assert.deepEqual(p.seen.failed, [])
  })
}

test('an undo the worker could not save stays to be tried again', async () => {
  const p = await ready()
  await p.do({ kind: 'groupRename', groupId: 'g-1', name: 'x' })
  p.refuse.push('timeout')
  await p.undo()
  assert.deepEqual([p.shown().groups[0].name, p.seen.failed.length, p.seen.undoable], ['x', 1, 'edit'])
  await p.undo()
  assert.deepEqual([p.shown().groups[0].name, p.seen.undoable], ['one', null])
})

test('an undo the worker finds impossible is told and not offered again', async () => {
  const p = await ready()
  await p.do({ kind: 'reset' })
  p.refuse.push('invalid_params')
  await p.undo()
  assert.deepEqual([p.shown().mode, p.seen.failed.length, p.seen.undoable], ['auto', 1, null])
})

for (const op of [{ kind: 'groupRename', groupId: 'g-1', name: 'mine' }, { kind: 'reset' }] as LayoutOp[]) {
  test(`an edit of another panel ends the undo of ${op.kind}, so that it is not overwritten`, async () => {
    const p = await ready()
    await p.do(op)
    assert.notEqual(p.seen.undoable, null)
    await p.edits.pull()
    assert.notEqual(p.seen.undoable, null, 'its own rev is not another panel')
    p.elsewhere({ kind: 'groupCreate', name: 'theirs' })
    await p.edits.pull()
    assert.equal(p.seen.undoable, null)
    const sent = p.applied().length
    await p.undo()
    assert.equal(p.applied().length, sent)
  })
}

test('edits that waited while another panel edited are not sent over it', async () => {
  const p = await ready()
  p.elsewhere({ kind: 'groupRename', groupId: 'g-1', name: 'theirs' })
  p.hold()
  const pulled = p.edits.pull()
  p.edits.edit({ kind: 'groupRename', groupId: 'g-1', name: 'mine' })
  assert.equal(p.shown().groups[0].name, 'mine')
  await p.release()
  await pulled
  assert.deepEqual(p.applied(), [])
  assert.equal(p.shown().groups[0].name, 'theirs')
})

test('a conflict ends what could be undone', async () => {
  const p = await ready()
  await p.do({ kind: 'groupRename', groupId: 'g-1', name: 'mine' })
  p.elsewhere({ kind: 'groupCreate', name: 'theirs' })
  p.edits.edit({ kind: 'groupCreate', name: 'x' })
  await p.settle()
  assert.equal(p.seen.undoable, null)
})

test('an undo that conflicts takes nothing from the other panel', async () => {
  const p = await ready()
  await p.do({ kind: 'groupDelete', groupId: 'g-1' })
  p.elsewhere({ kind: 'groupCreate', name: 'theirs' })
  await p.undo()
  assert.deepEqual(p.shown().groups.map((g) => g.name), ['two', 'theirs'])
  assert.equal(p.seen.undoable, null)
})

for (const [what, change] of [
  ['another group', { groups: [{ id: 'g-1', name: 'one', collapsed: false }, { id: 'g-2', name: 'two', collapsed: true }, { id: 'g-3', name: 'elsewhere', collapsed: false }] }],
  ['a group folded otherwise', { groups: [{ id: 'g-1', name: 'one', collapsed: true }, { id: 'g-2', name: 'two', collapsed: true }, { id: 'g-3', name: 'mine', collapsed: false }] }],
  ['a bot elsewhere', { bots: { [A]: entry(0), [B]: entry(0, { parent: D }), [C]: entry(0, { parent: A }), [D]: entry(0, { group: 'g-1' }) } }],
  ['bots in another order', { bots: { [A]: entry(0), [B]: entry(1, { parent: A }), [C]: entry(0, { parent: A }), [D]: entry(0, { group: 'g-1' }) } }],
  ['an automatic layout', { mode: 'auto' as const }],
  ['the same edit made by another panel', { updatedAt: 900 }],
] satisfies [string, Partial<Layout>][]) {
  test(`another layout of the same rev, of a worker that started again, ends what could be undone: ${what}`, async () => {
    const p = await ready()
    await p.do({ kind: 'groupCreate', name: 'mine' })
    const { rev } = p.stored()
    p.replace({ ...p.stored(), ...change })
    await p.edits.pull()
    assert.deepEqual([p.shown(), p.seen.undoable], [p.stored(), null])
    const sent = p.applied().length
    await p.undo()
    assert.deepEqual([p.applied().length, p.stored().rev], [sent, rev])
  })
}

test('another layout of the same rev ends also the restoring of a reset, and edits and undos that wait', async () => {
  const p = await ready()
  await p.do({ kind: 'reset' })
  assert.equal(p.seen.undoable, 'reset')
  p.replace({ ...manual(), rev: p.stored().rev })
  p.hold()
  const pulled = p.edits.pull()
  p.edits.edit({ kind: 'groupDelete', groupId: 'g-2' })
  p.edits.undo()
  await p.release()
  await pulled
  assert.deepEqual([p.shown(), p.seen.undoable], [p.stored(), null])
  assert.deepEqual(p.applied(), [{ kind: 'reset' }])
})

test('the same layout read again ends nothing that can be undone, also with bots seen later and another lock', async () => {
  const p = await ready()
  await p.do({ kind: 'groupCreate', name: 'mine' })
  await p.edits.pull()
  assert.equal(p.seen.undoable, 'edit')
  const { bots: those, locked } = p.stored()
  const later = Object.entries(those).reverse().map(([id, bot]) => [id, { ...bot, lastSeenAt: 900 }])
  p.replace({ ...p.stored(), locked: !locked, bots: Object.fromEntries(later) })
  p.hold()
  const pulled = p.edits.pull()
  assert.equal(p.edits.edit({ kind: 'groupRename', groupId: 'g-1', name: 'renamed' }), true)
  await p.release()
  await pulled
  await p.settle()
  assert.deepEqual(p.shown().groups.map((g) => g.name), ['renamed', 'two', 'mine'])
  await p.undo()
  await p.undo()
  assert.deepEqual(p.shown().groups, manual().groups)
  assert.equal(p.seen.undoable, null)
})

test('an edit with no way back, to a parent that is gone, is not offered to undo', async () => {
  const gone = bots(5)[4]
  const p = await ready(manual({ bots: { ...manual().bots, [B]: entry(0, { parent: gone }) } }))
  await p.do({ kind: 'setParent', botId: B, parentId: D })
  assert.equal(p.seen.undoable, null)
})
