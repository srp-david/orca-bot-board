// Where each bot and line of the board goes, for a panel of a given width (docs/design.md 6.4).
// Pure: no DOM and no Node modules, so the panel draws it and Node tests it.
import type { BoardNode, BoardView, Edge, UnplacedBot } from '../board/layout.ts'
import type { Bot } from '../protocol.ts'

export type Point = { x: number; y: number }

export type LayoutNode = {
  botId: string
  sectionId: string
  depth: number
  x: number
  y: number
  width: number
  height: number
  /** The other bot on its row: the two hand work to each other. */
  partner: string | null
}

/** `isolated`: bots of an automatic board with no relation at all. */
export type SectionKind = 'group' | 'ungrouped' | 'isolated' | 'unplaced'

export type LayoutSection = {
  kind: SectionKind
  /** The group's id, else the kind. */
  id: string
  /** The group's name, else empty: the panel names the other kinds. */
  title: string
  collapsed: boolean
  /** Every bot in it, drawn or not. */
  botCount: number
  y: number
  height: number
  /** The heading's part of `height`; 0 when it has none. */
  headerHeight: number
  nodes: LayoutNode[]
  unplaced: UnplacedBot[]
}

/** The room kept under a bot's row for its open card. */
export type LayoutCard = { botId: string; x: number; y: number; width: number; height: number }

/** `d` is `points` as an SVG path. */
export type PrimaryEdgePath = { from: string; to: string; points: Point[]; d: string }

/**
 * A relation outside the main hierarchy, drawn as `d`; `points` are its corners and ends. `inlinePair`:
 * between two bots on one row, else an arc in the right margin. `clippedByLimit`: some others are not drawn.
 */
export type SecondaryEdgePath = {
  from: string
  to: string
  kind: Edge['kind']
  mutual: boolean
  inlinePair: boolean
  clippedByLimit: boolean
  points: Point[]
  d: string
}

export type NarrowLayoutOptions = {
  width: number
  selectedBotId?: string | null
  showSecondaryEdges?: boolean
  /** The bot whose card is open, and how high the card is. */
  card?: { botId: string; height: number } | null
}

export type NarrowLayoutResult = {
  width: number
  height: number
  sections: LayoutSection[]
  nodes: LayoutNode[]
  card: LayoutCard | null
  primaryEdges: PrimaryEdgePath[]
  secondaryEdges: SecondaryEdgePath[]
  /** How many are not drawn because there are over eight (design 6.4). */
  secondaryEdgesHiddenCount: number
}

/** The margin on the right that the secondary lines run in. */
const RIGHT_GUTTER = 28
const ROW_GAP = 8
const SECTION_HEADER_HEIGHT = 28
/** An unplaced bot's line with the parent it may have. */
const SUGGESTION_HEIGHT = 18
/** Between two bots on one row: room for an arrow each way. */
const PAIR_GAP = 24
const MAX_SECONDARY_EDGES = 8
const INDENT = 14
/** Past this depth a step in is smaller (design 6.4). */
const FULL_INDENT_DEPTH = 6
const DEEP_INDENT = 6
/** A step in stops where a bot would have less room than this. */
const MIN_ROW_WIDTH = 140
/** Below this a bot's badges and its times take two lines each, so it is taller. */
export const WIDE_NODE_WIDTH = 210
const WIDE_NODE_HEIGHT = 62
const TALL_NODE_HEIGHT = 102

const nodeHeight = (width: number) => (width >= WIDE_NODE_WIDTH ? WIDE_NODE_HEIGHT : TALL_NODE_HEIGHT)

type Placed = {
  node: LayoutNode
  slot: 'whole' | 'left' | 'right'
  rowX: number
  parent: string | null
}

