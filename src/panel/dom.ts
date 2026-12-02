// Making and changing elements: createElement and textContent only (docs/design.md 12.3).

export type ElementProps = { className?: string; id?: string; text?: string; attributes?: Record<string, string> }

export function element<K extends keyof HTMLElementTagNameMap>(
  document: Document,
  tag: K,
  props: ElementProps = {},
  children: readonly HTMLElement[] = [],
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag)
  if (props.className !== undefined) el.className = props.className
  if (props.id !== undefined) el.id = props.id
  if (props.text !== undefined) el.textContent = props.text
  for (const [name, value] of Object.entries(props.attributes ?? {})) el.setAttribute(name, value)
  if (children.length > 0) el.append(...children)
  return el
}

export function button(
  document: Document,
  props: ElementProps,
  children: readonly HTMLElement[],
  onClick: () => void,
): HTMLButtonElement {
  const el = element(document, 'button', props, children)
  el.type = 'button'
  el.addEventListener('click', onClick)
  return el
}

const SVG = 'http://www.w3.org/2000/svg'

export function svgElement<K extends keyof SVGElementTagNameMap>(
  document: Document,
  tag: K,
  attributes: Record<string, string>,
  children: readonly SVGElement[] = [],
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG, tag)
  for (const [name, value] of Object.entries(attributes)) el.setAttribute(name, value)
  if (children.length > 0) el.append(...children)
  return el
}

/** Makes `children` the children of `parent`. One that stands right is not moved: moving loses its focus. */
export function setChildren(parent: Element, children: readonly Element[]): void {
  const kept = new Set(children)
  for (const child of Array.from(parent.children)) if (!kept.has(child)) child.remove()
  for (const [i, child] of children.entries()) {
    if (parent.children[i] !== child) parent.insertBefore(child, parent.children[i] ?? null)
  }
}

/** Gives the same thing for the same key as the last time, so that its element, and the focus in it, stays. */
export function keyed<T>(create: (key: string) => T): (keys: readonly string[]) => T[] {
  let known = new Map<string, T[]>()
  return (keys) => {
    const next = new Map<string, T[]>()
    const things = keys.map((key) => {
      const those = next.get(key) ?? []
      const thing = known.get(key)?.[those.length] ?? create(key)
      next.set(key, [...those, thing])
      return thing
    })
    known = next
    return things
  }
}

/** Writes only a changed text: a screen reader announces every write in a live region. */
export function setText(el: HTMLElement, text: string): void {
  if (el.textContent !== text) el.textContent = text
}

export function setAttribute(el: Element, name: string, value: string | null): void {
  if (value === null) el.removeAttribute(name)
  else if (el.getAttribute(name) !== value) el.setAttribute(name, value)
}

/** Fills `el` again only when `shown` differs from last time: a selection or focus in it stays. */
export function createFilled(el: HTMLElement): (shown: unknown, build: () => readonly HTMLElement[]) => void {
  let last: string | null = null
  return (shown, build) => {
    const next = JSON.stringify(shown)
    if (next === last) return
    last = next
    el.replaceChildren(...build())
  }
}

export type Toggle = { el: HTMLButtonElement; update(label: string, open: boolean, count?: string): void }

/** A button that shows and hides `controlled`. */
export function createToggle(document: Document, className: string, controlled: HTMLElement, onToggle: () => void): Toggle {
  const glyph = element(document, 'span', { attributes: { 'aria-hidden': 'true' } })
  const name = element(document, 'span')
  const number = element(document, 'span', { className: 'toggle-count' })
  const el = button(document, { className, attributes: { 'aria-controls': controlled.id } }, [glyph, name, number], onToggle)
  return {
    el,
    update(label, open, count = '') {
      setText(glyph, open ? '▾' : '▸')
      setText(name, label)
      setText(number, count)
      setAttribute(el, 'aria-expanded', String(open))
      controlled.hidden = !open
    },
  }
}

/**
 * Puts `text` on the clipboard; false when it could not. The panel's frame refuses
 * `navigator.clipboard` (ADR 0001 F14).
 */
export function copyText(document: Document, text: string): boolean {
  const focused = document.activeElement as HTMLElement | null
  const field = element(document, 'textarea', { className: 'visually-hidden', attributes: { 'aria-hidden': 'true' } })
  field.value = text
  document.body.append(field)
  field.select()
  try {
    return document.execCommand('copy')
  } catch {
    return false
  } finally {
    field.remove()
    focused?.focus()
  }
}
