// The panel's state: ui.v1, the scoreboard's filter and moves (docs/design.md 3.1, 5.4).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { createEmptyLayout } from '../src/board/layout.ts'
import { bootPanel, type PanelEnv } from '../src/panel/main.ts'
import { DEFAULT_UI, createUiStorage, initialState, parseUi, reduce, type PanelState, type UiState } from '../src/panel/store.ts'
import { FakeDocument, asDocument } from './panel-fakes.ts'
import { createFakeClock } from './schedule-fakes.ts'
import { expectedPath } from './snapshot-fixtures.ts'

const stored: UiState = { schema: 1, tab: 'flows', boardView: 'list', collapsed: ['waiting'], showSecondaryEdges: false }

test('ui.v1: the default is the decisions tab, the graph view, nothing folded, secondary lines shown', () => {
  assert.deepEqual(DEFAULT_UI, { schema: 1, tab: 'decisions', boardView: 'graph', collapsed: [], showSecondaryEdges: true })
})

test('ui.v1: a stored value is read back, without the keys the panel does not know', () => {
  assert.deepEqual(parseUi({ ...stored, extra: 1 }), { ui: stored, newer: false })
})

test('ui.v1: an absent or broken value, or an older schema, starts from the default and may be replaced', () => {
  const broken: unknown[] = [
    null, undefined, 'text', 3, [], {},
    { ...stored, schema: 0 }, { ...stored, schema: '2' }, { ...stored, schema: null },
    { ...stored, tab: 'settings' }, { ...stored, boardView: 'table' }, { ...stored, collapsed: 'waiting' },
    { ...stored, collapsed: [1] }, { ...stored, showSecondaryEdges: 'yes' },
  ]
  for (const raw of broken) assert.deepEqual(parseUi(raw), { ui: DEFAULT_UI, newer: false }, JSON.stringify(raw))
})

test('ui.v1: a newer schema starts from the default and must be kept', () => {
  assert.deepEqual(parseUi({ ...stored, schema: 2 }), { ui: DEFAULT_UI, newer: true })
})

function fakeStorage(value: unknown) {
  const sets: unknown[] = []
  let current = value
  return {
    sets,
    failGet: false,
    failSet: false,
    async get(key: string) {
      assert.equal(key, 'ui.v1')
      if (this.failGet) throw new Error('get failed')
      return current
    },
    async set(key: string, next: unknown) {
      assert.equal(key, 'ui.v1')
      if (this.failSet) throw new Error('set failed')
      sets.push(next)
      current = next
    },
  }
}

function openUiStorage(storage: ReturnType<typeof fakeStorage>) {
  const read: UiState[] = []
  return { read, ...createUiStorage(storage, (ui) => read.push(ui)) }
}

test('ui.v1 storage: loads what was saved and saves what changed', async () => {
  const storage = fakeStorage(stored)
  const ui = openUiStorage(storage)
  await ui.load()
  assert.deepEqual(ui.read, [stored])
  await ui.save({ ...stored, tab: 'board' })
  assert.deepEqual(storage.sets, [{ ...stored, tab: 'board' }])
})

test('ui.v1 storage: a newer schema is never overwritten, even by a save before the load', async () => {
  const storage = fakeStorage({ schema: 9, tab: 'x' })
  const ui = openUiStorage(storage)
  await ui.save(stored)
  await ui.load()
  assert.deepEqual(ui.read, [DEFAULT_UI])
  await ui.save(stored)
  assert.deepEqual(storage.sets, [])
})

test('ui.v1 storage: a failed read or write is silent, and the next one tries again', async () => {
  const storage = fakeStorage(stored)
  const ui = openUiStorage(storage)
  storage.failGet = true
  await ui.load()
  await ui.save({ ...stored, tab: 'board' })
  assert.deepEqual(ui.read, [])
  assert.deepEqual(storage.sets, [], 'a value it could not read is not overwritten')
  assert.equal(ui.isRead(), false)
  storage.failGet = false
  await ui.load()
  assert.equal(ui.isRead(), true)
  assert.deepEqual(ui.read, [stored])
  storage.failSet = true
  await ui.save({ ...stored, tab: 'board' })
  storage.failSet = false
  await ui.save({ ...stored, tab: 'flows' })
  assert.deepEqual(storage.sets, [{ ...stored, tab: 'flows' }])
})

