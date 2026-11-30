// English strings. Same keys as ko.ts; test/i18n.spec.ts checks it.
import type { MessageKey } from './ko.ts'

export const en: Record<MessageKey, string> = {
  'panel.title': 'Bot Board',
  'panel.notReady': '{name} is not ready yet.',
}
