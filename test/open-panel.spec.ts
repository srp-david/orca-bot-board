// AC-7 (#7): the status bar and `togglePanel` open this plugin's panel, or close the right sidebar
// while the panel is visible (docs/design.md 3.5, 12.1).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createPanelToggle, ownPluginKey } from '../src/open-panel.ts'
import type { Query } from '../src/reader/allowlist.ts'
import type { Result } from '../src/reader/orca-reader.ts'

const pluginList = (plugins: object[]): Result => ({ ok: true, data: { ok: true, result: { plugins } } })

function setup(options: { visible?: boolean; list?: Result; open?: Result } = {}) {
  const reads: Query[] = []
  const actions: string[] = []
  let visible = options.visible ?? false
  const toggle = createPanelToggle({
    visible: () => visible,
    reader: {
      async read(query) {
        reads.push(query)
        if (query.kind === 'plugin.list') return options.list ?? pluginList([{ pluginKey: 'local.bot-board', status: 'running' }])
        if (query.kind === 'plugin.open') return options.open ?? { ok: true, data: { ok: true, result: {} } }
        throw new Error(`unexpected ${query.kind}`)
      },
    },
    async closeSidebar() {
      actions.push('sidebar.right.toggle')
    },
  })
  return { toggle, reads, actions, setVisible: (v: boolean) => (visible = v) }
}

test('not visible: finds its own key once, then opens its board panel', async () => {
  const { toggle, reads, actions } = setup()
  assert.equal(await toggle.toggle(), 'opened')
  assert.equal(await toggle.toggle(), 'opened')
  assert.deepEqual(reads, [
    { kind: 'plugin.list' },
    { kind: 'plugin.open', key: 'local.bot-board' },
    { kind: 'plugin.open', key: 'local.bot-board' },
  ])
  assert.deepEqual(actions, [])
})

for (const status of ['running', 'idle']) {
  test(`${status}: the plugin is opened by its pluginKey, once looked up`, async () => {
    const { toggle, reads } = setup({
      list: pluginList([
        { pluginKey: 'acme.todos', status: 'running' },
        { pluginKey: 'store.bot-board', status: 'disabled' },
        { pluginKey: 'local.bot-board', status },
      ]),
    })
    assert.equal(await toggle.toggle(), 'opened')
    assert.equal(await toggle.toggle(), 'opened')
    assert.deepEqual(reads, [
      { kind: 'plugin.list' },
      { kind: 'plugin.open', key: 'local.bot-board' },
      { kind: 'plugin.open', key: 'local.bot-board' },
    ])
  })
}

test('visible: closes the right sidebar and reads nothing', async () => {
  const { toggle, reads, actions } = setup({ visible: true })
  assert.equal(await toggle.toggle(), 'closed')
  assert.deepEqual(actions, ['sidebar.right.toggle'])
  assert.deepEqual(reads, [])
})

test('no key of its own, or a failed open, is a failure; a failed open forgets the key', async () => {
  const none = setup({ list: pluginList([{ pluginKey: 'acme.todos', status: 'running' }]) })
  assert.equal(await none.toggle.toggle(), 'failed')
  assert.deepEqual(none.reads, [{ kind: 'plugin.list' }])

  const listFails = setup({ list: { ok: false, error: { code: 'runtime_unavailable', message: 'x' } } })
  assert.equal(await listFails.toggle.toggle(), 'failed')

  const openFails = setup({ open: { ok: false, error: { code: 'cli_error', message: 'no_workspace' } } })
  assert.equal(await openFails.toggle.toggle(), 'failed')
  assert.equal(await openFails.toggle.toggle(), 'failed')
  assert.deepEqual(openFails.reads.map((q) => q.kind), ['plugin.list', 'plugin.open', 'plugin.list', 'plugin.open'])
})

test('ownPluginKey: the one key ending in .bot-board, a running or idle one first', () => {
  assert.equal(ownPluginKey({ ok: true, result: { plugins: [{ pluginKey: 'acme.todos' }, { pluginKey: 'local.bot-board' }] } }), 'local.bot-board')
  assert.equal(
    ownPluginKey({ ok: true, result: { plugins: [{ pluginKey: 'local.bot-board', status: 'disabled' }, { pluginKey: 'store.bot-board', status: 'idle' }] } }),
    'store.bot-board',
  )
  assert.equal(ownPluginKey({ ok: true, result: { plugins: [{ pluginKey: 'x.bot-board --json' }, { pluginKey: 'Local.bot-board' }, { pluginKey: 7 }] } }), null)
  assert.equal(ownPluginKey({ ok: true, result: { plugins: [{ key: 'local.bot-board', status: 'running' }] } }), null, 'only pluginKey names a plugin')
  assert.equal(ownPluginKey({ ok: true, result: {} }), null)
  assert.equal(ownPluginKey('not json'), null)
  assert.equal(ownPluginKey(null), null)
})
