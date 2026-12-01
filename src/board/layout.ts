// Pure board layout edit rules, invariants, and view resolution (docs/design.md 5.3, 7).

export const LAYOUT_SCHEMA = 1
export const MAX_GROUPS = 50
export const MAX_GROUP_NAME_LENGTH = 40
export const BOT_EXPIRE_MS = 30 * 24 * 60 * 60 * 1000

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const GROUP_ID_RE = /^g-[0-9]{1,6}$/

/** Semantic rejection reason codes returned by applyEdit and surfaced in worker error messages. */
export const LAYOUT_ERROR_CODES = {
  read_only: 'read_only',
  invalid_bot_id: 'invalid_bot_id',
  invalid_group_id: 'invalid_group_id',
  unknown_bot: 'unknown_bot',
  unknown_group: 'unknown_group',
  bot_not_placed: 'bot_not_placed',
  bot_already_placed: 'bot_already_placed',
  cycle: 'cycle',
  invalid_group_name: 'invalid_group_name',
  group_limit: 'group_limit',
  invalid_index: 'invalid_index',
  no_backup: 'no_backup',
} as const

export type LayoutErrorCode = (typeof LAYOUT_ERROR_CODES)[keyof typeof LAYOUT_ERROR_CODES]

/** Auxiliary relation edge (docs/design.md 5.1). Exported here until #5/#10 move it to protocol.ts. */
export type Edge = {
  from: string
  to: string
  kind: 'delegates' | 'asks'
  score: number
  mutual: boolean
  lastAt: number
}

/** Inferred hierarchy and relation graph supplied by #10. */
export type InferredGraph = {
  bots: string[]
  parent: Record<string, string | null>
  edges: Edge[]
}

export type LayoutMode = 'auto' | 'manual'

export type LayoutGroup = {
  id: string
  name: string
  collapsed: boolean
}

export type LayoutBot = {
  parent: string | null
  group: string | null
  order: number
  lastSeenAt: number
}

/** Persisted layout shape stored under `layout.v1` (docs/design.md 5.3). */
export type Layout = {
  schema: number
  rev: number
  updatedAt: number
  mode: LayoutMode
  locked: boolean
  groups: LayoutGroup[]
  bots: Record<string, LayoutBot>
}

export type PlaceTarget =
  | { kind: 'parent'; parentId: string }
  | { kind: 'group'; groupId: string | null }

export type LayoutOp =
  | { kind: 'setParent'; botId: string; parentId: string | null; index?: number }
  | { kind: 'setGroup'; botId: string; groupId: string | null; index?: number }
  | { kind: 'place'; botId: string; target: PlaceTarget; index?: number }
  | { kind: 'groupCreate'; name: string }
  | { kind: 'groupRename'; groupId: string; name: string }
  | { kind: 'groupDelete'; groupId: string }
  | { kind: 'groupMove'; groupId: string; index: number }
  | { kind: 'groupCollapse'; groupId: string; collapsed: boolean }
  | { kind: 'setLocked'; locked: boolean }
  | { kind: 'reset' }
  | { kind: 'restoreBackup' }

export type ApplyEditContext = {
  knownBotIds: readonly string[]
  graph: InferredGraph
  now: number
  backup?: Layout | null
}

export type ApplyEditResult =
  | { ok: true; layout: Layout }
  | { ok: false; reason: LayoutErrorCode }

export type BoardNode = {
  botId: string
  children: BoardNode[]
}

export type BoardGroupView = {
  id: string
  name: string
  collapsed: boolean
  roots: BoardNode[]
}

export type UnplacedBot = {
  botId: string
  suggestedParent: string | null
}

export type BoardView = {
  readOnly: boolean
  mode: LayoutMode
  locked: boolean
  groups: BoardGroupView[]
  ungrouped: BoardNode[]
  unplaced: UnplacedBot[]
  edges: Edge[]
}

export type TouchLayoutResult = {
  layout: Layout
  changed: boolean
  structuralChange: boolean
}

export type LayoutApplyInput = {
  baseRev: number
  op: LayoutOp
}