test('ui.v1 storage: a load asked for while one is failing reads once more, and reads end there', async () => {
  const storage = fakeStorage(stored)
  let reads = 0
  storage.get = async () => {
    reads++
    throw new Error('get failed')
  }
  const ui = openUiStorage(storage)
  await Promise.all([ui.load(), ui.load(), ui.load()])
  assert.equal(reads, 2)
})

test('ui.v1 storage: saves made while one is going on end in the last value', async () => {
  const storage = fakeStorage(null)
  const ui = openUiStorage(storage)
  await ui.load()
  await Promise.all([
    ui.save({ ...stored, tab: 'board' }),
    ui.save({ ...stored, tab: 'flows' }),
    ui.save({ ...stored, tab: 'decisions' }),
  ])
  assert.deepEqual(storage.sets.at(-1), { ...stored, tab: 'decisions' })
  assert.ok(storage.sets.length < 3, 'saves in between are dropped')
})

const laterKeys = { expandedGroups: ['group-2'], showAllBots: true, decisionsFilter: 'mine' }

test('ui.v1 storage: keys of the same schema the panel does not know are read past and written back', async () => {
  const storage = fakeStorage({ ...stored, ...laterKeys })
  const ui = openUiStorage(storage)
  await ui.load()
  assert.deepEqual(ui.read, [stored])
  await ui.save({ ...stored, tab: 'board' })
  await ui.save({ ...stored, tab: 'decisions' })
  assert.deepEqual(storage.sets, [
    { ...laterKeys, ...stored, tab: 'board' },
    { ...laterKeys, ...stored, tab: 'decisions' },
  ])
})

test('ui.v1 storage: they are kept past a known key that is broken, but not from another schema', async () => {
  for (const [raw, kept] of [
    [{ ...stored, ...laterKeys, tab: 'settings' }, laterKeys],
    [{ ...stored, ...laterKeys, schema: 0 }, {}],
    [{ ...stored, ...laterKeys, schema: '1' }, {}],
  ] as const) {
    const storage = fakeStorage(raw)
    const ui = openUiStorage(storage)
    await ui.load()
    assert.deepEqual(ui.read, [DEFAULT_UI])
    await ui.save(stored)
    assert.deepEqual(storage.sets, [{ ...kept, ...stored }])
  }
})

test('ui.v1 storage: a key that could reach a prototype is not written back', async () => {
  const storage = fakeStorage(
    JSON.parse(`{ "__proto__": { "bad": 1 }, "constructor": 1, "prototype": 1, "showAllBots": true, ${JSON.stringify(stored).slice(1)}`),
  )
  const ui = openUiStorage(storage)
  await ui.load()
  await ui.save(stored)
  assert.deepEqual(Object.keys(storage.sets[0] as object).sort(), [...Object.keys(stored), 'showAllBots'].sort())
  assert.equal((storage.sets[0] as { bad?: unknown }).bad, undefined)
})

const hub = JSON.parse(readFileSync(expectedPath('hub'), 'utf8'))

async function openPanel(storage: { get(key: string): Promise<unknown>; set(key: string, value: unknown): Promise<unknown> }) {
  const clock = createFakeClock(hub.builtAt)
  const document = new FakeDocument()
  const subscription = { dispose: () => undefined }
  const panel = bootPanel({
    orca: {
      locale: 'ko',
      settings: { get: async () => ({}), onDidChange: () => subscription },
      storage,
      plugin: { request: async (name: string) => (name === 'snapshot.get' ? { snapshot: hub } : createEmptyLayout()), on: () => subscription },
    },
    document: asDocument(document),
    panelId: 'panel-test-1',
    ...clock,
    requestAnimationFrame: () => undefined,
  } as unknown as PanelEnv)
  await clock.advance(0)
  return { panel, root: document.body, settle: () => clock.advance(0) }
}

const choices = [
  { name: 'the board tab', click: (root: FakeDocument['body']) => root.byRole('tab')[1].click(), chosen: { tab: 'board' } },
  {
    name: 'the working number',
    click: (root: FakeDocument['body']) => root.byClass('score-working')[0].click(),
    chosen: { tab: 'board', boardView: 'list' },
  },
] as const

const saved: UiState = { ...stored, boardView: 'graph' }

