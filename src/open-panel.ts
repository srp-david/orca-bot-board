// Opening the board (docs/design.md 3.5, 12.1): while the panel is visible the status bar and
// `togglePanel` close the right sidebar; otherwise they open this plugin's own panel. Orca's host
// API has no call that opens a plugin panel, so that is the two allowlisted screen commands:
// `plugin list` to find this plugin's key, then `plugin open <key> --panel board`. They run only
// when the person asks, outside the read bucket, and touch no bot or work data.
import type { Reader } from './schedule/scheduler.ts'

export type ToggleOutcome = 'opened' | 'closed' | 'failed'

export type PanelToggleDeps = {
  /** Whether a panel reported in the last 45 seconds (Presence). */
  visible(): boolean
  reader: Reader
  /** `commands.run { action: 'sidebar.right.toggle' }`. */
  closeSidebar(): Promise<void>
}

export type PanelToggle = { toggle(): Promise<ToggleOutcome> }

/** The allowlist's plugin key shape (src/reader/allowlist.ts). */
const OWN_KEY = /^[a-z0-9][a-z0-9._-]{0,80}\.bot-board$/

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * This plugin's key in `orca plugin list --json` (`result.plugins[].key`), or null. Of several
 * matches (an installed copy and a development folder), a running or idle one goes first.
 */
export function ownPluginKey(output: unknown): string | null {
  const plugins = isRecord(output) && isRecord(output.result) ? output.result.plugins : undefined
  if (!Array.isArray(plugins)) return null
  const own = plugins.filter(isRecord).filter((p) => typeof p.key === 'string' && OWN_KEY.test(p.key))
  const live = own.find((p) => p.status === 'running' || p.status === 'idle')
  return ((live ?? own[0])?.key as string | undefined) ?? null
}

export function createPanelToggle(deps: PanelToggleDeps): PanelToggle {
  let key: string | null = null

  async function open(): Promise<ToggleOutcome> {
    if (key === null) {
      const list = await deps.reader.read({ kind: 'plugin.list' })
      key = list.ok ? ownPluginKey(list.data) : null
      if (key === null) return 'failed'
    }
    const opened = await deps.reader.read({ kind: 'plugin.open', key })
    if (opened.ok) return 'opened'
    key = null // looked up again next time: the plugin may have been reinstalled under another key
    return 'failed'
  }

  return {
    async toggle() {
      if (!deps.visible()) return await open()
      await deps.closeSidebar()
      return 'closed'
    },
  }
}
