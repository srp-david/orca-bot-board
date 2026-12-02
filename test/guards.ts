// Guard checks for test/*.spec.ts. Each check takes a repo-relative path and the file's text and
// returns the violations it finds; an empty list means the file passes.
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export type Violation = { file: string; line: number; rule: string }

export const repoRoot = fileURLToPath(new URL('..', import.meta.url))

/** Every file under `dir` (repo-relative, `/`-separated), or [] when `dir` does not exist. */
export function listFiles(dir: string): string[] {
  let entries
  try {
    entries = readdirSync(join(repoRoot, dir), { recursive: true, withFileTypes: true })
  } catch {
    return []
  }
  return entries
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name).slice(repoRoot.length).replaceAll('\\', '/'))
    .sort()
}

export function readRepoFile(file: string): string {
  return readFileSync(join(repoRoot, file), 'utf8')
}

/** A pattern to find; `allowIn` names the one file where it is allowed. */
type Rule = { rule: string; pattern: RegExp; allowIn?: string }

function findViolations(file: string, content: string, rules: readonly Rule[]): Violation[] {
  const found: Violation[] = []
  for (const { rule, pattern, allowIn } of rules) {
    if (file === allowIn) continue
    for (const match of content.matchAll(pattern)) {
      found.push({ file, line: lineAt(content, match.index), rule })
    }
  }
  return found.sort((a, b) => a.line - b.line)
}

function lineAt(content: string, index: number): number {
  return content.slice(0, index).split('\n').length
}

// --- Write commands (docs/design.md 12.1, 15) ---------------------------------------------
// Short words such as `reply` or `add` are not banned on their own: only these command shapes.

const QUOTE = '[\'"`]'

const SPACED_COMMANDS: Record<string, string[]> = {
  item: ['add', 'set', 'comment', 'done', 'cancel'],
  orchestration: ['send', 'reply', 'check', 'dispatch'],
  automations: ['create', 'edit', 'remove'],
  terminal: ['send'],
}

/** Argument-array form: `'orchestration', 'gate-…'` matches any sub-command starting `gate-`. */
const ARRAY_COMMANDS: Record<string, string[]> = {
  ...SPACED_COMMANDS,
  orchestration: [
    'send', 'reply', 'check', 'dispatch', 'worker-start', 'worker-stop', 'task-create', 'gate-',
  ],
}

/** Banned wherever they appear, even inside a longer word (`prefix_worker-stop`, `navigate-`). */
const UNIQUE_WORDS = ['worker-start', 'worker-stop', 'task-create', 'gate-']

/**
 * A character that can go on a TypeScript name (ECMAScript IdentifierPart): letters and digits of
 * any script, `_`, `$`, and the two zero-width joiners.
 */
const NAME_CHAR = '[\\p{ID_Continue}$\\u200C\\u200D]'

/** `word` with no name character right before it, then `after` (by default: none right after it). */
const wholeName = (word: string, after = `(?!${NAME_CHAR})`) =>
  new RegExp(`(?<!${NAME_CHAR})${word}${after}`, 'gu')

/**
 * Rule name, then its pattern: the name and its bracket or colon, any whitespace between. The
 * named APIs and the module itself count wherever they appear as a whole name, called or only
 * imported; a longer name that contains one (`respawn(`, `child_process_count`, `$child_process`,
 * `모형execFile`) does not.
 */
const PROCESS_SPAWNERS: [string, RegExp][] = [
  ['exec(', wholeName('exec', '\\s*\\(')],
  ['spawn(', wholeName('spawn', '\\s*\\(')],
  ['shell:', wholeName('shell', '\\s*:')],
  ['execFile', wholeName('execFile')],
  ['execFileSync', wholeName('execFileSync')],
  ['execSync', wholeName('execSync')],
  ['spawnSync', wholeName('spawnSync')],
  ['fork(', wholeName('fork', '\\s*\\(')],
  ['child_process', wholeName('child_process')],
]

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const WRITE_COMMAND_RULES: Rule[] = [
  ...Object.entries(SPACED_COMMANDS).flatMap(([command, subs]) =>
    subs.map((sub) => ({
      rule: `${command} ${sub}`,
      pattern: new RegExp(`\\b${command}\\s+${sub}\\b`, 'g'),
    })),
  ),
  ...Object.entries(ARRAY_COMMANDS).flatMap(([command, subs]) =>
    subs.map((sub) => ({
      rule: `${command} ${sub}`,
      pattern: new RegExp(
        `${QUOTE}${command}${QUOTE}[\\s,]*${QUOTE}${sub}${sub.endsWith('-') ? "[^'\"`]*" : ''}${QUOTE}`,
        'g',
      ),
    })),
  ),
  ...UNIQUE_WORDS.map((word) => ({
    rule: word,
    pattern: new RegExp(escapeRegExp(word), 'g'),
  })),
  ...PROCESS_SPAWNERS.map(([rule, pattern]) => ({
    rule,
    pattern,
    allowIn: 'src/reader/orca-reader.ts',
  })),
]

