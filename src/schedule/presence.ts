// Presence (docs/design.md 8.5, ADR 0001 F3~F7): Orca tells the worker nothing when a panel is
// shown, hidden or closed, so a panel sends a report every 15 seconds while it is being drawn.
// A panel not heard from for more than 45 seconds has expired.

export type PresenceState = 'visible' | 'hidden'

export type Presence = {
  /** A heartbeat from the panel: it is being drawn. */
  report(panelId: string): void
  /** Visible while any panel reported in the last 45 seconds. */
  state(): PresenceState
}

export const PANEL_SILENCE_MS = 45_000

export function createPresence(clock: { now(): number }): Presence {
  /** When each panel last reported. */
  const lastReport = new Map<string, number>()

  return {
    report(panelId) {
      lastReport.set(panelId, clock.now())
    },
    state() {
      const now = clock.now()
      for (const [panelId, at] of lastReport) {
        if (now - at > PANEL_SILENCE_MS) lastReport.delete(panelId)
      }
      return lastReport.size > 0 ? 'visible' : 'hidden'
    },
  }
}
