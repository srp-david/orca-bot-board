// AC-2 (#7): the status bar's text, tone and tooltip (docs/design.md 3.5), and that it is updated
// only when one of them changes.
import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { build, type RawInput } from '../src/model/snapshot.ts'
import type { Snapshot } from '../src/protocol.ts'
import { setLanguage } from '../src/shared/i18n/index.ts'
import { createStatusBar, statusView, type StatusView } from '../src/status-bar.ts'
import { loadRaw } from './snapshot-fixtures.ts'

afterEach(() => setLanguage('ko'))

const hub = (): Snapshot => {
  const { raw, baseTime } = loadRaw('hub')
  return build(raw, null, baseTime, null)
}

/** The hub demo with every needs-you item read as some other state: no decisions waiting. */
const quiet = (): Snapshot => {
  const { raw, baseTime } = loadRaw('hub')
  const text = JSON.stringify(raw).replaceAll('"needs_you"', '"planned"')
  return build(JSON.parse(text) as RawInput, null, baseTime, null)
}

const failing = (source: 'bots' | 'inbox' | 'automations'): Snapshot => {
  const { raw, baseTime } = loadRaw('hub')
  raw[source] = { ...raw[source]!, error: { code: 'runtime_unavailable', message: 'x' } } as never
  return build(raw, null, baseTime, null)
}

test('no decisions: the plain name, neutral, a tooltip of 0', () => {
  assert.equal(quiet().score.needsYou, 0)
  assert.deepEqual(statusView(quiet()), { text: '봇 보드', tone: 'neutral', tooltip: '결정 대기 0건' })
  assert.deepEqual(statusView(null), { text: '봇 보드', tone: 'neutral', tooltip: '결정 대기 0건' })
})

test('decisions waiting: "결정 N" in the accent tone', () => {
  assert.equal(hub().score.needsYou, 4)
  assert.deepEqual(statusView(hub()), { text: '결정 4', tone: 'accent', tooltip: '결정 대기 4건' })
})

test('the bot list or the mail failing turns it the warning tone; other sources do not', () => {
  assert.deepEqual(statusView(failing('bots')), {
    text: '결정 4',
    tone: 'warning',
    tooltip: '결정 대기 4건 · Orca CLI를 읽지 못함',
  })
  assert.equal(statusView(failing('inbox')).tone, 'warning')
  assert.equal(statusView(failing('automations')).tone, 'accent')
})

test('English follows the language setting', () => {
  setLanguage('en')
  assert.deepEqual(statusView(hub()), { text: 'Decisions 4', tone: 'accent', tooltip: '4 decisions waiting' })
  assert.deepEqual(statusView(quiet()), { text: 'Bot Board', tone: 'neutral', tooltip: '0 decisions waiting' })
  assert.equal(statusView(failing('bots')).tooltip, '4 decisions waiting · cannot read the Orca CLI')
})

test('the tooltip holds a number and fixed words only: no title, bot name or question', () => {
  const fixed = [/^결정 대기 \d+건( · Orca CLI를 읽지 못함)?$/, /^\d+ decisions waiting( · cannot read the Orca CLI)?$/]
  for (const language of ['ko', 'en'] as const) {
    setLanguage(language)
    for (const snap of [hub(), quiet(), failing('bots'), failing('inbox')]) {
      const { tooltip } = statusView(snap)
      assert.ok(fixed.some((p) => p.test(tooltip)), tooltip)
      for (const text of [...snap.items.map((i) => i.title), ...snap.bots.map((b) => b.name)]) {
        assert.ok(!tooltip.includes(text), `tooltip holds ${text}`)
      }
    }
  }
})

test('the host is told only when the text, tone or tooltip changes', async () => {
  const sent: StatusView[] = []
  const bar = createStatusBar(async (view) => {
    sent.push(view)
  })
  await bar.show(null)
  await bar.show(quiet())
  await bar.show(hub())
  await bar.show(hub())
  await bar.show(failing('bots'))
  await bar.show(failing('inbox'))
  await bar.show(hub())
  assert.deepEqual(
    sent.map((v) => `${v.text}/${v.tone}`),
    ['봇 보드/neutral', '결정 4/accent', '결정 4/warning', '결정 4/accent'],
  )
})

test('a failed update is tried again on the next show', async () => {
  let fail = true
  const sent: StatusView[] = []
  const bar = createStatusBar(async (view) => {
    if (fail) throw new Error('offline')
    sent.push(view)
  })
  await bar.show(hub())
  fail = false
  await bar.show(hub())
  assert.deepEqual(sent.map((v) => v.text), ['결정 4'])
})
