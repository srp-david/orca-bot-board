// Items of one job spread over several bots (docs/design.md 6.6). Pure: no Node modules, no clock.
// Only evidence that holds for any bots is used: nothing here knows what a bot is called or what it is for.
import type { CorrelationConfidence, Flow, Item } from '../protocol.ts'

/** An item's links, the surest first; `confidence` has every uid in `related`. */
export type Correlation = { related: string[]; confidence: Record<string, CorrelationConfidence> }

const RANK: Record<CorrelationConfidence, number> = { high: 0, medium: 1, low: 2 }

type Link = (a: Item, b: Item) => void

/** The links of each item that has any, by uid. */
export function correlateItems(items: readonly Item[], flows: readonly Flow[]): Map<string, Correlation> {
  const links = new Map<string, Map<string, CorrelationConfidence>>()
  const linkAs = (confidence: CorrelationConfidence): Link => (a, b) => {
    if (a.uid === b.uid) return
    for (const [from, to] of [[a.uid, b.uid], [b.uid, a.uid]] as const) {
      const others = links.get(from) ?? new Map<string, CorrelationConfidence>()
      links.set(from, others)
      const known = others.get(to)
      if (known === undefined || RANK[confidence] < RANK[known]) others.set(to, confidence)
    }
  }

  linkSameRef(items, 'pr', (ref) => ref.trim().toLowerCase(), linkAs('high'))
  linkSameRef(items, 'dispatch', (ref) => ref.trim(), linkAs('high'))

  return new Map([...links].map(([uid, others]) => [uid, correlationOf(others)]))
}

function correlationOf(others: ReadonlyMap<string, CorrelationConfidence>): Correlation {
  const sorted = [...others].sort(([a, x], [b, y]) => RANK[x] - RANK[y] || (a < b ? -1 : a > b ? 1 : 0))
  return { related: sorted.map(([uid]) => uid), confidence: Object.fromEntries(sorted) }
}

function linkSameRef(items: readonly Item[], kind: Item['links'][number]['kind'], normalize: (ref: string) => string, link: Link): void {
  const itemsOfRef = new Map<string, Item[]>()
  for (const item of items) {
    const refs = new Set(item.links.filter((l) => l.kind === kind).map((l) => normalize(l.ref)))
    refs.delete('')
    for (const ref of refs) addTo(itemsOfRef, ref, item)
  }
  for (const those of itemsOfRef.values()) {
    for (const [i, a] of those.entries()) for (const b of those.slice(i + 1)) link(a, b)
  }
}

function addTo<K>(groups: Map<K, Item[]>, key: K, item: Item): void {
  const group = groups.get(key)
  if (group === undefined) groups.set(key, [item])
  else group.push(item)
}
