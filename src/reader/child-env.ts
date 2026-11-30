// The environment the orca CLI runs with (docs/design.md 12.2).
import { win32 } from 'node:path'

export type Env = Readonly<Record<string, string | undefined>>

export type ChildEnvInput = {
  /** The environment the worker received; Orca has already filtered tokens out of it. */
  env: Env
  platform: NodeJS.Platform
  home: string
  /** The `orcaDataDir` setting: on Windows it becomes APPDATA. Empty means not set. */
  orcaDataDir?: string
}

/** Removed on every platform, so the CLI runs as it does from a terminal and reads this Orca. */
const REMOVED = ['ELECTRON_RUN_AS_NODE', 'ORCA_ENVIRONMENT', 'ORCA_PAIRING_CODE']

/**
 * A new environment for the orca CLI. On Windows, where Orca may not pass APPDATA to the worker,
 * USERPROFILE, APPDATA and LOCALAPPDATA are filled from the home folder when absent, and names
 * match in any letter case as Windows does. The input is never changed.
 */
export function childEnv({ env, platform, home, orcaDataDir }: ChildEnvInput): Record<string, string> {
  const windows = platform === 'win32'
  const out: Record<string, string> = {}
  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined) out[name] = value
  }
  /** The names `name` is stored under in `out`: in any letter case on Windows. */
  const keysOf = (name: string) =>
    Object.keys(out).filter((key) => (windows ? key.toUpperCase() === name : key === name))
  const remove = (name: string) => {
    for (const key of keysOf(name)) delete out[key]
  }
  for (const name of REMOVED) remove(name)
  if (!windows) return out

  const fill = (name: string, value: string) => {
    if (keysOf(name).length === 0) out[name] = value
  }
  fill('USERPROFILE', home)
  fill('LOCALAPPDATA', win32.join(home, 'AppData', 'Local'))
  if (orcaDataDir) {
    remove('APPDATA')
    out.APPDATA = orcaDataDir
  } else {
    fill('APPDATA', win32.join(home, 'AppData', 'Roaming'))
  }
  return out
}
