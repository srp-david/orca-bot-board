// Navigator (docs/design.md 4.1, 10): from what the panel names to a place Orca can show.
import type { OrcaWorkerApi } from 'orca/worker'
import { win32 } from 'node:path'
import { homePaths, type RawInput } from './model/snapshot.ts'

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
}

export type Navigator = {
  go(target: NavigateTarget): Promise<{ how: How }>
}

export function createNavigator({ host, platform, raw }: NavigatorDeps): Navigator {
  /** No workspaces when they cannot be listed, or not opened either. */
  async function listWorkspaces(): Promise<Workspace[]> {
    if (!host.has('workspace.list') || !host.has('workspace.open')) return []
    try {
      return parseWorkspaces(await host.call('workspace.list', undefined))
    } catch {
      return []
    }
  }

  async function openWorkspace(path: string | null): Promise<How> {
    if (path === null) return 'none'
    const workspace = findHomeWorkspace(path, await listWorkspaces(), platform)
    if (workspace === null) return 'none'
    try {
      const result: unknown = await host.call('workspace.open', { workspaceId: workspace.id })
      return isRecord(result) && result.opened === true ? 'workspace' : 'none'
    } catch {
      return 'none'
    }
  }

  /** The one place all of `paths` name, or null. */
  function onePath(paths: readonly string[]): string | null {
    const places = new Set(paths.map((path) => normalizePath(path, platform)))
    return places.size === 1 && paths[0] !== '' ? paths[0] : null
  }

  return {
    async go(target) {
      if (target.kind === 'agent') return { how: 'none' }
      return { how: await openWorkspace(onePath(homePaths(raw()).get(target.botId) ?? [])) }
    },
  }
}
