// Measurement-only worker for docs/adr/0001-panel-facts.md. Not part of the Bot Board plugin.
// It only logs and answers the probe panel; it calls no write command and changes no Orca data.
// workspace.open runs only when a person asks for it with `orca plugin dev request … probe.open`.
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { OrcaWorkerApi, PanelRequestContext } from 'orca/worker'

const HOLD_MS = 100_000

export default function activate(orca: OrcaWorkerApi): void {
  const started = Date.now()
  const log = (msg: string) => orca.log(`${new Date().toISOString()} +${Date.now() - started}ms ${msg}`)

  log(`activate ${JSON.stringify(environment())}`)

  orca.panels.handle('probe.log', (input, ctx) => {
    const msg = typeof input === 'object' && input !== null && 'msg' in input ? String(input.msg) : ''
    log(`[panel ${ctx.panel.id}] ${msg.slice(0, 400)}`)
    return { ok: true }
  })

  orca.panels.handle('probe.hold', (input, ctx: PanelRequestContext) => {
    const seq = typeof input === 'object' && input !== null && 'seq' in input ? String(input.seq) : '?'
    const at = Date.now()
    log(`hold start seq=${seq} panel=${ctx.panel.id}`)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        log(`hold answer seq=${seq} after=${Date.now() - at}ms`)
        resolve({ again: true })
      }, HOLD_MS)
      ctx.signal.addEventListener('abort', () => {
        clearTimeout(timer)
        log(`hold abort seq=${seq} after=${Date.now() - at}ms reason=${String(ctx.signal.reason).slice(0, 120)}`)
        reject(Object.assign(new Error('aborted'), { code: 'cancelled' }))
      })
    })
  })

  orca.panels.handle('probe.env', () => environment())

  orca.panels.handle('probe.workspaces', async () => {
    const result = await orca.host.call('workspace.list', { includeStatus: false })
    log(`workspace.list rows=${result.workspaces.length} truncated=${result.truncated}`)
    return result
  })

  orca.panels.handle('probe.open', async (input) => {
    const id = typeof input === 'object' && input !== null && 'workspaceId' in input ? String(input.workspaceId) : ''
    log(`workspace.open requested`)
    const result = await orca.host.call('workspace.open', { workspaceId: id })
    log(`workspace.open result=${JSON.stringify(result)}`)
    return result
  })
}

function environment() {
  const exe = process.execPath
  const cliName = process.platform === 'win32' ? 'orca.exe' : 'orca'
  return {
    execPath: exe,
    execName: exe.split(/[\\/]/).pop() ?? '',
    cliBesideExec: existsSync(join(dirname(exe), 'resources', 'bin', cliName)),
    node: process.version,
    electron: process.versions.electron ?? null,
    platform: process.platform,
    envNames: Object.keys(process.env).sort(),
  }
}

export function deactivate(): void {}