export type ParseLayoutApplyResult =
  | { ok: true; value: LayoutApplyInput }
  | { ok: false; detail: string }

export function createEmptyLayout(): Layout {
  return {
    schema: LAYOUT_SCHEMA,
    rev: 0,
    updatedAt: 0,
    mode: 'auto',
    locked: true,
    groups: [],
    bots: {},
  }
}

export function isValidBotId(id: string): boolean {
  return UUID_RE.test(id)
}

export function isValidGroupId(id: string): boolean {
  return GROUP_ID_RE.test(id)
}

/** 1-40 characters counted as Unicode code points, not UTF-16 units; used by create and rename. */
function isValidGroupName(name: string): boolean {
  return [...name].length <= MAX_GROUP_NAME_LENGTH && name.trim().length >= 1
}

function isValidIndex(index: number | undefined): boolean {
  return index === undefined || (Number.isInteger(index) && index >= 0)
}

export function cloneLayout(layout: Layout): Layout {
  const bots: Record<string, LayoutBot> = {}
  for (const [id, entry] of Object.entries(layout.bots)) {
    bots[id] = { ...entry }
  }
  return {
    schema: layout.schema,
    rev: layout.rev,
    updatedAt: layout.updatedAt,
    mode: layout.mode,
    locked: layout.locked,
    groups: layout.groups.map((g) => ({ ...g })),
    bots,
  }
}

function fail(reason: LayoutErrorCode): ApplyEditResult {
  return { ok: false, reason }
}

function ok(layout: Layout): ApplyEditResult {
  return { ok: true, layout }
}

/** Resolves inferred parents safely, dropping self-links, unknown targets, and cycles. */
function sanitizeInferredParents(graph: InferredGraph): Map<string, string | null> {
  const present = new Set(graph.bots)
  const resolved = new Map<string, string | null>()
  for (const id of graph.bots) {
    const candidate = graph.parent[id] ?? null
    if (candidate === null || candidate === id || !present.has(candidate)) {
      resolved.set(id, null)
      continue
    }
    // Walk already-resolved edges to ensure adding id -> candidate creates no cycle.
    let cur: string | null = candidate
    let createsCycle = false
    const seen = new Set<string>([id])
    while (cur !== null) {
      if (seen.has(cur)) {
        createsCycle = true
        break
      }
      seen.add(cur)
      cur = resolved.get(cur) ?? null
    }
    resolved.set(id, createsCycle ? null : candidate)
  }
  return resolved
}

/** Materializes the current auto graph into `bots` when transitioning auto -> manual. */
function materializeAutoBots(graph: InferredGraph, now: number): Record<string, LayoutBot> {
  const parents = sanitizeInferredParents(graph)
  const bucketCounts = new Map<string, number>()
  const bots: Record<string, LayoutBot> = {}

  for (const id of graph.bots) {
    const parent = parents.get(id) ?? null
    const bucketKey = parent === null ? '' : parent
    const order = bucketCounts.get(bucketKey) ?? 0
    bucketCounts.set(bucketKey, order + 1)
    bots[id] = {
      parent,
      group: null,
      order,
      lastSeenAt: now,
    }
  }
  return bots
}

function rootGroupOf(bots: Record<string, LayoutBot>, botId: string): string | null {
  let cur: string | null = botId
  const seen = new Set<string>()
  while (cur !== null && Object.hasOwn(bots, cur) && !seen.has(cur)) {
    seen.add(cur)
    const entry = bots[cur]
    if (entry.parent === null) return entry.group
    cur = entry.parent
  }
  return null
}

function createsCycle(bots: Record<string, LayoutBot>, botId: string, newParentId: string): boolean {
  let cur: string | null = newParentId
  const seen = new Set<string>()
  while (cur !== null && !seen.has(cur)) {
    if (cur === botId) return true
    seen.add(cur)
    cur = Object.hasOwn(bots, cur) ? bots[cur].parent : null
  }
  return false
}

function compareByOrder(bots: Record<string, LayoutBot>, a: string, b: string): number {
  const diff = bots[a].order - bots[b].order
  return diff !== 0 ? diff : a < b ? -1 : a > b ? 1 : 0
}

