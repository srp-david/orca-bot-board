// An agent's or a worker's line; pressing it goes there (docs/design.md 3.3, 10).
import type { NavigateTarget } from '../../navigate.ts'
import type { Agent } from '../../protocol.ts'
import { t } from '../../shared/i18n/index.ts'
import { button, element, setAttribute, setText } from '../dom.ts'

export type AgentLine = { el: HTMLElement; update(agent: Agent): void }

const GLYPHS: Record<Agent['state'], string> = { working: '▶', blocked: '!', waiting: '…', done: '✓', failed: '✕', unknown: '·' }

export function createAgentLine(document: Document, key: string, navigate: (target: NavigateTarget) => void): AgentLine {
  const span = (className: string) => element(document, 'span', { className })
  const glyph = element(document, 'span', { className: 'agent-glyph', attributes: { 'aria-hidden': 'true' } })
  const state = span('agent-state')
  const kind = span('agent-kind')
  const provider = span('agent-provider')
  const title = span('agent-title')
  const workspace = span('agent-workspace')
  const go = span('visually-hidden')
  const line = button(document, { className: 'agent' }, [glyph, state, kind, provider, title, workspace, go], () => navigate({ kind: 'agent', key }))
  return {
    el: element(document, 'li', { className: 'card-line' }, [line]),
    update(agent) {
      setText(glyph, GLYPHS[agent.state])
      setText(state, t(`agent.state.${agent.state}`))
      setText(kind, t(`agent.kind.${agent.kind}`))
      setText(provider, agent.provider)
      setText(title, agent.title)
      setText(workspace, agent.workspace)
      setText(go, t('agent.go'))
      setAttribute(line, 'data-state', agent.state)
    },
  }
}
