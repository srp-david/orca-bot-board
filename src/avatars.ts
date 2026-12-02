// Avatars (docs/design.md 12.3): which picture each bot has, and the pictures, checked.
// The panel names pictures by key; no path comes in with a request or goes out with an answer.
import { lstat, readdir, readFile, realpath } from 'node:fs/promises'
import { posix, win32 } from 'node:path'
import { isValidBotId } from './board/layout.ts'
import { homePaths, type RawInput } from './model/snapshot.ts'

export type BotAvatarMeta = { avatarKey: string | null; fallback?: string }

export type AvatarsStore = {
  /** Refresh metadata for bots from their unique home paths (bot.json: id, avatar only). */
  sync(raw: RawInput): Promise<void>
  /** Latest metadata map (botId -> { avatarKey, fallback? }) for Snapshot build. */
  current(): ReadonlyMap<string, BotAvatarMeta>
}

export type AvatarFs = {
  lstat(path: string): Promise<{ size: number; isFile(): boolean; isDirectory(): boolean; isSymbolicLink(): boolean }>
  realpath(path: string): Promise<string>
  readdir(path: string): Promise<string[]>
  readFile(path: string): Promise<Buffer>
}

const realFs: AvatarFs = {
  lstat: (path) => lstat(path),
  realpath: (path) => realpath(path),
  readdir: (path) => readdir(path),
  readFile: (path) => readFile(path),
}

export type AvatarsOptions = {
  platform: NodeJS.Platform
  fs?: AvatarFs
  mascotDirs?: readonly string[]
}

const MAX_BOT_JSON_BYTES = 64 * 1024

/** Whether `target` is under the folder `baseDir`, by path arithmetic; both must be absolute. */
export function isInsideDir(baseDir: string, target: string, platform: NodeJS.Platform): boolean {
  const path = platform === 'win32' ? win32 : posix
  if (!path.isAbsolute(baseDir) || !path.isAbsolute(target)) return false
  const relative = path.relative(baseDir, target)
  return relative !== '' && !path.isAbsolute(relative) && relative.split(path.sep)[0] !== '..'
}

const MASCOT = /^mascot:([A-Z][0-9])$/
const UPLOAD = /^upload:([A-Za-z0-9_-]{1,64})$/

const CONTROL = /[\u0000-\u001F\u007F-\u009F]/
const NOT_DISPLAY_TEXT = /[/\\:<>"']/

function metaOf(botId: string, avatar: unknown): BotAvatarMeta {
  if (typeof avatar !== 'string') return { avatarKey: null }
  if (MASCOT.test(avatar)) return { avatarKey: avatar }
  const upload = UPLOAD.exec(avatar)
  if (upload) return { avatarKey: `upload:${botId}:${upload[1]}` }
  const text = avatar.trim()
  const isDisplayText = !CONTROL.test(avatar) && !NOT_DISPLAY_TEXT.test(text) && text !== '' && [...text].length <= 8
  return isDisplayText ? { avatarKey: null, fallback: text } : { avatarKey: null }
}

export function createAvatarsStore({ platform, fs = realFs }: AvatarsOptions): AvatarsStore {
  const path = platform === 'win32' ? win32 : posix
  let metas = new Map<string, BotAvatarMeta>()

  async function isPlainDir(dir: string): Promise<boolean> {
    const stat = await fs.lstat(dir)
    return !stat.isSymbolicLink() && stat.isDirectory()
  }

  /** The bytes of the plain file `name` in `dir`; null when it is a link, too large, or really elsewhere. */
  async function readPlainFile(dir: string, name: string, maxBytes: number): Promise<Buffer | null> {
    const file = path.join(dir, name)
    if (!isInsideDir(dir, file, platform)) return null
    const stat = await fs.lstat(file)
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > maxBytes) return null
    if (!isInsideDir(await fs.realpath(dir), await fs.realpath(file), platform)) return null
    const bytes = await fs.readFile(file)
    return bytes.length <= maxBytes ? bytes : null
  }

  async function readMeta(botId: string, folder: string): Promise<BotAvatarMeta> {
    try {
      const bytes = (await isPlainDir(folder)) ? await readPlainFile(folder, 'bot.json', MAX_BOT_JSON_BYTES) : null
      if (bytes === null) return { avatarKey: null }
      const { id, avatar } = JSON.parse(bytes.toString('utf8')) as { id?: unknown; avatar?: unknown }
      return id === botId ? metaOf(botId, avatar) : { avatarKey: null }
    } catch {
      return { avatarKey: null }
    }
  }

  function folderOf(paths: readonly string[]): string | null {
    if (!paths.every((p) => path.isAbsolute(p))) return null
    // Resolved, so that no trailing separator or `.` makes lstat follow a link.
    const folders = [...new Set(paths.map((p) => path.resolve(p)))]
    return folders.length === 1 ? folders[0] : null
  }

  return {
    async sync(raw) {
      const homes = homePaths(raw)
      const bots = (raw.bots?.data?.bots ?? []).filter((bot) => isValidBotId(bot.id))
      const next = new Map<string, BotAvatarMeta>()
      for (const { id } of bots) {
        const folder = folderOf(homes.get(id) ?? [])
        next.set(id, folder === null ? { avatarKey: null } : await readMeta(id, folder))
      }
      metas = next
    },
    current: () => metas,
  }
}
