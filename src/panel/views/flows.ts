// The recent mail (docs/design.md 3.4).
import type { Bot, Flow, NavigateTarget, Party, Snapshot } from '../../protocol.ts'
import { t, timeAgo } from '../../shared/i18n/index.ts'
import { button, createToggle, element, keyed, setAttribute, setChildren, setText } from '../dom.ts'
import type { PanelState } from '../store.ts'
import { commonKind, flowsSummary, groupFlows, type FlowEntry, type FlowRun } from './flows-model.ts'

export type Flows = {
  el: HTMLElement
  update(state: PanelState, now: number): void
  /** Forgets what was unfolded of the runs a snapshot no longer has, also while nothing is drawn of it. */
  reconcile(snapshot: Snapshot): void
}

type Navigate = (target: NavigateTarget) => void
type Bots = ReadonlyMap<string, Bot>

export function createFlows(document: Document, navigate: Navigate): Flows {
  const summary = element(document, 'p', { className: 'flow-summary' })
  const list = element(document, 'ul', { className: 'rows flow-list', attributes: { role: 'list' } })
  const basis = element(document, 'p', { className: 'note flow-basis' })
  const omitted = element(document, 'p', { className: 'note flow-omitted' })
  const el = element(document, 'div', { className: 'flows' }, [summary, list, basis, omitted])
  const drawMails = createMails(document, navigate)
  let runsMade = 0
  const runOf = keyed(() => createRun(document, `flow-run-${runsMade++}`, navigate))
  const runsFor = (runs: readonly FlowRun[]) => runOf(runs.map((r) => r.key))

  function draw({ bots, flows }: Snapshot, now: number) {
    setText(summary, flowsSummary(flows, now))
    setText(basis, flows.length === 0 ? t('flows.empty') : t('flows.basis', { count: flows.length }))
    setText(omitted, t('flows.omitted'))
    const byId: Bots = new Map(bots.map((b) => [b.id, b]))
    const entries = groupFlows(flows)
    const runs = runsIn(entries)
    const mailEls = drawMails(entries.flatMap((e) => (e.kind === 'single' ? [e.flow] : [])), byId, now).values()
    const runEls = runsFor(runs).map((run, i) => run.update(runs[i], byId, now)).values()
    setChildren(list, entries.flatMap((e) => (e.kind === 'single' ? mailEls : runEls).next().value ?? []))
  }

  return {
    el,
    update({ snapshot }, now) {
      basis.hidden = snapshot === null
      omitted.hidden = snapshot?.truncated.flows !== true
      if (snapshot === null) setText(summary, t('score.loading'))
      else draw(snapshot, now)
    },
    reconcile({ flows }) {
      runsFor(runsIn(groupFlows(flows)))
    },
  }
}

const runsIn = (entries: readonly FlowEntry[]) => entries.filter((e) => e.kind === 'run')

function createRun(document: Document, id: string, navigate: Navigate) {
  const list = element(document, 'ul', { className: 'rows flow-run-mails', id, attributes: { role: 'list' } })
  const drawMails = createMails(document, navigate)
  let open = false
  let redraw = () => {}
  const toggle = createToggle(document, 'flow-run-toggle', list, () => {
    open = !open
    redraw()
  })
  const el = element(document, 'li', { className: 'row flow-run' }, [toggle.el, list])
  return {
    update(run: FlowRun, bots: Bots, now: number): HTMLElement {
      redraw = () => {
        toggle.update(runLabel(run, bots), open)
        setChildren(list, drawMails(open ? run.flows : [], bots, now))
      }
      redraw()
      return el
    },
  }
}

function runLabel({ fromBotId, toBotId, flows }: FlowRun, bots: Bots): string {
  const common = commonKind(flows)
  return t('flows.run', {
    from: botName(fromBotId, bots),
    to: botName(toBotId, bots),
    kind: common === null ? t('flows.mixed') : t(`flows.kind.${common}`),
    count: flows.length,
  })
}

function createMails(document: Document, navigate: Navigate) {
  const mailOf = keyed(() => createMail(document, navigate))
  return (flows: readonly Flow[], bots: Bots, now: number): HTMLElement[] =>
    mailOf(flows.map((f) => f.id)).map((mail, i) => {
      mail.update(flows[i], bots, now)
      return mail.el
    })
}

function createMail(document: Document, navigate: Navigate) {
  const span = (className: string) => element(document, 'span', { className })
  const from = createParty(document, 'flow-from', navigate)
  const arrow = element(document, 'span', { className: 'flow-arrow', text: '→' })
  const to = createParty(document, 'flow-to', navigate)
  const kind = span('badge flow-kind')
  const subject = span('flow-subject')
  const firstLine = span('flow-first')
  const items = span('item-number')
  const time = span('row-time')
  const fields = [from.el, arrow, to.el, kind, subject, firstLine, items, time]
  return {
    el: element(document, 'li', { className: 'row flow-mail' }, fields),
    update(flow: Flow, bots: Bots, now: number) {
      from.update(flow.from, bots)
      to.update(flow.to, bots)
      setText(kind, t(`flows.kind.${flow.kind}`))
      setText(subject, flow.subject)
      subject.hidden = flow.subject === ''
      setText(firstLine, flow.firstLine)
      firstLine.hidden = flow.firstLine === ''
      setText(items, flow.itemNumbers.map((n) => `#${n}`).join(' '))
      items.hidden = flow.itemNumbers.length === 0
      setText(time, timeAgo(Math.max(0, now - flow.at)))
    },
  }
}

function createParty(document: Document, className: string, navigate: Navigate) {
  let botId = ''
  const bot = button(document, { className: 'flow-bot' }, [], () => navigate({ kind: 'bot', botId }))
  const other = element(document, 'span')
  const el = element(document, 'span', { className })
  return {
    el,
    update(party: Party, bots: Bots) {
      setChildren(el, [party.kind === 'bot' ? bot : other])
      if (party.kind !== 'bot') {
        setText(other, t(`flows.party.${party.kind}`))
        return
      }
      botId = party.botId
      const home = bots.get(botId)?.home === true
      setText(bot, botName(botId, bots))
      bot.disabled = !home
      setAttribute(bot, 'title', t(home ? 'decisions.move' : 'decisions.noHome'))
    },
  }
}

function botName(botId: string, bots: Bots): string {
  return bots.get(botId)?.name ?? t('decisions.unknownBot')
}
