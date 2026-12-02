// A small Document for the panel views: what dom.ts uses, and ways to look at and press what was drawn.

type Listener = (event: FakeEvent) => void
export type FakeEvent = { type: string; key?: string; preventDefault(): void; defaultPrevented: boolean }

export class FakeElement {
  readonly tagName: string
  readonly ownerDocument: FakeDocument
  readonly children: FakeElement[] = []
  parent: FakeElement | null = null
  className = ''
  id = ''
  type = ''
  hidden = false
  disabled = false
  tabIndex = 0
  /** How often the text was written: a screen reader hears every write in a live region. */
  textWrites = 0
  #text = ''
  readonly #attributes = new Map<string, string>()
  readonly #listeners = new Map<string, Listener[]>()

  constructor(tagName: string, ownerDocument: FakeDocument) {
    this.tagName = tagName.toUpperCase()
    this.ownerDocument = ownerDocument
  }

  get textContent(): string {
    return this.children.length > 0 ? this.children.map((c) => c.textContent).join('') : this.#text
  }
  set textContent(text: string) {
    this.textWrites++
    this.children.length = 0
    this.#text = text
  }
  setAttribute(name: string, value: string) {
    this.#attributes.set(name, value)
  }
  getAttribute(name: string): string | null {
    return this.#attributes.get(name) ?? null
  }
  removeAttribute(name: string) {
    this.#attributes.delete(name)
  }
  append(...nodes: FakeElement[]) {
    for (const node of nodes) {
      node.remove()
      node.parent = this
      this.children.push(node)
    }
  }
  replaceChildren(...nodes: FakeElement[]) {
    for (const child of [...this.children]) child.remove()
    this.append(...nodes)
  }
  remove() {
    const siblings = this.parent?.children
    if (siblings) siblings.splice(siblings.indexOf(this), 1)
    this.parent = null
  }
  addEventListener(type: string, listener: Listener) {
    this.#listeners.set(type, [...(this.#listeners.get(type) ?? []), listener])
  }
  focus() {
    this.ownerDocument.activeElement = this
  }

  fire(type: string, init: { key?: string } = {}): FakeEvent {
    const event: FakeEvent = {
      type,
      ...init,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true
      },
    }
    for (const listener of this.#listeners.get(type) ?? []) listener(event)
    return event
  }
  click() {
    if (!this.disabled) this.fire('click')
  }
  shown(): boolean {
    return !this.hidden && (this.parent?.shown() ?? true)
  }
  all(match: (el: FakeElement) => boolean): FakeElement[] {
    return [...(match(this) ? [this] : []), ...this.children.flatMap((c) => c.all(match))]
  }
  byRole(role: string): FakeElement[] {
    return this.all((el) => el.getAttribute('role') === role)
  }
  byClass(name: string): FakeElement[] {
    return this.all((el) => el.className.split(' ').includes(name))
  }
  /** The text a person can see. */
  visibleText(): string {
    if (!this.shown()) return ''
    return this.children.length > 0
      ? this.children.map((c) => c.visibleText()).filter((t) => t !== '').join(' ')
      : this.textContent
  }
  /** Shown buttons whose accessible name is `name`. */
  button(name: string): FakeElement {
    const found = this.all((el) => el.tagName === 'BUTTON' && el.shown() && el.accessibleName() === name)
    if (found.length !== 1) {
      const names = this.all((el) => el.tagName === 'BUTTON' && el.shown()).map((el) => el.accessibleName())
      throw new Error(`${found.length} buttons named "${name}" among: ${names.join(' | ')}`)
    }
    return found[0]
  }
  accessibleName(): string {
    const label = this.getAttribute('aria-label')
    if (label !== null) return label
    if (this.getAttribute('aria-hidden') === 'true' || this.hidden) return ''
    if (this.children.length === 0) return this.textContent
    return this.children.map((c) => c.accessibleName()).filter((t) => t !== '').join(' ')
  }
}

export class FakeDocument {
  activeElement: FakeElement | null = null
  readonly documentElement = new FakeElement('html', this)
  readonly body = new FakeElement('body', this)

  createElement(tagName: string): FakeElement {
    return new FakeElement(tagName, this)
  }
}

/** The fake as the type the panel code takes. */
export const asDocument = (document: FakeDocument): Document => document as unknown as Document

export const asFake = (element: HTMLElement): FakeElement => element as unknown as FakeElement