export function layoutNarrow(
  board: BoardView,
  bots: ReadonlyMap<string, Bot> | readonly Bot[],
  { width, selectedBotId = null, showSecondaryEdges = true, card: open = null }: NarrowLayoutOptions,
): NarrowLayoutResult {
  const byId = Array.isArray(bots) ? new Map((bots as readonly Bot[]).map((b) => [b.id, b])) : (bots as ReadonlyMap<string, Bot>)
  const partners = mutualPartners(board.edges)
  const rowsRight = Math.max(0, width - RIGHT_GUTTER)
  const maxIndent = Math.max(0, rowsRight - MIN_ROW_WIDTH)
  const sections: LayoutSection[] = []
  const placed = new Map<string, Placed>()
  const primaryEdges: PrimaryEdgePath[] = []
  let card: LayoutCard | null = null
  let y = 0

  function placeRow(section: LayoutSection, row: readonly BoardNode[], depth: number, parent: Placed | null, extraHeight = 0): Placed[] {
    const pair = row.length > 1
    const x = Math.min(maxIndent, indent(depth))
    const slotWidth = pair ? Math.max(0, (rowsRight - x - PAIR_GAP) / 2) : rowsRight - x
    const height = nodeHeight(slotWidth) + extraHeight
    const those = row.map(({ botId }, i): Placed => ({
      node: { botId, sectionId: section.id, depth, x: x + i * (slotWidth + PAIR_GAP), y, width: slotWidth, height, partner: pair ? row[1 - i].botId : null },
      slot: !pair ? 'whole' : i === 0 ? 'left' : 'right',
      rowX: x,
      parent: parent?.node.botId ?? null,
    }))
    for (const one of those) {
      placed.set(one.node.botId, one)
      section.nodes.push(one.node)
      if (parent !== null) primaryEdges.push(elbow(parent, one))
    }
    y += height + ROW_GAP
    if (open !== null && row.some(({ botId }) => botId === open.botId)) {
      card = { ...open, x, y, width: rowsRight - x }
      y += open.height + ROW_GAP
    }
    return those
  }

  function placeAll(section: LayoutSection, siblings: readonly BoardNode[], depth = 0, parent: Placed | null = null) {
    const rows = board.mode === 'auto' ? pairAnywhere(inAutoOrder(siblings, byId), partners) : pairNeighbours(siblings, partners)
    for (const row of rows) {
      const those = placeRow(section, row, depth, parent)
      for (const [i, node] of row.entries()) placeAll(section, node.children, depth + 1, those[i])
    }
  }

  type SectionHead = Pick<LayoutSection, 'kind'> & Partial<Pick<LayoutSection, 'id' | 'title' | 'collapsed' | 'headerHeight' | 'unplaced'>>

  function addSection(head: SectionHead, botCount: number, fill: (section: LayoutSection) => void) {
    const section: LayoutSection = {
      id: head.kind, title: '', collapsed: false, headerHeight: SECTION_HEADER_HEIGHT, unplaced: [], ...head, botCount, y, height: 0, nodes: [],
    }
    sections.push(section)
    y += section.headerHeight === 0 ? ROW_GAP : section.headerHeight
    if (!section.collapsed) fill(section)
    section.height = y - section.y
  }

  for (const { id, name, collapsed, roots } of board.groups) {
    addSection({ kind: 'group', id, title: name, collapsed }, countBots(roots), (section) => placeAll(section, roots))
  }
  const isIsolated = board.mode === 'auto' ? isolatedIn(board) : () => false
  const body = board.ungrouped.filter((node) => !isIsolated(node))
  const isolated = board.ungrouped.filter(isIsolated)
  if (body.length > 0) {
    const headerHeight = board.mode === 'auto' ? 0 : SECTION_HEADER_HEIGHT
    addSection({ kind: 'ungrouped', headerHeight }, countBots(body), (section) => placeAll(section, body))
  }
  if (isolated.length > 0) addSection({ kind: 'isolated' }, isolated.length, (section) => placeAll(section, isolated))
  const { unplaced } = board
  if (unplaced.length > 0) {
    addSection({ kind: 'unplaced', unplaced }, unplaced.length, (section) => {
      for (const { botId, suggestedParent } of unplaced) {
        placeRow(section, [{ botId, children: [] }], 0, null, suggestedParent === null ? 0 : SUGGESTION_HEIGHT)
      }
    })
  }

  const secondary = showSecondaryEdges
    ? secondaryLines(board.edges, placed, rowsRight, selectedBotId)
    : { secondaryEdges: [], secondaryEdgesHiddenCount: 0 }
  return { width, height: y, sections, nodes: [...placed.values()].map(({ node }) => node), card, primaryEdges, ...secondary }
}

const countBots = (nodes: readonly BoardNode[]): number => nodes.reduce((sum, node) => sum + 1 + countBots(node.children), 0)

