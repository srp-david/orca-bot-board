// Where each bot and line of the board goes, for a panel of a given width (docs/design.md 6.4).
// Pure: no DOM and no Node modules, so the panel draws it and Node tests it.
import {
  createEmptyLayout, resolveBoard, type BoardNode, type BoardView, type Edge, type InferredGraph, type UnplacedBot,
} from '../board/layout.ts'
import type { Bot, Snapshot } from '../protocol.ts'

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
  /** Which of the two arrangements it is: what a drop beside a bot means depends on it (design 7.2). */
  layout: 'narrow' | 'wide'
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

export type BoardLayoutResult = NarrowLayoutResult

/** From this width on the board is laid out in layers (design 6.4). */
export const WIDE_THRESHOLD = 420
const RIGHT_GUTTER = 28
const ROW_GAP = 8
const SECTION_HEADER_HEIGHT = 28
const SUGGESTION_HEIGHT = 18
/** Between two bots on one row: room for an arrow each way. */
const PAIR_GAP = 24
const MAX_SECONDARY_EDGES = 8
const INDENT = 14
/** Past this depth a step in is smaller (design 6.4). */
const FULL_INDENT_DEPTH = 6
const DEEP_INDENT = 6
const MIN_ROW_WIDTH = 140
/** Below this a bot's badges and its times take two lines each, so it is taller. */
export const WIDE_NODE_WIDTH = 210
const WIDE_NODE_HEIGHT = 62
const TALL_NODE_HEIGHT = 102
/** Two fit across at 420px, beside the margin. */
const MIN_WIDE_NODE_WIDTH = 188
export const COL_GAP = 16
/** Between two lines across, in the wide layout: room for the hierarchy lines to turn. */
const WIDE_ROW_GAP = 24
/** What each of two joined neighbours leaves of its cell, for the room of a pair between them. */
const PAIR_INSET = (PAIR_GAP - COL_GAP) / 2

const nodeHeight = (width: number) => (width >= WIDE_NODE_WIDTH ? WIDE_NODE_HEIGHT : TALL_NODE_HEIGHT)

type OnBoard = { node: LayoutNode; parent: string | null }

type Placed = OnBoard & { slot: 'whole' | 'left' | 'right'; rowX: number }

/** `line` counts the lines across from the top of the board, `column` the cells in one. */
type InCell = OnBoard & {
  line: number
  column: number
  /** Nothing stands between it and the margin. */
  isLast: boolean
  /** The neighbours, left or right, it hands work to and from. */
  joined: readonly string[]
}

/** One bot, or two to stand side by side. */
type Unit = readonly BoardNode[]

type Bots = ReadonlyMap<string, Bot> | readonly Bot[]

/** The layout for the width: a tree stepped in, or layers. */
export function layoutBoard(board: BoardView, bots: Bots, options: NarrowLayoutOptions): BoardLayoutResult {
  return options.width >= WIDE_THRESHOLD ? layoutWide(board, bots, options) : layoutNarrow(board, bots, options)
}

export function layoutNarrow(
  board: BoardView,
  bots: Bots,
  { width, selectedBotId = null, showSecondaryEdges = true, card: open = null }: NarrowLayoutOptions,
): NarrowLayoutResult {
  const byId = botsById(bots)
  const partners = mutualPartners(board.edges)
  const rowsRight = Math.max(0, width - RIGHT_GUTTER)
  const maxIndent = Math.max(0, rowsRight - MIN_ROW_WIDTH)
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
    const rows = board.mode === 'auto' ? autoRows(siblings, byId, partners) : pairNeighbours(siblings, partners)
    for (const row of rows) {
      const those = placeRow(section, row, depth, parent)
      for (const [i, node] of row.entries()) placeAll(section, node.children, depth + 1, those[i])
    }
  }

  const { sections, height } = stackSections(board, {
    tree(section, roots, top) {
      y = top
      placeAll(section, roots)
      return y
    },
    unplaced(section, top) {
      y = top
      for (const bot of section.unplaced) placeRow(section, [unplacedNode(bot)], 0, null, suggestionHeight(bot))
      return y
    },
  })

  const secondary = showSecondaryEdges
    ? secondaryLines(board.edges, placed, rowsRight, selectedBotId, (from, to) => from.node.partner === to.node.botId, toMargin)
    : { secondaryEdges: [], secondaryEdgesHiddenCount: 0 }
  return { layout: 'narrow', width, height, sections, nodes: [...placed.values()].map(({ node }) => node), card, primaryEdges, ...secondary }
}

