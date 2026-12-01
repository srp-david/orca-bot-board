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

let layoutContextProvider: LayoutContextProvider = emptyLayoutContext
let activeStore: LayoutStore | null = null
let activeDisposables: Disposable[] = []

/** Replaces the bot-list/inferred-graph provider for layout edits (wired by #7 and tests). */
export function setLayoutContextProvider(provider: LayoutContextProvider | null): void {
  layoutContextProvider = provider ?? emptyLayoutContext
}

function workerError(code: HostErrorCode, message: string): Error & { code: HostErrorCode } {
  return Object.assign(new Error(message), { code })
}

export default function activate(orca: OrcaWorkerApi): void {
  const store = createLayoutStore({ storage: orca.storage })
  activeStore = store

  const unsubscribe = store.onChange((layout) => {
    orca.panels.post('layout.changed', { rev: layout.rev })
  })

  const getHandler = orca.panels.handle('layout.get', async () => {
    return await store.load()
  })

  const applyHandler = orca.panels.handle('layout.apply', async (input) => {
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

  activeDisposables = [
    getHandler,
    applyHandler,
    { dispose: unsubscribe },
  ]
}

export async function deactivate(): Promise<void> {
  const store = activeStore
  const disposables = activeDisposables
  activeStore = null
  activeDisposables = []

  for (const d of disposables) d.dispose()
  if (store) {
    await store.flush()
    store.dispose()
  }
}
