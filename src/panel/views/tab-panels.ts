import { t } from '../../shared/i18n/index.ts'
import { button, element, setAttribute, setText } from '../dom.ts'
import { TABS, type BoardFilter, type PanelState, type Tab } from '../store.ts'
import { createBoard, type BoardActions } from './board.ts'
import type { Decisions } from './decisions.ts'
import { tabId, tabPanelId } from './header.ts'

export type TabPanelActions = BoardActions & { clearFilter(): void }

export type TabPanels = { els: HTMLElement[]; update(state: PanelState, now: number): void }

export function createTabPanels(document: Document, actions: TabPanelActions, decisions: Decisions): TabPanels {
  const panels = TABS.map((tab) => {
    const summary = element(document, 'p', { className: 'summary' })
    const note = element(document, 'p', { className: 'note' })
    const attributes = { role: 'tabpanel', 'aria-labelledby': tabId(tab) }
    const el = element(document, 'section', { className: 'tab-panel', id: tabPanelId(tab), attributes }, tab === 'decisions' ? [decisions.el] : [summary, note])
    el.tabIndex = 0
    return { tab, el, summary, note }
  })
  const boardPanel = panels[TABS.indexOf('board')]

  const filterText = element(document, 'span', { className: 'filter-chip' })
  const clear = button(document, { className: 'filter-clear', text: '✕' }, [], () => {
    actions.clearFilter()
    boardPanel.el.focus()
  })
  const filter = element(document, 'div', { className: 'filter' }, [filterText, clear])
  const board = createBoard(document, actions)
  boardPanel.el.append(filter, board.el)

  return {
    els: panels.map(({ el }) => el),
    update(state, now) {
      decisions.update(state, now)
      for (const { tab, el, summary, note } of panels) {
        el.hidden = state.ui.tab !== tab
        if (tab === 'decisions') continue
        const summaryLine = summaryText(tab, state)
        setText(summary, summaryLine)
        summary.hidden = summaryLine === ''
        setText(note, t('panel.notReady', { name: t(`tab.${tab}`) }))
        note.hidden = tab === 'board'
      }
      filter.hidden = state.boardFilter === null || state.ui.boardView !== 'list'
      setText(filterText, state.boardFilter === null ? '' : filterLabel(state.boardFilter))
      setAttribute(clear, 'aria-label', t('filter.clear'))
      if (state.ui.tab === 'board') board.update(state, now)
    },
  }
}

function filterLabel(filter: NonNullable<BoardFilter>): string {
  return filter.kind === 'provider' ? t('filter.provider', { provider: filter.provider }) : t(`filter.${filter.kind}`)
}

function summaryText(tab: Exclude<Tab, 'decisions'>, { snapshot }: PanelState): string {
  if (snapshot === null) return t('score.loading')
  switch (tab) {
    case 'board':
      return snapshot.bots.length === 0 ? t('board.empty') : ''
    case 'flows': {
      const count = snapshot.flows.length
      return count === 0 ? t('flows.empty') : t('flows.summary', { count })
    }
  }
}