/** Each section's bots in layers, roots above; a layer wider than the panel goes on in the next line. */
export function layoutWide(
  board: BoardView,
  bots: Bots,
  { width, selectedBotId = null, showSecondaryEdges = true, card: open = null }: NarrowLayoutOptions,
): BoardLayoutResult {
  const byId = botsById(bots)
  const partners = mutualPartners(board.edges)
  const rowsRight = Math.max(0, width - RIGHT_GUTTER)
  const columns = Math.max(2, Math.floor((rowsRight + COL_GAP) / (MIN_WIDE_NODE_WIDTH + COL_GAP)))
  const cellWidth = Math.max(0, Math.floor((rowsRight - (columns - 1) * COL_GAP) / columns))
  const placed = new Map<string, InCell>()
  const parentOf = new Map<string, string>()
  const laneOf = new Map<string, number>()
  const primaryEdges: PrimaryEdgePath[] = []
  let card: LayoutCard | null = null
  let lines = 0

  const areJoined = (left: BoardNode, right: BoardNode) =>
    partners.get(left.botId)?.has(right.botId) === true &&
    (board.mode === 'auto' || parentOf.get(left.botId) === parentOf.get(right.botId))

  function placeLine(section: LayoutSection, line: readonly Unit[], depth: number, y: number, extraHeight = 0): number {
    const across = line.flat()
    const partnerOf = new Map(line.flatMap((unit) => unit.map(({ botId }, i) => [botId, unit[1 - i]?.botId ?? null])))
    const joinsLeft = across.map((node, i) => i > 0 && section.kind !== 'unplaced' && areJoined(across[i - 1], node))
    const cells = across.map((node, column) => {
      const [left, right] = [joinsLeft[column] ? across[column - 1] : null, joinsLeft[column + 1] ? across[column + 1] : null]
      const x = column * (cellWidth + COL_GAP) + (left === null ? 0 : PAIR_INSET)
      const width = Math.max(0, cellWidth - (left === null ? 0 : PAIR_INSET) - (right === null ? 0 : PAIR_INSET))
      return { node, column, x, width, joined: [left, right].flatMap((other) => other?.botId ?? []) }
    })
    const height = nodeHeight(Math.min(...cells.map((cell) => cell.width))) + extraHeight
    for (const { node: { botId, children }, column, x, width, joined } of cells) {
      const node = { botId, sectionId: section.id, depth, x, y, width, height, partner: partnerOf.get(botId) ?? null }
      const one: InCell = { node, line: lines, column, parent: parentOf.get(botId) ?? null, isLast: column === cells.length - 1, joined }
      placed.set(botId, one)
      section.nodes.push(node)
      if (children.length > 0) laneOf.set(botId, laneOf.size)
      if (one.parent !== null) primaryEdges.push(stepDown(placed.get(one.parent)!, one, laneOf.get(one.parent)!, cellWidth))
    }
    lines++
    const bottom = y + height
    if (open === null || !across.some(({ botId }) => botId === open.botId)) return bottom + WIDE_ROW_GAP
    card = { ...open, x: 0, y: bottom + ROW_GAP, width: rowsRight }
    return card.y + open.height + WIDE_ROW_GAP
  }

  const { sections, height } = stackSections(board, {
    tree(section, roots, top) {
      const families = layersOf(roots)
      for (const { botId, children } of families.flat(2)) for (const child of children) parentOf.set(child.botId, botId)
      const layers = board.mode === 'auto'
        ? untangled(families.map((layer) => autoRows(layer.flat(), byId, partners)), parentOf, board.edges)
        : families.map((layer) => layer.flatMap((siblings): Unit[] => pairNeighbours(siblings, partners)))
      return layers.reduce((y, layer, depth) => inLines(layer, columns).reduce((lineY, line) => placeLine(section, line, depth, lineY), y), top)
    },
    unplaced: (section, top) => inLines(section.unplaced.map((bot) => [bot]), columns).reduce(
      (y, line) => placeLine(section, line.map(([bot]) => [unplacedNode(bot)]), 0, y, Math.max(...line.flat().map(suggestionHeight))), top,
    ),
  })
  const secondary = showSecondaryEdges
    ? secondaryLines(board.edges, placed, rowsRight, selectedBotId, (from, to) => from.joined.includes(to.node.botId), overLineToMargin)
    : { secondaryEdges: [], secondaryEdgesHiddenCount: 0 }
  const nodes = [...placed.values()].map(({ node }) => node)
  return { layout: 'wide', width, height, sections, nodes, card, primaryEdges, ...secondary }
}

