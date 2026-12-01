// Presence (docs/design.md 8.5, ADR 0001 F3~F7): Orca tells the worker nothing when a panel is
// shown, hidden or closed, so each panel reports every 15 seconds whether someone used it in
// the last 30 seconds. A panel not heard from for more than 45 seconds counts as closed.

export type PresenceState = 'visible' | 'hidden'

export type Presence = {
  /** The panel's latest news: whether it had pointer or key input in the last 30 seconds. */
  report(panelId: string, active: boolean): void
  /** Visible when a panel heard from in the last 45 seconds is active. */
  state(): PresenceState
}

export const PANEL_SILENCE_MS = 45_000

export function createPresence(clock: { now(): number }): Presence {
  const panels = new Map<string, { at: number; active: boolean }>()

  return {
    report(panelId, active) {
      panels.set(panelId, { at: clock.now(), active })
    },
    state() {
      const now = clock.now()
      let visible = false
      for (const [panelId, { at, active }] of panels) {
        if (now - at > PANEL_SILENCE_MS) panels.delete(panelId)
        else if (active) visible = true
      }
      return visible ? 'visible' : 'hidden'
    },
  }
}
