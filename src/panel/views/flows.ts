// The recent mail (docs/design.md 3.4).
import type { Bot, Flow, NavigateTarget, Party, Snapshot } from '../../protocol.ts'
import { t, timeAgo } from '../../shared/i18n/index.ts'
import { element, keyed, setChildren, setText } from '../dom.ts'
import type { PanelState } from '../store.ts'

export type Flows = { el: HTMLElement; update(state: PanelState, now: number): void }

type Navigate = (target: NavigateTarget) => void
type Bots = ReadonlyMap<string, Bot>

export function createFlows(document: Document, navigate: Navigate): Flows {
  const list = element(document, 'ul', { className: 'rows flow-list', attributes: { role: 'list' } })
  const el = element(document, 'div', { className: 'flows' }, [list])
  const mailOf = keyed(() => createMail(document, navigate))

  function draw({ bots, flows }: Snapshot, now: number) {
    const byId: Bots = new Map(bots.map((b) => [b.id, b]))
    const mails = mailOf(flows.map((f) => f.id))
    for (const [i, flow] of flows.entries()) mails[i].update(flow, byId, now)
    setChildren(list, mails.map((mail) => mail.el))
  }

  return {
    el,
    update({ snapshot }, now) {
      if (snapshot !== null) draw(snapshot, now)
    },
  }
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