/** Lines of different parents turn apart: at one of these heights over a line and under it, and lanes in a gap of columns. */
const TURNS_OVER = [5, 9, 13, 17]
const TURNS_UNDER = [3, 6]
const GAP_LANES = [-4, 0, 4]

const laneIn = (lanes: readonly number[], lane: number) => lanes[lane % lanes.length]

/** Down to the line of the child: straight when that is the next one, else past the lines between in the gap of two columns. */
function stepDown(parent: InCell, child: InCell, lane: number, cellWidth: number): PrimaryEdgePath {
  const start = { x: parent.node.x + parent.node.width / 2, y: parent.node.y + parent.node.height }
  const end = { x: child.node.x + child.node.width / 2, y: child.node.y }
  const turnY = end.y - laneIn(TURNS_OVER, lane)
  let points = [start, { x: start.x, y: turnY }, { x: end.x, y: turnY }, end]
  if (child.line > parent.line + 1) {
    const gap = child.column < parent.column ? parent.column : parent.column + 1
    const gapX = gap * (cellWidth + COL_GAP) - COL_GAP / 2 + laneIn(GAP_LANES, lane)
    const outY = start.y + laneIn(TURNS_UNDER, lane)
    points = [start, { x: start.x, y: outY }, { x: gapX, y: outY }, { x: gapX, y: turnY }, { x: end.x, y: turnY }, end]
  }
  return { from: parent.node.botId, to: child.node.botId, points, d: polyline(points) }
}

/** Each layer as the families in it: the children of one bot, or all roots. */
function layersOf(roots: readonly BoardNode[]): (readonly BoardNode[])[][] {
  const layers: (readonly BoardNode[])[][] = []
  for (let layer = [roots]; layer.length > 0;) {
    layers.push(layer)
    layer = layer.flat().map((node) => node.children).filter((children) => children.length > 0)
  }
  return layers
}

/**
 * Design 6.4: the layers with each family where its parent stands, and in a family those first whose relations are to
 * the left: by the layers above, then by those below. What a relation says nothing of keeps its place. The two of a
 * pair stay together, between their families.
 */
