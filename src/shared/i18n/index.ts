// t(key, params): the one way screen code gets text (docs/design.md 14).
import { en } from './en.ts'
import { ko, type MessageKey } from './ko.ts'

export type { MessageKey }
export type Language = 'ko' | 'en'

const tables: Record<Language, Record<MessageKey, string>> = { ko, en }
let current: Language = 'ko'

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
