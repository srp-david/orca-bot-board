// Summarizes `orca plugin logs local.bot-board-probe --json` for docs/adr/0001-panel-facts.md.
// Prints counts and timelines only; ids and paths are replaced so lines can be quoted.
// usage: orca plugin logs local.bot-board-probe --json > logs.json && node tools/probe/summarize-logs.mjs logs.json
import { readFileSync } from 'node:fs'

const lines = JSON.parse(readFileSync(process.argv[2], 'utf8')).result.lines
const anon = (s) =>
  s
    .replace(/\[panel [^\]]+\]/g, '[panel <id>]')
    .replace(/panel=[A-Za-z0-9_-]+/g, 'panel=<id>')
    .replace(/[A-Z]:\\[^"]*?\\(?=[^\\"]+")/g, '<path>\\')
    .replace(/marker=bot-board-probe-(api|exec)-\d+/g, 'marker=bot-board-probe-$1-<n>')
const panel = lines.filter((l) => l.line.includes('[panel '))
const has = (re) => lines.filter((l) => re.test(l.line))
const count = (re) => has(re).length
const t = (l) => new Date(l.ts).toISOString().slice(11, 19)

console.log(`lines=${lines.length} panelLines=${panel.length} window=${new Date(lines[0].ts).toISOString()}..${new Date(lines.at(-1).ts).toISOString()}`)

// F1, F2
console.log(`F1F2 boot=${count(/boot inline-script/)} mainLoaded=${count(/main\.ts loaded outside=/)} notLoaded=${count(/main\.ts NOT loaded/)} windowError=${count(/window error/)}`)
// Quote the first success line; without one, the first failure line, so the other facts still print.
const f1f2 = has(/main\.ts loaded outside=/)[0] ?? has(/main\.ts NOT loaded|window error/)[0]
console.log(`F1F2 quote: ${f1f2 ? anon(f1f2.line.replace(/^.*\] \S+ /, '')) : '관측 없음'}`)

// F3-F6: visibility
const vis = {}
for (const l of has(/ vis=/)) {
  const v = l.line.match(/vis=(\w+) hidden=(\w+)/)
  vis[`${v[1]}/${v[2]}`] = (vis[`${v[1]}/${v[2]}`] ?? 0) + 1
}
console.log(`F3-F6 visibilitychange=${count(/visibilitychange/)} pagehide=${count(/pagehide/)} resize=${count(/ resize /)} visibilityStates=${JSON.stringify(vis)}`)
// Per boot line: its time, the last panel line after it, and the hb lines in between. Counts only; the log
// cannot say which operation started a document or whether an earlier one was dropped.
const frames = []
for (const l of panel) {
  if (/boot inline-script/.test(l.line)) frames.push({ boot: l, last: l, hb: 0 })
  else if (frames.length) {
    frames.at(-1).last = l
    if (/ hb /.test(l.line)) frames.at(-1).hb++
  }
}
frames.forEach((f, i) => console.log(`F3-F6 frame${i + 1} boot=${t(f.boot)} lastHeard=${t(f.last)} hb=${f.hb}`))
console.log(`F3-F6 boot=${frames.length} at ${frames.map((f) => t(f.boot)).join(', ')}`)

// F7: held requests
console.log(`F7 holdStart=${count(/hold start/)} holdAnswer=${count(/hold answer/)} holdAbort=${count(/hold abort/)} panelHoldResolved=${count(/hold resolved/)} panelHoldRejected=${count(/hold rejected/)}`)
for (const l of has(/hold (start|answer|abort)/)) console.log(`F7   ${t(l)} ${anon(l.line.replace(/^\S+ \+\d+ms /, ''))}`)
const reap = has(/reaped/)
console.log(`F7 reaped=${reap.map((l) => `${t(l)} "${l.line}"`).join(', ')} lastBeforeReap=${reap.length ? t(lines[lines.indexOf(reap[0]) - 1]) : '-'}`)

// F8: pointer
const ups = has(/pointerup /).map((l) => l.line.replace(/^.*pointerup /, ''))
console.log(`F8 pointerdown=${count(/pointerdown/)} capturedTrue=${count(/captured=true/)} got=${count(/gotpointercapture/)} lost=${count(/lostpointercapture/)} cancel=${count(/pointercancel/)} up=${ups.length}`)
console.log(`F8 releasedOutsideFrame=${ups.filter((u) => u.includes('releasedOutsideFrame=true')).length} withMoves=${ups.filter((u) => !u.startsWith('moves=0')).length}`)
for (const u of ups.filter((u) => !u.startsWith('moves=0'))) console.log(`F8   pointerup ${u}`)

// F9, F10
const act = has(/ activate \{/)
for (const a of act) {
  const env = JSON.parse(a.line.slice(a.line.indexOf('{')))
  console.log(`F9 ${t(a)} execName=${env.execName} cliBesideExec=${env.cliBesideExec} node=${env.node} electron=${env.electron}`)
  console.log(`F10 ${t(a)} envNames(${env.envNames.length})=${env.envNames.join(',')}`)
}

// F12
for (const l of has(/workspace\.(open|list)/)) console.log(`F11F12 ${t(l)} ${anon(l.line.replace(/^\S+ \+\d+ms /, ''))}`)

// F14
for (const l of has(/copy-(api|exec)/)) console.log(`F14 ${t(l)} ${anon(l.line.replace(/^.*\] \S+ /, ''))}`)
