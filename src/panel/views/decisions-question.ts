// What a question shows: in a few lines on its card, and whole when opened (docs/design.md 3.2, 5.1).
import type { Item, ItemHistoryAnswer } from '../../protocol.ts'
import { ELLIPSIS } from '../../shared/text.ts'
import { t } from '../../shared/i18n/index.ts'
import { element } from '../dom.ts'

export type Question = NonNullable<Item['question']>
export type Decision = Question['decisions'][number]

/** What of a question's text is missing: nothing, what is past 4000 characters, or past 400 to fit the Snapshot. */
export type Cut = 'none' | 'long' | 'shortened'

export type QuestionText = { text: string; cut: Cut }

const LONGEST = 4000
const SHORTENED = 400

/** A hidden path in an id stands for any path: two questions may have the same such id. */
export const hasOwnId = ({ eventId }: Question): boolean => !eventId.includes('~')

/** `someShortened`: the Snapshot cut some questions short. `answer` is the item's history, once it was read. */
export function questionText(question: Question, someShortened: boolean, answer: ItemHistoryAnswer | null): QuestionText {
  const { eventId, text } = question
  const read = hasOwnId(question) && answer?.questionEventId === eventId ? answer : null
  const length = text.endsWith(ELLIPSIS) ? [...text].length : 0
  if (someShortened && length === SHORTENED) {
    if (read?.questionText === undefined) return { text, cut: 'shortened' }
    return { text: read.questionText, cut: read.questionTruncated === true ? 'long' : 'none' }
  }
  return { text, cut: length >= LONGEST || read?.questionTruncated === true ? 'long' : 'none' }
}

export function questionLine({ title, question }: Item): string {
  const firstLine = question?.text.split(/\r\n|\r|\n/).find((line) => line.trim() !== '')
  return [question?.decisions[0]?.question, question?.gist, firstLine].find((line) => line?.trim())?.trim() ?? title
}

// An answer is given in Orca, not here: a choice is text, and nothing about it can be pressed (design 3.2).
export function createChoice(document: Document, { label, recommended }: Decision['replies'][number]): HTMLElement {
  const star = recommended
    ? [
        element(document, 'span', { className: 'choice-star', text: '★', attributes: { 'aria-hidden': 'true' } }),
        element(document, 'span', { className: 'visually-hidden', text: t('decisions.recommended') }),
      ]
    : []
  return element(document, 'span', { className: 'decision-choice' }, [element(document, 'span', { text: label }), ...star])
}

export function createMultiNote(document: Document, { multi }: Decision): HTMLElement[] {
  return multi ? [element(document, 'span', { className: 'choice-multi', text: t('decisions.multi') })] : []
}

const CUT_NOTES = { long: 'decisions.cutLong', shortened: 'decisions.cutShort' } as const

export function createWholeQuestion(document: Document, { text, cut }: QuestionText, decisions: readonly Decision[]): HTMLElement[] {
  const note = cut === 'none' ? [] : [element(document, 'p', { className: 'cut-note', text: t(CUT_NOTES[cut]) })]
  const all = decisions.map((decision, i) => {
    const number = decisions.length > 1 ? [element(document, 'span', { className: 'badge', text: `${i + 1}/${decisions.length}` })] : []
    const asked = element(document, 'p', { className: 'full-question' }, [
      ...number, element(document, 'span', { text: decision.question }), ...createMultiNote(document, decision),
    ])
    const choices = decision.replies.map((reply) => {
      const detail = reply.detail ? [element(document, 'span', { className: 'choice-detail', text: reply.detail })] : []
      return element(document, 'li', { className: 'full-choice' }, [createChoice(document, reply), ...detail])
    })
    return element(document, 'div', { className: 'full-decision' }, [asked, element(document, 'ul', { className: 'rows' }, choices)])
  })
  return [element(document, 'p', { className: 'question-text', text }), ...note, ...all]
}
