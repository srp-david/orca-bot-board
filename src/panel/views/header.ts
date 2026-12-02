// Tabs, refresh and update time, and the quiet line under them (docs/design.md 3, 11).
import { duration, t, timeAgo } from '../../shared/i18n/index.ts'
import { button, element, setAttribute, setText } from '../dom.ts'
import { TABS, headerNotice, updatedView, type Notice, type PanelState, type Tab, type Updated } from '../store.ts'

export const tabId = (tab: Tab) => `tab-${tab}`
export const tabPanelId = (tab: Tab) => `panel-${tab}`

export type HeaderActions = { selectTab(tab: Tab): void; refresh(): void }

export type Header = { el: HTMLElement; update(state: PanelState, now: number): void }

export function createHeader(document: Document, actions: HeaderActions): Header {
  const tabs = TABS.map((tab, index) => {
    const label = element(document, 'span', { className: 'tab-label' })
    const badge = element(document, 'span', { className: 'badge' })
    const el = button(
      document,
      { className: 'tab', id: tabId(tab), attributes: { role: 'tab', 'aria-controls': tabPanelId(tab) } },
      [label, badge],
      () => actions.selectTab(tab),
    )
    el.addEventListener('keydown', (event) => {
      const to = tabForKey(event.key, index)
      if (to === null) return
      event.preventDefault()
      actions.selectTab(TABS[to])
      tabs[to].el.focus()
    })
    return { tab, el, label, badge }
  })
  const tablist = element(document, 'div', { className: 'tabs', attributes: { role: 'tablist' } }, tabs.map(({ el }) => el))

  const refresh = button(document, { className: 'refresh', text: '⟳' }, [], () => actions.refresh())
  const updated = element(document, 'span', { className: 'updated' })
  const tools = element(document, 'div', { className: 'tools' }, [refresh, updated])

  const notice = element(document, 'p', { className: 'notice', attributes: { role: 'status' } })
  const bar = element(document, 'div', { className: 'bar' }, [tablist, tools])
  const el = element(document, 'header', { className: 'header' }, [bar, notice])

  return {
    el,
    update(state, now) {
      setAttribute(tablist, 'aria-label', t('tab.label'))
      for (const { tab, el, label, badge } of tabs) {
        const selected = state.ui.tab === tab
        const count = tab === 'decisions' ? (state.snapshot?.score.needsYou ?? 0) : 0
        setText(label, t(`tab.${tab}`))
        setText(badge, String(count))
        badge.hidden = count === 0
        setAttribute(el, 'aria-label', count > 0 ? t('score.needsYouName', { count }) : null)
        setAttribute(el, 'aria-selected', String(selected))
        el.tabIndex = selected ? 0 : -1
      }
      setAttribute(refresh, 'aria-label', t('refresh.button'))
      setText(updated, updatedText(updatedView(state, now)))
      const line = headerNotice(state, now)
      setText(notice, line === null ? '' : noticeText(line))
      notice.hidden = line === null
    },
  }
}

function tabForKey(key: string, index: number): number | null {
  switch (key) {
    case 'ArrowRight': return (index + 1) % TABS.length
    case 'ArrowLeft': return (index + TABS.length - 1) % TABS.length
    case 'Home': return 0
    case 'End': return TABS.length - 1
    default: return null
  }
}

function updatedText(updated: Updated): string {
  switch (updated.kind) {
    case 'justRead': return t('refresh.justRead')
    case 'progress': return t('refresh.progress', { done: updated.done, total: updated.total })
    case 'unread': return t('refresh.unread')
    case 'ago': return timeAgo(updated.ms)
  }
}

function noticeText(notice: Notice): string {
  return notice.kind === 'source'
    ? t('notice.source', { source: t(`source.${notice.source}`), duration: duration(notice.forMs) })
    : t(`notice.${notice.kind}`)
}
