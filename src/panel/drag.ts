// Dragging on the board with pointer events (docs/design.md 7.2; ADR 0001 F8): following the pointer,
// and what a drop at a point means.
import type { BoardView, Layout, LayoutOp } from '../board/layout.ts'
import { COL_GAP, type BoardLayoutResult, type LayoutNode, type LayoutSection } from '../shared/auto-layout.ts'
import { selfAndDescendantsOf, isUnplaced, outlineOf, slotOp, type Slot } from './views/board-ops.ts'

export type Point = { x: number; y: number }

export type DragSource = { kind: 'bot'; botId: string } | { kind: 'group'; groupId: string }

/** What is drawn, and the layout it was drawn from. Points are from its upper left corner. */
export type DropScene = { result: BoardLayoutResult; view: BoardView; layout: Layout }

type Box = { x: number; y: number; width: number; height: number }

export type DropMark = ({ kind: 'line' | 'box' } & Box) | { kind: 'strip' }

export type Drop = { op: LayoutOp; mark: DropMark }

/** The strip under the board, for a board that has no "no group" section to drop on. */
export const STRIP_HEIGHT = 36
const DRAG_DISTANCE = 4
/** This much of a box, at both its ends, belongs to the gap there: above and below it, or in the wide layout beside it. */
const EDGE_PART = 0.25
const HALF_GAP = 4
const LINE_THICKNESS = 2
const OUTSIDE_GROUPS = 28

export function botsRefusingDrop(source: DragSource, view: BoardView): ReadonlySet<string> {
  const unplaced = view.unplaced.map((u) => u.botId)
  if (source.kind === 'bot') return new Set([...selfAndDescendantsOf(view, source.botId), ...unplaced])
  const placed = [...view.groups.flatMap((g) => g.roots), ...view.ungrouped].flatMap((root) => selfAndDescendantsOf(view, root.botId))
  return new Set([...placed, ...unplaced])
}

export function hasStrip({ sections }: BoardLayoutResult): boolean {
  return !sections.some((s) => s.kind === 'ungrouped' || s.kind === 'isolated')
}

export function dropAt(source: DragSource, point: Point, scene: DropScene): Drop | null {
  if (!isIn({ x: 0, y: 0, width: scene.result.width, height: Infinity }, point)) return null
  const refused = botsRefusingDrop(source, scene.view)
  if (scene.result.nodes.some((n) => refused.has(n.botId) && isIn(n, point))) return null
  return source.kind === 'bot' ? botDropAt(source, point, scene, refused) : groupDropAt(source.groupId, point, scene)
}

function isIn(box: Box, { x, y }: Point): boolean {
  return x >= box.x && x <= box.x + box.width && y >= box.y && y < box.y + box.height
}

