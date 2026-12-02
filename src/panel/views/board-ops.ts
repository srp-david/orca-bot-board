// The layout edit that puts a bot or a group where the person wants it, by drag, menu or key
// (docs/design.md 7.2).
import type { BoardNode, BoardView, Layout, LayoutOp } from '../../board/layout.ts'
import type { BoardLayoutResult } from '../../shared/auto-layout.ts'
import { bucketOf } from '../board-edit.ts'

/** Where a drawn bot stands: `siblings` as drawn, itself among them. */
export type Place = { parentId: string | null; groupId: string | null; siblings: readonly string[] }

export type Outline = ReadonlyMap<string, Place>

/** Where a bot is to go. `beside`: the sibling, and which side of it; without it, at the end. */
export type Slot = { parentId: string | null; groupId: string | null; beside?: { botId: string; side: 'before' | 'after' } }

export function outlineOf({ sections, primaryEdges }: BoardLayoutResult): Outline {
  const parentOf = new Map(primaryEdges.map((e) => [e.to, e.from]))
  const siblingsOf = new Map<string, string[]>()
  const outline = new Map<string, Place>()
  for (const { kind, id, nodes } of sections) {
    if (kind === 'unplaced') continue
    for (const { botId } of nodes) {
      const parentId = parentOf.get(botId) ?? null
      const groupId = parentId === null && kind === 'group' ? id : null
      const key = `${parentId} ${groupId}`
      const siblings = siblingsOf.get(key) ?? []
      siblingsOf.set(key, siblings)
      siblings.push(botId)
      outline.set(botId, { parentId, groupId, siblings })
    }
  }
  return outline
}

function placedRoots({ groups, ungrouped }: BoardView): BoardNode[] {
  return [...groups.flatMap((g) => g.roots), ...ungrouped]
}

function selfAndDescendants(node: BoardNode): string[] {
  return [node.botId, ...node.children.flatMap(selfAndDescendants)]
}

function nodeOf(nodes: readonly BoardNode[], botId: string): BoardNode | null {
  for (const node of nodes) {
    const found = node.botId === botId ? node : nodeOf(node.children, botId)
    if (found !== null) return found
  }
  return null
}

export function isUnplaced(view: BoardView, botId: string): boolean {
  return view.unplaced.some((u) => u.botId === botId)
}

export function selfAndDescendantsOf(view: BoardView, botId: string): string[] {
  const node = nodeOf(placedRoots(view), botId)
  return node === null ? [botId] : selfAndDescendants(node)
}

export function parentsFor(view: BoardView, botId: string): string[] {
  const own = new Set(selfAndDescendantsOf(view, botId))
  return placedRoots(view).flatMap(selfAndDescendants).filter((id) => !own.has(id))
}

/** The order `applyEdit` counts an index in: the stored one, or of an automatic board the one it would store. */
function storedSiblings(view: BoardView, layout: Layout, { parentId, groupId }: Slot): string[] {
  if (view.mode === 'manual') return bucketOf(layout.bots, parentId, groupId)
  const nodes = parentId === null ? view.ungrouped : (nodeOf(view.ungrouped, parentId)?.children ?? [])
  return nodes.map((node) => node.botId)
}

export function slotOp(botId: string, slot: Slot, view: BoardView, layout: Layout): LayoutOp {
  const { parentId, groupId, beside } = slot
  const position: { index?: number } = {}
  if (beside !== undefined) {
    const siblings = storedSiblings(view, layout, slot).filter((id) => id !== botId)
    const index = siblings.indexOf(beside.botId)
    position.index = index === -1 ? siblings.length : index + (beside.side === 'after' ? 1 : 0)
  }
  if (isUnplaced(view, botId)) {
    const target = parentId === null ? ({ kind: 'group', groupId } as const) : ({ kind: 'parent', parentId } as const)
    return { kind: 'place', botId, target, ...position }
  }
  return parentId === null ? { kind: 'setGroup', botId, groupId, ...position } : { kind: 'setParent', botId, parentId, ...position }
}

export function stepOp(botId: string, step: -1 | 1, outline: Outline, view: BoardView, layout: Layout): LayoutOp | null {
  const place = outline.get(botId)
  if (place === undefined) return null
  const { siblings, parentId, groupId } = place
  const other = siblings[siblings.indexOf(botId) + step]
  if (other === undefined) return null
  return slotOp(botId, { parentId, groupId, beside: { botId: other, side: step === -1 ? 'before' : 'after' } }, view, layout)
}

export function groupStepOp(groupId: string, step: -1 | 1, { groups }: BoardView): LayoutOp | null {
  const index = groups.findIndex((g) => g.id === groupId) + step
  return groups[index] === undefined || groups[index - step].id !== groupId ? null : { kind: 'groupMove', groupId, index }
}
