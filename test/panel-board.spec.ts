// The board's relation graph as drawn, from demo snapshots (docs/design.md 3.3, 6.3, 6.4, 14).
import assert from 'node:assert/strict'
import { dirname, join } from 'node:path'
import { afterEach, test } from 'node:test'
import type { Layout } from '../src/board/layout.ts'
import { initialState, reduce, type BoardView, type PanelEvent, type PanelState } from '../src/panel/store.ts'
import { createBoard } from '../src/panel/views/board.ts'
import type { Agent, CorrelationConfidence, Item, NavigateTarget, Signal, Snapshot } from '../src/protocol.ts'
import { layoutBoard } from '../src/shared/auto-layout.ts'
import { setLanguage } from '../src/shared/i18n/index.ts'
import { readRepoFile } from './guards.ts'
import { FakeDocument, STRUCTURES, asDocument, asFake, demoBoard, type FakeElement } from './panel-fakes.ts'
import { HOUR, MINUTE, SECOND } from './schedule-fakes.ts'

afterEach(() => setLanguage('ko'))

type Action = BoardView | 'secondary' | { select: string } | NavigateTarget

function openBoard(snapshot: Snapshot, { width = 300, layout = null as Layout | null, events = [] as PanelEvent[] } = {}) {
  const document = new FakeDocument()
  document.width = width
  const actions: Action[] = []
  let state: PanelState = [{ type: 'snapshot.received', snapshot, at: snapshot.builtAt } as PanelEvent, ...events].reduce(reduce, initialState())
  if (layout !== null) state = reduce(state, { type: 'layout.received', layout })
  let now = snapshot.builtAt
  const board = createBoard(asDocument(document), {
    selectView: (view) => did(view, { type: 'boardView.selected', view }),
    toggleSecondaryEdges: () => did('secondary', { type: 'secondaryEdges.toggled' }),
    selectBot: (botId) => did({ select: botId }, { type: 'bot.selected', botId }),
    navigate: (target) => void actions.push(target),
  })
  const el = asFake(board.el)
  document.body.append(el)
  function did(action: Action, event: PanelEvent) {
    actions.push(action)
    dispatch(event)
  }
  function dispatch(event: PanelEvent) {
    state = reduce(state, event)
    board.update(state, now)
  }
  board.update(state, now)
  return {
    document, actions, el, dispatch, state: () => state,
    at: (ms: number) => {
      now = snapshot.builtAt + ms
      board.update(state, now)
    },
    resize: (px: number) => {
      document.width = px
      board.update(state, now)
    },
    nodes: () => el.byClass('bot-node').filter((n) => n.shown()),
    node: (botId: string) => {
      const found = el.byClass('bot-node').filter((n) => n.shown() && n.getAttribute('data-bot-id') === botId)
      assert.equal(found.length, 1, `one node for ${botId}`)
      return found[0]
    },
    press: (botId: string) => el.all((n) => n.shown() && n.className === 'bot-main' && n.parent?.getAttribute('data-bot-id') === botId)[0].click(),
    edges: (kind: 'primary' | 'secondary') => el.byClass(`edge-${kind}`),
  }
}

const px = (n: FakeElement, side: 'left' | 'top' | 'width' | 'height') => Number(n.style[side].replace(/px$/, ''))

for (const scenario of STRUCTURES) {
  for (const width of [300, 419, 420, 480, 800]) {
    test(`${scenario} at ${width}px: each bot's element stands where the layout puts it, inside the panel and over no other`, () => {
      const { snapshot, view } = demoBoard(scenario)
      const p = openBoard(snapshot, { width })
      const expected = layoutBoard(view, snapshot.bots, { width })
      const shown = p.nodes().map((n) => ({
        botId: n.getAttribute('data-bot-id'), x: px(n, 'left'), y: px(n, 'top'), width: px(n, 'width'), height: px(n, 'height'),
      }))
      assert.deepEqual(shown, expected.nodes.map(({ botId, x, y, width, height }) => ({ botId, x, y, width, height })))
      for (const [i, a] of shown.entries()) {
        assert.ok(a.x >= 0 && a.x + a.width <= width)
        for (const b of shown.slice(i + 1)) {
          assert.ok(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y)
        }
      }
      assert.deepEqual(p.edges('primary').map((e) => e.getAttribute('d')), expected.primaryEdges.map((e) => e.d))
      assert.deepEqual(p.edges('secondary').map((e) => e.getAttribute('d')), expected.secondaryEdges.map((e) => e.d))
      const [graph] = p.el.byClass('graph')
      assert.equal(px(graph, 'height'), expected.height)
      const [svg] = p.el.byClass('edges')
      assert.deepEqual([svg.getAttribute('width'), svg.getAttribute('height')], [String(width), String(expected.height)])
    })
  }
}

test('when the panel becomes wider the bots are placed again, as the same elements', () => {
  const { snapshot, view, id } = demoBoard('hub')
  const p = openBoard(snapshot, { width: 300 })
  const before = p.node(id('hub'))
  p.resize(420)
  assert.equal(p.node(id('hub')), before)
  assert.equal(px(before, 'width'), layoutBoard(view, snapshot.bots, { width: 420 }).nodes[0].width)
})

