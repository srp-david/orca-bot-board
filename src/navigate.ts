// Navigator (docs/design.md 4.1, 10): from what the panel names to a place Orca can show.
import type { OrcaWorkerApi } from 'orca/worker'
import { win32 } from 'node:path'
import { agentPlaces, homePaths, type RawInput } from './model/snapshot.ts'

/** What the panel may name (design 9): a bot, or an agent or worker by the opaque `Agent.key`. */
export type NavigateTarget = { kind: 'bot'; botId: string } | { kind: 'agent'; key: string }

/** How the person got there; `none` is nowhere. */
export type How = 'terminal' | 'workspace' | 'none'

/**
 * A path as it is compared (design 10). Windows: one separator, no `.`, `..` or trailing separator,
 * lower case. POSIX: single slashes, no trailing one; `.` and `..` stay, since a symlink on the way
 * can make taking them out name another folder.
 */
export function normalizePath(path: string, platform: NodeJS.Platform): string {
  if (platform !== 'win32') return path.replace(/\/+/g, '/').replace(/(?<!^)\/$/, '')
  const normal = win32.normalize(path)
  const isRoot = normal === win32.parse(normal).root
  return (isRoot ? normal : normal.replace(/\\$/, '')).toLowerCase()
}

/** The part of a `workspace.list` row the Navigator uses. */
export type Workspace = { id: string; path: string }

/** The workspace at `homePath`, or null unless exactly one is there (design 10). Ids never decide: ADR 0001 F13. */
export function findHomeWorkspace(homePath: string, workspaces: readonly Workspace[], platform: NodeJS.Platform): Workspace | null {
  if (homePath === '') return null
  const home = normalizePath(homePath, platform)
  const found = workspaces.filter((w) => normalizePath(w.path, platform) === home)
  return found.length === 1 ? found[0] : null
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null

function parseWorkspaces(result: unknown): Workspace[] {
  if (!isRecord(result) || !Array.isArray(result.workspaces)) return []
  return result.workspaces
    .filter(isRecord)
    .flatMap(({ id, path }) => (typeof id === 'string' && typeof path === 'string' ? [{ id, path }] : []))
}

export type NavigatorDeps = {
  host: OrcaWorkerApi['host']
  platform: NodeJS.Platform
  /** The latest reads. */
  raw(): RawInput
  /** False while demo data shows or the worker stops: the host is not asked then. */
  live(): boolean
}

export type Navigator = {
  /** Never rejects. */
  go(target: NavigateTarget): Promise<{ how: How }>
  /** Asks Orca for its workspaces again, then gives the list last adopted: none when it cannot be listed, or not opened. Never rejects. */
  listWorkspaces(): Promise<readonly Workspace[]>
  /** The bots whose home could be opened, by the latest reads and the workspaces last listed. */
  homeBotIds(): Set<string>
}

type HostMethod = 'workspace.list' | 'workspace.open' | 'terminal.focus'

type Place = { terminalId: string | null; path: string | null }

export function createNavigator({ host, platform, raw, live }: NavigatorDeps): Navigator {
  const offers = (method: HostMethod) => live() && host.has(method)

  let latest: { turn: number; workspaces: readonly Workspace[] } = { turn: 0, workspaces: [] }
  let turns = 0

  async function readWorkspaces(): Promise<Workspace[]> {
    if (!offers('workspace.list') || !offers('workspace.open')) return []
    try {
      return parseWorkspaces(await host.call('workspace.list', undefined))
    } catch {
      return []
    }
  }

  async function listWorkspaces(): Promise<readonly Workspace[]> {
    const turn = ++turns
    const workspaces = await readWorkspaces()
    if (turn > latest.turn) latest = { turn, workspaces }
    return latest.workspaces
  }

  async function focusTerminal(terminalId: string): Promise<boolean> {
    if (!offers('terminal.focus')) return false
    try {
      const result: unknown = await host.call('terminal.focus', { terminalId })
      return isRecord(result) && result.focused === true
    } catch {
      return false
    }
  }

  async function openWorkspace(target: NavigateTarget): Promise<How> {
    if (place(target).path === null) return 'none'
    await listWorkspaces()
    const { path } = place(target)
    const workspace = path === null ? null : findHomeWorkspace(path, latest.workspaces, platform)
    if (workspace === null || !offers('workspace.open')) return 'none'
    try {
      const result: unknown = await host.call('workspace.open', { workspaceId: workspace.id })
      return isRecord(result) && result.opened === true ? 'workspace' : 'none'
    } catch {
      return 'none'
    }
  }

  function onePath(paths: readonly (string | null)[]): string | null {
    const places = new Set(paths.map((path) => path && normalizePath(path, platform)))
    return places.size === 1 ? paths[0] || null : null
  }

  function place(target: NavigateTarget): Place {
    if (target.kind === 'bot') return { terminalId: null, path: onePath(homePaths(raw()).get(target.botId) ?? []) }
    const places = agentPlaces(raw(), target.key)
    if (new Set(places.map((p) => p.sourceId)).size !== 1) return { terminalId: null, path: null }
    const terminals = new Set(places.map((p) => p.terminalId))
    return {
      terminalId: terminals.size === 1 ? places[0].terminalId : null,
      path: onePath(places.map((p) => p.path)),
    }
  }

  return {
    listWorkspaces,
    homeBotIds() {
      const isHome = (path: string | null) => path !== null && findHomeWorkspace(path, latest.workspaces, platform) !== null
      return new Set([...homePaths(raw())].flatMap(([botId, paths]) => (isHome(onePath(paths)) ? [botId] : [])))
    },
    async go(target) {
      if (!live()) return { how: 'none' }
      const { terminalId } = place(target)
      if (terminalId !== null && (await focusTerminal(terminalId))) return { how: 'terminal' }
      return { how: await openWorkspace(target) }
    },
  }
}