for (const { name, click, chosen } of choices) {
  for (const firstRead of ['late', 'failed'] as const) {
    const openWith = async (raw: unknown) => {
      const storage = fakeStorage(raw)
      const get = storage.get.bind(storage)
      let answer = () => {}
      const held = new Promise<void>((resolve) => (answer = resolve))
      let reads = 0
      storage.get = async (key) => {
        if (++reads === 1 && firstRead === 'failed') throw new Error('get failed')
        if (reads === 1) await held
        return await get(key)
      }
      const { panel, root, settle } = await openPanel(storage)
      click(root)
      answer()
      await settle()
      return { panel, sets: storage.sets }
    }

    test(`choosing ${name} after a ${firstRead} first read keeps the stored keys the panel does not know`, async () => {
      const { panel, sets } = await openWith({ ...saved, ...laterKeys })
      assert.deepEqual(sets, [{ ...laterKeys, ...saved, ...chosen }])
      assert.deepEqual(panel.state().ui, { ...saved, ...chosen })
      panel.dispose()
    })

    test(`choosing ${name} after a ${firstRead} first read writes nothing over a newer schema`, async () => {
      const { panel, sets } = await openWith({ ...saved, ...laterKeys, schema: 2 })
      assert.deepEqual(sets, [])
      assert.deepEqual(panel.state().ui, { ...DEFAULT_UI, ...chosen })
      panel.dispose()
    })
  }
}

const after = (state: PanelState, ...events: Parameters<typeof reduce>[1][]) => events.reduce(reduce, state)

test('restoring ui.v1 does not undo what the person already chose', () => {
  assert.deepEqual(after(initialState(), { type: 'ui.restored', ui: stored }).ui, stored)
  assert.deepEqual(
    after(initialState(), { type: 'tab.selected', tab: 'board' }, { type: 'ui.restored', ui: stored }).ui,
    { ...stored, tab: 'board' },
  )
})

test('restoring ui.v1 does not undo the tab and view a scoreboard number opened, and restores the rest', () => {
  assert.deepEqual(
    after(
      initialState(),
      { type: 'score.picked', target: { kind: 'blocked' } },
      { type: 'ui.restored', ui: { ...stored, boardView: 'graph' } },
    ).ui,
    { ...stored, tab: 'board', boardView: 'list' },
  )
  assert.deepEqual(
    after(initialState(), { type: 'score.picked', target: { kind: 'needsYou' } }, { type: 'ui.restored', ui: stored }).ui,
    { ...stored, tab: 'decisions' },
  )
})

test('scoreboard: decisions opens the decisions tab and drops the filter', () => {
  const state = after(
    initialState(),
    { type: 'score.picked', target: { kind: 'blocked' } },
    { type: 'score.picked', target: { kind: 'needsYou' } },
  )
  assert.equal(state.ui.tab, 'decisions')
  assert.equal(state.boardFilter, null)
})

test('scoreboard: every other number opens the board list, filtered by it', () => {
  for (const target of [
    { kind: 'working' }, { kind: 'provider', provider: 'codex' }, { kind: 'blocked' }, { kind: 'failed' },
  ] as const) {
    const state = after(initialState(), { type: 'score.picked', target })
    assert.equal(state.ui.tab, 'board')
    assert.equal(state.ui.boardView, 'list')
    assert.deepEqual(state.boardFilter, target)
  }
})

test('clearing the filter keeps the tab and the view', () => {
  const state = after(initialState(), { type: 'score.picked', target: { kind: 'failed' } }, { type: 'filter.cleared' })
  assert.equal(state.boardFilter, null)
  assert.deepEqual([state.ui.tab, state.ui.boardView], ['board', 'list'])
})

test('choosing a tab keeps the filter', () => {
  const state = after(
    initialState(),
    { type: 'score.picked', target: { kind: 'failed' } },
    { type: 'tab.selected', tab: 'flows' },
    { type: 'tab.selected', tab: 'board' },
  )
  assert.deepEqual(state.boardFilter, { kind: 'failed' })
})

test('board: changing the view and the secondary lines is kept in ui.v1', () => {
  const state = after(
    initialState(),
    { type: 'boardView.selected', view: 'list' },
    { type: 'secondaryEdges.toggled' },
  )
  assert.deepEqual(state.ui, { ...DEFAULT_UI, boardView: 'list', showSecondaryEdges: false })
  assert.deepEqual(after(state, { type: 'ui.restored', ui: stored }).ui, { ...stored, boardView: 'list', showSecondaryEdges: false })
  assert.equal(after(state, { type: 'secondaryEdges.toggled' }).ui.showSecondaryEdges, true)
})

