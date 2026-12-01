// The plugin settings the worker uses (docs/design.md 5.4), read through `settings:own`. Each value
// is checked against the manifest's range here, at the boundary; out of range is the default.
// `backgroundSeconds` 1 to 59 passes as it is: the Scheduler counts it as 60 (#6).

export type LanguageSetting = 'ko' | 'en' | 'auto'

export type WorkerSettings = {
  language: LanguageSetting
  visibleSeconds: number
  backgroundSeconds: number
  demoData: boolean
  orcaCli: string
  orcaDataDir: string
}

export const DEFAULT_SETTINGS: WorkerSettings = {
  language: 'ko',
  visibleSeconds: 20,
  backgroundSeconds: 60,
  demoData: false,
  orcaCli: '',
  orcaDataDir: '',
}

const wholeIn = (value: unknown, min: number, max: number, fallback: number): number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : fallback

/** The settings as the worker uses them, from whatever `settings.get` gave. */
export function parseSettings(raw: Record<string, unknown>): WorkerSettings {
  const d = DEFAULT_SETTINGS
  return {
    language: raw.language === 'ko' || raw.language === 'en' || raw.language === 'auto' ? raw.language : d.language,
    visibleSeconds: wholeIn(raw.visibleSeconds, 15, 120, d.visibleSeconds),
    backgroundSeconds: wholeIn(raw.backgroundSeconds, 0, 600, d.backgroundSeconds),
    demoData: typeof raw.demoData === 'boolean' ? raw.demoData : d.demoData,
    orcaCli: typeof raw.orcaCli === 'string' ? raw.orcaCli : d.orcaCli,
    orcaDataDir: typeof raw.orcaDataDir === 'string' ? raw.orcaDataDir : d.orcaDataDir,
  }
}

/** Reads every setting; when the host cannot answer, `fallback` (the settings in use, or the defaults). */
export async function readSettings(
  api: { get(): Promise<Record<string, unknown>> },
  fallback: WorkerSettings = DEFAULT_SETTINGS,
): Promise<WorkerSettings> {
  try {
    const raw = await api.get()
    return parseSettings(typeof raw === 'object' && raw !== null ? raw : {})
  } catch {
    return fallback
  }
}

/** `auto` follows `locale`: Korean for a `ko` locale, English otherwise. */
export function resolveLanguage(setting: LanguageSetting, locale: string): 'ko' | 'en' {
  if (setting !== 'auto') return setting
  return /^ko\b/i.test(locale) ? 'ko' : 'en'
}
