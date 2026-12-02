// Dragging on the board with pointer events (docs/design.md 7.2; ADR 0001 F8): following the pointer,
// and what a drop at a point means.
import type { BoardView, Layout, LayoutOp } from '../board/layout.ts'
import type { LayoutNode, LayoutSection, NarrowLayoutResult } from '../shared/auto-layout.ts'
import { descendantsOf, isUnplaced, outlineOf, slotOp, type Slot } from './views/board-ops.ts'

export type Point = { x: number; y: number }

export type DragSource = { kind: 'bot'; botId: string } | { kind: 'group'; groupId: string }

/** What is drawn, and the layout it was drawn from. Points are from its upper left corner. */
export type DropScene = { result: NarrowLayoutResult; view: BoardView; layout: Layout }

type Box = { x: number; y: number; width: number; height: number }

export type DropMark = ({ kind: 'line' | 'box' } & Box) | { kind: 'strip' }

export type Drop = { op: LayoutOp; mark: DropMark }

/** The strip under the board, for a board that has no "no group" section to drop on. */
export const STRIP_HEIGHT = 36
const DRAG_DISTANCE = 4
/** This much of a box, at its upper and lower end, belongs to the gap there. */
const EDGE_PART = 0.25
const HALF_GAP = 4
const LINE_HEIGHT = 2
const OUTSIDE_GROUPS = 28

/** The bots a drop on is not possible. */
export function refusesDrop(source: DragSource, view: BoardView): ReadonlySet<string> {
  const unplaced = view.unplaced.map((u) => u.botId)
  if (source.kind === 'bot') return new Set([...descendantsOf(view, source.botId), ...unplaced])
  const placed = [...view.groups.flatMap((g) => g.roots), ...view.ungrouped].flatMap((root) => descendantsOf(view, root.botId))
  return new Set([...placed, ...unplaced])
}

export function hasStrip({ sections }: NarrowLayoutResult): boolean {
  return !sections.some((s) => s.kind === 'ungrouped' || s.kind === 'isolated')
}

export function dropAt(source: DragSource, point: Point, scene: DropScene): Drop | null {
  if (point.x < 0 || point.x > scene.result.width || point.y < 0) return null
  return source.kind === 'bot' ? botDropAt(source, point, scene) : groupDropAt(source.groupId, point, scene)
}

function botDropAt(source: DragSource & { kind: 'bot' }, point: Point, { result, view, layout }: DropScene): Drop | null {
  const { botId } = source
  const outline = outlineOf(result)
  if (!outline.has(botId) && !isUnplaced(view, botId)) return null
  const refused = refusesDrop(source, view)

  function drop(slot: Slot, mark: DropMark): Drop | null {
    if (slot.parentId !== null && refused.has(slot.parentId)) return null
    const own = outline.get(botId)
    if (own !== undefined && slot.before !== undefined && own.parentId === slot.parentId && own.groupId === slot.groupId) {
      const next = own.siblings[own.siblings.indexOf(botId) + 1] ?? null
      if (slot.before === botId || slot.before === next) return null
    }
    return { op: slotOp(botId, slot, view, layout), mark }
  }

  if (point.y >= result.height) {
    const onStrip = hasStrip(result) && point.y < result.height + STRIP_HEIGHT
    return onStrip ? drop({ parentId: null, groupId: null }, { kind: 'strip' }) : null
  }
  const section = result.sections.find((s) => point.y >= s.y && point.y < s.y + s.height)
  if (section === undefined || section.kind === 'unplaced') return null
  const groupId = section.kind === 'group' ? section.id : null
  const node = nodeNear(section, point)
  if (node === null || point.y < section.y + section.headerHeight - HALF_GAP) {
    return drop({ parentId: null, groupId }, { kind: 'box', x: 0, y: section.y, width: result.width, height: Math.max(section.headerHeight, LINE_HEIGHT) })
  }

  const place = outline.get(node.botId)
  if (place === undefined) return null
  const { x, y, width, height } = node
  const part = (point.y - y) / height
  const line = (lineY: number, of: Box): DropMark => ({ kind: 'line', x: of.x, y: lineY - LINE_HEIGHT / 2, width: of.width, height: LINE_HEIGHT })
  if (part < EDGE_PART) return drop({ ...place, before: node.botId }, line(y - HALF_GAP, node))
  if (part <= 1 - EDGE_PART) return drop({ parentId: node.botId, groupId: null }, { kind: 'box', x, y, width, height })
  const firstChild = section.nodes.find((n) => outline.get(n.botId)?.parentId === node.botId)
  if (firstChild !== undefined) return drop({ parentId: node.botId, groupId: null, before: firstChild.botId }, line(firstChild.y - HALF_GAP, firstChild))
  return drop({ ...place, before: place.siblings[place.siblings.indexOf(node.botId) + 1] ?? null }, line(y + height + HALF_GAP, node))
}