const [first, second] = hub.bots.map((b: { id: string }) => b.id)
const withHub = (snapshot = hub) => ({ type: 'snapshot.received', snapshot, at: 0 }) as const

test('board: selecting a bot, another one, and the same one again, which lets it go', () => {
  const none = after(initialState(), withHub())
  assert.equal(none.selectedBotId, null)
  const one = after(none, { type: 'bot.selected', botId: first })
  assert.equal(one.selectedBotId, first)
  assert.equal(after(one, { type: 'bot.selected', botId: second }).selectedBotId, second)
  assert.equal(after(one, { type: 'bot.selected', botId: first }).selectedBotId, null)
})

test('board: the selected bot stays while the view, the tab, the filter and the snapshot change', () => {
  const state = after(
    initialState(),
    withHub(),
    { type: 'bot.selected', botId: second },
    { type: 'boardView.selected', view: 'list' },
    { type: 'boardView.selected', view: 'graph' },
    { type: 'tab.selected', tab: 'flows' },
    { type: 'score.picked', target: { kind: 'failed' } },
    { type: 'filter.cleared' },
    withHub({ ...hub, rev: 2 }),
  )
  assert.equal(state.selectedBotId, second)
})

test('board: a selected bot that is gone from the snapshot is let go', () => {
  const state = after(initialState(), withHub(), { type: 'bot.selected', botId: first }, withHub({ ...hub, rev: 2, bots: hub.bots.slice(1) }))
  assert.equal(state.selectedBotId, null)
})

const run = (state: PanelState, ...events: Parameters<typeof reduce>[1][]) => events.reduce(reduce, state)

test('editing: every panel starts locked, whatever lock is stored, and only its own toggle changes that', () => {
  const unlocked = { ...createEmptyLayout(), locked: false }
  const opened = run(initialState(), { type: 'layout.received', layout: unlocked })
  assert.equal(opened.editing, false)
  const editing = run(opened, { type: 'editing.toggled' })
  assert.equal(editing.editing, true)
  assert.equal(run(editing, { type: 'layout.received', layout: createEmptyLayout() }).editing, true, 'a lock stored elsewhere is not this panel')
  assert.equal(run(editing, { type: 'editing.toggled' }).editing, false)
})

test('editing: an open menu goes when the board is locked, and with its bot or its group', () => {
  const snapshot = hub
  const [{ id }] = snapshot.bots
  const layout = { ...createEmptyLayout(), mode: 'manual' as const, groups: [{ id: 'g-1', name: 'one', collapsed: false }] }
  const editing = run(
    initialState(), { type: 'snapshot.received', snapshot, at: 0 }, { type: 'layout.received', layout }, { type: 'editing.toggled' },
  )
  const bot = run(editing, { type: 'sheet.opened', sheet: { kind: 'bot', botId: id } })
  assert.deepEqual(bot.sheet, { kind: 'bot', botId: id })
  assert.equal(run(bot, { type: 'snapshot.received', snapshot, at: 1 }).sheet, bot.sheet)
  assert.equal(run(bot, { type: 'snapshot.received', snapshot: { ...snapshot, bots: snapshot.bots.slice(1) }, at: 1 }).sheet, null)
  assert.equal(run(bot, { type: 'sheet.closed' }).sheet, null)
  assert.equal(run(bot, { type: 'editing.toggled' }).sheet, null)
  const group = run(editing, { type: 'sheet.opened', sheet: { kind: 'groupRename', groupId: 'g-1' } })
  assert.equal(run(group, { type: 'layout.received', layout: { ...layout, rev: 2 } }).sheet, group.sheet)
  assert.equal(run(group, { type: 'layout.received', layout: { ...layout, groups: [] } }).sheet, null)
  const create = run(editing, { type: 'sheet.opened', sheet: { kind: 'groupCreate' } })
  assert.equal(run(create, { type: 'layout.received', layout: { ...layout, groups: [] } }).sheet, create.sheet)
})

test('editing: what can be undone is what the edits say', () => {
  assert.equal(initialState().undoable, null)
  assert.equal(run(initialState(), { type: 'undo.changed', undoable: 'reset' }).undoable, 'reset')
})
