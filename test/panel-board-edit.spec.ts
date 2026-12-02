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

/** A worker that keeps one layout and one backup, as the layout store does; `hold` makes it answer when told to. */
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
    shown: () => seen.layouts.at(-1)!,
    applied: () => requests.flatMap((r) => (r.name === 'apply' ? [r.op] : [])),
    hold: () => void (held = []),
    release: async () => {
      const those = held ?? []
      held = null
      for (const go of those) go()
      await settle()
    },
    /** Lets the one request that waits be answered; the next ones still wait. */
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

/** What the person sees of a layout: not its rev or times. */
const look = ({ mode, groups, bots }: Layout) => ({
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
    assert.deepEqual(look(p.shown()), look(manual()))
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
