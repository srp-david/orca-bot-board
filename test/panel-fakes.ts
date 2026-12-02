import { readFileSync } from 'node:fs'
import { createEmptyLayout, resolveBoard, type BoardView } from '../src/board/layout.ts'
import { emptyRelationsState, evidenceFrom, infer, ingest } from '../src/model/relations.ts'
import type { Decisions } from '../src/panel/views/decisions.ts'
import type { Snapshot } from '../src/protocol.ts'
import { expectedPath, loadRaw, type Scenario } from './snapshot-fixtures.ts'

/** The five structures of docs/design.md 6.1. */
export const STRUCTURES = ['flat', 'hub', 'layered', 'mesh', 'isolated'] as const satisfies readonly Scenario[]

export function demoBoard(scenario: Scenario): { snapshot: Snapshot; view: BoardView; id(name: string): string } {
  const { raw, baseTime } = loadRaw(scenario)
  const read = JSON.parse(readFileSync(expectedPath(scenario), 'utf8')) as Snapshot
  const ids = read.bots.map((b) => b.id)
  const graph = infer(ingest(emptyRelationsState(), evidenceFrom(raw), baseTime), ids, baseTime)
  const parent: Record<string, string | null> = Object.fromEntries(ids.map((id) => [id, null]))
  for (const e of graph.edges) if (e.primary) parent[e.to] = e.from
  return {
    snapshot: { ...read, graph },
    view: resolveBoard({ bots: ids, parent, edges: graph.edges }, createEmptyLayout(), baseTime),
    id: (name) => read.bots.find((b) => b.name === name)!.id,
  }
}

type Listener = (event: FakeEvent) => void
type FakeEventInit = {
  key?: string; code?: string; altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean; isComposing?: boolean
  pointerId?: number; pointerType?: string; button?: number; clientX?: number; clientY?: number
}
export type FakeEvent = FakeEventInit & { type: string; target: FakeElement; preventDefault(): void; defaultPrevented: boolean }

export class FakeElement {
  readonly tagName: string
  readonly children: FakeElement[] = []
  className = ''
  id = ''
  type = ''
  hidden = false
  disabled = false
  tabIndex = 0
  readonly style: Record<string, string> = {}
  src = ''
  alt = ''
  value = ''
  /** How often the text was written: a screen reader hears every write in a live region. */
  textWrites = 0
  #text = ''
  readonly #attributes = new Map<string, string>()
  readonly #listeners = new Map<string, Listener[]>()
  readonly capturedPointers = new Set<number>()
  // Private, so that an assertion that fails on an element prints its subtree, not the whole document.
  #parent: FakeElement | null = null
  readonly #document: FakeDocument

  constructor(tagName: string, ownerDocument: FakeDocument, exactTagName = tagName.toUpperCase()) {
    this.tagName = exactTagName
    this.#document = ownerDocument
  }

