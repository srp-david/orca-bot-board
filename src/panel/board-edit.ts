// Layout edits: shown at once, sent one at a time, taken back when refused (docs/design.md 7.5).
import { applyEdit, type ApplyEditContext, type Layout, type LayoutOp } from '../board/layout.ts'

/** What can be undone: nothing, the last edit, or the reset that was just made (docs/design.md 7.4). */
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
  | { kind: 'pull'; done(): void; failed(error: unknown): void }

export function createBoardEdit(deps: BoardEditDeps): BoardEdit {
  /** The layout the worker answered last. */
  let confirmed: Layout | null = null
  let sending: LayoutOp | null = null
  let waiting: Job[] = []
  let busy = false

  function result(layout: Layout, op: LayoutOp): Layout | null {
    const context = deps.context()
    if (context === null) return null
    const res = applyEdit(layout, op, context)
    return res.ok ? res.layout : null
  }

  function shown(from: Layout): Layout {
    const ops = waiting.flatMap((job) => (job.kind === 'edit' ? [job.op] : []))
    return [...(sending === null ? [] : [sending]), ...ops].reduce((layout, op) => result(layout, op) ?? layout, from)
  }

  function show() {
    if (confirmed !== null) deps.changed(shown(confirmed), null)
  }

  async function send(op: LayoutOp) {
    if (confirmed === null || result(confirmed, op) === null) return show()
    sending = op
    show()
    try {
      const answered = await deps.apply(confirmed.rev, op)
      sending = null
      confirmed = answered
      deps.saved()
      show()
    } catch (error) {
      sending = null
      waiting = waiting.filter((job) => job.kind === 'pull')
      show()
      if ((error as { code?: unknown } | null)?.code !== 'conflict') return deps.failed(error)
      await read().catch(deps.readFailed)
    }
  }

  async function read() {
    const layout = await deps.get()
    confirmed = layout
    show()
  }

  async function work() {
    if (busy) return
    busy = true
    for (let job = waiting.shift(); job !== undefined; job = waiting.shift()) {
      if (job.kind === 'edit') await send(job.op)
      else await read().then(job.done, job.failed)
    }
    busy = false
  }

  function add(job: Job) {
    waiting.push(job)
    void work()
  }

  return {
    edit(op) {
      if (confirmed === null || result(shown(confirmed), op) === null) return false
      add({ kind: 'edit', op })
      if (sending !== op) show()
      return true
    },
    undo() {},
    pull: () => new Promise((done, failed) => add({ kind: 'pull', done, failed })),
  }
}
