// Items of one job spread over several bots (docs/design.md 6.6). Pure: no Node modules, no clock.
// Only evidence that holds for any bots is used: nothing here knows what a bot is called or what it is for.
import type { CorrelationConfidence, Flow, Item } from '../protocol.ts'

/** An item's links, the surest first; `confidence` has every uid in `related`. */
export type Correlation = { related: string[]; confidence: Record<string, CorrelationConfidence> }

const MADE_WITHIN_MS = 120_000

const NAMED_IN_TITLE = /(?:^|[^\w])#(\d+)\b|\bitem\s+(\d+)\b/gi

const RANK: Record<CorrelationConfidence, number> = { high: 0, medium: 1, low: 2 }

type Link = (a: Item, b: Item) => void

/** `fullTitles` are the titles before they were cut, where a number is still whole; an item without one is read by its own title. */
export function correlateItems(
  items: readonly Item[],
  flows: readonly Flow[],
  fullTitles?: ReadonlyMap<Item, string>,
): Map<string, Correlation> {
  const links = new Map<string, Map<string, CorrelationConfidence>>()
  // Evidence is read the surest first, so a pair keeps the first confidence it gets.
  const linkAs = (confidence: CorrelationConfidence): Link => (a, b) => {
    if (a.uid === b.uid) return
    for (const [from, to] of [[a.uid, b.uid], [b.uid, a.uid]] as const) {
      const others = links.get(from) ?? new Map<string, CorrelationConfidence>()
      links.set(from, others)
      if (!others.has(to)) others.set(to, confidence)
    }
  }

  linkSameRef(items, 'pr', (ref) => ref.trim().toLowerCase(), linkAs('high'))
  linkSameRef(items, 'dispatch', (ref) => ref.trim(), linkAs('high'))
  linkMadeFor(items, linkAs('medium'))
  linkNamedTogether(items, flows, linkAs('medium'))
  linkNamedInTitle(items, fullTitles, linkAs('low'))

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

/** A bot that makes an item for another one does so in the course of an item of its own chats. */
function linkMadeFor(items: readonly Item[], link: Link): void {
  const inChats = byBot(items.filter((i) => i.chat.id !== ''))
  for (const made of items) {
    if (made.madeByBotId === null || made.madeByBotId === made.botId || made.createdAt <= 0) continue
    const isNear = (at: number) => at > 0 && Math.abs(made.createdAt - at) <= MADE_WITHIN_MS
    for (const own of inChats.get(made.madeByBotId) ?? []) {
      if (isNear(own.createdAt) || isNear(own.lastActivityAt)) link(made, own)
    }
  }
}

/**
 * Two numbers in one mail. A number says which item it is only among the items of the bots the mail
 * goes between; with no bot there, only when a single item has it.
 */
function linkNamedTogether(items: readonly Item[], flows: readonly Flow[], link: Link): void {
  const itemsOfNumber = byNumber(items)
  for (const { from, to, itemNumbers } of flows) {
    const botIds = [from, to].flatMap((party) => (party.kind === 'bot' ? [party.botId] : []))
    const named = [...new Set(itemNumbers)].map((number) => {
      const those = itemsOfNumber.get(number) ?? []
      if (botIds.length > 0) return those.filter((i) => botIds.includes(i.botId))
      return new Set(those.map((i) => i.uid)).size === 1 ? those : []
    })
    for (const [i, those] of named.entries()) {
      const others = named.slice(i + 1).flat()
      for (const a of those) for (const b of others) link(a, b)
    }
  }
}

function linkNamedInTitle(items: readonly Item[], fullTitles: ReadonlyMap<Item, string> | undefined, link: Link): void {
  const itemsOfNumber = byNumber(items)
  for (const item of items) {
    const title = fullTitles?.get(item) ?? item.title
    for (const [, afterHash, afterWord] of title.matchAll(NAMED_IN_TITLE)) {
      const number = Number(afterHash ?? afterWord)
      if (number <= 0 || number === item.number) continue
      for (const named of itemsOfNumber.get(number) ?? []) link(item, named)
    }
  }
}

function byNumber(items: readonly Item[]): Map<number, Item[]> {
  const groups = new Map<number, Item[]>()
  for (const item of items) addTo(groups, item.number, item)
  return groups
}

function byBot(items: readonly Item[]): Map<string, Item[]> {
  const groups = new Map<string, Item[]>()
  for (const item of items) addTo(groups, item.botId, item)
  return groups
}

function addTo<K>(groups: Map<K, Item[]>, key: K, item: Item): void {
  const group = groups.get(key)
  if (group === undefined) groups.set(key, [item])
  else group.push(item)
}
