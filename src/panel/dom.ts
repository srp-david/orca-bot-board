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

/** Writes only a changed text: a screen reader announces every write in a live region. */
export function setText(el: HTMLElement, text: string): void {
  if (el.textContent !== text) el.textContent = text
}

/** Sets an attribute, or with null takes it away. */
export function setAttribute(el: HTMLElement, name: string, value: string | null): void {
  if (value === null) el.removeAttribute(name)
  else if (el.getAttribute(name) !== value) el.setAttribute(name, value)
}
