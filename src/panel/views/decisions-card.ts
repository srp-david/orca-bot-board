import type { Item } from '../../protocol.ts'
import { element, setText } from '../dom.ts'

export type Card = { el: HTMLElement; update(item: Item): void }

export function createCard(document: Document): Card {
  const asked = element(document, 'p', { className: 'decision-question' })
  const el = element(document, 'article', { className: 'decision-card' }, [asked])
  return {
    el,
    update(item) {
      setText(asked, item.title)
    },
  }
}
