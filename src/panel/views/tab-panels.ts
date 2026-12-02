// What each tab shows until its own view is there: a summary, and on the board the scoreboard's filter.
import { t } from '../../shared/i18n/index.ts'
import { button, element, setAttribute, setText } from '../dom.ts'
import { TABS, type BoardFilter, type PanelState, type Tab } from '../store.ts'
import { tabId, tabPanelId } from './header.ts'

export type TabPanels = { els: HTMLElement[]; update(state: PanelState): void }

export function createTabPanels(document: Document, clearFilter: () => void): TabPanels {
  const panels = TABS.map((tab) => {
    const summary = element(document, 'p', { className: 'summary' })
    const note = element(document, 'p', { className: 'note' })
    const attributes = { role: 'tabpanel', 'aria-labelledby': tabId(tab) }
    const el = element(document, 'section', { className: 'tab-panel', id: tabPanelId(tab), attributes }, [summary, note])
    el.tabIndex = 0
    return { tab, el, summary, note }
  })
  const board = panels[TABS.indexOf('board')]

  const filterText = element(document, 'span', { className: 'filter-chip' })
  const clear = button(document, { className: 'filter-clear', text: '✕' }, [], () => {
    clearFilter()
    board.el.focus()
  })
  const filter = element(document, 'div', { className: 'filter' }, [filterText, clear])
  board.el.append(filter)

  return {
    els: panels.map(({ el }) => el),
    update(state) {
      for (const { tab, el, summary, note } of panels) {
        el.hidden = state.ui.tab !== tab
        setText(summary, summaryText(tab, state))
        setText(note, t('panel.notReady', { name: t(`tab.${tab}`) }))
      }
      filter.hidden = state.boardFilter === null
      setText(filterText, state.boardFilter === null ? '' : filterLabel(state.boardFilter))
      setAttribute(clear, 'aria-label', t('filter.clear'))
    },
  }
}

function filterLabel(filter: NonNullable<BoardFilter>): string {
  return filter.kind === 'provider' ? t('filter.provider', { provider: filter.provider }) : t(`filter.${filter.kind}`)
}

function summaryText(tab: Tab, { snapshot, ui }: PanelState): string {
  if (snapshot === null) return t('score.loading')
  switch (tab) {
    case 'decisions': {
      const count = snapshot.score.needsYou
      return count === 0 ? t('decisions.empty') : t('decisions.summary', { count })
    }
    case 'board': {
      const count = snapshot.bots.length
      return count === 0 ? t('board.empty') : t('board.summary', { count, view: t(`board.${ui.boardView}`) })
    }
    case 'flows': {
      const count = snapshot.flows.length
      return count === 0 ? t('flows.empty') : t('flows.summary', { count })
    }
  }
}