function untangled(layers: readonly (readonly Unit[])[], parentOf: ReadonlyMap<string, string>, edges: readonly Edge[]): Unit[][] {
  const ordered = layers.map((layer) => [...layer])
  const rank = new Map(layers.flat(2).map(({ botId }, i) => [botId, i]))
  const depthOf = new Map(layers.flatMap((layer, depth) => layer.flat().map(({ botId }) => [botId, depth] as const)))
  const links = new Map([...depthOf.keys()].map((botId) => [botId, new Set<string>()]))
  const ends = [...edges.map(({ from, to }) => [from, to]), ...[...parentOf].map(([child, parent]) => [child, parent])]
  for (const [a, b] of ends) {
    links.get(a)?.add(b)
    links.get(b)?.add(a)
  }
  const position = new Map<string, number>()
  const settle = (depth: number) => ordered[depth].flat().forEach(({ botId }, i) => position.set(botId, i))
  ordered.forEach((_, depth) => settle(depth))

  const meanOf = (positions: readonly number[]) => positions.reduce((a, b) => a + b, 0) / positions.length
  const parentAt = ({ botId }: BoardNode) => position.get(parentOf.get(botId) ?? '') ?? 0
  const rankOf = (unit: Unit) => Math.min(...unit.map(({ botId }) => rank.get(botId)!))

  function arrange(depth: number, pulls: (otherDepth: number) => boolean) {
    const pullOn = (nodes: Unit): number | null => {
      const ends = nodes.flatMap(({ botId }) => [...links.get(botId)!]).filter((id) => depthOf.has(id) && pulls(depthOf.get(id)!))
      return ends.length === 0 ? null : meanOf(ends.map((id) => position.get(id)!))
    }
    /** Those that nothing pulls keep their places; the others share theirs out. */
    const byPull = (units: readonly Unit[]): Unit[] => {
      const pulled = units
        .flatMap((unit) => {
          const pull = pullOn(unit)
          return pull === null ? [] : [{ unit, pull, rank: rankOf(unit) }]
        })
        .sort((a, b) => a.pull - b.pull || a.rank - b.rank)
      const isPulled = new Set(pulled.map(({ unit }) => unit))
      return units.map((unit) => (isPulled.has(unit) ? pulled.shift()!.unit : unit))
    }
    const families = new Map<string, { middle: number; left: number; units: Unit[] }>()
    for (const unit of ordered[depth]) {
      const members = byPull(unit.map((node) => [node])).flat().sort((a, b) => parentAt(a) - parentAt(b))
      const parents = members.map(parentAt)
      const [middle, left] = [meanOf(parents), parents[0]]
      const family = families.get(`${middle} ${left}`) ?? { middle, left, units: [] }
      families.set(`${middle} ${left}`, family)
      family.units.push(members)
    }
    ordered[depth] = [...families.values()]
      .sort((a, b) => a.middle - b.middle)
      .flatMap(({ units }) => byPull(units))
    settle(depth)
  }

  const last = layers.length - 1
  for (let depth = 0; depth <= last; depth++) arrange(depth, (other) => other < depth)
  for (let depth = last; depth >= 0; depth--) arrange(depth, (other) => other > depth)
  // The parents of a layer may have moved after it.
  for (let depth = 1; depth <= last; depth++) arrange(depth, () => false)
  return ordered
}

/** The two of a pair are never parted by the end of a line. */
function inLines<T>(units: readonly (readonly T[])[], columns: number): (readonly T[])[][] {
  const lines: (readonly T[])[][] = []
  let used = columns
  for (const unit of units) {
    if (used + unit.length > columns) {
      lines.push([])
      used = 0
    }
    lines.at(-1)!.push(unit)
    used += unit.length
  }
  return lines
}

const botsById = (bots: Bots): ReadonlyMap<string, Bot> =>
  Array.isArray(bots) ? new Map((bots as readonly Bot[]).map((b) => [b.id, b])) : (bots as ReadonlyMap<string, Bot>)

const unplacedNode = ({ botId }: UnplacedBot): BoardNode => ({ botId, children: [] })

const suggestionHeight = ({ suggestedParent }: UnplacedBot) => (suggestedParent === null ? 0 : SUGGESTION_HEIGHT)

/** Places a section's bots from `top` down, and answers where the section ends. */
type SectionFill = {
  tree(section: LayoutSection, roots: readonly BoardNode[], top: number): number
  unplaced(section: LayoutSection, top: number): number
}

type SectionHead = Pick<LayoutSection, 'kind'> & Partial<Pick<LayoutSection, 'id' | 'title' | 'collapsed' | 'headerHeight' | 'unplaced'>>