test('from 420px on the board is in layers, and it says so; the bot whose card is open stays the same through the change', () => {
  for (const scenario of STRUCTURES) {
    const { snapshot, view } = demoBoard(scenario)
    const p = openBoard(snapshot, { width: 419 })
    const [graph] = p.el.byClass('graph')
    const chosen = snapshot.bots.at(-1)!.id
    p.press(chosen)
    const [open] = p.el.byClass('bot-card').filter((c) => c.shown())
    for (const [width, layout] of [[419, 'narrow'], [420, 'wide'], [800, 'wide'], [419, 'narrow'], [300, 'narrow'], [480, 'wide']] as const) {
      p.resize(width)
      assert.equal(graph.getAttribute('data-layout'), layout, `${width}px`)
      assert.equal(p.state().selectedBotId, chosen)
      assert.deepEqual(p.el.byClass('bot-card').filter((c) => c.shown()), [open], 'the same card, still open')
      assert.deepEqual(p.nodes().filter((n) => n.getAttribute('data-selected') !== null), [p.node(chosen)])
      const expected = layoutBoard(view, snapshot.bots, { width, selectedBotId: chosen, card: { botId: chosen, height: p.document.cardHeight } })
      assert.equal(expected.layout, layout)
      assert.deepEqual(p.nodes().map((n) => [n.getAttribute('data-bot-id'), px(n, 'left'), px(n, 'top')]), expected.sections.flatMap((s) => s.nodes).map((n) => [n.botId, n.x, n.y]))
      assert.deepEqual([px(open, 'left'), px(open, 'top'), px(open, 'width')], [expected.card!.x, expected.card!.y, expected.card!.width])
      assert.deepEqual(p.edges('primary').map((e) => e.getAttribute('d')), expected.primaryEdges.map((e) => e.d))
    }
    assert.deepEqual(p.actions, [{ select: chosen }])
  }
})

test('in the panel, whose body is padded, it is in layers from a frame of 420px on, and fits the graph in it, with a scrollbar too', () => {
  assert.match(readRepoFile('src/panel/panel.css'), /\nbody \{[^}]*padding: 8px 12px 12px;/)
  for (const scenario of STRUCTURES) {
    const { snapshot, view } = demoBoard(scenario)
    const p = openBoard(snapshot, { width: 419 })
    p.document.padding = 12
    p.resize(419)
    const [graph] = p.el.byClass('graph')
    const chosen = snapshot.bots.at(-1)!.id
    p.press(chosen)
    for (const [frame, scrollbar, width, layout] of [
      [419, 0, 395, 'narrow'], [420, 0, 396, 'wide'], [419, 0, 395, 'narrow'], [420, 15, 381, 'wide'], [419, 15, 380, 'narrow'],
      [443, 0, 419, 'wide'], [480, 0, 456, 'wide'], [800, 0, 776, 'wide'], [419, 0, 395, 'narrow'],
    ] as const) {
      p.document.scrollbar = scrollbar
      p.resize(frame)
      assert.deepEqual([graph.clientWidth, graph.getAttribute('data-layout')], [width, layout], `${frame}px`)
      const expected = layoutBoard(view, snapshot.bots, { width, panelWidth: frame, card: { botId: chosen, height: p.document.cardHeight } })
      const boxes = p.nodes().map((n) => ({ x: px(n, 'left'), y: px(n, 'top'), width: px(n, 'width'), height: px(n, 'height') }))
      assert.deepEqual(boxes, expected.sections.flatMap((s) => s.nodes).map(({ x, y, width, height }) => ({ x, y, width, height })))
      const [card] = p.el.byClass('bot-card').filter((c) => c.shown())
      const all = [...boxes, { x: px(card, 'left'), y: px(card, 'top'), width: px(card, 'width'), height: p.document.cardHeight }]
      for (const [i, a] of all.entries()) {
        assert.ok(a.x >= 0 && a.x + a.width <= width, `${frame}px`)
        for (const b of all.slice(i + 1)) {
          assert.ok(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y, `${frame}px`)
        }
      }
      assert.equal(p.state().selectedBotId, chosen)
    }
  }
})

test('when something in the frame makes the graph narrower the bots are placed again, in the same layout', () => {
  const { snapshot } = demoBoard('flat')
  const p = openBoard(snapshot, { width: 420 })
  const [graph] = p.el.byClass('graph')
  const [svg] = p.el.byClass('edges')
  const rightmost = () => Math.max(...p.nodes().map((n) => px(n, 'left') + px(n, 'width')))
  const before = rightmost()
  p.document.scrollbar = 15
  p.document.elementsResized()
  assert.ok(rightmost() < before)
  assert.deepEqual([svg.getAttribute('width'), graph.getAttribute('data-layout')], ['405', 'wide'])
})