function siblingsInBucket(
  bots: Record<string, LayoutBot>,
  parentId: string | null,
  groupId: string | null,
  excludeId?: string,
): string[] {
  const list: string[] = []
  for (const [id, entry] of Object.entries(bots)) {
    if (id === excludeId) continue
    if (parentId !== null) {
      if (entry.parent === parentId) list.push(id)
    } else if (entry.parent === null && entry.group === groupId) {
      list.push(id)
    }
  }
  list.sort((a, b) => compareByOrder(bots, a, b))
  return list
}

function renumber(bots: Record<string, LayoutBot>, ids: readonly string[]): void {
  for (let i = 0; i < ids.length; i++) {
    bots[ids[i]].order = i
  }
}

function insertAt(ids: string[], id: string, index: number | undefined): string[] {
  const pos = index === undefined ? ids.length : Math.min(index, ids.length)
  ids.splice(pos, 0, id)
  return ids
}

function nextGroupId(groups: readonly LayoutGroup[]): string {
  const used = new Set<number>()
  let max = 0
  for (const g of groups) {
    const num = Number(g.id.slice(2))
    if (Number.isInteger(num) && num >= 0) {
      used.add(num)
      if (num > max) max = num
    }
  }
  if (max < 999_999) return `g-${max + 1}`
  for (let n = 1; n <= 999_999; n++) {
    if (!used.has(n)) return `g-${n}`
  }
  return 'g-1'
}

function hasGroup(groups: readonly LayoutGroup[], groupId: string): boolean {
  return groups.some((g) => g.id === groupId)
}