  get ownerDocument(): FakeDocument {
    return this.#document
  }
  get parent(): FakeElement | null {
    return this.#parent
  }
  set parent(parent: FakeElement | null) {
    this.#parent = parent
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
    if (name === 'id') this.id = value
    this.#attributes.set(name, value)
  }
  attributeValues(): string[] {
    return [...this.#attributes.values(), this.className, this.id, ...Object.values(this.style)]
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
  insertBefore(node: FakeElement, before: FakeElement | null) {
    if (before === null) return this.append(node)
    node.remove()
    node.parent = this
    this.children.splice(this.children.indexOf(before), 0, node)
  }
  get clientWidth(): number {
    if (!this.shown()) return 0
    const { body, documentElement, width, scrollbar, padding } = this.ownerDocument
    const inside = width - scrollbar
    return this === documentElement || this === body ? inside : inside - 2 * padding
  }
  get offsetHeight(): number {
    return this.shown() ? this.ownerDocument.cardHeight : 0
  }
  getBoundingClientRect(): { left: number; top: number } {
    return { left: this.ownerDocument.graphLeft, top: this.ownerDocument.graphTop }
  }
  get isConnected(): boolean {
    return this === this.ownerDocument.body || (this.parent?.isConnected ?? false)
  }
  contains(el: FakeElement | null): boolean {
    return el !== null && (el === this || this.contains(el.parent))
  }
  setPointerCapture(pointerId: number) {
    this.capturedPointers.add(pointerId)
  }
  releasePointerCapture(pointerId: number) {
    if (this.capturedPointers.delete(pointerId)) this.fire('lostpointercapture', { pointerId })
  }
  hasPointerCapture(pointerId: number): boolean {
    return this.capturedPointers.has(pointerId)
  }
  replaceChildren(...nodes: FakeElement[]) {
    for (const child of [...this.children]) child.remove()
    this.append(...nodes)
  }
  remove() {
    if (this.contains(this.ownerDocument.activeElement)) this.ownerDocument.activeElement = null
    for (const el of this.all(() => true)) el.capturedPointers.clear()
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
  /** As in Chromium, selecting the text of a field also focuses it. */
  select() {
    this.focus()
    this.ownerDocument.selected = this
  }
  listens(): boolean {
    return this.#listeners.size > 0
  }

  /** Goes up through the parents, as the events used here do. */
  fire(type: string, init: FakeEventInit = {}): FakeEvent {
    const event: FakeEvent = {
      type,
      target: this,
      ...init,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true
      },
    }
    for (let el: FakeElement | null = this; el !== null; el = el.parent) {
      for (const listener of el.#listeners.get(type) ?? []) listener(event)
    }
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
    return this.all((el) => (el.getAttribute('class') ?? el.className).split(' ').includes(name))
  }
  visibleText(): string {
    if (!this.shown()) return ''
    return this.children.length > 0
      ? this.children.map((c) => c.visibleText()).filter((t) => t !== '').join(' ')
      : this.textContent
  }
  buttons(name: string): FakeElement[] {
    return this.all((el) => el.tagName === 'BUTTON' && el.shown() && el.accessibleName() === name)
  }
  onlyButton(name: string): FakeElement {
    const found = this.buttons(name)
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
  /** Of the panel's frame. */
  width = 300
  scrollbar = 0
  /** Of the body, on each side. */
  padding = 0
  cardHeight = 120
  graphLeft = 0
  graphTop = 0
  activeElement: FakeElement | null = null
  readonly #resizeListeners = new Set<() => void>()
  readonly #resizeObservers = new Set<() => void>()
  readonly defaultView = this.#createView()
  #createView() {
    const document = this
    return {
      get innerWidth() {
        return document.width
      },
      requestAnimationFrame: (callback: () => void) => callback(),
      ResizeObserver: class {
        readonly observe: () => void
        constructor(callback: () => void) {
          this.observe = () => void document.#resizeObservers.add(callback)
        }
      },
      addEventListener: (_type: 'resize', listener: () => void) => void this.#resizeListeners.add(listener),
      removeEventListener: (_type: 'resize', listener: () => void) => void this.#resizeListeners.delete(listener),
    }
  }
  selected: FakeElement | null = null
  readonly copied: string[] = []
  copyWorks = true
  readonly documentElement = new FakeElement('html', this)
  readonly body = new FakeElement('body', this)

  resize() {
    for (const listener of this.#resizeListeners) listener()
  }
  /** Something in the frame changed the width of the elements: resize observers are told, the window is not. */
  elementsResized() {
    for (const callback of this.#resizeObservers) callback()
  }
  createElement(tagName: string): FakeElement {
    return new FakeElement(tagName, this)
  }
  createElementNS(_namespace: string, tagName: string): FakeElement {
    return new FakeElement(tagName, this, tagName)
  }
  execCommand(command: string): boolean {
    if (command !== 'copy' || !this.copyWorks || this.selected === null || this.selected.parent === null) return false
    this.copied.push(this.selected.value)
    return true
  }
}

export const asDocument = (document: FakeDocument): Document => document as unknown as Document

export const asFake = (element: HTMLElement): FakeElement => element as unknown as FakeElement

/** The decisions tab, for tests that look at the other tabs. */
export const noDecisions = (document: FakeDocument): Decisions => ({
  el: document.createElement('div') as unknown as HTMLElement,
  update() {},
})

export const asElement = (element: FakeElement): HTMLElement => element as unknown as HTMLElement
