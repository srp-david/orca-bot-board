// The numbers at the top; pressing one shows what it counts (docs/design.md 3.1).
import type { Score, Signal } from '../../protocol.ts'
import { t } from '../../shared/i18n/index.ts'
import { button, element, setAttribute, setText } from '../dom.ts'
import { busyProviders, type PanelState, type ScoreTarget } from '../store.ts'
import { rulesText } from './decisions-signals.ts'

type Cell = 'working' | 'needsYou' | 'blocked' | 'failed'

const GLYPHS: Record<Cell, string> = { working: '▶', needsYou: '?', blocked: '!', failed: '✕' }
/** The signals behind a number that is a guess (design 6.5). */
const SIGNALS: Partial<Record<Cell, readonly Signal['kind'][]>> = {
  blocked: ['blocked-agent'],
  failed: ['failed-automation', 'failed-worker'],
}
const PROVIDER_GLYPH = '●'

export type Scoreboard = { el: HTMLElement; update(state: PanelState): void }

export function createScoreboard(document: Document, pick: (target: ScoreTarget) => void): Scoreboard {
  const cells = {
    working: createCell('working'),
    needsYou: createCell('needsYou'),
    blocked: createCell('blocked'),
    failed: createCell('failed'),
  }
  const providers = element(document, 'span', { className: 'score-providers' })
  const numbers = element(document, 'div', { className: 'score-numbers' }, [
    cells.working.el, providers, cells.needsYou.el, cells.blocked.el, cells.failed.el,
  ])
  const loading = element(document, 'p', { className: 'score-loading' })
  const el = element(document, 'section', { className: 'scoreboard' }, [loading, numbers])
  const byProvider = new Map<string, ReturnType<typeof createProvider>>()

  function createCell(kind: Cell) {
    const count = element(document, 'span', { className: 'score-count' })
    const label = element(document, 'span', { className: 'score-label' })
    const glyph = element(document, 'span', { className: 'score-glyph', text: GLYPHS[kind] })
    const el = button(document, { className: `score score-${kind}` }, [glyph, count, label], () => pick({ kind }))
    return {
      el,
      update(value: number) {
        setText(count, String(value))
        setText(label, t(`score.${kind}`))
        setAttribute(el, 'aria-label', t(`score.${kind}Name`, { count: value }))
        setAttribute(el, 'title', rulesText((SIGNALS[kind] ?? []).map((kind) => ({ kind }))) || null)
        setAttribute(el, 'data-zero', value === 0 ? '' : null)
      },
    }
  }

  // A provider's name comes from outside, so it goes in as text, never in an attribute (design 12.3).
  function createProvider(provider: string) {
    const attributes = { 'aria-hidden': 'true' }
    const glyph = element(document, 'span', { className: 'score-glyph', text: PROVIDER_GLYPH, attributes })
    const label = element(document, 'span', { className: 'score-label', text: provider, attributes })
    const count = element(document, 'span', { className: 'score-count', attributes })
    const name = element(document, 'span', { className: 'visually-hidden' })
    const el = button(document, { className: 'score score-provider' }, [glyph, label, count, name], () =>
      pick({ kind: 'provider', provider }),
    )
    return {
      el,
      update(value: number) {
        setText(count, String(value))
        setText(name, t('score.providerName', { provider, count: value }))
      },
    }
  }

  function updateProviders(score: Score) {
    const busy = busyProviders(score)
    for (const [provider, shown] of byProvider) {
      if (busy.some((b) => b.provider === provider)) continue
      shown.el.remove()
      byProvider.delete(provider)
    }
    const order = busy.map(({ provider, count }) => {
      const shown = byProvider.get(provider) ?? createProvider(provider)
      byProvider.set(provider, shown)
      shown.update(count)
      return shown.el
    })
    if (order.some((node, i) => providers.children[i] !== node)) providers.append(...order)
  }

  return {
    el,
    update({ snapshot }) {
      setAttribute(el, 'aria-label', t('score.label'))
      setText(loading, t('score.loading'))
      loading.hidden = snapshot !== null
      numbers.hidden = snapshot === null
      if (snapshot === null) return
      const { score } = snapshot
      cells.working.update(score.working)
      cells.needsYou.update(score.needsYou)
      cells.blocked.update(score.blocked)
      cells.failed.update(score.failed)
      updateProviders(score)
    },
  }
}
