// Where each bot and line of the board goes, for a panel of a given width (docs/design.md 6.4).
// Pure: no DOM and no Node modules, so the panel draws it and Node tests it.
import type { BoardNode, BoardView } from '../board/layout.ts'
import type { Bot } from '../protocol.ts'

export type Point = { x: number; y: number }

export type LayoutNode = { botId: string; depth: number; x: number; y: number; width: number; height: number }

/** `d` is `points` as an SVG path. */
export type PrimaryEdgePath = { from: string; to: string; points: Point[]; d: string }

export type NarrowLayoutOptions = { width: number }

export type NarrowLayoutResult = {
  width: number
  height: number
  nodes: LayoutNode[]
  primaryEdges: PrimaryEdgePath[]
}

/** The margin on the right that the secondary lines run in. */
const RIGHT_GUTTER = 28
const ROW_GAP = 8
const INDENT = 14
/** Past this depth a step in is smaller (design 6.4). */
const FULL_INDENT_DEPTH = 6
const DEEP_INDENT = 6
/** A step in stops where a bot would have less room than this. */
const MIN_ROW_WIDTH = 140
/** Below this a bot's line of times takes two lines, so it is taller. */
const WIDE_NODE_WIDTH = 210
const WIDE_NODE_HEIGHT = 62
const TALL_NODE_HEIGHT = 84

const nodeHeight = (width: number) => (width >= WIDE_NODE_WIDTH ? WIDE_NODE_HEIGHT : TALL_NODE_HEIGHT)

export function layoutNarrow(
  board: BoardView,
  bots: ReadonlyMap<string, Bot> | readonly Bot[],
  { width }: NarrowLayoutOptions,
): NarrowLayoutResult {
  const byId = Array.isArray(bots) ? new Map((bots as readonly Bot[]).map((b) => [b.id, b])) : (bots as ReadonlyMap<string, Bot>)
  const rowsRight = Math.max(0, width - RIGHT_GUTTER)
  const maxIndent = Math.max(0, rowsRight - MIN_ROW_WIDTH)
  const nodes: LayoutNode[] = []
  const primaryEdges: PrimaryEdgePath[] = []
  let y = ROW_GAP

  function place(botId: string, depth: number): LayoutNode {
    const x = Math.min(maxIndent, indent(depth))
    const height = nodeHeight(rowsRight - x)
    const placed = { botId, depth, x, y, width: rowsRight - x, height }
    nodes.push(placed)
    y += height + ROW_GAP
    return placed
  }

  function placeAll(siblings: readonly BoardNode[], depth: number, parent: LayoutNode | null) {
    for (const node of board.mode === 'auto' ? inAutoOrder(siblings, byId) : siblings) {
      const placed = place(node.botId, depth)
      if (parent !== null) primaryEdges.push(elbow(parent, placed))
      placeAll(node.children, depth + 1, placed)
    }
  }

  placeAll(board.ungrouped, 0, null)
  return { width, height: y, nodes, primaryEdges }
}

const indent = (depth: number) =>
  INDENT * Math.min(depth, FULL_INDENT_DEPTH) + DEEP_INDENT * Math.max(0, depth - FULL_INDENT_DEPTH)

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/** Design 6.4: decisions first, then working, then the rest; the same ones by name, then by id. */
function inAutoOrder(siblings: readonly BoardNode[], bots: ReadonlyMap<string, Bot>): BoardNode[] {
  const rank = (bot: Bot | undefined) => (bot === undefined ? 3 : bot.counts.needsYou > 0 ? 0 : bot.working > 0 ? 1 : 2)
  return siblings
    .map((node) => ({ node, rank: rank(bots.get(node.botId)), name: bots.get(node.botId)?.name ?? '' }))
    .sort((a, b) => a.rank - b.rank || byText(a.name, b.name) || byText(a.node.botId, b.node.botId))
    .map(({ node }) => node)
}

/** From under the parent, down the free lane left of the child, and into its side. */
function elbow(parent: LayoutNode, child: LayoutNode): PrimaryEdgePath {
  const laneX = child.x - 4
  const startX = Math.max(laneX, parent.x + 4)
  const bottom = parent.y + parent.height
  const turnY = bottom + ROW_GAP / 2
  const middle = child.y + child.height / 2
  const points = [
    { x: startX, y: bottom }, { x: startX, y: turnY }, { x: laneX, y: turnY }, { x: laneX, y: middle }, { x: child.x, y: middle },
  ]
  return { from: parent.botId, to: child.botId, points, d: polyline(points) }
}

const polyline = (points: readonly Point[]) => `M${points.map((p) => `${p.x} ${p.y}`).join(' L')}`