/** The bot of the row at that height, or of the last row above it; of two on a row the one on that side. */
function nodeNear({ nodes }: LayoutSection, point: Point): LayoutNode | null {
  const row = nodes.filter((n) => n.y - HALF_GAP <= point.y)
  const y = row.length === 0 ? nodes[0]?.y : Math.max(...row.map((n) => n.y))
  const [left, right] = nodes.filter((n) => n.y === y)
  if (right === undefined) return left ?? null
  return point.x < (left.x + left.width + right.x) / 2 ? left : right
}

function groupDropAt(groupId: string, point: Point, { result }: DropScene): Drop | null {
  const groups = result.sections.filter((s) => s.kind === 'group')
  const own = groups.findIndex((s) => s.id === groupId)
  const last = groups.at(-1)
  if (own === -1 || last === undefined || point.y > last.y + last.height + OUTSIDE_GROUPS) return null
  const others = groups.filter((s) => s.id !== groupId)
  const index = others.filter((s) => s.y + s.height / 2 < point.y).length
  if (index === own) return null
  const next = others[index]
  const y = next === undefined ? last.y + last.height : next.y
  return { op: { kind: 'groupMove', groupId, index }, mark: { kind: 'line', x: 0, y: y - LINE_HEIGHT / 2, width: result.width, height: LINE_HEIGHT } }
}

export type PointerDragEvents<S> = {
  enabled(): boolean
  started(source: S): void
  moved(source: S, at: Point): void
  dropped(source: S, at: Point): void
  /** After a drop too. */
  ended(source: S): void
  /** Pressed and let go without moving. */
  tapped(source: S): void
}

export type PointerDrag<S> = {
  attach(handle: HTMLElement, source: S): void
  dragging(): boolean
  /** False when there was nothing to cancel. */
  cancel(): boolean
  /** A handle taken out of the page, also to be put back, has lost the pointer, and only the document is told. */
  cancelIfLost(): void
}

/** Points are those of the events: from the window's upper left corner. */
export function createPointerDrag<S>(on: PointerDragEvents<S>): PointerDrag<S> {
  type Press = { source: S; handle: HTMLElement; pointerId: number; from: Point; dragging: boolean }
  let press: Press | null = null

  function letGo(): Press | null {
    const last = press
    press = null
    last?.handle.releasePointerCapture?.(last.pointerId)
    return last
  }

  function cancel(): boolean {
    const last = letGo()
    if (last?.dragging) on.ended(last.source)
    return last !== null
  }

  const pointOf = (event: PointerEvent): Point => ({ x: event.clientX, y: event.clientY })

  return {
    attach(handle, source) {
      const ours = (event: PointerEvent) => (press?.handle === handle && press.pointerId === event.pointerId ? press : null)
      handle.addEventListener('pointerdown', (event) => {
        if (press !== null || !on.enabled() || (event.pointerType === 'mouse' && event.button !== 0)) return
        press = { source, handle, pointerId: event.pointerId, from: pointOf(event), dragging: false }
        handle.setPointerCapture?.(event.pointerId)
      })
      handle.addEventListener('pointermove', (event) => {
        const mine = ours(event)
        if (mine === null) return
        const at = pointOf(event)
        if (!mine.dragging) {
          if (Math.hypot(at.x - mine.from.x, at.y - mine.from.y) < DRAG_DISTANCE) return
          mine.dragging = true
          on.started(source)
        }
        on.moved(source, at)
      })
      handle.addEventListener('pointerup', (event) => {
        if (ours(event) === null) return
        const last = letGo()
        if (!last?.dragging) return on.tapped(source)
        on.dropped(source, pointOf(event))
        on.ended(source)
      })
      for (const type of ['pointercancel', 'lostpointercapture'] as const) {
        handle.addEventListener(type, (event) => {
          if (ours(event) !== null) cancel()
        })
      }
    },
    dragging: () => press?.dragging ?? false,
    cancel,
    cancelIfLost() {
      if (press?.handle.hasPointerCapture?.(press.pointerId) === false) cancel()
    },
  }
}
