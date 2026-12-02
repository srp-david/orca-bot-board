// What a signal was judged by, in words (docs/design.md 6.5).
import type { Signal } from '../../protocol.ts'
import { t } from '../../shared/i18n/index.ts'

const DEFAULT_STALE_MINUTES = 30

export type Judged = Pick<Signal, 'kind' | 'thresholdMinutes'>

export const ruleText = ({ kind, thresholdMinutes = DEFAULT_STALE_MINUTES }: Judged): string =>
  t(`signal.rule.${kind}`, { minutes: thresholdMinutes })

/** Each rule once, in the order the kinds come. */
export const rulesText = (judged: readonly Judged[]): string => [...new Set(judged.map(ruleText))].join('\n')

export const estimatedText = (kind: Signal['kind']): string => t('signal.estimated', { kind: t(`signal.${kind}`) })