/** Pure state transition for all board layout edit commands. */
export function applyEdit(layout: Layout, op: LayoutOp, ctx: ApplyEditContext): ApplyEditResult {
  if (layout.schema > LAYOUT_SCHEMA) {
    return fail(LAYOUT_ERROR_CODES.read_only)
  }

  // Operations that do not trigger auto -> manual materialization.
  if (op.kind === 'setLocked') {
    const next = cloneLayout(layout)
    next.locked = op.locked
    next.updatedAt = ctx.now
    return ok(next)
  }

  if (op.kind === 'reset') {
    return ok({
      schema: LAYOUT_SCHEMA,
      rev: layout.rev,
      updatedAt: ctx.now,
      mode: 'auto',
      locked: layout.locked,
      groups: [],
      bots: {},
    })
  }

  if (op.kind === 'restoreBackup') {
    if (!ctx.backup) return fail(LAYOUT_ERROR_CODES.no_backup)
    if (ctx.backup.schema > LAYOUT_SCHEMA) return fail(LAYOUT_ERROR_CODES.read_only)
    const restored = cloneLayout(ctx.backup)
    restored.schema = LAYOUT_SCHEMA
    restored.rev = layout.rev
    restored.updatedAt = ctx.now
    return ok(restored)
  }

  // All remaining edits materialize auto layout into manual mode first.
  const next = cloneLayout(layout)
  if (next.mode === 'auto') {
    next.mode = 'manual'
    next.groups = []
    next.bots = materializeAutoBots(ctx.graph, ctx.now)
  }

  const knownSet = new Set(ctx.knownBotIds)

  switch (op.kind) {
    case 'setParent': {
      if (!isValidBotId(op.botId)) return fail(LAYOUT_ERROR_CODES.invalid_bot_id)
      if (!knownSet.has(op.botId)) return fail(LAYOUT_ERROR_CODES.unknown_bot)
      if (!Object.hasOwn(next.bots, op.botId)) return fail(LAYOUT_ERROR_CODES.bot_not_placed)
      if (!isValidIndex(op.index)) return fail(LAYOUT_ERROR_CODES.invalid_index)

      if (op.parentId !== null) {
        if (!isValidBotId(op.parentId)) return fail(LAYOUT_ERROR_CODES.invalid_bot_id)
        if (!knownSet.has(op.parentId)) return fail(LAYOUT_ERROR_CODES.unknown_bot)
        if (!Object.hasOwn(next.bots, op.parentId)) return fail(LAYOUT_ERROR_CODES.bot_not_placed)
        if (createsCycle(next.bots, op.botId, op.parentId)) return fail(LAYOUT_ERROR_CODES.cycle)
      }

      const prev = next.bots[op.botId]
      const oldParent = prev.parent
      const oldGroup = prev.group
      const targetGroup = op.parentId === null ? rootGroupOf(next.bots, op.botId) : null

      const oldSiblings = siblingsInBucket(next.bots, oldParent, oldGroup, op.botId)
      renumber(next.bots, oldSiblings)

      prev.parent = op.parentId
      prev.group = targetGroup

      const targetSiblings = siblingsInBucket(next.bots, op.parentId, targetGroup, op.botId)
      insertAt(targetSiblings, op.botId, op.index)
      renumber(next.bots, targetSiblings)

      next.updatedAt = ctx.now
      return ok(next)
    }

    case 'setGroup': {
      if (!isValidBotId(op.botId)) return fail(LAYOUT_ERROR_CODES.invalid_bot_id)
      if (!knownSet.has(op.botId)) return fail(LAYOUT_ERROR_CODES.unknown_bot)
      if (!Object.hasOwn(next.bots, op.botId)) return fail(LAYOUT_ERROR_CODES.bot_not_placed)
      if (!isValidIndex(op.index)) return fail(LAYOUT_ERROR_CODES.invalid_index)

      if (op.groupId !== null) {
        if (!isValidGroupId(op.groupId)) return fail(LAYOUT_ERROR_CODES.invalid_group_id)
        if (!hasGroup(next.groups, op.groupId)) return fail(LAYOUT_ERROR_CODES.unknown_group)
      }

      const prev = next.bots[op.botId]
      const oldSiblings = siblingsInBucket(next.bots, prev.parent, prev.group, op.botId)
      renumber(next.bots, oldSiblings)

      prev.parent = null
      prev.group = op.groupId

      const targetRoots = siblingsInBucket(next.bots, null, op.groupId, op.botId)
      insertAt(targetRoots, op.botId, op.index)
      renumber(next.bots, targetRoots)

      next.updatedAt = ctx.now
      return ok(next)
    }

    case 'place': {
      if (!isValidBotId(op.botId)) return fail(LAYOUT_ERROR_CODES.invalid_bot_id)
      if (!knownSet.has(op.botId)) return fail(LAYOUT_ERROR_CODES.unknown_bot)
      if (Object.hasOwn(next.bots, op.botId)) return fail(LAYOUT_ERROR_CODES.bot_already_placed)
      if (!isValidIndex(op.index)) return fail(LAYOUT_ERROR_CODES.invalid_index)

      let parentId: string | null = null
      let groupId: string | null = null

      if (op.target.kind === 'parent') {
        if (!isValidBotId(op.target.parentId)) return fail(LAYOUT_ERROR_CODES.invalid_bot_id)
        if (!knownSet.has(op.target.parentId)) return fail(LAYOUT_ERROR_CODES.unknown_bot)
        if (!Object.hasOwn(next.bots, op.target.parentId)) {
          return fail(LAYOUT_ERROR_CODES.bot_not_placed)
        }
        parentId = op.target.parentId
      } else {
        if (op.target.groupId !== null) {
          if (!isValidGroupId(op.target.groupId)) return fail(LAYOUT_ERROR_CODES.invalid_group_id)
          if (!hasGroup(next.groups, op.target.groupId)) {
            return fail(LAYOUT_ERROR_CODES.unknown_group)
          }
        }
        groupId = op.target.groupId
      }

      const targetSiblings = siblingsInBucket(next.bots, parentId, groupId)
      next.bots[op.botId] = {
        parent: parentId,
        group: groupId,
        order: 0,
        lastSeenAt: ctx.now,
      }
      insertAt(targetSiblings, op.botId, op.index)
      renumber(next.bots, targetSiblings)

      next.updatedAt = ctx.now
      return ok(next)
    }

    case 'groupCreate': {
      if (!isValidGroupName(op.name)) return fail(LAYOUT_ERROR_CODES.invalid_group_name)
      if (next.groups.length >= MAX_GROUPS) return fail(LAYOUT_ERROR_CODES.group_limit)
      next.groups.push({
        id: nextGroupId(next.groups),
        name: op.name.trim(),
        collapsed: false,
      })
      next.updatedAt = ctx.now
      return ok(next)
    }

    case 'groupRename': {
      if (!isValidGroupId(op.groupId)) return fail(LAYOUT_ERROR_CODES.invalid_group_id)
      const group = next.groups.find((g) => g.id === op.groupId)
      if (!group) return fail(LAYOUT_ERROR_CODES.unknown_group)
      if (!isValidGroupName(op.name)) return fail(LAYOUT_ERROR_CODES.invalid_group_name)
      group.name = op.name.trim()
      next.updatedAt = ctx.now
      return ok(next)
    }

    case 'groupDelete': {
      if (!isValidGroupId(op.groupId)) return fail(LAYOUT_ERROR_CODES.invalid_group_id)
      const idx = next.groups.findIndex((g) => g.id === op.groupId)
      if (idx === -1) return fail(LAYOUT_ERROR_CODES.unknown_group)

      next.groups.splice(idx, 1)
      const ungroupedRoots = siblingsInBucket(next.bots, null, null)
      const deletedRoots = siblingsInBucket(next.bots, null, op.groupId)
      for (const id of deletedRoots) {
        next.bots[id].group = null
      }
      renumber(next.bots, [...ungroupedRoots, ...deletedRoots])

      next.updatedAt = ctx.now
      return ok(next)
    }

    case 'groupMove': {
      if (!isValidGroupId(op.groupId)) return fail(LAYOUT_ERROR_CODES.invalid_group_id)
      const idx = next.groups.findIndex((g) => g.id === op.groupId)
      if (idx === -1) return fail(LAYOUT_ERROR_CODES.unknown_group)
      if (!isValidIndex(op.index)) return fail(LAYOUT_ERROR_CODES.invalid_index)

      const [moved] = next.groups.splice(idx, 1)
      const targetIdx = Math.min(op.index, next.groups.length)
      next.groups.splice(targetIdx, 0, moved)

      next.updatedAt = ctx.now
      return ok(next)
    }

    case 'groupCollapse': {
      if (!isValidGroupId(op.groupId)) return fail(LAYOUT_ERROR_CODES.invalid_group_id)
      const group = next.groups.find((g) => g.id === op.groupId)
      if (!group) return fail(LAYOUT_ERROR_CODES.unknown_group)
      group.collapsed = op.collapsed
      next.updatedAt = ctx.now
      return ok(next)
    }
  }
}

