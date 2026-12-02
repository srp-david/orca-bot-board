// The recent mail (docs/design.md 3.4).
import type { Bot, Flow, NavigateTarget, Party, Snapshot } from '../../protocol.ts'
import { t, timeAgo } from '../../shared/i18n/index.ts'
import { createToggle, element, keyed, setChildren, setText } from '../dom.ts'
import type { PanelState } from '../store.ts'
import { commonKind, groupFlows, type FlowRun } from './flows-model.ts'

export type Flows = { el: HTMLElement; update(state: PanelState, now: number): void }

type Navigate = (target: NavigateTarget) => void
type Bots = ReadonlyMap<string, Bot>

export function createFlows(document: Document, navigate: Navigate): Flows {
  const list = element(document, 'ul', { className: 'rows flow-list', attributes: { role: 'list' } })
  const el = element(document, 'div', { className: 'flows' }, [list])
  const drawMails = createMails(document, navigate)
  let runsMade = 0
  const runOf = keyed(() => createRun(document, `flow-run-${runsMade++}`, navigate))

  function draw({ bots, flows }: Snapshot, now: number) {
    const byId: Bots = new Map(bots.map((b) => [b.id, b]))
    const entries = groupFlows(flows)
    const runs = entries.filter((e) => e.kind === 'run')
    const mailEls = drawMails(entries.flatMap((e) => (e.kind === 'single' ? [e.flow] : [])), byId, now).values()
    const runEls = runOf(runs.map((r) => r.key)).map((run, i) => run.update(runs[i], byId, now)).values()
    setChildren(list, entries.flatMap((e) => (e.kind === 'single' ? mailEls : runEls).next().value ?? []))
  }

  return {
    el,
    update({ snapshot }, now) {
      if (snapshot !== null) draw(snapshot, now)
    },
  }
}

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

function createMail(document: Document, _navigate: Navigate) {
  const span = (className: string) => element(document, 'span', { className })
  const from = span('flow-from')
  const arrow = element(document, 'span', { className: 'flow-arrow', text: '→' })
  const to = span('flow-to')
  const kind = span('badge flow-kind')
  const items = span('item-number')
  const time = span('row-time')
  const head = element(document, 'div', { className: 'row-head' }, [from, arrow, to, kind, items, time])
  const subject = element(document, 'p', { className: 'flow-subject' })
  const firstLine = element(document, 'p', { className: 'flow-first' })
  return {
    el: element(document, 'li', { className: 'row flow-mail' }, [head, subject, firstLine]),
    update(flow: Flow, bots: Bots, now: number) {
      setText(from, partyName(flow.from, bots))
      setText(to, partyName(flow.to, bots))
      setText(kind, t(`flows.kind.${flow.kind}`))
      setText(items, flow.itemNumbers.map((n) => `#${n}`).join(' '))
      items.hidden = flow.itemNumbers.length === 0
      setText(time, timeAgo(Math.max(0, now - flow.at)))
      setText(subject, flow.subject)
      subject.hidden = flow.subject === ''
      setText(firstLine, flow.firstLine)
      firstLine.hidden = flow.firstLine === ''
    },
  }
}

function partyName(party: Party, bots: Bots): string {
  return party.kind === 'bot' ? botName(party.botId, bots) : t(`flows.party.${party.kind}`)
}

function botName(botId: string, bots: Bots): string {
  return bots.get(botId)?.name ?? t('decisions.unknownBot')
}
