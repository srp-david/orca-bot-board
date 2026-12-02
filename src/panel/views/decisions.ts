// What needs an answer, what waits, and what looks wrong (docs/design.md 3.2, 6.5).
import type { Item, Signal, Snapshot } from '../../protocol.ts'
import { duration, t } from '../../shared/i18n/index.ts'
import { createToggle, element, setChildren, setText } from '../dom.ts'
import type { PanelState } from '../store.ts'
import { relatedItemsIn } from './board-model.ts'
import { createCard, type Card, type CardDeps } from './decisions-card.ts'
import { createHistoryCache, type HistoryRequest } from './decisions-history.ts'
import { createRows, type Part, type Row } from './decisions-rows.ts'
import { estimatedText, ruleText } from './decisions-signals.ts'

export type DecisionsDeps = Omit<CardDeps, 'history'> & { requestHistory: HistoryRequest }

export type Decisions = { el: HTMLElement; update(state: PanelState, now: number): void }

type Zone = 'needs' | 'waiting' | 'signals'

const GLYPHS: Record<Zone, string> = { needs: '?', waiting: '…', signals: '⚠' }

export function createDecisions(document: Document, deps: DecisionsDeps): Decisions {
  const cards = new Map<string, Card>()
  let cardsMade = 0
  let shown: PanelState | null = null
  const history = createHistoryCache(deps.requestHistory, () => {
    if (shown !== null) update(shown, deps.now())
  })
  const summary = element(document, 'p', { className: 'summary' })
  const cardList = element(document, 'div', { className: 'decision-cards' })
  const needsTitle = element(document, 'span')
  const needs = createZone('needs', needsTitle, [summary, cardList])

  let waitingOpen = false
  let waitingCount = 0
  const waitingList = element(document, 'ul', { className: 'rows', id: 'decisions-waiting-list' })
  const waitingToggle = createToggle(document, 'zone-toggle', waitingList, () => {
    waitingOpen = !waitingOpen
    updateWaitingToggle()
  })
  const waiting = createZone('waiting', waitingToggle.el, [waitingList])
  const waitingRows = createRows(document, waitingList, (ms) => t('decisions.waited', { duration: duration(ms) }))

  const signalsTitle = element(document, 'span')
  const signalsNote = element(document, 'p', { className: 'note' })
  const signalsList = element(document, 'ul', { className: 'rows' })
  const signals = createZone('signals', signalsTitle, [signalsNote, signalsList])
  const signalRows = createRows(document, signalsList, (ms) => t('decisions.since', { duration: duration(ms) }))

  const el = element(document, 'div', { className: 'decisions' }, [needs, waiting, signals])

  function createZone(zone: Zone, title: HTMLElement, children: readonly HTMLElement[]) {
    const glyph = element(document, 'span', { className: 'zone-glyph', text: GLYPHS[zone], attributes: { 'aria-hidden': 'true' } })
    const heading = element(document, 'h2', { className: 'zone-title', id: `decisions-${zone}` }, [glyph, title])
    const attributes = { 'aria-labelledby': heading.id }
    return element(document, 'section', { className: `zone zone-${zone}`, attributes }, [heading, ...children])
  }

  function updateWaitingToggle() {
    waitingToggle.update(t('decisions.waiting'), waitingOpen, t('decisions.count', { count: waitingCount }))
  }

  function updateCards(snapshot: Snapshot, items: readonly Item[], staleOf: ReadonlyMap<string, Signal>, now: number) {
    history.keepOnly(items)
    const relatedOf = relatedItemsIn(snapshot)
    const uids = new Set(items.map((i) => i.uid))
    for (const uid of cards.keys()) if (!uids.has(uid)) cards.delete(uid)
    const els = items.map((item) => {
      const card = cards.get(item.uid) ?? createCard(document, `decision-${cardsMade++}`, { ...deps, history })
      cards.set(item.uid, card)
      card.update({
        item,
        bot: snapshot.bots.find((b) => b.id === item.botId),
        someShortened: snapshot.truncated.questions,
        stale: staleOf.get(item.uid),
        related: relatedOf(item),
        now,
      })
      return card.el
    })
    setChildren(cardList, els)
  }

  function update(state: PanelState, now: number) {
    shown = state
    const { snapshot } = state
    setText(needsTitle, t('decisions.needsYou'))
    setText(signalsTitle, t('decisions.signals'))
    setText(signalsNote, t('decisions.signalsNote'))
    waiting.hidden = snapshot === null
    signals.hidden = snapshot === null || snapshot.signals.length === 0
    if (snapshot === null) {
      setText(summary, t('score.loading'))
      return
    }
    const staleOf = signalsByItem(snapshot, 'stale-needs-you')
    const needsYou = longestWaitFirst(snapshot, 'needs_you').sort((a, b) => Number(staleOf.has(b.uid)) - Number(staleOf.has(a.uid)))
    setText(summary, needsYou.length === 0 ? t('decisions.empty') : t('decisions.summary', { count: needsYou.length }))
    updateCards(snapshot, needsYou, staleOf, now)

    const onOthers = longestWaitFirst(snapshot, 'waiting')
    waitingCount = onOthers.length
    updateWaitingToggle()
    const longOf = signalsByItem(snapshot, 'long-waiting')
    waitingRows.update(onOthers.map((item) => waitingRow(snapshot, item, longOf.get(item.uid))), now)
    signalRows.update(snapshot.signals.map((signal) => signalRow(snapshot, signal)), now)
  }

  return { el, update }
}

function longestWaitFirst(snapshot: Snapshot, status: Item['status']): Item[] {
  return snapshot.items
    .filter((item) => item.status === status)
    .sort((a, b) => a.lastActivityAt - b.lastActivityAt || (a.uid < b.uid ? -1 : a.uid > b.uid ? 1 : 0))
}

function signalsByItem({ signals }: Snapshot, kind: Signal['kind']): Map<string, Signal> {
  return new Map(signals.flatMap((s) => (s.kind === kind && s.itemUid !== undefined ? [[s.itemUid, s]] : [])))
}

const part = (className: string, text: string | undefined): Part[] => (text ? [{ className, text }] : [])

const botNameIn = (snapshot: Snapshot, botId: string | null) => snapshot.bots.find((b) => b.id === botId)?.name

function waitingRow(snapshot: Snapshot, item: Item, long: Signal | undefined): Row {
  return {
    head: [
      ...part('bot-name', botNameIn(snapshot, item.botId) ?? t('decisions.unknownBot')),
      ...part('item-number', `#${item.number}`),
      ...part('row-title', item.title),
      ...(long === undefined ? [] : part('row-estimated', estimatedText(long.kind))),
    ],
    at: item.wait?.at ?? item.lastActivityAt,
    body: part('row-text', item.wait?.text ?? t('decisions.noReason')),
    ...(long === undefined ? {} : { className: 'row-long-waiting', attributes: { 'data-long-waiting': '', title: ruleText(long) } }),
  }
}

function signalRow(snapshot: Snapshot, signal: Signal): Row {
  const item = snapshot.items.find((i) => i.uid === signal.itemUid)
  const agent = snapshot.agents.find((a) => a.key === signal.agentKey)
  const automation = snapshot.automations.find((a) => a.id === signal.automationId)
  return {
    head: [...part('signal-kind', t(`signal.${signal.kind}`)), ...part('bot-name', botNameIn(snapshot, signal.botId))],
    at: signal.since,
    body: part('row-text', item ? `#${item.number} ${item.title}` : (automation?.name ?? (agent?.title || agent?.workspace))),
    attributes: { title: ruleText(signal) },
  }
}
