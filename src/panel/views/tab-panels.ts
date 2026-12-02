import { t } from '../../shared/i18n/index.ts'
import { button, element, setAttribute, setText } from '../dom.ts'
import { TABS, type BoardFilter, type PanelState, type Tab } from '../store.ts'
import { createBoard, type BoardActions } from './board.ts'
import type { Decisions } from './decisions.ts'
import { createFlows } from './flows.ts'
import { tabId, tabPanelId } from './header.ts'

export type TabPanelActions = BoardActions & { clearFilter(): void }

export type TabPanels = { els: HTMLElement[]; update(state: PanelState, now: number): void }

export function createTabPanels(document: Document, actions: TabPanelActions, decisions: Decisions): TabPanels {
  const boardSummary = element(document, 'p', { className: 'summary' })
  const flows = createFlows(document, actions.navigate)
  const contents: Record<Tab, HTMLElement> = { decisions: decisions.el, board: boardSummary, flows: flows.el }
  const panels = TABS.map((tab) => {
    const attributes = { role: 'tabpanel', 'aria-labelledby': tabId(tab) }
    const el = element(document, 'section', { className: 'tab-panel', id: tabPanelId(tab), attributes }, [contents[tab]])
    el.tabIndex = 0
    return { tab, el }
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
  boardPanel.el.addEventListener('keydown', (event) => board.keydown(event))
  let reconciled: PanelState['snapshot'] = null

  return {
    els: panels.map(({ el }) => el),
    update(state, now) {
      decisions.update(state, now)
      for (const { tab, el } of panels) el.hidden = state.ui.tab !== tab
      const summaryLine = boardSummaryText(state)
      setText(boardSummary, summaryLine)
      boardSummary.hidden = summaryLine === ''
      filter.hidden = state.boardFilter === null || state.ui.boardView !== 'list'
      setText(filterText, state.boardFilter === null ? '' : filterLabel(state.boardFilter))
      setAttribute(clear, 'aria-label', t('filter.clear'))
      if (state.snapshot !== null && state.snapshot !== reconciled) {
        reconciled = state.snapshot
        flows.reconcile(state.snapshot)
      }
      if (state.ui.tab === 'board') board.update(state, now)
      if (state.ui.tab === 'flows') flows.update(state, now)
    },
  }
}

function filterLabel(filter: NonNullable<BoardFilter>): string {
  return filter.kind === 'provider' ? t('filter.provider', { provider: filter.provider }) : t(`filter.${filter.kind}`)
}

function boardSummaryText({ snapshot }: PanelState): string {
  if (snapshot === null) return t('score.loading')
  return snapshot.bots.length === 0 ? t('board.empty') : ''
}
