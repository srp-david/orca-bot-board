// Layout edits: shown at once, sent one at a time, taken back when refused, and undone from memory
// (docs/design.md 7.4, 7.5).
import { applyEdit, type ApplyEditContext, type Layout, type LayoutBot, type LayoutGroup, type LayoutOp } from '../board/layout.ts'

export const MAX_UNDO = 20

export type Undoable = null | 'edit' | 'reset'

export type EditContext = Pick<ApplyEditContext, 'knownBotIds' | 'graph' | 'now'>

export type BoardEditDeps = {
  get(): Promise<Layout>
  apply(baseRev: number, op: LayoutOp): Promise<Layout>
  /** Null before the bots are known. */
  context(): EditContext | null
  changed(layout: Layout, undoable: Undoable): void
  saved(): void
  /** An edit was refused, and not for a conflict. */
  failed(error: unknown): void
  /** The latest layout could not be read after a conflict. */
  readFailed(error: unknown): void
}

export type BoardEdit = {
  /** False when the edit is not possible: then it is not sent. */
  edit(op: LayoutOp): boolean
  undo(): void
  /** Reads the layout after what is being sent. Rejects when it cannot be read. */
  pull(): Promise<void>
}

type Job =
  | { kind: 'edit'; op: LayoutOp }
  | { kind: 'undo' }
  | { kind: 'pull'; done(): void; failed(error: unknown): void }

/** A group as edits remember it: its id changes when an undo makes it again. */
type GroupRef = { id: string }

/** `nextStep`: 0 until the group is made again, under `ref.id`; past the last step when all of it is done. */
type RecreateGroup = { kind: 'recreateGroup'; ref: GroupRef; group: LayoutGroup; index: number; roots: string[]; nextStep: number }

type UndoEntry =
  | { kind: 'op'; op(): LayoutOp }
  | RecreateGroup
  | { kind: 'restoreBackup'; backup: Layout }

/** `impossible`: not sent. `retryable`: the same edit may be taken another time. */
type Sent = { kind: 'saved'; layout: Layout } | { kind: 'impossible' } | { kind: 'refused'; retryable: boolean }

