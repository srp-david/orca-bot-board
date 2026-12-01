// Measurement-only panel for docs/adr/0001-panel-facts.md. DOM through textContent only.
// Type annotations on purpose: this file loading at all shows Orca strips TypeScript in panels.
import { OUTSIDE } from '../shared/outside.ts'

type Log = (msg: string) => Promise<void>
const log: Log = (window as unknown as { probeLog: Log }).probeLog
;(window as unknown as { probeMainLoaded: boolean }).probeMainLoaded = true

const status = document.getElementById('status') as HTMLElement
status.textContent = `main.ts loaded · ${OUTSIDE.from}`
void log(`main.ts loaded outside=${JSON.stringify(OUTSIDE)}`)

// --- visibility -------------------------------------------------------------------------------
const vis = () =>
  `vis=${document.visibilityState} hidden=${document.hidden} focus=${document.hasFocus()} size=${innerWidth}x${innerHeight}`

document.addEventListener('visibilitychange', () => void log(`visibilitychange ${vis()}`))
addEventListener('pagehide', (e) => void log(`pagehide persisted=${e.persisted} ${vis()}`))
addEventListener('pageshow', (e) => void log(`pageshow persisted=${e.persisted} ${vis()}`))
let resizeTimer = 0
addEventListener('resize', () => {
  clearTimeout(resizeTimer)
  resizeTimer = setTimeout(() => void log(`resize ${vis()}`), 300)
})

let frames = 0
const countFrame = () => {
  frames += 1
  requestAnimationFrame(countFrame)
}
requestAnimationFrame(countFrame)
let lastFrames = 0
setInterval(() => {
  void log(`hb ${vis()} rafSinceLast=${frames - lastFrames}`)
  lastFrames = frames
}, 10_000)
void log(`start ${vis()}`)

// --- held request (presence.hold in the design) -----------------------------------------------
let seq = 0
async function hold(): Promise<void> {
  seq += 1
  const mine = seq
  const at = Date.now()
  try {
    await orca.plugin.request('probe.hold', { seq: mine }, { timeoutMs: 120_000 })
    void log(`hold resolved seq=${mine} after=${Date.now() - at}ms`)
  } catch (error) {
    const code = (error as { code?: string }).code
    void log(`hold rejected seq=${mine} after=${Date.now() - at}ms code=${code}`)
    await new Promise((r) => setTimeout(r, 2000))
  }
  void hold()
}
void hold()

// --- pointer drag and capture -----------------------------------------------------------------
const box = document.getElementById('drag') as HTMLElement
let moves = 0
let movesOutsideBox = 0
let movesOutsideFrame = 0
box.addEventListener('pointerdown', (e: PointerEvent) => {
  moves = movesOutsideBox = movesOutsideFrame = 0
  box.setPointerCapture(e.pointerId)
  void log(`pointerdown type=${e.pointerType} captured=${box.hasPointerCapture(e.pointerId)}`)
})
box.addEventListener('gotpointercapture', () => void log('gotpointercapture'))
box.addEventListener('lostpointercapture', () => void log('lostpointercapture'))
box.addEventListener('pointermove', (e: PointerEvent) => {
  if (!box.hasPointerCapture(e.pointerId)) return
  moves += 1
  const r = box.getBoundingClientRect()
  if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) movesOutsideBox += 1
  if (e.clientX < 0 || e.clientX > innerWidth || e.clientY < 0 || e.clientY > innerHeight) movesOutsideFrame += 1
})
box.addEventListener('pointerup', (e: PointerEvent) => {
  const outside = e.clientX < 0 || e.clientX > innerWidth || e.clientY < 0 || e.clientY > innerHeight
  void log(
    `pointerup moves=${moves} outsideBox=${movesOutsideBox} outsideFrame=${movesOutsideFrame} releasedOutsideFrame=${outside}`,
  )
})
box.addEventListener('pointercancel', () => void log(`pointercancel moves=${moves}`))

// --- copy -------------------------------------------------------------------------------------
const marker = (kind: string) => `bot-board-probe-${kind}-${Date.now()}`

document.getElementById('copy-api')?.addEventListener('click', () => {
  const text = marker('api')
  if (!navigator.clipboard) {
    void log('copy-api navigator.clipboard missing')
    return
  }
  navigator.clipboard.writeText(text).then(
    () => void log(`copy-api resolved marker=${text}`),
    (error) => void log(`copy-api rejected marker=${text} ${String(error).slice(0, 120)}`),
  )
})

document.getElementById('copy-exec')?.addEventListener('click', () => {
  const text = marker('exec')
  const area = document.createElement('textarea')
  area.value = text
  document.body.append(area)
  area.select()
  let ok: boolean | string
  try {
    ok = document.execCommand('copy')
  } catch (error) {
    ok = `threw ${String(error).slice(0, 120)}`
  }
  area.remove()
  void log(`copy-exec returned=${ok} marker=${text}`)
})
