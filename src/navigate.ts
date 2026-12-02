// Navigator (docs/design.md 4.1, 10): from what the panel names to a place Orca can show.
import { win32 } from 'node:path'

/**
 * A path as it is compared (design 10). Windows: one separator, no `.`, `..` or trailing separator,
 * lower case. POSIX: single slashes, no trailing one; `.` and `..` stay, since a symlink on the way
 * can make taking them out name another folder.
 */
export function normalizePath(path: string, platform: NodeJS.Platform): string {
  if (platform !== 'win32') return path.replace(/\/+/g, '/').replace(/(?<=.)\/$/, '')
  const normal = win32.normalize(path)
  const isRoot = normal === win32.parse(normal).root
  return (isRoot ? normal : normal.replace(/\\$/, '')).toLowerCase()
}
