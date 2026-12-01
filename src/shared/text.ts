// Text helpers shared by the panel and the worker (docs/design.md 4.2).

/**
 * A user name in a message: everything up to the next slash, quote or line end. A name may
 * have spaces, so with nothing to end it the words after it are masked too: better than
 * leaving part of a name behind.
 */
const NAME = '[^\\\\/"\'`\\r\\n]+'

/** Any user folder in the usual places, up to the user name: `C:\Users\<name>`, `/home/<name>`. */
const USER_FOLDER = new RegExp(`(?:[A-Za-z]:)?[\\\\/](?:Users|home)[\\\\/]${NAME}`, 'gi')

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * This computer's home folder in either slash style and any letter case, ending where a path
 * segment ends, or undefined for an empty home or a bare drive.
 */
function homePattern(home: string): RegExp | undefined {
  const root = home.replace(/[\\/]+$/, '')
  if (root === '' || /^[A-Za-z]:$/.test(root)) return undefined
  const pattern = root.split(/[\\/]+/).map(escapeRegExp).join('[\\\\/]+')
  return new RegExp(`${pattern}(?![^\\\\/\\s"'\`<>|:*?,;()\\[\\]{}])`, 'gi')
}

type Span = { start: number; end: number }

/**
 * `text` with this computer's home folder, in either slash style and any letter case, and any
 * other user folder written as `~`. A folder whose name only starts with the home's is left.
 */
export function maskHome(text: string, home: string): string {
  // Both rules are matched on the original text and overlapping matches become one `~`, so
  // neither cuts the other short: a home `/Users/Pat` leaves no piece of `/Users/Pat Example`,
  // and `/home/<name>` leaves no piece of a home `/home/team/Pat Example`.
  const spans: Span[] = [USER_FOLDER, homePattern(home)]
    .flatMap((pattern) => (pattern === undefined ? [] : Array.from(text.matchAll(pattern))))
    .map((match) => ({ start: match.index, end: match.index + match[0].length }))
    .sort((a, b) => a.start - b.start)
  const merged: Span[] = []
  for (const span of spans) {
    const last = merged.at(-1)
    if (last !== undefined && span.start < last.end) last.end = Math.max(last.end, span.end)
    else merged.push({ ...span })
  }
  let out = ''
  let at = 0
  for (const { start, end } of merged) {
    out += text.slice(at, start) + '~'
    at = end
  }
  return out + text.slice(at)
}

/** The first `max` characters of `text`, counting a character outside the BMP as one. */
export function truncate(text: string, max: number): string {
  const chars = Array.from(text)
  return chars.length <= max ? text : chars.slice(0, max).join('')
}

/** An error message fit for results and logs: home folders masked, then cut to 160 characters. */
export function errorMessage(text: string, home: string): string {
  return truncate(maskHome(text, home), 160)
}
