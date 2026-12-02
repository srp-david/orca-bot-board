// English strings. Same keys as ko.ts; test/i18n.spec.ts checks it.
import type { MessageKey } from './ko.ts'

export const en: Record<MessageKey, string> = {
  'panel.title': 'Bot Board',
  'panel.notReady': '{name} is not ready yet.',
  'status.idle': 'Bot Board',
  'status.decisions': 'Decisions {count}',
  'status.tooltip': '{count} decisions waiting',
  'status.tooltipCliFailing': '{count} decisions waiting · cannot read the Orca CLI',
}
