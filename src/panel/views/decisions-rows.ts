import { createFilled, element, setText } from '../dom.ts'

export type Part = { className: string; text: string }
export type Row = { head: readonly Part[]; at: number; body: readonly Part[]; className?: string; attributes?: Record<string, string> }
export type Rows = { update(rows: readonly Row[], now: number): void }

export function createRows(document: Document, list: HTMLElement, timeText: (ms: number) => string): Rows {
  const fill = createFilled(list)
  let times: { el: HTMLElement; at: number }[] = []

  function createRow({ head, at, body, className, attributes }: Row): HTMLElement {
    const time = element(document, 'span', { className: 'row-time' })
    times.push({ el: time, at })
    const spans = head.map((part) => element(document, 'span', part))
    const texts = body.map((part) => element(document, 'p', part))
    const line = element(document, 'div', { className: 'row-head' }, [...spans, time])
    return element(document, 'li', { className: className === undefined ? 'row' : `row ${className}`, attributes }, [line, ...texts])
  }

  return {
    update(rows, now) {
      fill(rows, () => {
        times = []
        return rows.map(createRow)
      })
      for (const { el, at } of times) setText(el, timeText(Math.max(0, now - at)))
    },
  }
}