function buildAutoRoots(graph: InferredGraph): BoardNode[] {
  const parents = sanitizeInferredParents(graph)
  const childrenMap = new Map<string, string[]>()
  const rootIds: string[] = []

  for (const id of graph.bots) {
    const p = parents.get(id) ?? null
    if (p === null) {
      rootIds.push(id)
    } else {
      let list = childrenMap.get(p)
      if (!list) {
        list = []
        childrenMap.set(p, list)
      }
      list.push(id)
    }
  }

  const visited = new Set<string>()
  const toNode = (id: string): BoardNode => {
    visited.add(id)
    const childIds = childrenMap.get(id) ?? []
    const children: BoardNode[] = []
    for (const cid of childIds) {
      if (!visited.has(cid)) children.push(toNode(cid))
    }
    return { botId: id, children }
  }

  return rootIds.map(toNode)
}

type RootCandidate = { botId: string; promoted: boolean; order: number }

function sortRootCandidates(list: RootCandidate[]): RootCandidate[] {
  return list.sort((a, b) => {
    const pDiff = (a.promoted ? 1 : 0) - (b.promoted ? 1 : 0)
    if (pDiff !== 0) return pDiff
    const oDiff = a.order - b.order
    if (oDiff !== 0) return oDiff
    return a.botId < b.botId ? -1 : a.botId > b.botId ? 1 : 0
  })
}

