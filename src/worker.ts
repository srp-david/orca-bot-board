// The plugin's worker. Orca calls activate(orca) once when the worker starts.
// It only wires modules together (docs/design.md 4.1).
import type { Disposable, HostErrorCode, OrcaWorkerApi } from 'orca/worker'
import { parseLayoutApplyInput } from './board/layout.ts'
import { createLayoutStore, type LayoutStore, type StoreContext } from './board/layout-store.ts'

export type LayoutContextProvider = () => StoreContext

const emptyLayoutContext: LayoutContextProvider = () => ({
  knownBotIds: [],
  graph: { bots: [], parent: {}, edges: [] },
})

/** What one activation owns; deactivate closes it. */
type Session = {
  store: LayoutStore
  disposables: Disposable[]
  stopping: boolean
}

let layoutContextProvider: LayoutContextProvider = emptyLayoutContext
let session: Session | null = null

/** Replaces the bot-list/inferred-graph provider for layout edits (wired by #7 and tests).
 *  It lasts until the next deactivate. */
export function setLayoutContextProvider(provider: LayoutContextProvider | null): void {
  layoutContextProvider = provider ?? emptyLayoutContext
}

function workerError(code: HostErrorCode, message: string): Error & { code: HostErrorCode } {
  return Object.assign(new Error(message), { code })
}

export default function activate(orca: OrcaWorkerApi): void {
  const store = createLayoutStore({ storage: orca.storage })
  const current: Session = { store, disposables: [], stopping: false }
  session = current

  const refuseWhileStopping = (): void => {
    if (current.stopping) throw workerError('unavailable', 'unavailable: worker is shutting down')
  }

  const unsubscribe = store.onChange((layout) => {
    orca.panels.post('layout.changed', { rev: layout.rev })
  })

  const getHandler = orca.panels.handle('layout.get', async () => {
    refuseWhileStopping()
    return await store.load()
  })

  const applyHandler = orca.panels.handle('layout.apply', async (input) => {
    refuseWhileStopping()
    const parsed = parseLayoutApplyInput(input)
    if (!parsed.ok) {
      throw workerError('invalid_params', `invalid_params: ${parsed.detail}`)
    }

    const res = await store.apply(parsed.value.baseRev, parsed.value.op, layoutContextProvider())
    if (!res.ok) {
      if (res.reason === 'conflict') {
        throw workerError('conflict', 'conflict: layout revision mismatch')
      }
      throw workerError('invalid_params', `${res.reason}: layout edit rejected`)
    }

    return { layout: res.layout }
  })

  current.disposables = [getHandler, applyHandler, { dispose: unsubscribe }]
}

/** Finishes accepted edits, saves, then releases handlers; a failed final save rejects. */
export async function deactivate(): Promise<void> {
  const current = session
  session = null
  layoutContextProvider = emptyLayoutContext
  if (!current) return

  current.stopping = true
  try {
    await current.store.close()
  } finally {
    for (const d of current.disposables) d.dispose()
  }
}
