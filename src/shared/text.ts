// Text helpers shared by the panel and the worker (docs/design.md 4.2).

/** Characters that cannot be part of a folder name in a message: separators, space, quotes. */
const NAME = '[^\\\\/\\s"\'`<>|:*?,;()\\[\\]{}]+'

/** Any user folder in the usual places, up to the user name: `C:\Users\<name>`, `/home/<name>`. */
const USER_FOLDER = new RegExp(`(?:[A-Za-z]:)?[\\\\/](?:Users|home)[\\\\/]${NAME}`, 'gi')

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * `text` with this computer's home folder, in either slash style and any letter case, and any
 * other user folder written as `~`. A folder whose name only starts with the home's is left.
 */
export function maskHome(text: string, home: string): string {
  let out = text
  const root = home.replace(/[\\/]+$/, '')
  if (root !== '' && !/^[A-Za-z]:$/.test(root)) {
    const pattern = root.split(/[\\/]+/).map(escapeRegExp).join('[\\\\/]+')
    out = out.replace(new RegExp(`${pattern}(?![^\\\\/\\s"'\`<>|:*?,;()\\[\\]{}])`, 'gi'), '~')
  }
  return out.replace(USER_FOLDER, '~')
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