/** Resolves the current graph and stored layout into a renderable BoardView (docs/design.md 5.3). */
export function resolveBoard(graph: InferredGraph, layout: Layout, _now: number): BoardView {
  if (layout.schema > LAYOUT_SCHEMA) {
    return {
      readOnly: true,
      mode: 'auto',
      locked: true,
      groups: [],
      ungrouped: buildAutoRoots(graph),
      unplaced: [],
      edges: graph.edges,
    }
  }

  if (layout.mode === 'auto') {
    return {
      readOnly: false,
      mode: 'auto',
      locked: layout.locked,
      groups: [],
      ungrouped: buildAutoRoots(graph),
      unplaced: [],
      edges: graph.edges,
    }
  }

  const presentSet = new Set(graph.bots)
  const validGroupIds = new Set(layout.groups.map((g) => g.id))
  const unplaced: UnplacedBot[] = []
  const childrenByParent = new Map<string, string[]>()
  const rootsByGroup = new Map<string, RootCandidate[]>()
  for (const g of layout.groups) rootsByGroup.set(g.id, [])
  const ungroupedRoots: RootCandidate[] = []

  for (const id of graph.bots) {
    if (!Object.hasOwn(layout.bots, id)) {
      const candidate = graph.parent[id] ?? null
      const suggestedParent =
        candidate !== null && candidate !== id && presentSet.has(candidate) ? candidate : null
      unplaced.push({ botId: id, suggestedParent })
      continue
    }

    const entry = layout.bots[id]
    const parentPresent =
      entry.parent !== null &&
      entry.parent !== id &&
      presentSet.has(entry.parent) &&
      Object.hasOwn(layout.bots, entry.parent)

    if (parentPresent && entry.parent !== null) {
      let list = childrenByParent.get(entry.parent)
      if (!list) {
        list = []
        childrenByParent.set(entry.parent, list)
      }
      list.push(id)
    } else {
      const promoted = entry.parent !== null
      const rawGroup = promoted ? rootGroupOf(layout.bots, id) : entry.group
      const groupId = rawGroup !== null && validGroupIds.has(rawGroup) ? rawGroup : null
      const item: RootCandidate = { botId: id, promoted, order: entry.order }
      if (groupId !== null) {
        rootsByGroup.get(groupId)!.push(item)
      } else {
        ungroupedRoots.push(item)
      }
    }
  }

  for (const list of childrenByParent.values()) {
    list.sort((a, b) => compareByOrder(layout.bots, a, b))
  }

  const visited = new Set<string>()
  const toNode = (id: string): BoardNode => {
    visited.add(id)
    const childIds = childrenByParent.get(id) ?? []
    const children: BoardNode[] = []
    for (const cid of childIds) {
      if (!visited.has(cid)) children.push(toNode(cid))
    }
    return { botId: id, children }
  }

  const groups: BoardGroupView[] = layout.groups.map((g) => ({
    id: g.id,
    name: g.name,
    collapsed: g.collapsed,
    roots: sortRootCandidates(rootsByGroup.get(g.id)!).map((c) => toNode(c.botId)),
  }))

  const ungrouped = sortRootCandidates(ungroupedRoots).map((c) => toNode(c.botId))

  return {
    readOnly: false,
    mode: 'manual',
    locked: layout.locked,
    groups,
    ungrouped,
    unplaced,
    edges: graph.edges,
  }
}

