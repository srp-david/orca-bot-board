// The status bar item (docs/design.md 3.5): `봇 보드`, `결정 N` in the accent tone while decisions
// wait, the warning tone while the CLI cannot be read. The tooltip holds numbers only (12.4).
import type { Snapshot } from './protocol.ts'
import { t } from './shared/i18n/index.ts'

export type StatusTone = 'neutral' | 'accent' | 'warning'
export type StatusView = { text: string; tone: StatusTone; tooltip: string }

/** The bot list or the mail failing now: the board cannot be trusted to show what waits. */
const cliFailing = (snapshot: Snapshot): boolean =>
  snapshot.sources.some((s) => (s.source === 'bots' || s.source === 'inbox') && s.error !== null)

/** What the status bar shows for `snapshot` (null before the first one) in the current language. */
export function statusView(snapshot: Snapshot | null): StatusView {
  const count = snapshot?.score.needsYou ?? 0
  const failing = snapshot !== null && cliFailing(snapshot)
  return {
    text: count > 0 ? t('status.decisions', { count }) : t('status.idle'),
    tone: failing ? 'warning' : count > 0 ? 'accent' : 'neutral',
    tooltip: t(failing ? 'status.tooltipCliFailing' : 'status.tooltip', { count }),
  }
}

export type StatusBar = {
  /** Tells the host only when the view differs from the last one it took. */
  show(snapshot: Snapshot | null): Promise<void>
}

export function createStatusBar(update: (view: StatusView) => Promise<void>): StatusBar {
  let shown: string | null = null
  /** Updates go out one after another, so the host ends on the latest view. */
  let last: Promise<void> = Promise.resolve()
  return {
    show(snapshot) {
      const view = statusView(snapshot)
      last = last.then(async () => {
        const key = JSON.stringify(view)
        if (key === shown) return
        try {
          await update(view)
          shown = key
        } catch {
          // Left as it was; the next show tries again.
        }
      })
      return last
    },
  }
}
