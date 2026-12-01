// OrcaReader (docs/design.md 4.1, 11, 12.1, 12.2): runs one allowlisted, read-only orca command
// at a time and reads its JSON. This is the only file that starts a process.
import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { errorMessage } from '../shared/text.ts'
import { commandArgs, type Query } from './allowlist.ts'
import { childEnv, type Env } from './child-env.ts'
import { findOrcaExe, isRegularFile } from './orca-exe.ts'

export type ErrorCode =
  | 'not_found'
  | 'runtime_unavailable'
  | 'timeout'
  | 'bad_output'
  | 'cli_error'
  | 'rejected'

export type Result = { ok: true; data: unknown } | { ok: false; error: { code: ErrorCode; message: string } }

export type ExecOptions = {
  timeout: number
  maxBuffer: number
  windowsHide: true
  cwd: string
  env: Record<string, string>
  encoding: 'utf8'
}

/** The parts of a Node `execFile` error the classification reads. */
export type ExecError = {
  /** Exit code (number), spawn error (`ENOENT`) or `ERR_CHILD_PROCESS_STDIO_MAXBUFFER`. */
  code?: string | number | null
  /** Set when Node stopped the process: past the time limit, or too much output. */
  killed?: boolean
  signal?: string | null
  message: string
}

export type ExecOutcome = { error: ExecError | null; stdout: string; stderr: string }

/** Runs `file` with `args` and no shell. Tests replace it with a fake. */
export type Exec = (file: string, args: readonly string[], options: ExecOptions) => Promise<ExecOutcome>

/** The real executor: Node's `execFile`, which takes a file and an argument array. */
export const execOrca: Exec = (file, args, options) =>
  new Promise((resolve) => {
    execFile(file, [...args], options, (error: ExecError | null, stdout: string, stderr: string) => {
      resolve({ error, stdout, stderr })
    })
  })

export type ReaderSettings = { orcaCli?: string; orcaDataDir?: string }

export type ReaderDeps = {
  exec?: Exec
  isFile?: (path: string) => boolean
  platform?: NodeJS.Platform
  env?: Env
  home?: string
  execPath?: string
  /** Read before every command, so a changed setting applies to the next read. */
  settings?: () => ReaderSettings
}

export type OrcaReader = { read(query: Query): Promise<Result> }

const TIMEOUT_MS = 10_000
const MAX_OUTPUT = 16 * 1024 * 1024
const MAX_BUFFER_CODE = 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
const FALLBACK = 'orca could not be run'

/**
 * The text of whatever a dependency threw or rejected with. Only an Error's own message or a
 * string is used: turning any other value into text can itself throw.
 */
function reasonOf(error: unknown): string {
  try {
    if (typeof error === 'string' && error !== '') return error
    if (error instanceof Error && typeof error.message === 'string' && error.message !== '') return error.message
  } catch {
    // An object that throws when looked at gets the default text.
  }
  return FALLBACK
}

export function createOrcaReader(deps: ReaderDeps = {}): OrcaReader {
  const exec = deps.exec ?? execOrca
  const isFile = deps.isFile ?? isRegularFile
  const platform = deps.platform ?? process.platform
  const env = deps.env ?? process.env
  const home = deps.home ?? homedir()
  const execPath = deps.execPath ?? process.execPath
  const settings = deps.settings ?? ((): ReaderSettings => ({}))

  const fail = (code: ErrorCode, message: string): Result => ({
    ok: false,
    error: { code, message: errorMessage(message, home) },
  })

  async function run(args: readonly string[]): Promise<Result> {
    try {
      const { orcaCli, orcaDataDir } = settings()
      const exe = findOrcaExe({ platform, env, home, execPath, orcaCli, isFile })
      if (!exe.ok) return fail('not_found', exe.message)
      const options: ExecOptions = {
        timeout: TIMEOUT_MS,
        maxBuffer: MAX_OUTPUT,
        windowsHide: true,
        cwd: home,
        env: childEnv({ env, platform, home, orcaDataDir }),
        encoding: 'utf8',
      }
      const outcome = await exec(exe.path, args, options)
      // Node reports a missing working folder with the same ENOENT as a missing executable.
      if (outcome.error?.code === 'ENOENT' && isFile(exe.path)) {
        return fail('cli_error', `orca could not start in the working folder ${home}`)
      }
      return classify(outcome, fail)
    } catch (error) {
      return fail('cli_error', reasonOf(error))
    }
  }

  /** The tail of the queue: each command starts after the one before it has settled, however it ended. */
  let last: Promise<unknown> = Promise.resolve()

  return {
    read(query) {
      const checked = commandArgs(query)
      if (!checked.ok) return Promise.resolve(fail('rejected', `query rejected: ${checked.reason}`))
      // `run` answers every failure itself; the catch keeps `read` from rejecting even if that
      // answer could not be made, so neither the caller nor the queue is ever left with a rejection.
      const result = last
        .then(() => run(checked.args))
        .catch((): Result => ({ ok: false, error: { code: 'cli_error', message: FALLBACK } }))
      last = result
      return result
    },
  }
}

type Fail = (code: ErrorCode, message: string) => Result

function classify({ error, stdout, stderr }: ExecOutcome, fail: Fail): Result {
  if (error === null) {
    const data = parseJson(stdout)
    return data.ok ? { ok: true, data: data.value } : fail('bad_output', 'orca printed output that is not JSON')
  }
  if (error.code === MAX_BUFFER_CODE) return fail('bad_output', 'orca printed more than 16 MiB')
  if (error.killed) return fail('timeout', `orca did not finish within ${TIMEOUT_MS / 1000} seconds`)
  if (typeof error.code === 'number') {
    // With --json the CLI prints its failure to stdout: { ok: false, error: { code, message } }.
    const cliError = errorOfOutput(stdout)
    if (cliError?.code === 'runtime_unavailable') {
      return fail('runtime_unavailable', cliError.message || 'orca could not reach the running Orca app')
    }
    if (cliError) return fail('cli_error', `${cliError.code}: ${cliError.message}`)
    const reason = stderr.trim()
    return fail('cli_error', reason || `orca exited with code ${error.code}`)
  }
  if (error.code === 'ENOENT') return fail('not_found', error.message)
  if (error.signal) return fail('cli_error', `orca was stopped by ${error.signal}`)
  return fail('cli_error', error.message)
}

function parseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) }
  } catch {
    return { ok: false }
  }
}

/** `{ code, message }` from the CLI's JSON failure on stdout, or undefined when there is none. */
function errorOfOutput(stdout: string): { code: string; message: string } | undefined {
  const parsed = parseJson(stdout)
  if (!parsed.ok || typeof parsed.value !== 'object' || parsed.value === null) return undefined
  const error = (parsed.value as { error?: unknown }).error
  if (typeof error !== 'object' || error === null) return undefined
  const { code, message } = error as { code?: unknown; message?: unknown }
  if (typeof code !== 'string') return undefined
  return { code, message: typeof message === 'string' ? message : '' }
}