/** Updates `lastSeenAt` for present bots and prunes bots missing for more than 30 days. */
export function touchLayout(
  layout: Layout,
  presentBotIds: readonly string[],
  now: number,
): TouchLayoutResult {
  if (layout.schema > LAYOUT_SCHEMA || layout.mode === 'auto') {
    return { layout, changed: false, structuralChange: false }
  }

  const presentSet = new Set(presentBotIds)
  const validGroupIds = new Set(layout.groups.map((g) => g.id))
  const expired = new Set<string>()

  for (const [id, entry] of Object.entries(layout.bots)) {
    if (!presentSet.has(id) && now - entry.lastSeenAt > BOT_EXPIRE_MS) {
      expired.add(id)
    }
  }

  let changed = expired.size > 0
  if (!changed) {
    for (const id of presentSet) {
      if (Object.hasOwn(layout.bots, id) && layout.bots[id].lastSeenAt !== now) {
        changed = true
        break
      }
    }
  }
  if (!changed) {
    return { layout, changed: false, structuralChange: false }
  }

  const next = cloneLayout(layout)

  // Compute target group for surviving children of expired parents before deletion.
  const promotedGroup = new Map<string, string | null>()
  if (expired.size > 0) {
    for (const [id, entry] of Object.entries(layout.bots)) {
      if (expired.has(id)) continue
      if (entry.parent !== null && expired.has(entry.parent)) {
        const g = rootGroupOf(layout.bots, id)
        promotedGroup.set(id, g !== null && validGroupIds.has(g) ? g : null)
      }
    }
    for (const id of expired) {
      delete next.bots[id]
    }
  }

  for (const id of presentSet) {
    if (Object.hasOwn(next.bots, id)) {
      next.bots[id].lastSeenAt = now
    }
  }

  const affectedRootGroups = new Set<string | null>()
  for (const [id, targetGroup] of promotedGroup) {
    next.bots[id].parent = null
    next.bots[id].group = targetGroup
    affectedRootGroups.add(targetGroup)
  }

  if (expired.size > 0) {
    // Renumber any root buckets that received promoted bots (real roots first, then promoted).
    for (const groupId of affectedRootGroups) {
      const candidates: RootCandidate[] = []
      for (const [id, entry] of Object.entries(next.bots)) {
        if (entry.parent === null && entry.group === groupId) {
          candidates.push({ botId: id, promoted: promotedGroup.has(id), order: entry.order })
        }
      }
      renumber(
        next.bots,
        sortRootCandidates(candidates).map((c) => c.botId),
      )
    }
    // Also compact sibling orders in buckets that lost expired bots.
    const seenParents = new Set<string | null>()
    const seenGroups = new Set<string | null>()
    for (const id of expired) {
      const old = layout.bots[id]
      if (old.parent !== null) {
        if (!expired.has(old.parent) && Object.hasOwn(next.bots, old.parent)) {
          seenParents.add(old.parent)
        }
      } else {
        seenGroups.add(old.group)
      }
    }
    for (const p of seenParents) {
      renumber(next.bots, siblingsInBucket(next.bots, p, null))
    }
    for (const g of seenGroups) {
      if (!affectedRootGroups.has(g)) {
        renumber(next.bots, siblingsInBucket(next.bots, null, g))
      }
    }
  }

  return {
    layout: next,
    changed: true,
    structuralChange: expired.size > 0,
  }
}

const MAX_RAW_STRING_LEN = 256

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonNegSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isBoundedString(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_RAW_STRING_LEN
}

/** True when every own key (string or symbol, `__proto__` included) is in `allowed`. */
function hasOnlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Reflect.ownKeys(value).every((key) => typeof key === 'string' && allowed.includes(key))
}

const OP_KEYS: Record<LayoutOp['kind'], readonly string[]> = {
  setParent: ['kind', 'botId', 'parentId', 'index'],
  setGroup: ['kind', 'botId', 'groupId', 'index'],
  place: ['kind', 'botId', 'target', 'index'],
  groupCreate: ['kind', 'name'],
  groupRename: ['kind', 'groupId', 'name'],
  groupDelete: ['kind', 'groupId'],
  groupMove: ['kind', 'groupId', 'index'],
  groupCollapse: ['kind', 'groupId', 'collapsed'],
  setLocked: ['kind', 'locked'],
  reset: ['kind'],
  restoreBackup: ['kind'],
}

const PLACE_TARGET_KEYS: Record<PlaceTarget['kind'], readonly string[]> = {
  parent: ['kind', 'parentId'],
  group: ['kind', 'groupId'],
}

const APPLY_INPUT_KEYS = ['baseRev', 'op'] as const

function parseOptionalIndex(value: unknown): { ok: true; index?: number } | { ok: false } {
  if (value === undefined) return { ok: true }
  if (!isNonNegSafeInt(value)) return { ok: false }
  return { ok: true, index: value }
}

