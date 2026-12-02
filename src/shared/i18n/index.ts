// t(key, params): the one way screen code gets text (docs/design.md 14).
import { en } from './en.ts'
import { ko, type MessageKey } from './ko.ts'

export type { MessageKey }
export type Language = 'ko' | 'en'

const tables: Record<Language, Record<MessageKey, string>> = { ko, en }
let current: Language = 'ko'

const UNITS = [
  ['day', 86_400_000],
  ['hour', 3_600_000],
  ['minute', 60_000],
  ['second', 1_000],
] as const

function inLargestUnit(ms: number) {
  const [unit, size] = UNITS.find(([, size]) => ms >= size) ?? UNITS[3]
  return { unit, value: Math.floor(ms / size) }
}

/** How long ago `ms` milliseconds is, whole units only: `12초 전`, `12 seconds ago`. */
export function timeAgo(ms: number): string {
  const { unit, value } = inLargestUnit(ms)
  return new Intl.RelativeTimeFormat(current, { numeric: 'auto' }).format(-value, unit)
}

/** How long `ms` milliseconds is, whole units only: `3분`, `3 minutes`. */
export function duration(ms: number): string {
  const { unit, value } = inLargestUnit(ms)
  return new Intl.NumberFormat(current, { style: 'unit', unit, unitDisplay: 'long' }).format(value)
}

export function setLanguage(language: Language): void {
  current = language
}

/** The text for `key` in the current language, with each `{name}` replaced by `params.name`. */
export function t(key: MessageKey, params?: Record<string, string | number>): string {
  const text = tables[current][key]
  if (!params) return text
  return text.replace(/\{(\w+)\}/g, (whole, name: string) =>
    Object.hasOwn(params, name) ? String(params[name]) : whole,
  )
}
