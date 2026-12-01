// Finding the orca executable (docs/design.md 12.2). Only an absolute path to a file named
// orca.exe (Windows) or orca is ever returned: never a .cmd or .bat, never a relative path.
import { statSync } from 'node:fs'
import { posix, win32 } from 'node:path'
import type { Env } from './child-env.ts'

export type FindExeInput = {
  platform: NodeJS.Platform
  env: Env
  home: string
  /** `process.execPath` of the worker: the Orca app executable. */
  execPath: string
  /** The `orcaCli` setting. Empty means not set. */
  orcaCli?: string
  /** Whether `path` exists as a regular file. */
  isFile: (path: string) => boolean
}

export type FindExeResult = { ok: true; path: string } | { ok: false; message: string }

const MAC_DEFAULT = '/Applications/Orca.app/Contents/Resources/bin/orca'

/**
 * A Windows root that pins the path down: a drive root `X:\`, or a UNC root `\\server\share\`
 * with both parts. Not a drive-relative `X:`, a root-relative `\`, or a `\\?\` or `\\.\` device
 * path.
 */
const WINDOWS_ROOT = /^(?:[A-Za-z]:\\|\\\\(?![?.]\\)[^\\]+\\[^\\]+\\)$/

/**
 * The first candidate that is a regular file: the `orcaCli` setting, the CLI beside the running
 * app, the default install folder, then each PATH folder. A set `orcaCli` is the user's choice,
 * so when it is wrong the search stops there instead of running some other orca.
 */
export function findOrcaExe(input: FindExeInput): FindExeResult {
  const { platform, env, home, execPath, orcaCli, isFile } = input
  const windows = platform === 'win32'
  const path = windows ? win32 : posix
  const exeName = windows ? 'orca.exe' : 'orca'

  /**
   * Whether `p` is absolute: under `/`, or on Windows under a drive or whole UNC root. Checked
   * after normalizing, which can turn an incomplete `\\server` into a bare `\server`.
   */
  const absolute = (p: string): boolean =>
    windows ? WINDOWS_ROOT.test(path.parse(path.normalize(p)).root) : p.startsWith('/')

  /** `candidate` normalized when it is absolute and named orca(.exe), otherwise undefined. */
  const accept = (candidate: string): string | undefined => {
    if (!absolute(candidate)) return undefined
    const normalized = path.normalize(candidate)
    const { base } = path.parse(normalized)
    return (windows ? base.toLowerCase() : base) === exeName ? normalized : undefined
  }

  if (orcaCli) {
    const chosen = accept(orcaCli)
    if (chosen !== undefined && isFile(chosen)) return { ok: true, path: chosen }
    return {
      ok: false,
      message: `the orcaCli setting is not an absolute path to an existing ${exeName}`,
    }
  }

  /**
   * `parts` joined onto `folder`, or no candidate when `folder` itself is not absolute: joining
   * turns a drive-relative `Q:` into `Q:\…` and an incomplete `\\server` into `\\server\<part>\…`.
   */
  const under = (folder: string, ...parts: string[]): string[] =>
    absolute(folder) ? [path.join(folder, ...parts)] : []

  /**
   * Windows `%LOCALAPPDATA%`, or `<home>\AppData\Local` when it is not set. The home goes through
   * `under` like any folder: an incomplete `\\server` home would take `AppData` as its share.
   */
  const localAppData = (): string[] => {
    const set = envValue(env, 'LOCALAPPDATA', true)
    return set ? [set] : under(home, 'AppData', 'Local')
  }

  const appFolder = path.dirname(execPath)
  const candidates = [
    ...(windows || platform !== 'darwin'
      ? under(appFolder, 'resources', 'bin', exeName)
      : under(appFolder, '..', 'Resources', 'bin', exeName)),
    ...(platform === 'darwin' ? [MAC_DEFAULT] : []),
    ...(windows
      ? localAppData().flatMap((folder) => under(folder, 'Programs', 'orca', 'resources', 'bin', exeName))
      : []),
    ...pathFolders(platform, env).flatMap((folder) => under(folder, exeName)),
  ]
  for (const candidate of candidates) {
    const accepted = accept(candidate)
    if (accepted !== undefined && isFile(accepted)) return { ok: true, path: accepted }
  }
  return { ok: false, message: `${exeName} was not found beside Orca, in its install folder or on PATH` }
}

/** PATH split into folders; Windows entries may be wrapped in quotes. */
function pathFolders(platform: NodeJS.Platform, env: Env): string[] {
  const windows = platform === 'win32'
  const value = envValue(env, 'PATH', windows) ?? ''
  return value
    .split(windows ? ';' : ':')
    .map((folder) => (windows ? folder.replaceAll('"', '') : folder))
    .filter((folder) => folder !== '')
}

/** The variable `name`, matched in any letter case when `anyCase` (Windows). */
function envValue(env: Env, name: string, anyCase: boolean): string | undefined {
  if (!anyCase) return env[name]
  const key = Object.keys(env).find((k) => k.toUpperCase() === name)
  return key === undefined ? undefined : env[key]
}

/** Whether `path` is a regular file on this computer (a link is followed). */
export function isRegularFile(path: string): boolean {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}