export function checkWriteCommands(file: string, content: string): Violation[] {
  return findViolations(file, content, WRITE_COMMAND_RULES)
}

// --- Host calls (docs/design.md 12.1) --------------------------------------------------------
// Storage and settings names are the `storage.*` and `settings.*` host methods in the typings
// `orca plugin types` writes (HostMethods in .orca/types/orca-host/index.d.ts).

const HOST_CALL_ALLOWLIST = new Set([
  'workspace.list', 'workspace.open', 'terminal.focus', 'commands.run', 'statusBar.update',
  'notifications.show', 'storage.get', 'storage.set', 'storage.delete', 'storage.keys',
  'settings.get', 'settings.set',
])

/** TypeScript type arguments, `<M>` or `<Record<string, never>>`: one level of nesting. */
const TYPE_ARGS = '<(?:[^<>()]|<[^<>()]*>)*>\\s*'

/**
 * `host.call(`, also spelled `host?.call(`, `host.call?.(` or with type arguments
 * (`host.call<M>(`, `host.call?.<M>(`), then its name when the whole first argument is one plain
 * string literal: one followed by more (`'a.b' + x`) has no name.
 */
const HOST_CALL = new RegExp(
  `\\bhost\\s*(?:\\?\\s*)?\\.\\s*call\\s*(?:\\?\\s*\\.\\s*)?(?:${TYPE_ARGS})?\\(\\s*(?:(['"\`])([\\w.]+)\\1(?=\\s*[,)]))?`,
  'g',
)

export function checkHostCalls(file: string, content: string): Violation[] {
  const found: Violation[] = []
  for (const match of content.matchAll(HOST_CALL)) {
    const name = match[2]
    if (name !== undefined && HOST_CALL_ALLOWLIST.has(name)) continue
    const rule = name === undefined ? 'host.call: name is not a string literal' : `host.call: ${name}`
    found.push({ file, line: lineAt(content, match.index), rule })
  }
  return found
}

// --- Panel DOM sinks (docs/design.md 12.3) ---------------------------------------------------
// src/shared/ is included because the panel loads those modules too.

export const panelSourceDirs = ['src/panel', 'src/shared']

const PANEL_SINK_RULES: Rule[] = [
  { rule: 'innerHTML', pattern: /innerHTML/g },
  { rule: 'insertAdjacentHTML', pattern: /insertAdjacentHTML/g },
  { rule: 'outerHTML', pattern: /outerHTML/g },
  { rule: 'document.write', pattern: /document\s*\.\s*write/g },
  { rule: 'eval', pattern: /\beval\b/g },
  { rule: 'new Function', pattern: /\bnew\s+Function\b/g },
]

export function checkPanelSinks(file: string, content: string): Violation[] {
  return findViolations(file, content, PANEL_SINK_RULES)
}

// --- Panel styles (docs/design.md 14) ----------------------------------------------------------
// Colours come from Orca's variables. Only declaration values are looked at: a selector such as
// `#add` or `.red` is not a colour.

const NAMED_COLORS =
  'aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood ' +
  'cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray ' +
  'darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen ' +
  'darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue ' +
  'firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew ' +
  'hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan ' +
  'lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray ' +
  'lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue ' +
  'mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred ' +
  'midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid ' +
  'palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple ' +
  'rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue ' +
  'slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white ' +
  'whitesmoke yellow yellowgreen'