/** Design 6.4: the groups one under the other, then the bots of no group, the isolated and the unplaced ones. */
function stackSections(board: BoardView, fill: SectionFill): { sections: LayoutSection[]; height: number } {
  const sections: LayoutSection[] = []
  let y = 0

  function addSection(head: SectionHead, botCount: number, place: (section: LayoutSection, top: number) => number) {
    const section: LayoutSection = {
      id: head.kind, title: '', collapsed: false, headerHeight: SECTION_HEADER_HEIGHT, unplaced: [], ...head, botCount, y, height: 0, nodes: [],
    }
    sections.push(section)
    const top = y + (section.headerHeight === 0 ? ROW_GAP : section.headerHeight)
    y = section.collapsed ? top : place(section, top)
    section.height = y - section.y
  }

  const addTree = (head: SectionHead, roots: readonly BoardNode[]) =>
    addSection(head, countBots(roots), (section, top) => fill.tree(section, roots, top))

  for (const { id, name, collapsed, roots } of board.groups) addTree({ kind: 'group', id, title: name, collapsed }, roots)
  const { body, isolated } = board.mode === 'auto' ? autoParts(board) : { body: board.ungrouped, isolated: [] }
  if (body.length > 0) addTree({ kind: 'ungrouped', headerHeight: board.mode === 'auto' ? 0 : SECTION_HEADER_HEIGHT }, body)
  if (isolated.length > 0) addTree({ kind: 'isolated' }, isolated)
  const { unplaced } = board
  if (unplaced.length > 0) addSection({ kind: 'unplaced', unplaced }, unplaced.length, fill.unplaced)
  return { sections, height: y }
}

const countBots = (nodes: readonly BoardNode[]): number => nodes.reduce((sum, node) => sum + 1 + countBots(node.children), 0)

/** The first edit stores an automatic board's order, so both sides of it count in the order drawn (design 5.3). */
export function inferredGraphOf({ bots, graph: { edges } }: Pick<Snapshot, 'bots' | 'graph'>): InferredGraph {
  const parent: Record<string, string | null> = Object.fromEntries(bots.map(({ id }) => [id, null]))
  for (const e of edges) if (e.primary) parent[e.to] = e.from
  const board = resolveBoard({ bots: bots.map(({ id }) => id), parent, edges }, createEmptyLayout(), 0)
  const byId = new Map(bots.map((b) => [b.id, b]))
  const partners = mutualPartners(edges)
  const asDrawn = (siblings: readonly BoardNode[]): string[] =>
    autoRows(siblings, byId, partners).flat().flatMap(({ botId, children }) => [botId, ...asDrawn(children)])
  const { body, isolated } = autoParts(board)
  return { bots: [...asDrawn(body), ...asDrawn(isolated)], parent, edges }
}

