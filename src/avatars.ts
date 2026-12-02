// Avatars (docs/design.md 12.3): which picture each bot has, and the pictures, checked.
// The panel names pictures by key; no path comes in with a request or goes out with an answer.
import { lstat, readdir, readFile, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'
import { isValidBotId } from './board/layout.ts'
import { homePaths, type RawInput } from './model/snapshot.ts'
import { normalizePath } from './navigate.ts'
import type { Env } from './reader/child-env.ts'

export type BotAvatarMeta = { avatarKey: string | null; fallback?: string }

export type AvatarsStore = {
  /** Refresh metadata for bots from their unique home paths (bot.json: id, avatar only). */
  sync(raw: RawInput): Promise<void>
  /** Latest metadata map (botId -> { avatarKey, fallback? }) for Snapshot build. */
  current(): ReadonlyMap<string, BotAvatarMeta>
  /** Resolve up to 8 validated avatar keys to safe data URIs or null. */
  get(keys: readonly string[]): Promise<Record<string, string | null>>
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
  env?: Env
  home?: string
  /** `process.execPath` of the worker: the Orca app executable. */
  execPath?: string
  mascotDirs?: readonly string[]
}

const MAX_BOT_JSON_BYTES = 64 * 1024
const MAX_SVG_BYTES = 64 * 1024
const MAX_PNG_BYTES = 2 * 1024 * 1024
const MAX_CACHED_CHARS = 16 * 1024 * 1024

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

const pathOn = (platform: NodeJS.Platform) => (platform === 'win32' ? win32 : posix)

/** A drive root or a whole UNC root, as in the search for the orca executable (design 12.2). */
const WINDOWS_ROOT = /^(?:[A-Za-z]:\\|\\\\(?![?.]\\)[^\\]+\\[^\\]+\\)$/

/** Whether `p` names one place: not relative, and on Windows not to a drive's or the current folder either. */
function isPinned(p: string, platform: NodeJS.Platform): boolean {
  if (platform !== 'win32') return posix.isAbsolute(p)
  return WINDOWS_ROOT.test(win32.parse(win32.normalize(p)).root)
}

export function isInsideDir(baseDir: string, target: string, platform: NodeJS.Platform): boolean {
  if (!isPinned(baseDir, platform) || !isPinned(target, platform)) return false
  const path = pathOn(platform)
  const relative = path.relative(baseDir, target)
  return relative !== '' && !path.isAbsolute(relative) && relative.split(path.sep)[0] !== '..'
}

/** A folder to read from. Neither `root`, which holds it, nor anything below on the way to `dir` may be a link. */
type Folder = { root: string; dir: string }

const inVolume = (dir: string, platform: NodeJS.Platform): Folder => ({ root: pathOn(platform).parse(dir).root, dir })

/** The places `findOrcaExe` looks for Orca in (design 12.2), less PATH: their folders of mascots. */
function installedMascotFolders(platform: NodeJS.Platform, env: Env, home: string, execPath: string): Folder[] {
  const path = pathOn(platform)
  const under = (folder: string, ...parts: string[]) => (isPinned(folder, platform) ? [path.resolve(folder, ...parts)] : [])
  const appFolder = path.dirname(execPath)
  const installs = platform === 'darwin' ? [...under(appFolder, '..', '..'), '/Applications/Orca.app'] : under(appFolder)
  if (platform === 'win32') {
    const name = Object.keys(env).find((key) => key.toUpperCase() === 'LOCALAPPDATA')
    const set = name === undefined ? undefined : env[name]
    const localAppData = set ? [set] : under(home, 'AppData', 'Local')
    installs.push(...localAppData.flatMap((folder) => under(folder, 'Programs', 'orca')))
  }
  const resources = platform === 'darwin' ? ['Contents', 'Resources'] : ['resources']
  return installs.map((root) => ({ root, dir: path.join(root, ...resources, 'app.asar.unpacked', 'out', 'renderer', 'assets') }))
}

const MASCOT = /^mascot:([A-Z][0-9])$/
const UPLOAD = /^upload:([A-Za-z0-9_-]{1,64})$/

const UPLOAD_KEY = /^upload:([^:]+):[A-Za-z0-9_-]{1,64}$/

export function isAvatarKey(key: unknown): key is string {
  if (typeof key !== 'string') return false
  const botId = key.match(UPLOAD_KEY)?.[1]
  return MASCOT.test(key) || (botId !== undefined && isValidBotId(botId))
}

const CONTROL = /[\u0000-\u001F\u007F-\u009F]/
const NOT_DISPLAY_TEXT = /[/\\:<>"']/

function metaOf(botId: string, avatar: unknown): BotAvatarMeta {
  if (typeof avatar !== 'string') return { avatarKey: null }
  if (MASCOT.test(avatar)) return { avatarKey: avatar }
  const upload = avatar.match(UPLOAD)
  if (upload) return { avatarKey: `upload:${botId}:${upload[1]}` }
  const text = avatar.trim()
  const isDisplayText = !CONTROL.test(avatar) && !NOT_DISPLAY_TEXT.test(text) && text !== '' && [...text].length <= 8
  return isDisplayText ? { avatarKey: null, fallback: text } : { avatarKey: null }
}

async function orNull<T>(read: () => Promise<T | null>): Promise<T | null> {
  try {
    return await read()
  } catch {
    return null
  }
}

const decodeUtf8 = (bytes: Buffer) => new TextDecoder('utf-8', { fatal: true }).decode(bytes)

const INSIDE_ID = String.raw`#[\p{L}\p{N}\p{M}_.-]+`
const INSIDE_REF = `(?:"${INSIDE_ID}"|'${INSIDE_ID}')`
const CSS_SPACES = String.raw`[ \t\r\n\f]*`

/**
 * What no picture may hold (design 12.3). References, backslashes, `<!` and `<?` can spell or join
 * any of the rest another way, and Orca's own mascots have none of them.
 */
const SVG_BANNED: readonly RegExp[] = [
  /&(?!(?:amp|lt|gt|quot|apos);)/,
  /\\/,
  /<[!?]/,
  /<(?:[^\s<>/:]+:)?script/i,
  /<(?:[^\s<>/:]+:)?foreignObject/i,
  /\bon[a-z]+\s*=/i,
  /j\s*a\s*v\s*a\s*s\s*c\s*r\s*i\s*p\s*t\s*:/i,
  /xml:base/i,
  /@\s*import/i,
  new RegExp(`url\\s*\\((?!${CSS_SPACES}(?:${INSIDE_ID}|${INSIDE_REF})${CSS_SPACES}\\))`, 'iu'),
  /image-set\s*\(/i,
  /1999\/xhtml/i,
]

const NAME = String.raw`[A-Za-z_][\w.:-]*`
const ATTRIBUTE = String.raw`[ \t\r\n]+(${NAME})[ \t\r\n]*=[ \t\r\n]*("[^"<]*"|'[^'<]*')`
const TAG = new RegExp(String.raw`<(?:/${NAME}|${NAME}(?:${ATTRIBUTE})*)[ \t\r\n]*/?>`, 'g')
const ATTRIBUTES = new RegExp(ATTRIBUTE, 'g')
const INSIDE_HREF = new RegExp(`^${INSIDE_REF}$`, 'u')

/** No picture passes with a tag that is not plain XML, so a browser finds the same attributes in it. */
function everyHrefStaysInside(svg: string): boolean {
  if (svg.replace(TAG, '').includes('<')) return false
  const attributes = [...svg.matchAll(TAG)].flatMap(([tag]) => [...tag.matchAll(ATTRIBUTES)])
  return attributes.every(([, name, quoted]) => {
    const localName = name.replace(/^.*:/, '').toLowerCase()
    if (localName === 'href') return INSIDE_HREF.test(quoted)
    return localName !== 'attributename' || !/href/i.test(quoted)
  })
}

function isSafeSvg(bytes: Buffer): boolean {
  let text: string
  try {
    text = decodeUtf8(bytes)
  } catch {
    return false
  }
  return /^<svg[\s>/]/i.test(text.trimStart()) && !SVG_BANNED.some((banned) => banned.test(text)) && everyHrefStaysInside(text)
}

function createLruPictureCache(maxChars: number) {
  const pictures = new Map<string, string | null>()
  let chars = 0
  const costOf = (key: string, picture: string | null) => key.length + (picture?.length ?? 0)

  function drop(key: string) {
    const picture = pictures.get(key)
    if (picture === undefined) return
    pictures.delete(key)
    chars -= costOf(key, picture)
  }

  function markLatest(key: string, picture: string | null) {
    drop(key)
    pictures.set(key, picture)
    chars += costOf(key, picture)
  }

  function put(key: string, picture: string | null) {
    markLatest(key, picture)
    for (const oldest of pictures.keys()) {
      if (chars <= maxChars) break
      drop(oldest)
    }
  }

  return {
    drop,
    put,
    get(key: string): string | null | undefined {
      const picture = pictures.get(key)
      if (picture !== undefined) markLatest(key, picture)
      return picture
    },
  }
}

export function createAvatarsStore({
  platform,
  fs = realFs,
  env = process.env,
  home = homedir(),
  execPath = process.execPath,
  mascotDirs,
}: AvatarsOptions): AvatarsStore {
  const path = pathOn(platform)
  const mascotFolders =
    mascotDirs?.filter((d) => isPinned(d, platform)).map((d) => inVolume(path.resolve(d), platform)) ??
    installedMascotFolders(platform, env, home, execPath)
  const homeBotsDir = path.join(home, '.orca', 'bots')
  let metas = new Map<string, BotAvatarMeta>()
  let folderByUploadKey = new Map<string, string>()
  const cache = createLruPictureCache(MAX_CACHED_CHARS)

  function botFolder(dir: string): Folder {
    return isInsideDir(homeBotsDir, dir, platform) ? { root: path.resolve(home), dir } : inVolume(dir, platform)
  }

  async function isPlainFolder({ root, dir }: Folder): Promise<boolean> {
    if (!isInsideDir(root, dir, platform)) return false
    const parts = path.relative(root, dir).split(path.sep)
    for (let depth = 0; depth <= parts.length; depth++) {
      const stat = await fs.lstat(path.join(root, ...parts.slice(0, depth)))
      if (stat.isSymbolicLink() || !stat.isDirectory()) return false
    }
    return isInsideDir(await fs.realpath(root), await fs.realpath(dir), platform)
  }

  async function readPlainFile(folder: Folder, name: string, maxBytes: number): Promise<Buffer | null> {
    const { dir } = folder
    const file = path.join(dir, name)
    if (!isInsideDir(dir, file, platform) || !(await isPlainFolder(folder))) return null
    const stat = await fs.lstat(file)
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > maxBytes) return null
    if (!isInsideDir(await fs.realpath(dir), await fs.realpath(file), platform)) return null
    const bytes = await fs.readFile(file)
    return bytes.length <= maxBytes ? bytes : null
  }

  async function readMeta(botId: string, folder: string): Promise<BotAvatarMeta> {
    const meta = await orNull(async () => {
      const bytes = await readPlainFile(botFolder(folder), 'bot.json', MAX_BOT_JSON_BYTES)
      if (bytes === null) return null
      const { id, avatar } = JSON.parse(decodeUtf8(bytes)) as { id?: unknown; avatar?: unknown }
      return id === botId ? metaOf(botId, avatar) : null
    })
    return meta ?? { avatarKey: null }
  }

  async function mascotIn(folder: Folder, fileName: RegExp): Promise<string | null> {
    if (!(await isPlainFolder(folder))) return null
    for (const name of (await fs.readdir(folder.dir)).filter((n) => fileName.test(n)).sort()) {
      const bytes = await orNull(() => readPlainFile(folder, name, MAX_SVG_BYTES))
      if (bytes !== null && isSafeSvg(bytes)) return `data:image/svg+xml;base64,${bytes.toString('base64')}`
    }
    return null
  }

  async function mascot(id: string): Promise<string | null> {
    const fileName = new RegExp(`^${id}-[A-Za-z0-9_-]{8}\\.svg$`)
    for (const folder of mascotFolders) {
      const found = await orNull(() => mascotIn(folder, fileName))
      if (found !== null) return found
    }
    return null
  }

  async function uploadIn(folder: string): Promise<string | null> {
    const bytes = await readPlainFile(botFolder(folder), 'avatar.png', MAX_PNG_BYTES)
    if (bytes === null || !bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) return null
    return `data:image/png;base64,${bytes.toString('base64')}`
  }

  async function pictureOf(key: string): Promise<string | null> {
    const mascotId = key.match(MASCOT)?.[1]
    const folder = folderByUploadKey.get(key)
    if (mascotId === undefined && folder === undefined) return null
    const cached = cache.get(key)
    if (cached !== undefined) return cached
    const picture = mascotId !== undefined ? await mascot(mascotId) : await orNull(() => uploadIn(folder!))
    if (folderByUploadKey.get(key) !== folder) return null
    cache.put(key, picture)
    return picture
  }

  function folderOf(paths: readonly string[]): string | null {
    if (!paths.every((p) => isPinned(p, platform))) return null
    // Resolved, so that no trailing separator or `.` makes lstat follow a link.
    const folders = new Map(paths.map((p) => path.resolve(p)).map((p) => [normalizePath(p, platform), p]))
    return folders.size === 1 ? [...folders.values()][0] : null
  }

  return {
    async sync(raw) {
      const homes = homePaths(raw)
      const bots = (raw.bots?.data?.bots ?? []).filter((bot) => isValidBotId(bot.id))
      const next = new Map<string, BotAvatarMeta>()
      const nextFolderByUploadKey = new Map<string, string>()
      for (const { id } of bots) {
        const folder = folderOf(homes.get(id) ?? [])
        const meta = folder === null ? { avatarKey: null } : await readMeta(id, folder)
        next.set(id, meta)
        if (folder !== null && meta.avatarKey?.startsWith('upload:')) nextFolderByUploadKey.set(meta.avatarKey, folder)
      }
      for (const [key, folder] of folderByUploadKey) if (nextFolderByUploadKey.get(key) !== folder) cache.drop(key)
      metas = next
      folderByUploadKey = nextFolderByUploadKey
    },
    current: () => metas,
    async get(keys) {
      return Object.fromEntries(await Promise.all(keys.map(async (key) => [key, await pictureOf(key)] as const)))
    },
  }
}
