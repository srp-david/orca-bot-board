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

function isValidGroupName(name: string): boolean {
  return name.length <= MAX_GROUP_NAME_LENGTH && name.trim().length >= 1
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