const CSS_COLOR_RULES: Rule[] = [
  { rule: 'hex color', pattern: /#[0-9a-f]{3,8}\b/gi },
  { rule: 'color function', pattern: /(?<![\w-])(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/gi },
  { rule: 'named color', pattern: new RegExp(`(?<![\\w-])(?:${NAMED_COLORS.replaceAll(' ', '|')})(?![\\w-])`, 'gi') },
]

const blankKeepingOffsets = (text: string) => text.replace(/[^\n]/g, ' ')

// One pattern, so that whichever opens first wins: a string may hold a comment opener, a comment a quote.
const CSS_OPAQUE = new RegExp(
  [
    /\/\*[\s\S]*?(?:\*\/|$)/,
    /"(?:\\[\s\S]|[^"\\\n])*"?/,
    /'(?:\\[\s\S]|[^'\\\n])*'?/,
    /(?<![\w-])url\(\s*(?!["'\s])(?:\\[\s\S]|[^)\\])*\)?/,
    /\\[\s\S]/,
  ].map((p) => p.source).join('|'),
  'gi',
)

const maskCss = (css: string) =>
  css.replace(CSS_OPAQUE, (found) => (found.startsWith('\\') ? found.replace(/[^\n]/g, '_') : blankKeepingOffsets(found)))

const withoutComments = (css: string) => css.replace(CSS_OPAQUE, (found) => (found.startsWith('/*') ? '' : found))

function cssPieces(css: string): { start: number; text: string; end: string }[] {
  return Array.from(maskCss(css).matchAll(/([^{};]*)([{};]|$)/g), (m) => ({ start: m.index, text: m[1], end: m[2] }))
}

function onlyValues(css: string): string {
  const out = [...blankKeepingOffsets(css)]
  for (const { start, text, end } of cssPieces(css)) {
    const colon = text.indexOf(':')
    if (end === '{' || colon < 0) continue
    for (let i = colon + 1; i < text.length; i++) out[start + i] = text[i]
  }
  return out.join('')
}

const HTML_MARKUP = /<!--(?:-?>|[\s\S]*?(?:--!?>|$))|<(?:[!?]|\/(?![a-z]))[^>]*>?|<(\/?[a-z][^\s/>]*)/gi
const HTML_ATTRIBUTE = /[\s/]*([^\s/>][^\s/>=]*)(?:\s*=\s*("[^"]*(?:"|$)|'[^']*(?:'|$)|[^\s>]*))?/y
const HTML_TAG_END = /[\s/]*>/y
const HTML_TEXT_ONLY = new Set(['style', 'script', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes'])

function matchAt(pattern: RegExp, text: string, at: number): RegExpExecArray | null {
  pattern.lastIndex = at
  return pattern.exec(text)
}

function htmlStyleRanges(html: string): { start: number; end: number }[] {
  const ranges: { start: number; end: number }[] = []
  let at = 0
  for (let markup; (markup = matchAt(HTML_MARKUP, html, at)); ) {
    at = HTML_MARKUP.lastIndex
    if (markup[1] === undefined) continue
    const name = markup[1].toLowerCase()
    let style: { start: number; end: number } | undefined
    for (let attribute; (attribute = matchAt(HTML_ATTRIBUTE, html, at)); ) {
      at = HTML_ATTRIBUTE.lastIndex
      const [, key, value] = attribute
      if (style || value === undefined || key.toLowerCase() !== 'style') continue
      const quote = /^["']/.test(value) ? 1 : 0
      style = { start: at - value.length + quote, end: at - quote }
    }
    if (!matchAt(HTML_TAG_END, html, at)) break
    at = HTML_TAG_END.lastIndex
    if (style && !name.startsWith('/')) ranges.push(style)
    if (!HTML_TEXT_ONLY.has(name)) continue
    const close = matchAt(new RegExp(`</${name}(?=[\\s/>])`, 'gi'), html, at)
    const end = close ? close.index : html.length
    if (name === 'style') ranges.push({ start: at, end })
    at = end
  }
  return ranges
}

function stylesAtTheirOffsets(file: string, content: string): string[] {
  if (!file.endsWith('.html')) return [content]
  return htmlStyleRanges(content).map(({ start, end }) => blankKeepingOffsets(content.slice(0, start)) + content.slice(start, end))
}

const checkEachStyle = (file: string, content: string, check: (css: string) => Violation[]) =>
  stylesAtTheirOffsets(file, content).flatMap(check).sort((a, b) => a.line - b.line)

export function checkCssColors(file: string, content: string): Violation[] {
  return checkEachStyle(file, content, (css) => findViolations(file, onlyValues(css), CSS_COLOR_RULES))
}

/** Every `--orca-*` variable Orca gives a frame (orca-plugin-authoring, "Theme variables in frames"). */
export const ORCA_VARIABLES = new Set([
  'background', 'foreground', 'card', 'card-foreground', 'popover', 'popover-foreground', 'primary', 'primary-foreground',
  'secondary', 'secondary-foreground', 'muted', 'muted-foreground', 'accent', 'accent-foreground', 'destructive',
  'destructive-foreground', 'border', 'input', 'ring', 'radius', 'font-sans', 'font-mono',
])

const CSS_VARIABLE = /(?:(?<![\w-])var\(\s*|(?<![\w-])(?=--orca-))(--[^\s,:;(){}]*)/gi

export function checkCssVariables(file: string, content: string): Violation[] {
  return checkEachStyle(file, content, (css) =>
    [...maskCss(css).matchAll(CSS_VARIABLE)]
      .filter(([, name]) => !(name.startsWith('--orca-') && ORCA_VARIABLES.has(name.slice('--orca-'.length))))
      .map((m) => ({ file, line: lineAt(css, m.index), rule: `unknown variable: ${m[1]}` })),
  )
}

export type CssRule = { selector: string; media: string | null; declarations: string }

export function cssRules(css: string): CssRule[] {
  const rules: CssRule[] = []
  const open: string[] = []
  let declarations = ''
  for (const { start, text, end } of cssPieces(css)) {
    const raw = withoutComments(css.slice(start, start + text.length)).trim()
    if (end === '{') {
      open.push(raw)
      declarations = ''
      continue
    }
    declarations += `${raw};`
    if (end !== '}') continue
    const selector = open.pop() ?? ''
    const media = open.find((s) => s.startsWith('@media '))?.slice('@media '.length) ?? null
    if (!selector.startsWith('@')) rules.push({ selector, media, declarations })
    declarations = ''
  }
  return rules
}

// --- Anonymity (docs/design.md 12.4) ---------------------------------------------------------
// Applies to published text only: src/ and test/ handle made-up Windows paths on purpose.
// A violation names the rule, never the matched text, since test output may be shared.

/** docs/, demo/, README.md and CHANGELOG.md, the ones that exist. */
export function anonymityTargets(): string[] {
  const topLevel = ['README.md', 'CHANGELOG.md'].filter((f) => existsSync(join(repoRoot, f)))
  return [...listFiles('docs'), ...listFiles('demo'), ...topLevel].sort()
}

const ANONYMITY_RULES: Rule[] = [
  { rule: 'email', pattern: /[\w.%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g },
  { rule: 'home-path', pattern: /(?<![\w.%-])(?:[A-Za-z]:)?[\\/](?:Users|home)[\\/][^\s\\/]+/gi },
  { rule: 'drive-path', pattern: /(?<![A-Za-z0-9])[A-Za-z]:[\\/]/g },
  {
    rule: 'uuid',
    // Bounded by non-hex characters, so `bot_<UUID>.json` counts but a longer hex run does not.
    pattern: /(?<![0-9a-f])(?!00000000-0000-4000-8000-)[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![0-9a-f])/gi,
  },
]

const DEMO_BOT_STEM = '(?:hub|bot-[a-z]{1,3}|lead-[0-9]+|worker-[0-9]+)'
const DEMO_WORD_STEM = '(?:home|chat|thread|ws|worktree|branch|repo|env|auto|agent|conv|host|line|demo|group)'
export const DEMO_BOT_NAME = new RegExp(`^${DEMO_BOT_STEM}$`)
export const DEMO_ENTITY_NAME = new RegExp(`^(?:${DEMO_BOT_STEM}|${DEMO_WORD_STEM})-[0-9]+$`)
/** Under /demo, and no `.` or `..` component, so the path cannot step outside it. */
export const DEMO_PATH = /^\/demo(?:\/(?!\.\.?(?:\/|$))[a-z0-9._-]+)+$/
export const DEMO_UUID = /^00000000-0000-4000-8000-[0-9a-f]{12}$/

const asObj = (v: unknown): Record<string, unknown> | null =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null

/** Line of `"key": "value"`, or of the bare `"value"` (an array element) when `key` is null. */
function lineOfJsonPair(content: string, key: string | null, value: string): number {
  const keyPart = key === null ? '' : `${escapeRegExp(JSON.stringify(key))}\\s*:\\s*`
  const match = new RegExp(`${keyPart}${escapeRegExp(JSON.stringify(value))}`).exec(content)
  return match ? lineAt(content, match.index) : 1
}

function checkDemoFixtureJson(file: string, content: string): Violation[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch {
    return [{ file, line: 1, rule: 'demo-json' }]
  }
  const found: Violation[] = []
  const check = (key: string | null, value: unknown, pattern: RegExp, rule: string, allowEmpty = false) => {
    if (typeof value !== 'string') return
    if (allowEmpty && value === '') return
    if (!pattern.test(value)) found.push({ file, line: lineOfJsonPair(content, key, value), rule })
  }
  const checkBot = (key: string, value: unknown) => check(key, value, DEMO_BOT_NAME, 'demo-bot-name')
  const checkName = (key: string | null, value: unknown, allowEmpty = false) =>
    check(key, value, DEMO_ENTITY_NAME, 'demo-name', allowEmpty)
  /** An id-like value: a fake UUID or a demo name. */
  const checkId = (key: string | null, value: unknown) => {
    if (typeof value === 'string' && DEMO_UUID.test(value)) return
    checkName(key, value)
  }
  const checkIdList = (value: unknown) => {
    if (Array.isArray(value)) for (const id of value) checkId(null, id)
  }
  /** `environment: { id, name }` and `address: { environment, line, worktree }` of a worktree or its parent. */
  const checkPlacement = (obj: Record<string, unknown>) => {
    const env = asObj(obj.environment)
    if (env) {
      checkName('id', env.id)
      checkName('name', env.name)
    }
    const addr = asObj(obj.address)
    if (addr) {
      checkName('environment', addr.environment)
      checkName('line', addr.line)
      checkName('worktree', addr.worktree)
    }
  }
  const checkPath = (key: string, value: unknown) => check(key, value, DEMO_PATH, 'demo-path')
  const checkWorkerHandle = (key: string, value: unknown) => {
    if (typeof value !== 'string') return
    const stripped = value.startsWith('structworker:') ? value.slice('structworker:'.length) : value
    if (!DEMO_BOT_NAME.test(stripped) && !DEMO_ENTITY_NAME.test(stripped)) {
      found.push({ file, line: lineOfJsonPair(content, key, value), rule: 'demo-name' })
    }
  }

  const walkPaths = (node: unknown) => {
    if (Array.isArray(node)) {
      for (const item of node) walkPaths(item)
      return
    }
    const obj = asObj(node)
    if (!obj) return
    for (const [k, v] of Object.entries(obj)) {
      if (k === 'path' && typeof v === 'string') checkPath(k, v)
      else walkPaths(v)
    }
  }
  walkPaths(parsed)

  const root = asObj(parsed)
  const responses = asObj(root?.responses)
  if (!responses) return found

  const checkItemNames = (item: Record<string, unknown>) => {
    const owner = asObj(item.owner)
    if (owner) checkBot('name', owner.name)
    const madeBy = asObj(item.madeBy)
    if (madeBy) checkBot('name', madeBy.name)
    const chat = asObj(item.chat)
    if (chat) checkName('title', chat.title)
  }

  for (const [cmd, rawResp] of Object.entries(responses)) {
    const res = asObj(asObj(rawResp)?.result)
    if (!res) continue

    if (cmd === 'bot list --json') {
      if (Array.isArray(res.bots)) {
        for (const b of res.bots) checkBot('name', asObj(b)?.name)
      }
    } else if (cmd.startsWith('bot item list ')) {
      checkBot('botName', res.botName)
      if (Array.isArray(res.items)) {
        for (const item of res.items) {
          const obj = asObj(item)
          if (obj) checkItemNames(obj)
        }
      }
    } else if (cmd.startsWith('bot item show ')) {
      const item = asObj(res.item)
      if (item) checkItemNames(item)
      if (Array.isArray(res.events)) {
        for (const ev of res.events) {
          const images = asObj(asObj(ev)?.data)?.images
          if (Array.isArray(images)) for (const img of images) checkName('name', asObj(img)?.name)
        }
      }
    } else if (cmd.startsWith('bot work list ')) {
      checkBot('botName', res.botName)
      if (Array.isArray(res.items)) {
        for (const entry of res.items) {
          const obj = asObj(entry)
          if (!obj) continue
          checkName('workspace', obj.workspace)
          const src = asObj(obj.source)
          if (src) checkName('title', src.title)
        }
      }
      if (Array.isArray(res.workspaces)) {
        for (const ws of res.workspaces) {
          const obj = asObj(ws)
          if (!obj) continue
          checkName('id', obj.id)
          checkName('name', obj.name)
        }
      }
    } else if (cmd.startsWith('bot chats ')) {
      checkBot('bot', res.bot)
      if (Array.isArray(res.chats)) {
        for (const chat of res.chats) checkName('title', asObj(chat)?.title)
      }
    } else if (cmd.startsWith('worktree ps ')) {
      checkIdList(asObj(res.hostScope)?.hostIds)
      checkIdList(asObj(res.hostScope)?.omittedHostIds)
      if (Array.isArray(res.worktrees)) {
        for (const wt of res.worktrees) {
          const obj = asObj(wt)
          if (!obj) continue
          checkBot('bot', obj.bot)
          checkName('worktreeId', obj.worktreeId)
          checkName('parentWorktreeId', obj.parentWorktreeId)
          checkName('displayName', obj.displayName)
          checkName('branch', obj.branch, true)
          checkName('repo', obj.repo)
          checkId('hostId', obj.hostId)
          checkId('executionHostId', asObj(obj.identity)?.executionHostId)
          if (Array.isArray(obj.linkedItems)) {
            for (const linked of obj.linkedItems) {
              const origins = asObj(linked)?.origins
              if (Array.isArray(origins)) for (const origin of origins) checkId('hostId', asObj(origin)?.hostId)
            }
          }
          checkIdList(obj.childWorktreeIds)
          checkPlacement(obj)
          const parent = asObj(obj.parent)
          if (parent) checkPlacement(parent)
          if (Array.isArray(obj.agents)) {
            for (const ag of obj.agents) {
              const a = asObj(ag)
              if (!a) continue
              checkName('displayName', a.displayName)
              checkName('conversationName', a.conversationName)
            }
          }
        }
      }
    } else if (cmd === 'automations list --json') {
      if (Array.isArray(res.automations)) {
        for (const auto of res.automations) {
          const obj = asObj(auto)
          if (!obj) continue
          checkName('name', obj.name)
          checkName('workspaceId', obj.workspaceId, true)
          checkName('executionTargetId', obj.executionTargetId, true)
          const botChat = asObj(asObj(obj.bot)?.chat)
          if (botChat) checkName('title', botChat.title)
          checkId('hostId', asObj(obj.runContext)?.hostId)
          const source = asObj(obj.sourceContext)
          if (source) {
            checkId('hostId', source.hostId)
            const identity = asObj(source.providerIdentity)
            if (identity) {
              checkName('owner', identity.owner)
              checkName('repo', identity.repo)
            }
          }
        }
      }
    } else if (cmd.startsWith('orchestration inbox ')) {
      if (Array.isArray(res.messages)) {
        for (const msg of res.messages) {
          const obj = asObj(msg)
          if (!obj) continue
          if (typeof obj.from_handle === 'string' && obj.from_handle.startsWith('structworker:')) {
            checkWorkerHandle('from_handle', obj.from_handle)
          }
          if (typeof obj.to_handle === 'string' && obj.to_handle.startsWith('structworker:')) {
            checkWorkerHandle('to_handle', obj.to_handle)
          }
        }
      }
    } else if (cmd.startsWith('orchestration worker-list ')) {
      if (Array.isArray(res.workers)) {
        for (const w of res.workers) {
          const obj = asObj(w)
          if (!obj) continue
          checkName('workspace', obj.workspace)
          checkName('host', obj.host)
          if (typeof obj.terminal === 'string') checkWorkerHandle('terminal', obj.terminal)
        }
      }
    }
  }
  return found
}

export function checkAnonymity(file: string, content: string): Violation[] {
  const textViolations = findViolations(file, content, ANONYMITY_RULES)
  if (!file.startsWith('demo/') || !file.endsWith('.json')) return textViolations
  return [...textViolations, ...checkDemoFixtureJson(file, content)].sort((a, b) => a.line - b.line)
}

// --- Personal denylist (docs/design.md 12.4) -------------------------------------------------
// .local/denylist.txt is never committed. Its words apply to every file git tracks, and a
// violation never names the word.

/** One word per line, blank lines skipped, lower-cased; [] when the file does not exist. */
export function loadDenylist(path: string): string[] {
  if (!existsSync(path)) return []
  return readFileSync(path, 'utf8')
    .split('\n')
    .map((line) => line.trim().toLowerCase())
    .filter((word) => word !== '')
}

/** Files git tracks, plus new files it does not ignore (so they are checked before `git add`). */
export function repoFiles(): string[] {
  const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: repoRoot,
    encoding: 'utf8',
  })
  const listed = out.split('\0').filter((f) => f !== '')
  return [...new Set(listed)].filter((f) => existsSync(join(repoRoot, f))).sort()
}

export function checkDenylist(file: string, content: string, words: readonly string[]): Violation[] {
  if (words.length === 0) return []
  return content
    .toLowerCase()
    .split('\n')
    .flatMap((text, i) =>
      words.some((word) => text.includes(word)) ? [{ file, line: i + 1, rule: 'denylist' }] : [],
    )
}
