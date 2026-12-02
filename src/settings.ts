// The plugin settings the worker uses (docs/design.md 5.4), read through `settings:own`. Each value
// is checked against the manifest's range here, at the boundary; out of range is the default.
// `backgroundSeconds` 1 to 59 passes as it is: the Scheduler counts it as 60 (#6).
import type { Clock } from './schedule/scheduler.ts'

export type LanguageSetting = 'ko' | 'en' | 'auto'

export type WorkerSettings = {
  language: LanguageSetting
  visibleSeconds: number
  backgroundSeconds: number
  staleNeedsYouMinutes: number
  notifyStaleDecisions: boolean
  correlateItems: boolean
  demoData: boolean
  orcaCli: string
  orcaDataDir: string
}

export const DEFAULT_SETTINGS: WorkerSettings = {
  language: 'ko',
  visibleSeconds: 20,
  backgroundSeconds: 60,
  staleNeedsYouMinutes: 30,
  notifyStaleDecisions: false,
  correlateItems: false,
  demoData: false,
  orcaCli: '',
  orcaDataDir: '',
}

const wholeIn = (value: unknown, min: number, max: number, fallback: number): number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : fallback

export function parseSettings(raw: Record<string, unknown>): WorkerSettings {
  const d = DEFAULT_SETTINGS
  return {
    language: raw.language === 'ko' || raw.language === 'en' || raw.language === 'auto' ? raw.language : d.language,
    visibleSeconds: wholeIn(raw.visibleSeconds, 15, 120, d.visibleSeconds),
    backgroundSeconds: wholeIn(raw.backgroundSeconds, 0, 600, d.backgroundSeconds),
    staleNeedsYouMinutes: wholeIn(raw.staleNeedsYouMinutes, 5, 1440, d.staleNeedsYouMinutes),
    notifyStaleDecisions: typeof raw.notifyStaleDecisions === 'boolean' ? raw.notifyStaleDecisions : d.notifyStaleDecisions,
    correlateItems: typeof raw.correlateItems === 'boolean' ? raw.correlateItems : d.correlateItems,
    demoData: typeof raw.demoData === 'boolean' ? raw.demoData : d.demoData,
    orcaCli: typeof raw.orcaCli === 'string' ? raw.orcaCli : d.orcaCli,
    orcaDataDir: typeof raw.orcaDataDir === 'string' ? raw.orcaDataDir : d.orcaDataDir,
  }
}

export type SettingsApi = {
  get(): Promise<Record<string, unknown>>
  onDidChange(listener: () => void): { dispose(): void }
}

export type SettingsWatch = {
  /** The settings when the worker starts; null when they could not be read. */
  first(): Promise<WorkerSettings | null>
  /** Settings newer than the first ones go to `apply`, those read meanwhile at once. */
  follow(apply: (settings: WorkerSettings) => void): void
  /** Resolves when no read is going on. */
  idle(): Promise<void>
  dispose(): void
}

const RETRY_FIRST_MS = 5_000
const RETRY_MAX_MS = 60_000

/**
 * Reads the settings and follows their changes. A read that a change overtook is never used, only
 * the one after it. A failed read leaves the settings in use as they are; until there are any, it is
 * tried again.
 */
export function watchSettings(api: SettingsApi, clock: Clock, log: (message: string) => void): SettingsWatch {
  let latest: WorkerSettings | null = null
  let started: WorkerSettings | null = null
  let apply: ((settings: WorkerSettings) => void) | null = null
  let changed = false
  let reading: Promise<void> | null = null
  let failures = 0
  let retry: unknown = null
  let disposed = false

  async function readOne(): Promise<WorkerSettings | null> {
    try {
      const raw: unknown = await api.get()
      return typeof raw === 'object' && raw !== null ? parseSettings(raw as Record<string, unknown>) : null
    } catch {
      return null
    }
  }

  function failed() {
    log('the settings could not be read')
    if (latest !== null) return
    retry = clock.setTimeout(() => void sync(), Math.min(RETRY_MAX_MS, RETRY_FIRST_MS * 2 ** failures++))
  }

  function use(settings: WorkerSettings) {
    latest = settings
    try {
      apply?.(settings)
    } catch {
      log('the settings could not be applied')
    }
  }

  async function readUntilCurrent(): Promise<void> {
    let settings: WorkerSettings | null
    do {
      changed = false
      settings = await readOne()
    } while (changed && !disposed)
    reading = null
    if (disposed) return
    if (settings === null) failed()
    else use(settings)
  }

  function sync(): Promise<void> {
    if (retry !== null) clock.clearTimeout(retry)
    retry = null
    changed = true
    reading ??= readUntilCurrent()
    return reading
  }

  const subscription = api.onDidChange(() => void sync())

  return {
    async first() {
      await sync()
      started = latest
      return latest
    },
    follow(next) {
      apply = next
      if (latest !== null && latest !== started) use(latest)
    },
    async idle() {
      await reading
    },
    dispose() {
      disposed = true
      if (retry !== null) clock.clearTimeout(retry)
      retry = null
      subscription.dispose()
    },
  }
}

export function resolveLanguage(setting: LanguageSetting, locale: string): 'ko' | 'en' {
  if (setting !== 'auto') return setting
  return /^ko\b/i.test(locale) ? 'ko' : 'en'
}