export function createBoardEdit(deps: BoardEditDeps): BoardEdit {
  let confirmed: Layout | null = null
  let sending: { op: LayoutOp; backup: Layout | null } | null = null
  let waiting: Job[] = []
  let busy = false
  let undos: UndoEntry[] = []
  let groupRefs = new Map<string, GroupRef>()

  function result(layout: Layout, op: LayoutOp, backup: Layout | null = null): Layout | null {
    const context = deps.context()
    if (context === null) return null
    const res = applyEdit(layout, op, { ...context, backup })
    return res.ok ? res.layout : null
  }

  function shown(from: Layout): Layout {
    const first = sending === null ? from : (result(from, sending.op, sending.backup) ?? from)
    return waiting.reduce((layout, job) => (job.kind === 'edit' ? (result(layout, job.op) ?? layout) : layout), first)
  }

  function show() {
    if (confirmed === null) return
    const last = undos.at(-1)
    deps.changed(shown(confirmed), last === undefined ? null : last.kind === 'restoreBackup' ? 'reset' : 'edit')
  }

  function forgetUndos() {
    undos = []
    groupRefs = new Map()
  }

  function dropWaitingEdits() {
    waiting = waiting.filter((job) => job.kind === 'pull')
  }

  async function send(op: LayoutOp, backup: Layout | null = null): Promise<Sent> {
    if (confirmed === null || result(confirmed, op, backup) === null) return { kind: 'impossible' }
    sending = { op, backup }
    show()
    try {
      const layout = await deps.apply(confirmed.rev, op)
      sending = null
      confirmed = layout
      deps.saved()
      return { kind: 'saved', layout }
    } catch (error) {
      sending = null
      dropWaitingEdits()
      const code = (error as { code?: unknown } | null)?.code
      if (code === 'conflict') {
        forgetUndos()
        show()
        await read().catch(deps.readFailed)
      } else {
        show()
        deps.failed(error)
      }
      return { kind: 'refused', retryable: code !== 'invalid_params' }
    }
  }

  async function sendEdit(op: LayoutOp) {
    const before = confirmed
    const sent = await send(op)
    if (before !== null && sent.kind === 'saved') remember(op, before, sent.layout)
    show()
  }

  function remember(op: LayoutOp, before: Layout, after: Layout) {
    if (op.kind === 'reset') forgetUndos()
    // The worker drops the backup of a reset at the next edit of any kind.
    undos = undos.filter((entry) => entry.kind !== 'restoreBackup')
    const entry = opposite(op, before, after)
    const back = entry?.kind === 'op' ? result(after, entry.op()) : after
    if (entry !== null && back !== null) undos = [...undos, entry].slice(-MAX_UNDO)
  }

  function refOf(groupId: string): GroupRef {
    const ref = groupRefs.get(groupId) ?? { id: groupId }
    groupRefs.set(groupId, ref)
    return ref
  }

  function opposite(op: LayoutOp, before: Layout, after: Layout): UndoEntry | null {
    const inverse = (make: () => LayoutOp): UndoEntry => ({ kind: 'op', op: make })
    if (op.kind === 'reset') return { kind: 'restoreBackup', backup: before }
    if (op.kind === 'restoreBackup' || op.kind === 'setLocked') return null
    if (before.mode === 'auto') return inverse(() => ({ kind: 'reset' }))
    switch (op.kind) {
      case 'place':
        return null
      case 'setParent':
      case 'setGroup': {
        const { botId } = op
        const { parent, group } = before.bots[botId]
        const index = bucketOf(before.bots, parent, group).indexOf(botId)
        if (parent !== null) return inverse(() => ({ kind: 'setParent', botId, parentId: parent, index }))
        const ref = group === null ? null : refOf(group)
        return inverse(() => ({ kind: 'setGroup', botId, groupId: ref?.id ?? null, index }))
      }
      case 'groupCreate': {
        const made = after.groups.find(({ id }) => !before.groups.some((g) => g.id === id))
        if (made === undefined) return null
        const ref = refOf(made.id)
        return inverse(() => ({ kind: 'groupDelete', groupId: ref.id }))
      }
    }
    const index = before.groups.findIndex((g) => g.id === op.groupId)
    const group = before.groups[index]
    const ref = refOf(op.groupId)
    switch (op.kind) {
      case 'groupRename':
        return inverse(() => ({ kind: 'groupRename', groupId: ref.id, name: group.name }))
      case 'groupMove':
        return inverse(() => ({ kind: 'groupMove', groupId: ref.id, index }))
      case 'groupCollapse':
        return inverse(() => ({ kind: 'groupCollapse', groupId: ref.id, collapsed: group.collapsed }))
      case 'groupDelete':
        groupRefs.delete(op.groupId)
        return { kind: 'recreateGroup', ref, group, index, roots: bucketOf(before.bots, null, group.id), nextStep: 0 }
    }
  }

  async function undoLast() {
    const entry = undos.at(-1)
    if (entry === undefined) return
    const sent = entry.kind === 'op' ? await send(entry.op())
      : entry.kind === 'restoreBackup' ? await send({ kind: 'restoreBackup' }, entry.backup)
      : await recreateGroup(entry)
    if (sent.kind !== 'refused' || !sent.retryable) undos = undos.filter((e) => e !== entry)
    show()
  }

  async function recreateGroup(entry: RecreateGroup): Promise<Sent> {
    const { ref, group, index, roots } = entry
    if (entry.nextStep === 0) {
      const known = new Set(confirmed?.groups.map((g) => g.id))
      const created = await send({ kind: 'groupCreate', name: group.name })
      const made = created.kind === 'saved' ? created.layout.groups.find((g) => !known.has(g.id)) : undefined
      if (made === undefined) return created
      ref.id = made.id
      groupRefs.set(made.id, ref)
      entry.nextStep = 1
    }
    const steps: LayoutOp[] = [
      { kind: 'groupMove', groupId: ref.id, index },
      ...(group.collapsed ? [{ kind: 'groupCollapse', groupId: ref.id, collapsed: true } as const] : []),
      ...roots.map((botId) => ({ kind: 'setGroup', botId, groupId: ref.id }) as const),
    ]
    let last: Sent = { kind: 'impossible' }
    for (; entry.nextStep <= steps.length; entry.nextStep++) {
      last = await send(steps[entry.nextStep - 1])
      if (last.kind === 'refused') return { kind: 'refused', retryable: true }
    }
    return last
  }

  async function read() {
    const layout = await deps.get()
    if (confirmed !== null && editedPartOf(layout) !== editedPartOf(confirmed)) {
      forgetUndos()
      dropWaitingEdits()
    }
    confirmed = layout
    show()
  }

  async function work() {
    if (busy) return
    busy = true
    for (let job = waiting.shift(); job !== undefined; job = waiting.shift()) {
      if (job.kind === 'edit') await sendEdit(job.op)
      else if (job.kind === 'undo') await undoLast()
      else await read().then(job.done, job.failed)
    }
    busy = false
  }

  function add(job: Job) {
    waiting.push(job)
    if (busy) show()
    else void work()
  }

  return {
    edit(op) {
      if (confirmed === null || result(shown(confirmed), op) === null) return false
      add({ kind: 'edit', op })
      return true
    },
    undo: () => add({ kind: 'undo' }),
    pull: () => new Promise((done, failed) => add({ kind: 'pull', done, failed })),
  }
}

/**
 * Alike for two layouts of which neither was edited since the other. A worker that started again may give a
 * rev to another layout than before; `locked` is of each panel, and `lastSeenAt` changes without an edit.
 */
function editedPartOf({ rev, updatedAt, mode, groups, bots }: Layout): string {
  const groupParts = groups.map(({ id, name, collapsed }) => [id, name, collapsed])
  const botParts = Object.keys(bots).sort().map((id) => [id, bots[id].parent, bots[id].group, bots[id].order])
  return JSON.stringify([rev, updatedAt, mode, groupParts, botParts])
}

/** Every bot under one parent, or else every root of one group, in order; also the bots not in the bot list now. */
export function bucketOf(bots: Layout['bots'], parentId: string | null, groupId: string | null): string[] {
  const isIn = (bot: LayoutBot) => bot.parent === parentId && (parentId !== null || bot.group === groupId)
  return Object.keys(bots)
    .filter((id) => isIn(bots[id]))
    .sort((a, b) => bots[a].order - bots[b].order || (a < b ? -1 : 1))
}