function parseLayoutOp(raw: unknown): LayoutOp | null {
  if (!isPlainRecord(raw) || typeof raw.kind !== 'string') return null
  if (!Object.hasOwn(OP_KEYS, raw.kind)) return null
  if (!hasOnlyKeys(raw, OP_KEYS[raw.kind as LayoutOp['kind']])) return null

  switch (raw.kind) {
    case 'setParent': {
      if (!isBoundedString(raw.botId)) return null
      if (raw.parentId !== null && !isBoundedString(raw.parentId)) return null
      const idx = parseOptionalIndex(raw.index)
      if (!idx.ok) return null
      return idx.index === undefined
        ? { kind: 'setParent', botId: raw.botId, parentId: raw.parentId }
        : { kind: 'setParent', botId: raw.botId, parentId: raw.parentId, index: idx.index }
    }

    case 'setGroup': {
      if (!isBoundedString(raw.botId)) return null
      if (raw.groupId !== null && !isBoundedString(raw.groupId)) return null
      const idx = parseOptionalIndex(raw.index)
      if (!idx.ok) return null
      return idx.index === undefined
        ? { kind: 'setGroup', botId: raw.botId, groupId: raw.groupId }
        : { kind: 'setGroup', botId: raw.botId, groupId: raw.groupId, index: idx.index }
    }

    case 'place': {
      if (!isBoundedString(raw.botId) || !isPlainRecord(raw.target)) return null
      const idx = parseOptionalIndex(raw.index)
      if (!idx.ok) return null
      let target: PlaceTarget
      if (
        (raw.target.kind !== 'parent' && raw.target.kind !== 'group') ||
        !hasOnlyKeys(raw.target, PLACE_TARGET_KEYS[raw.target.kind])
      ) {
        return null
      }
      if (raw.target.kind === 'parent') {
        if (!isBoundedString(raw.target.parentId)) return null
        target = { kind: 'parent', parentId: raw.target.parentId }
      } else {
        if (raw.target.groupId !== null && !isBoundedString(raw.target.groupId)) return null
        target = { kind: 'group', groupId: raw.target.groupId }
      }
      return idx.index === undefined
        ? { kind: 'place', botId: raw.botId, target }
        : { kind: 'place', botId: raw.botId, target, index: idx.index }
    }

    case 'groupCreate': {
      if (!isBoundedString(raw.name)) return null
      return { kind: 'groupCreate', name: raw.name }
    }

    case 'groupRename': {
      if (!isBoundedString(raw.groupId) || !isBoundedString(raw.name)) return null
      return { kind: 'groupRename', groupId: raw.groupId, name: raw.name }
    }

    case 'groupDelete': {
      if (!isBoundedString(raw.groupId)) return null
      return { kind: 'groupDelete', groupId: raw.groupId }
    }

    case 'groupMove': {
      if (!isBoundedString(raw.groupId) || !isNonNegSafeInt(raw.index)) return null
      return { kind: 'groupMove', groupId: raw.groupId, index: raw.index }
    }

    case 'groupCollapse': {
      if (!isBoundedString(raw.groupId) || typeof raw.collapsed !== 'boolean') return null
      return { kind: 'groupCollapse', groupId: raw.groupId, collapsed: raw.collapsed }
    }

    case 'setLocked': {
      if (typeof raw.locked !== 'boolean') return null
      return { kind: 'setLocked', locked: raw.locked }
    }

    case 'reset':
      return { kind: 'reset' }

    case 'restoreBackup':
      return { kind: 'restoreBackup' }

    default:
      return null
  }
}

/** Boundary parser for `layout.apply` RPC payloads (docs/design.md 7.5, 9). */
export function parseLayoutApplyInput(raw: unknown): ParseLayoutApplyResult {
  if (!isPlainRecord(raw)) return { ok: false, detail: 'payload must be an object' }
  if (!hasOnlyKeys(raw, APPLY_INPUT_KEYS)) return { ok: false, detail: 'payload has unknown keys' }
  if (!isNonNegSafeInt(raw.baseRev)) return { ok: false, detail: 'baseRev must be a non-negative integer' }
  const op = parseLayoutOp(raw.op)
  if (!op) return { ok: false, detail: 'invalid op shape' }
  return { ok: true, value: { baseRev: raw.baseRev, op } }
}