function isolatedIn(board: BoardView): (root: BoardNode) => boolean {
  const related = new Set(board.edges.flatMap((e) => [e.from, e.to]))
  return (root) => root.children.length === 0 && !related.has(root.botId)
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

type Partners = ReadonlyMap<string, ReadonlySet<string>>

function mutualPartners(edges: readonly Edge[]): Partners {
  const partners = new Map<string, Set<string>>()
  const add = (a: string, b: string) => partners.set(a, (partners.get(a) ?? new Set()).add(b))
  for (const { from, to, mutual } of edges) {
    if (!mutual || from === to) continue
    add(from, to)
    add(to, from)
  }
  return partners
}

/** Rows of one or two: each bot in turn takes its first mutual partner that has no row yet. */
function pairAnywhere(siblings: readonly BoardNode[], partners: Partners): BoardNode[][] {
  const waiting = new Map(siblings.map((node, i) => [node.botId, i]))
  const rows: BoardNode[][] = []
  for (const node of siblings) {
    if (!waiting.delete(node.botId)) continue
    const free = [...(partners.get(node.botId) ?? [])].flatMap((id) => waiting.get(id) ?? [])
    const partner = free.length === 0 ? null : siblings[Math.min(...free)]
    if (partner !== null) waiting.delete(partner.botId)
    rows.push(partner === null ? [node] : [node, partner])
  }
  return rows
}

/** Rows of one or two that keep the order: only neighbours can share one. */
function pairNeighbours(siblings: readonly BoardNode[], partners: Partners): BoardNode[][] {
  const rows: BoardNode[][] = []
  for (let i = 0; i < siblings.length; i += rows.at(-1)!.length) {
    const next = siblings[i + 1]
    const pair = next !== undefined && partners.get(siblings[i].botId)?.has(next.botId)
    rows.push(pair ? [siblings[i], next] : [siblings[i]])
  }
  return rows
}

/** From under the parent, down the free lane left of the child's row, and into its side; the right one of a pair from above. */
function elbow(parent: Placed, child: Placed): PrimaryEdgePath {
  // The two bots of a pair have their children in one column, so each has a lane of its own.
  const step = child.rowX - parent.rowX
  const fromRight = parent.slot === 'right'
  const laneX = child.rowX - (fromRight ? Math.max(2, (step - 4) / 2) : Math.max(4, step - 4))
  const startX = fromRight ? parent.node.x + 10 : Math.max(laneX, parent.node.x + 4)
  const bottom = parent.node.y + parent.node.height
  const turnY = bottom + ROW_GAP / 2
  const { x, y, height } = child.node
  const middle = y + height / 2
  const above = y - ROW_GAP / 2
  const into = child.slot === 'right'
    ? [{ x: laneX, y: above }, { x: x + 10, y: above }, { x: x + 10, y }]
    : [{ x: laneX, y: middle }, { x, y: middle }]
  const points = [{ x: startX, y: bottom }, { x: startX, y: turnY }, { x: laneX, y: turnY }, ...into]
  return { from: parent.node.botId, to: child.node.botId, points, d: polyline(points) }
}

function secondaryLines(edges: readonly Edge[], placed: ReadonlyMap<string, Placed>, rowsRight: number, selectedBotId: string | null) {
  const inHierarchy = (e: Edge) => e.kind === 'delegates' && !e.mutual && placed.get(e.to)?.parent === e.from
  const all = edges.filter((e) => e.from !== e.to && placed.has(e.from) && placed.has(e.to) && !inHierarchy(e))
  const clippedByLimit = all.length > MAX_SECONDARY_EDGES
  const drawn = clippedByLimit ? all.filter((e) => e.from === selectedBotId || e.to === selectedBotId) : all
  return {
    secondaryEdgesHiddenCount: all.length - drawn.length,
    secondaryEdges: drawn.map((e, i): SecondaryEdgePath => {
      const [from, to] = [placed.get(e.from)!, placed.get(e.to)!]
      const inlinePair = from.node.partner === e.to
      const { points, d } = inlinePair ? acrossPair(from, to, e.kind) : arc(from, to, rowsRight, e.kind, i)
      return { from: e.from, to: e.to, kind: e.kind, mutual: e.mutual, inlinePair, clippedByLimit, points, d }
    }),
  }
}

/** The two kinds of relation between the same two bots are not drawn over each other. */
const kindOffset = (kind: Edge['kind']) => (kind === 'asks' ? 10 : 0)

function acrossPair(from: Placed, to: Placed, kind: Edge['kind']) {
  const y = from.node.y + from.node.height / 2 + kindOffset(kind)
  const toRight = from.slot === 'left'
  const points = [
    { x: toRight ? from.node.x + from.node.width : from.node.x, y },
    { x: toRight ? to.node.x : to.node.x + to.node.width, y },
  ]
  return { points, d: polyline(points) }
}

const ARC_LANES = 4

function arc(from: Placed, to: Placed, rowsRight: number, kind: Edge['kind'], index: number) {
  const out = toMargin(from, rowsRight, kind)
  const back = toMargin(to, rowsRight, kind).reverse()
  const [a, b] = [out.at(-1)!, back[0]]
  // A curve stays on the near side of its control points, so this one stays inside the margin.
  const controlX = rowsRight + RIGHT_GUTTER * (1 - (index % ARC_LANES) / (ARC_LANES * 2))
  const curve = `C${controlX} ${a.y}, ${controlX} ${b.y}, ${b.x} ${b.y}`
  return { points: [...out, ...back], d: [polyline(out), curve, ...back.slice(1).map((p) => `L${p.x} ${p.y}`)].join(' ') }
}

/** From the bot to the margin; the left one of a pair goes over the right one, in the gap between the rows. */
function toMargin({ node, slot }: Placed, rowsRight: number, kind: Edge['kind']): Point[] {
  if (slot !== 'left') return [{ x: rowsRight, y: node.y + node.height / 2 + kindOffset(kind) }]
  const x = node.x + node.width / 2 + kindOffset(kind)
  const above = node.y - ROW_GAP / 2
  return [{ x, y: node.y }, { x, y: above }, { x: rowsRight, y: above }]
}

const polyline = (points: readonly Point[]) => `M${points.map((p) => `${p.x} ${p.y}`).join(' L')}`