test('a two-way relation has an arrow at both ends, a one-way relation at the end it goes to', () => {
  const mesh = demoBoard('mesh')
  const lines = openBoard(mesh.snapshot).edges('secondary')
  assert.equal(lines.length, 5)
  for (const line of lines) {
    assert.match(line.getAttribute('marker-start') ?? '', /^url\(#/)
    assert.equal(line.getAttribute('marker-start'), line.getAttribute('marker-end'))
  }
  const layered = openBoard(demoBoard('layered').snapshot)
  const [line] = layered.edges('secondary')
  assert.equal(line.getAttribute('marker-start'), null)
  const marker = /^url\(#(.+)\)$/.exec(line.getAttribute('marker-end') ?? '')![1]
  assert.equal(layered.el.all((n) => n.tagName === 'marker' && n.id === marker).length, 1)
})

test('a line of the selected bot is told from the others', () => {
  const { snapshot, id } = demoBoard('mesh')
  const p = openBoard(snapshot)
  p.press(id('bot-e'))
  assert.deepEqual(p.edges('secondary').map((e) => e.getAttribute('data-selected') !== null), [false, false, false, true, false])
})

test('every bot line has its name, letter, provider, what it does, its last activity and when the items were read', () => {
  const { snapshot, id } = demoBoard('hub')
  const p = openBoard({ ...snapshot, signals: snapshot.signals.filter((s) => s.kind !== 'orphan-in-progress') })
  p.at(12 * SECOND)
  const hub = p.node(id('hub')).visibleText()
  for (const text of ['H', 'hub', 'claude', '실행 1', '결정 1', '활동 5분 전', '항목 읽음 12초 전']) assert.ok(hub.includes(text), `${text} in ${hub}`)
  for (const node of p.nodes()) assert.match(node.visibleText(), /항목 읽음 12초 전/)
  assert.match(p.node(id('bot-b')).visibleText(), /막힘 1 \(추정\)/)
  assert.match(p.node(id('bot-a')).visibleText(), /실패 1 \(추정\)/)
  assert.match(p.node(id('bot-e')).visibleText(), /기다리는 중/)
  assert.match(p.node(id('bot-d')).visibleText(), /쉬는 중/)
  assert.doesNotMatch(p.node(id('bot-d')).visibleText(), /실행|결정|막힘|실패/)
  p.at(3 * MINUTE)
  assert.match(p.node(id('bot-e')).visibleText(), /항목 읽음 3분 전/)
})

test('items never read, and a bot with no activity, say so', () => {
  const { snapshot, id } = demoBoard('hub')
  const p = openBoard({
    ...snapshot,
    sources: snapshot.sources.map((s) => (s.source === 'items' ? { ...s, ok: false, lastOkAt: null } : s)),
    bots: snapshot.bots.map((b) => ({ ...b, lastActivityAt: null })),
  })
  assert.match(p.node(id('hub')).visibleText(), /활동 없음.*항목 아직 안 읽음/)
})

test('only the reading of the items counts, not a newer reading of something else', () => {
  const { snapshot, id } = demoBoard('hub')
  const p = openBoard({
    ...snapshot,
    sources: snapshot.sources.map((s) => (s.source === 'items' ? { ...s, lastOkAt: snapshot.builtAt - 2 * HOUR } : s)),
  })
  assert.match(p.node(id('hub')).visibleText(), /항목 읽음 2시간 전/)
})

test('an unusual state that is neither blocked nor failed is marked as a guess', () => {
  const { snapshot, id } = demoBoard('hub')
  const p = openBoard({
    ...snapshot,
    signals: [
      { kind: 'orphan-in-progress', botId: id('bot-d'), since: 0 },
      { kind: 'blocked-agent', botId: id('bot-b'), since: 0 },
    ],
  })
  assert.match(p.node(id('bot-d')).visibleText(), /이상 1 \(추정\)/)
  assert.doesNotMatch(p.node(id('bot-b')).visibleText(), /이상/)
})

test('the home button goes to the bot, and is off with its reason when the home is not known', () => {
  const { snapshot, id } = demoBoard('hub')
  const bots = snapshot.bots.map((b) => (b.id === id('bot-a') ? { ...b, home: false } : b))
  const p = openBoard({ ...snapshot, bots })
  p.el.onlyButton('hub 홈으로 이동').click()
  const off = p.el.onlyButton('bot-a 홈을 찾지 못해 이동할 수 없음')
  assert.equal(off.disabled, true)
  off.click()
  assert.deepEqual(p.actions, [{ kind: 'bot', botId: id('hub') }])
  p.dispatch({ type: 'snapshot.received', snapshot, at: 0 })
  assert.equal(p.el.onlyButton('bot-a 홈으로 이동').disabled, false)
})

test('a child says its parent, and a pair says its partner, also without the lines', () => {
  const layered = demoBoard('layered')
  assert.match(openBoard(layered.snapshot).node(layered.id('worker-1')).visibleText(), /상위: lead-1/)
  const mesh = demoBoard('mesh')
  const p = openBoard(mesh.snapshot)
  assert.match(p.node(mesh.id('bot-a')).visibleText(), /서로 주고받음: bot-b/)
  assert.match(p.node(mesh.id('bot-b')).visibleText(), /서로 주고받음: bot-a/)
})

test('the structure has its name, with the number of bots, while the layout is automatic', () => {
  const names = { flat: '평면형', hub: '허브형', layered: '계층형', mesh: '메시형', isolated: '혼합' }
  for (const scenario of STRUCTURES) {
    const { snapshot } = demoBoard(scenario)
    const [badge] = openBoard(snapshot).el.byClass('structure')
    assert.equal(badge.visibleText(), `${names[scenario]} · 봇 ${snapshot.bots.length}`)
  }
})

const placedAt = (order: number, change: Partial<Layout['bots'][string]> = {}) => ({ parent: null, group: null, order, lastSeenAt: 0, ...change })

function manualLayout(id: (name: string) => string): Layout {
  return {
    schema: 1, rev: 4, updatedAt: 0, mode: 'manual', locked: true,
    groups: [{ id: 'g-1', name: '운영', collapsed: false }, { id: 'g-2', name: '보관', collapsed: true }],
    bots: {
      [id('hub')]: placedAt(0, { group: 'g-1' }),
      [id('bot-a')]: placedAt(0, { parent: id('hub') }),
      [id('bot-b')]: placedAt(0, { group: 'g-2' }),
      [id('bot-d')]: placedAt(0),
      [id('bot-c')]: placedAt(1),
    },
  }
}

const headings = (p: ReturnType<typeof openBoard>) => p.el.byClass('section-title').filter((h) => h.shown()).map((h) => h.visibleText())

test('a manual layout shows its groups, the bots of no group and the unplaced ones, with no structure name', () => {
  const { snapshot, id } = demoBoard('hub')
  const p = openBoard(snapshot, { layout: manualLayout(id) })
  assert.deepEqual(headings(p), ['운영 (2)', '보관 (1) · 접힘', '그룹 없음 (2)', '미배치 (1)'])
  assert.deepEqual(p.nodes().map((n) => n.getAttribute('data-bot-id')), ['hub', 'bot-a', 'bot-d', 'bot-c', 'bot-e'].map(id))
  assert.match(p.node(id('bot-e')).visibleText(), /추정 상위: hub/)
  assert.equal(p.el.byClass('structure')[0].visibleText(), '봇 6')
})

test('the automatic layout names the isolated bots only; a layout not received yet, or of a newer schema, is automatic', () => {
  const { snapshot } = demoBoard('isolated')
  assert.deepEqual(headings(openBoard(snapshot)), ['연결 없음 (3)'])
  const newer = { ...manualLayout((name) => demoBoard('isolated').id(name)), schema: 2 }
  assert.deepEqual(headings(openBoard(snapshot, { layout: newer })), ['연결 없음 (3)'])
})

test('a section is named by its heading', () => {
  const { snapshot, id } = demoBoard('hub')
  const p = openBoard(snapshot, { layout: manualLayout(id) })
  for (const group of p.el.byClass('section').filter((s) => s.shown())) {
    const [heading] = group.byClass('section-title')
    assert.equal(group.getAttribute('role'), 'group')
    assert.equal(group.getAttribute('aria-labelledby'), heading.id)
  }
})

test('the board only shows: it offers no editing', () => {
  const { snapshot, id } = demoBoard('hub')
  const p = openBoard(snapshot, { layout: { ...manualLayout(id), locked: false } })
  const buttons = p.el.all((n) => n.tagName === 'BUTTON' && n.shown() && n.className !== 'bot-main' && n.className !== 'bot-home')
  assert.deepEqual(buttons.map((b) => b.accessibleName()), ['관계 그래프', '상태 목록', '보조선 보기'])
})

test('the secondary lines can be turned off and on again', () => {
  const p = openBoard(demoBoard('mesh').snapshot)
  const toggle = p.el.onlyButton('보조선 보기')
  assert.equal(toggle.getAttribute('aria-pressed'), 'true')
  toggle.click()
  assert.deepEqual([toggle.getAttribute('aria-pressed'), p.edges('secondary').length], ['false', 0])
  toggle.click()
  assert.equal(p.edges('secondary').length, 5)
  assert.deepEqual(p.actions, ['secondary', 'secondary'])
})

test('over eight secondary lines only those of the selected bot are drawn, and it is said how many are not', () => {
  const { snapshot, id } = demoBoard('hub')
  const names = ['hub', 'bot-a', 'bot-b', 'bot-c', 'bot-d', 'bot-e']
  const edges = names.slice(1).flatMap((name) => (['delegates', 'asks'] as const).map((kind) => ({
    from: id(name), to: id('hub'), kind, score: 1, mutual: false, primary: false, lastAt: 0,
  })))
  const p = openBoard({ ...snapshot, graph: { ...snapshot.graph, edges } })
  const [note] = p.el.byClass('graph-limited')
  assert.equal(p.edges('secondary').length, 0)
  assert.match(note.visibleText(), /10개/)
  p.press(id('bot-c'))
  assert.equal(p.edges('secondary').length, 2)
  assert.match(note.visibleText(), /8개/)
  p.el.onlyButton('보조선 보기').click()
  assert.equal(note.shown(), false)
})

test('the view buttons say which view is shown', () => {
  const p = openBoard(demoBoard('hub').snapshot)
  const pressed = () => ['관계 그래프', '상태 목록'].map((name) => p.el.onlyButton(name).getAttribute('aria-pressed'))
  assert.deepEqual(pressed(), ['true', 'false'])
  p.el.onlyButton('상태 목록').click()
  assert.deepEqual(pressed(), ['false', 'true'])
  assert.equal(p.el.byClass('graph')[0].shown(), false)
  assert.ok(!p.el.byClass('secondary-toggle')[0].shown(), 'there are no lines in the list')
  p.el.onlyButton('관계 그래프').click()
  assert.equal(p.el.byClass('graph')[0].shown(), true)
  assert.deepEqual(p.actions, ['list', 'graph'])
})

test('what a bot is called never goes into an attribute', () => {
  const { snapshot } = demoBoard('hub')
  const name = '"><img src=x onerror=alert(1)>'
  const p = openBoard({ ...snapshot, bots: snapshot.bots.map((b) => ({ ...b, name })) })
  for (const el of p.el.all(() => true)) assert.ok(!el.attributeValues().some((v) => v.includes('<img')), el.className)
  assert.ok(p.nodes()[0].visibleText().includes(name))
})

test('nothing is written again when nothing changed', () => {
  const p = openBoard(demoBoard('mesh').snapshot)
  const writes = () => p.el.all(() => true).reduce((sum, el) => sum + el.textWrites, 0)
  const [before, line] = [writes(), p.edges('secondary')[0]]
  p.at(0)
  assert.equal(writes(), before)
  assert.equal(p.edges('secondary')[0], line)
})

test('in English no Korean is left', () => {
  const { snapshot } = demoBoard('hub')
  const p = openBoard(snapshot)
  setLanguage('en')
  p.at(0)
  assert.doesNotMatch(p.el.visibleText(), /[가-힣]/)
  assert.ok(p.el.onlyButton('Relation graph'))
})

const card = (p: ReturnType<typeof openBoard>) => {
  const shown = p.el.byClass('bot-card').filter((c) => c.shown())
  assert.ok(shown.length <= 1, 'one card at a time')
  return shown[0] ?? null
}

const part = (p: ReturnType<typeof openBoard>, title: string) => {
  const found = card(p)!.byClass('card-part').filter((s) => s.shown() && s.byClass('card-title')[0].visibleText() === title)
  assert.equal(found.length, 1, title)
  return found[0]
}

test('pressing a bot opens its card under it, pressing another moves it, pressing the same again closes it', () => {
  const { snapshot, id } = demoBoard('hub')
  const p = openBoard(snapshot)
  const expanded = (name: string) => p.node(id(name)).byClass('bot-main')[0].getAttribute('aria-expanded')
  assert.equal(card(p), null)
  p.press(id('bot-a'))
  assert.deepEqual([expanded('bot-a'), expanded('hub')], ['true', 'false'])
  assert.equal(p.node(id('bot-a')).byClass('bot-main')[0].getAttribute('aria-controls'), card(p)!.id)
  p.press(id('hub'))
  assert.deepEqual([expanded('bot-a'), expanded('hub')], ['false', 'true'])
  assert.match(card(p)!.visibleText(), /주간 점검 총괄/)
  p.press(id('hub'))
  assert.deepEqual([card(p), expanded('hub')], [null, 'false'])
  assert.deepEqual(p.actions, [{ select: id('bot-a') }, { select: id('hub') }, { select: id('hub') }])
})

for (const width of [300, 419, 420, 480, 800]) {
  test(`at ${width}px the card has the room it needs: over no bot, inside the panel, also when it grows`, () => {
    for (const scenario of STRUCTURES) {
      const { snapshot, view } = demoBoard(scenario)
      for (const { id } of snapshot.bots) {
        const p = openBoard(snapshot, { width })
        for (const height of [120, 260]) {
          p.document.cardHeight = height
          p.press(id)
          if (card(p) === null) p.press(id)
          const expected = layoutBoard(view, snapshot.bots, { width, selectedBotId: id, card: { botId: id, height } })
          const el = card(p)!
          assert.deepEqual({ x: px(el, 'left'), y: px(el, 'top'), width: px(el, 'width') }, {
            x: expected.card!.x, y: expected.card!.y, width: expected.card!.width,
          })
          assert.deepEqual(p.nodes().map((n) => px(n, 'top')), expected.nodes.map((n) => n.y))
        }
      }
    }
  })
}

test('the card says what the bot does now, and its open items by state', () => {
  const { snapshot, id } = demoBoard('hub')
  const p = openBoard(snapshot)
  p.press(id('hub'))
  const numberOf = (title: string) => snapshot.items.find((i) => i.title === title)!.number
  assert.deepEqual(part(p, '지금 하는 일').byClass('card-line').map((l) => l.visibleText()), [`#${numberOf('주간 점검 총괄')} 주간 점검 총괄`])
  const open = part(p, '열린 항목').byClass('card-line').filter((l) => l.shown()).map((l) => l.visibleText())
  assert.deepEqual(open, ['결정 대기 1', `#${numberOf('배포 창 일정 확정')} 배포 창 일정 확정`, '진행 중 1'])
  p.press(id('bot-e'))
  assert.match(part(p, '지금 하는 일').visibleText(), /진행 중인 항목이 없습니다/)
  assert.match(part(p, '열린 항목').visibleText(), /기다리는 중 1 #\d+ 외부 승인 회신 대기/)
  const planned = demoBoard('layered')
  const q = openBoard(planned.snapshot)
  q.press(planned.snapshot.items.find((i) => i.status === 'planned')!.botId)
  assert.match(part(q, '열린 항목').visibleText(), /예정 1 #\d+/)
})

test('a bot with no open item says so', () => {
  const { snapshot, id } = demoBoard('layered')
  const p = openBoard(snapshot)
  p.press(id('hub'))
  assert.match(part(p, '열린 항목').visibleText(), /열린 항목이 없습니다/)
})

test('the card lists the workers the bot started, and pressing one goes there', () => {
  const { snapshot, id } = demoBoard('hub')
  const p = openBoard(snapshot)
  p.press(id('hub'))
  const workers = part(p, '시작한 작업자').all((n) => n.tagName === 'BUTTON')
  assert.deepEqual(workers.map((w) => w.accessibleName()), ['실행 중 작업자 claude 주간 점검 총괄 hub-1 · 이동'])
  workers[0].click()
  assert.deepEqual(p.actions.at(-1), { kind: 'agent', key: 'wk-08e770a6' })
  p.press(id('bot-a'))
  assert.match(part(p, '시작한 작업자').visibleText(), /시작한 작업자가 없습니다/)
})

test('an agent that works in a workspace is not a worker the bot started', () => {
  const { snapshot, id } = demoBoard('hub')
  const p = openBoard(snapshot)
  p.press(id('bot-b'))
  assert.equal(part(p, '시작한 작업자').all((n) => n.tagName === 'BUTTON').length, 0)
})

test('the card has the next automation and how soon it runs, and every one that failed', () => {
  const { snapshot, id } = demoBoard('hub')
  const p = openBoard(snapshot)
  const lines = () => part(p, '다음 자동화').byClass('card-line').filter((l) => l.shown()).map((l) => l.visibleText())
  p.press(id('hub'))
  assert.deepEqual(lines(), ['auto-1 · 1시간 뒤'])
  p.at(60 * MINUTE)
  assert.deepEqual(lines(), ['auto-1 · 30분 뒤'])
  p.at(91 * MINUTE)
  assert.deepEqual(lines(), ['auto-1 · 곧'])
  p.at(0)
  p.press(id('bot-a'))
  assert.deepEqual(lines(), ['auto-2 · 1시간 뒤 · 마지막 실행 실패 (추정)'])
  p.press(id('bot-e'))
  assert.deepEqual(lines(), ['예정된 자동화가 없습니다'])
})

test('of several automations the earliest to run comes, and one that failed is not hidden behind it', () => {
  const { snapshot, id } = demoBoard('hub')
  const [auto] = snapshot.automations
  const p = openBoard({
    ...snapshot,
    automations: [
      { ...auto, id: 'a', name: 'late', nextRunAt: snapshot.builtAt + 5 * HOUR },
      { ...auto, id: 'b', name: 'soon', nextRunAt: snapshot.builtAt + 2 * HOUR },
      { ...auto, id: 'c', name: 'off', enabled: false, nextRunAt: snapshot.builtAt + HOUR },
      { ...auto, id: 'd', name: 'broken', enabled: false, nextRunAt: null, lastRun: 'failed' },
    ],
  })
  p.press(id('hub'))
  assert.equal(part(p, '다음 자동화').byClass('card-line').map((l) => l.visibleText()).join(' / '), 'soon · 2시간 뒤 / broken · 마지막 실행 실패 (추정)')
})

test('the card ends with the first line of what the bot said last', () => {
  const { snapshot, id } = demoBoard('hub')
  const p = openBoard({ ...snapshot, bots: snapshot.bots.map((b) => (b.id === id('bot-a') ? { ...b, lastSaid: null } : b)) })
  p.press(id('hub'))
  assert.match(part(p, '마지막으로 한 말').visibleText(), /하위 봇 5개에 점검을 분배했습니다\./)
  p.press(id('bot-a'))
  assert.match(part(p, '마지막으로 한 말').visibleText(), /아직 한 말이 없습니다/)
})

test('an open card keeps its buttons while the same is read again, so focus stays', () => {
  const { snapshot, id } = demoBoard('hub')
  const p = openBoard(snapshot)
  p.press(id('hub'))
  const [worker] = part(p, '시작한 작업자').all((n) => n.tagName === 'BUTTON')
  p.dispatch({ type: 'snapshot.received', snapshot: structuredClone({ ...snapshot, rev: 2 }), at: 0 })
  assert.equal(part(p, '시작한 작업자').all((n) => n.tagName === 'BUTTON')[0], worker)
})

test('two things with the same key are both shown', () => {
  const { snapshot, id } = demoBoard('hub')
  const worker = snapshot.agents.find((a) => a.botId === id('hub') && a.kind === 'worker')!
  const p = openBoard({ ...snapshot, agents: [...snapshot.agents, { ...worker, title: '또 하나' }] })
  p.press(id('hub'))
  assert.equal(part(p, '시작한 작업자').all((n) => n.tagName === 'BUTTON').length, 2)
})

test('a selected bot in a folded group has no card in the graph', () => {
  const { snapshot, id } = demoBoard('hub')
  const p = openBoard(snapshot, { layout: manualLayout(id), events: [{ type: 'bot.selected', botId: id('bot-b') }] })
  assert.equal(card(p), null)
})

test('a pair still says its partner while the secondary lines are off', () => {
  const { snapshot, id } = demoBoard('mesh')
  const p = openBoard(snapshot)
  p.el.onlyButton('보조선 보기').click()
  assert.match(p.node(id('bot-a')).visibleText(), /서로 주고받음: bot-b/)
})

test('what the panel loads, also from outside its own folder, uses no Node module', () => {
  const loaded = new Set<string>()
  const load = (file: string) => {
    if (loaded.has(file)) return
    loaded.add(file)
    for (const [, from] of readRepoFile(file).matchAll(/^(?:import|export)\s+(?!type\b)[^'"]*?from\s+['"]([^'"]+)['"]/gm)) {
      assert.match(from, /^\.\.?\//, `${file} imports ${from}`)
      load(join(dirname(file), from).replaceAll('\\', '/'))
    }
  }
  load('src/panel/main.ts')
  for (const file of ['src/board/layout.ts', 'src/shared/auto-layout.ts', 'src/panel/views/board-list.ts']) assert.ok(loaded.has(file), file)
})

test('the panel takes nothing, not even a type, from the module that calls the host to go somewhere', () => {
  // `orca plugin validate` follows type imports too, and warns of the host calls it finds behind them.
  const read = new Set<string>()
  const follow = (file: string) => {
    if (read.has(file)) return
    read.add(file)
    for (const [, from] of readRepoFile(file).matchAll(/^(?:import|export)\s[^'"]*?from\s+['"](\.[^'"]+)['"]/gm)) {
      follow(join(dirname(file), from).replaceAll('\\', '/'))
    }
  }
  follow('src/panel/main.ts')
  assert.ok(read.has('src/protocol.ts'))
  assert.ok(!read.has('src/navigate.ts'), [...read].join(', '))
})

const BLOCKED_RULE = '추정 기준: 에이전트의 상태가 막힘(권한 확인 등)'
const FAILED_AUTOMATION_RULE = '추정 기준: 마지막 실행 결과가 실패로 분류됨(이름에 fail·error·timeout)'
const FAILED_WORKER_RULE = '추정 기준: 감독 작업자의 상태가 실패이거나 주의 표시에 실패·중단이 있음(최근 24시간, 시각을 모르면 포함)'
const ORPHAN_RULE = '추정 기준: 진행 중인 항목에 일하는 작업자 연결이 없고, 그 봇에 일하는 에이전트도 없고, 마지막 활동이 60분보다 오래됨'

const badges = (node: FakeElement) =>
  Object.fromEntries(node.byClass('bot-badge').filter((b) => b.shown()).map((b) => [b.visibleText(), b.getAttribute('title')]))

test("#17 AC-3: a bot's blocked, failed and unusual badges have the rules of their signals", () => {
  const { snapshot, id } = demoBoard('hub')
  const p = openBoard(snapshot)
  assert.deepEqual(badges(p.node(id('bot-b'))), { '? 결정 1': null, '! 막힘 1 (추정)': BLOCKED_RULE })
  assert.deepEqual(badges(p.node(id('bot-a'))), { '? 결정 1': null, '✕ 실패 1 (추정)': FAILED_AUTOMATION_RULE })
  assert.deepEqual(badges(p.node(id('bot-d'))), { '⚠ 이상 1 (추정)': ORPHAN_RULE })
  for (const badge of p.el.byClass('bot-badge').filter((b) => !b.shown())) assert.equal(badge.getAttribute('title'), null)
})

for (const [language, shown] of [
  ['ko', { blocked: ['bot-b', '! 막힘 1 (추정)', '막힘 1 (추정)', /^추정 기준: /], failed: ['bot-a', '✕ 실패 1 (추정)', '실패 1 (추정)', /^추정 기준: /] }],
  ['en', { blocked: ['bot-b', '! 1 blocked (est.)', '1 blocked (est.)', /^Estimated when: /], failed: ['bot-a', '✕ 1 failed (est.)', '1 failed (est.)', /^Estimated when: /] }],
] as const) {
  test(`#17 AC-3: ${language}: a bot's blocked and failed badges say that they are guesses, in what is seen and in the name, beside their rules`, () => {
    setLanguage(language)
    const { snapshot, id } = demoBoard('hub')
    const p = openBoard(snapshot)
    for (const kind of ['blocked', 'failed'] as const) {
      const [bot, text, name, title] = shown[kind]
      const badge = p.node(id(bot)).byClass(`bot-badge-${kind}`)[0]!
      assert.deepEqual([badge.visibleText(), badge.getAttribute('aria-label'), badge.getAttribute('role')], [text, name, 'img'])
      assert.match(badge.getAttribute('title')!, title)
      const main = p.node(id(bot)).byClass('bot-main')[0]!
      assert.ok(main.accessibleName().includes(name), main.accessibleName())
    }
    for (const badge of p.el.byClass('bot-badge').filter((b) => !b.shown())) {
      assert.deepEqual([badge.getAttribute('aria-label'), badge.getAttribute('role')], [null, null], 'a hidden badge has no name')
    }
  })
}

test('#17 AC-3: several kinds behind one badge have each rule once', () => {
  const { snapshot, id } = demoBoard('hub')
  const failed = (change: Partial<Signal>): Signal => ({ kind: 'failed-worker', botId: id('bot-d'), since: 0, ...change })
  const p = openBoard({
    ...snapshot,
    signals: [
      failed({ kind: 'failed-automation', automationId: 'a' }), failed({ kind: 'failed-automation', automationId: 'b' }), failed({ agentKey: 'wk-1' }),
    ],
  })
  assert.deepEqual(badges(p.node(id('bot-d'))), { '✕ 실패 3 (추정)': `${FAILED_AUTOMATION_RULE}\n${FAILED_WORKER_RULE}` })
})

test("#17: the failed number is the signals', not of a worker that failed long ago; what the decisions screen marks is not unusual", () => {
  const { snapshot, id } = demoBoard('hub')
  const old: Agent = { key: 'wk-old', botId: id('bot-d'), kind: 'worker', provider: 'codex', state: 'failed', title: '', workspace: '', since: 0, canFocus: false }
  const signals: Signal[] = [
    { kind: 'stale-needs-you', botId: id('bot-d'), itemUid: 'x', since: 0 }, { kind: 'long-waiting', botId: id('bot-d'), itemUid: 'y', since: 0 },
  ]
  assert.deepEqual(badges(openBoard({ ...snapshot, agents: [old], signals }).node(id('bot-d'))), {})
  const nothingFailed = { ...snapshot, agents: [old], signals: [], score: { ...snapshot.score, failed: 0 } }
  assert.deepEqual(badges(openBoard(nothingFailed).node(id('bot-d'))), {}, 'no signal at all, and none was cut')
  const cut = { ...snapshot, agents: [old], signals: [] }
  assert.deepEqual(badges(openBoard(cut).node(id('bot-d'))), { '✕ 실패 1 (추정)': FAILED_WORKER_RULE }, 'the score counts some, but no signal is left')
})

test('#17 AC-3: a failed worker and a failed automation in the card say they are guesses, with their rules', () => {
  const { snapshot, id } = demoBoard('hub')
  const workers = ['wk-told', 'wk-well'].map((key): Agent => ({
    key, botId: id('bot-a'), kind: 'worker', provider: 'codex', state: 'working', title: key, workspace: '', since: 0, canFocus: false,
  }))
  const p = openBoard({
    ...snapshot,
    agents: [...snapshot.agents, ...workers],
    signals: [...snapshot.signals, { kind: 'failed-worker', botId: id('bot-a'), agentKey: 'wk-told', since: 0 }],
  })
  p.press(id('bot-a'))
  const lines = (title: string) => part(p, title).byClass('card-line').filter((l) => l.shown()).map((l) => [l.visibleText(), l.getAttribute('title')])
  assert.deepEqual(lines('시작한 작업자'), [
    ['▶ 실행 중 작업자 codex wk-told · 이동 실패한 작업자 (추정)', FAILED_WORKER_RULE], ['▶ 실행 중 작업자 codex wk-well · 이동', null],
  ])
  assert.deepEqual(lines('다음 자동화'), [['auto-2 · 1시간 뒤 · 마지막 실행 실패 (추정)', FAILED_AUTOMATION_RULE]])
  p.press(id('hub'))
  assert.deepEqual(lines('다음 자동화'), [['auto-1 · 1시간 뒤', null]])
})

/** The hub demo where the hub's decision is linked to its own item in progress and to two items of other bots. */
function linkedBoard() {
  const { snapshot, id } = demoBoard('hub')
  const firstOf = (bot: string, status: Item['status']) => snapshot.items.find((i) => i.botId === id(bot) && i.status === status)!
  const [decision, doing, waiting] = [firstOf('hub', 'needs_you'), firstOf('hub', 'in_progress'), firstOf('bot-e', 'waiting')]
  const far = snapshot.items.find((i) => i.botId === id('bot-a'))!
  const links: [Item, Item, CorrelationConfidence][] = [[decision, doing, 'high'], [decision, far, 'medium'], [decision, waiting, 'low']]
  const items = snapshot.items.map((item) => {
    const its = links.flatMap(([a, b, confidence]) => (a === item ? [[b.uid, confidence] as const] : b === item ? [[a.uid, confidence] as const] : []))
    return its.length === 0 ? item : { ...item, related: its.map(([uid]) => uid), relatedConfidence: Object.fromEntries(its) }
  })
  return { plain: snapshot, snapshot: { ...snapshot, items }, id, decision, doing, far, waiting }
}

const chipsIn = (el: FakeElement) => el.byClass('related-chip').filter((c) => c.shown()).map((c) => [c.getAttribute('data-confidence'), c.visibleText()])
const linesOf = (p: ReturnType<typeof openBoard>, title: string) =>
  part(p, title).byClass('card-line').filter((l) => l.shown()).map((l) => [l.visibleText().split(' 연결 항목')[0], chipsIn(l)])

for (const view of ['graph', 'list'] as const) {
  test(`#19 AC-3: in the ${view}, the card has chips beside each linked item, of other bots too, and none beside the others`, () => {
    const { snapshot, id, decision, doing, far, waiting } = linkedBoard()
    const p = openBoard(snapshot, { events: [{ type: 'boardView.selected', view }] })
    p.press(id('hub'))
    assert.deepEqual(linesOf(p, '열린 항목'), [
      ['결정 대기 1', []],
      [`#${decision.number} ${decision.title}`, [['high', `#${doing.number} · 높음`], ['medium', `#${far.number} bot-a · 중간`], ['low', `#${waiting.number} bot-e · 낮음`]]],
      ['진행 중 1', []],
    ])
    assert.deepEqual(linesOf(p, '지금 하는 일'), [[`#${doing.number} ${doing.title}`, [['high', `#${decision.number} · 높음`]]]])
    p.press(id('bot-e'))
    assert.deepEqual(linesOf(p, '열린 항목').at(-1), [`#${waiting.number} ${waiting.title}`, [['low', `#${decision.number} hub · 낮음`]]])
    assert.equal(card(p)!.byClass('related-label').filter((l) => l.shown()).length, 1)
  })
}

test('#19 AC-3: in English the chips of the card say how sure they are in English', () => {
  setLanguage('en')
  const { snapshot, id, doing, far, waiting } = linkedBoard()
  const p = openBoard(snapshot)
  p.press(id('hub'))
  const texts = chipsIn(card(p)!).map(([, text]) => text)
  for (const text of [`#${doing.number} · High`, `#${far.number} bot-a · Medium`, `#${waiting.number} bot-e · Low`]) assert.ok(texts.includes(text), text)
})

test('#19: chips come and go with the links, and stay the same elements while the same is read again', () => {
  const { plain, snapshot, id } = linkedBoard()
  const p = openBoard(plain)
  const show = (next: Snapshot) => p.dispatch({ type: 'snapshot.received', snapshot: next, at: next.builtAt })
  p.press(id('hub'))
  const before = card(p)!.visibleText()
  assert.deepEqual(chipsIn(card(p)!), [])
  show({ ...snapshot, rev: 2 })
  const chips = card(p)!.byClass('related-chip')
  assert.equal(chips.length, 4)
  show({ ...snapshot, rev: 3 })
  p.at(MINUTE)
  assert.deepEqual(card(p)!.byClass('related-chip').map((c, i) => c === chips[i]), [true, true, true, true])
  p.at(0)
  show({ ...plain, rev: 4 })
  assert.equal(card(p)!.visibleText(), before)
})

test('#19 AC-2: links change nothing of the board but the chips in the card', () => {
  const { plain, snapshot, id } = linkedBoard()
  const [without, linked] = [openBoard(plain), openBoard(snapshot)]
  assert.equal(linked.el.visibleText(), without.el.visibleText())
  for (const p of [without, linked]) p.press(id('hub'))
  assert.notEqual(linked.el.visibleText(), without.el.visibleText())
  for (const group of linked.el.byClass('related-chips')) group.hidden = true
  assert.equal(linked.el.visibleText(), without.el.visibleText())
})

test('#19 AC-3: a name in a chip of the card is text only', () => {
  const hostile = `<img src=x onerror=alert(1)> "'`
  const { snapshot, id, far } = linkedBoard()
  const p = openBoard({ ...snapshot, bots: snapshot.bots.map((b) => (b.id === id('bot-a') ? { ...b, name: hostile } : b)) })
  p.press(id('hub'))
  assert.ok(chipsIn(card(p)!).some(([, text]) => text === `#${far.number} ${hostile} · 중간`))
  for (const el of card(p)!.all(() => true)) {
    assert.notEqual(el.tagName, 'IMG')
    assert.ok(el.attributeValues().every((v) => !v.includes('onerror')))
  }
})