function botDropAt(
  source: DragSource & { kind: 'bot' }, point: Point, { result, view, layout }: DropScene, refused: ReadonlySet<string>,
): Drop | null {
  const { botId } = source
  const outline = outlineOf(result)
  if (!outline.has(botId) && !isUnplaced(view, botId)) return null

  function drop(slot: Slot, mark: DropMark): Drop | null {
    if (slot.parentId !== null && refused.has(slot.parentId)) return null
    const own = outline.get(botId)
    if (own !== undefined && slot.before !== undefined && own.parentId === slot.parentId && own.groupId === slot.groupId) {
      const next = own.siblings[own.siblings.indexOf(botId) + 1] ?? null
      if (slot.before === botId || slot.before === next) return null
    }
    return { op: slotOp(botId, slot, view, layout), mark }
  }

  const strip = { x: 0, y: result.height, width: result.width, height: STRIP_HEIGHT }
  if (hasStrip(result) && isIn(strip, point)) return drop({ parentId: null, groupId: null }, { kind: 'strip' })

  const section = result.sections.find((s) => s.kind !== 'unplaced' && isIn(headOf(s, result), point))
  const onHeading = section !== undefined && section.headerHeight > 0
  const node = onHeading ? undefined : result.nodes.find((n) => isIn(withGaps(n, result), point))
  if (node === undefined) {
    if (section === undefined) return null
    return drop({ parentId: null, groupId: section.kind === 'group' ? section.id : null }, { kind: 'box', ...headOf(section, result) })
  }
  const place = outline.get(node.botId)
  if (place === undefined) return null
  const { x, y, width, height } = node
  const under = () => drop({ parentId: node.botId, groupId: null }, { kind: 'box', x, y, width, height })
  const nextSibling = place.siblings[place.siblings.indexOf(node.botId) + 1] ?? null
  if (result.layout === 'wide') {
    const part = (point.x - x) / width
    if (part >= EDGE_PART && part <= 1 - EDGE_PART) return under()
    const isBefore = part < EDGE_PART
    const gaps = withGaps(node, result)
    const lineX = Math.max(0, (isBefore ? gaps.x : gaps.x + gaps.width) - LINE_THICKNESS / 2)
    return drop({ ...place, before: isBefore ? node.botId : nextSibling }, { kind: 'line', x: lineX, y, width: LINE_THICKNESS, height })
  }
  const part = (point.y - y) / height
  const line = (lineY: number, of: Box): DropMark => ({ kind: 'line', x: of.x, y: lineY - LINE_THICKNESS / 2, width: of.width, height: LINE_THICKNESS })
  if (part < EDGE_PART) return drop({ ...place, before: node.botId }, line(y - HALF_GAP, node))
  if (part <= 1 - EDGE_PART) return under()
  const firstChild = result.nodes.find((n) => outline.get(n.botId)?.parentId === node.botId)
  if (firstChild !== undefined) return drop({ parentId: node.botId, groupId: null, before: firstChild.botId }, line(firstChild.y - HALF_GAP, firstChild))
  return drop({ ...place, before: nextSibling }, line(y + height + HALF_GAP, node))
}

/** With the half of the gap on either side where siblings stand: above and below, or in the wide layout left and right. */
function withGaps({ x, y, width, height }: LayoutNode, { layout, nodes }: BoardLayoutResult): Box {
  if (layout === 'narrow') return { x, y: y - HALF_GAP, width, height: height + 2 * HALF_GAP }
  const line = nodes.filter((n) => n.y === y)
  const before = line.filter((n) => n.x < x).at(-1)
  const after = line.find((n) => n.x > x)
  const left = before === undefined ? COL_GAP : x - (before.x + before.width)
  const right = after === undefined ? COL_GAP : after.x - (x + width)
  return { x: x - left / 2, y, width: width + (left + right) / 2, height }
}

/** A section's heading; without one, the room above its first bot. */
function headOf({ y, headerHeight, nodes: [first] }: LayoutSection, { width }: BoardLayoutResult): Box {
  return headerHeight > 0 || first === undefined ? { x: 0, y, width, height: headerHeight } : { x: first.x, y, width: first.width, height: first.y - y }
}

function groupDropAt(groupId: string, point: Point, { result }: DropScene): Drop | null {
  const groups = result.sections.filter((s) => s.kind === 'group')
  const own = groups.findIndex((s) => s.id === groupId)
  const last = groups.at(-1)
  if (own === -1 || last === undefined) return null
  const across = (y: number, height: number): Box => ({ x: 0, y, width: result.width, height })
  const gaps = groups.flatMap((s, i) => {
    const half = s.headerHeight / 2
    const below = 2 * HALF_GAP
    return [
      { before: i, boxes: [across(s.y, half)] },
      { before: i + 1, boxes: [across(s.y + half, half), across(s.y + s.height - below, s === last ? below + OUTSIDE_GROUPS : below)] },
    ]
  })
  const gap = gaps.find(({ boxes }) => boxes.some((box) => isIn(box, point)))
  if (gap === undefined) return null
  const { before } = gap
  const index = before > own ? before - 1 : before
  if (index === own) return null
  const y = groups[before]?.y ?? last.y + last.height
  return { op: { kind: 'groupMove', groupId, index }, mark: { kind: 'line', x: 0, y: y - LINE_THICKNESS / 2, width: result.width, height: LINE_THICKNESS } }
}

export type PointerDragEvents<S> = {
  enabled(): boolean
  started(source: S): void
  moved(source: S, at: Point): void
  dropped(source: S, at: Point): void
  /** After a drop too. */
  ended(source: S): void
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