function autoParts({ ungrouped, edges }: BoardView): { body: BoardNode[]; isolated: BoardNode[] } {
  const related = new Set(edges.flatMap((e) => [e.from, e.to]))
  const isIsolated = (root: BoardNode) => root.children.length === 0 && !related.has(root.botId)
  return { body: ungrouped.filter((root) => !isIsolated(root)), isolated: ungrouped.filter(isIsolated) }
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

const autoRows = (siblings: readonly BoardNode[], bots: ReadonlyMap<string, Bot>, partners: Partners): BoardNode[][] =>
  pairAnywhere(inAutoOrder(siblings, bots), partners)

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

function pairNeighbours(siblings: readonly BoardNode[], partners: Partners): BoardNode[][] {
  const rows: BoardNode[][] = []
  for (let i = 0; i < siblings.length; i += rows.at(-1)!.length) {
    const next = siblings[i + 1]
    const pair = next !== undefined && partners.get(siblings[i].botId)?.has(next.botId)
    rows.push(pair ? [siblings[i], next] : [siblings[i]])
  }
  return rows
}

/** How far a line stands in from the edge of the box it passes or leaves. */
const LANE_INSET = 4
const STEM_INSET = 10

function elbow(parent: Placed, child: Placed): PrimaryEdgePath {
  // The two bots of a pair have their children in one column, so each has a lane of its own.
  const step = child.rowX - parent.rowX
  const fromRight = parent.slot === 'right'
  const outerLane = Math.max(LANE_INSET, step - LANE_INSET)
  const laneX = child.rowX - (fromRight ? outerLane / 2 : outerLane)
  const startX = fromRight ? parent.node.x + STEM_INSET : Math.max(laneX, parent.node.x + LANE_INSET)
  const bottom = parent.node.y + parent.node.height
  const turnY = bottom + ROW_GAP / 2
  const { x, y, height } = child.node
  const middle = y + height / 2
  const above = y - ROW_GAP / 2
  const intoSide = [{ x: laneX, y: middle }, { x, y: middle }]
  const intoTop = [{ x: laneX, y: above }, { x: x + STEM_INSET, y: above }, { x: x + STEM_INSET, y }]
  const into = child.slot === 'right' ? intoTop : intoSide
  const points = [{ x: startX, y: bottom }, { x: startX, y: turnY }, { x: laneX, y: turnY }, ...into]
  return { from: parent.node.botId, to: child.node.botId, points, d: polyline(points) }
}

function secondaryLines<P extends OnBoard>(
  edges: readonly Edge[],
  placed: ReadonlyMap<string, P>,
  rowsRight: number,
  selectedBotId: string | null,
  areBeside: (from: P, to: P) => boolean,
  toMargin: (bot: P, rowsRight: number, kind: Edge['kind']) => Point[],
) {
  const inHierarchy = (e: Edge) => e.kind === 'delegates' && !e.mutual && placed.get(e.to)?.parent === e.from
  const all = edges.filter((e) => e.from !== e.to && placed.has(e.from) && placed.has(e.to) && !inHierarchy(e))
  const clippedByLimit = all.length > MAX_SECONDARY_EDGES
  const drawn = clippedByLimit ? all.filter((e) => e.from === selectedBotId || e.to === selectedBotId) : all
  return {
    secondaryEdgesHiddenCount: all.length - drawn.length,
    secondaryEdges: drawn.map((e, i): SecondaryEdgePath => {
      const [from, to] = [placed.get(e.from)!, placed.get(e.to)!]
      const inlinePair = areBeside(from, to)
      const { points, d } = inlinePair
        ? acrossPair(from, to, e.kind)
        : arc(toMargin(from, rowsRight, e.kind), toMargin(to, rowsRight, e.kind).reverse(), rowsRight, i)
      return { from: e.from, to: e.to, kind: e.kind, mutual: e.mutual, inlinePair, clippedByLimit, points, d }
    }),
  }
}

/** The two kinds of relation between the same two bots are not drawn over each other. */
const kindOffset = (kind: Edge['kind']) => (kind === 'asks' ? 10 : 0)

function acrossPair(from: OnBoard, to: OnBoard, kind: Edge['kind']) {
  const y = from.node.y + from.node.height / 2 + kindOffset(kind)
  const toRight = from.node.x < to.node.x
  const points = [
    { x: toRight ? from.node.x + from.node.width : from.node.x, y },
    { x: toRight ? to.node.x : to.node.x + to.node.width, y },
  ]
  return { points, d: polyline(points) }
}

const ARC_LANES = 4

function arc(out: readonly Point[], back: readonly Point[], rowsRight: number, index: number) {
  const [a, b] = [out.at(-1)!, back[0]]
  // A curve stays on the near side of its control points, so this one stays inside the margin.
  const controlX = rowsRight + RIGHT_GUTTER * (1 - (index % ARC_LANES) / (ARC_LANES * 2))
  const curve = `C${controlX} ${a.y}, ${controlX} ${b.y}, ${b.x} ${b.y}`
  return { points: [...out, ...back], d: [polyline(out), curve, ...back.slice(1).map((p) => `L${p.x} ${p.y}`)].join(' ') }
}

function toMargin({ node, slot }: Placed, rowsRight: number, kind: Edge['kind']): Point[] {
  return slot === 'left'
    ? overPartnerToMargin(node, rowsRight, kind)
    : [{ x: rowsRight, y: node.y + node.height / 2 + kindOffset(kind) }]
}

function overPartnerToMargin(node: LayoutNode, rowsRight: number, kind: Edge['kind']): Point[] {
  const x = node.x + node.width / 2 + kindOffset(kind)
  const above = node.y - ROW_GAP / 2
  return [{ x, y: node.y }, { x, y: above }, { x: rowsRight, y: above }]
}

function overLineToMargin({ node, isLast }: InCell, rowsRight: number, kind: Edge['kind']): Point[] {
  if (!isLast) return overPartnerToMargin(node, rowsRight, kind)
  const y = node.y + node.height / 2 + kindOffset(kind)
  return [{ x: node.x + node.width, y }, { x: rowsRight, y }]
}

const polyline = (points: readonly Point[]) => `M${points.map((p) => `${p.x} ${p.y}`).join(' L')}`
