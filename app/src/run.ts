import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { BoundaryError, checkDataRoot } from './boundary.ts'
import { Coach, NOTICES } from './coach.ts'
import { claudeDrafter } from './draft-claude.ts'
import { LockedError, lockDataRoot } from './lock.ts'
import { createAppServer } from './server.ts'
import { DataFileError, Store } from './store.ts'
import { stampLabel } from './time.ts'
import type { Clock } from './time.ts'

export const REPO_ROOT = join(import.meta.dirname, '../..')
const TICK_MS = 15_000
const CLAUDE_TIMEOUT_MS = 10 * 60_000

export class ConfigError extends Error {}

export type Config = { engine: 'rules' | 'claude'; claudeBin: string; port: number; allowedHosts: string[] }

export function configFrom(env: NodeJS.ProcessEnv): Config {
  const engine = env['COACH_ENGINE'] || 'rules'
  if (engine !== 'rules' && engine !== 'claude') throw new ConfigError('COACH_ENGINE は rules か claude にしてください。')
  const port = Number(env['COACH_PORT'] || 4747)
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new ConfigError('COACH_PORT は 0 から 65535 の整数にしてください。')
  const allowedHosts = (env['COACH_ALLOWED_HOSTS'] ?? '')
    .split(',')
    .map((host) => host.trim().toLowerCase())
    .filter((host) => host !== '')
  return { engine, claudeBin: env['COACH_CLAUDE_BIN'] || 'claude', port, allowedHosts }
}

export function dataRootFrom(env: NodeJS.ProcessEnv): string {
  const dataRoot = env['COACH_DATA_DIR'] || REPO_ROOT
  mkdirSync(dataRoot, { recursive: true, mode: 0o700 })
  return dataRoot
}

const EXPLAINED = [ConfigError, BoundaryError, LockedError, DataFileError]

export const describe = (error: unknown): string => {
  if (error instanceof Error && EXPLAINED.some((kind) => error instanceof kind)) return error.message
  const code = error instanceof Error && 'code' in error ? String(error.code) : error instanceof Error ? error.name : 'unknown'
  return `処理に失敗しました（${code}）。`
}

type Opening = { dataRoot: string; config: Config; clock: Clock }
export type Opened = { root: string; coach: Coach; release: () => void }

export function openCoach({ dataRoot, config, clock, onError }: Opening & { onError: (error: unknown) => void }): Opened {
  const root = checkDataRoot(dataRoot)
  const release = lockDataRoot(root)
  const claude =
    config.engine === 'claude'
      ? claudeDrafter({ bin: config.claudeBin, cwd: REPO_ROOT, timeoutMs: CLAUDE_TIMEOUT_MS })
      : null
  return { root, coach: new Coach({ store: new Store(root), clock, claude, onError }), release }
}

export type Running = { url: string; close: () => Promise<void> }

export async function run(options: Opening): Promise<Running> {
  const { config, clock } = options
  const say = (message: string): void => console.log(`${stampLabel(clock().toISOString())} ${message}`)

  let lastProblem = ''
  const onError = (error: unknown): void => {
    const problem = describe(error)
    if (problem !== lastProblem) say(problem)
    lastProblem = problem
  }

  const { root, coach, release } = openCoach({ ...options, onError })
  coach.subscribe(({ notice }) => notice && say(NOTICES[notice]))

  const server = createAppServer({ coach, root, allowedHosts: config.allowedHosts, onError })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(config.port, '127.0.0.1', resolve)
  }).catch((error: NodeJS.ErrnoException) => {
    release()
    if (error.code !== 'EADDRINUSE') throw error
    throw new ConfigError(`ポート ${config.port} は使われています。COACH_PORT で別の番号を指定してください。`)
  })

  const tick = (): void => {
    try {
      coach.reconcile()
      lastProblem = ''
    } catch (error) {
      onError(error)
    }
  }
  tick()
  const timer = setInterval(tick, TICK_MS)

  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : config.port
  return {
    url: `http://localhost:${port}/`,
    close: () => {
      clearInterval(timer)
      coach.stop()
      server.closeAllConnections()
      return new Promise((resolve) =>
        server.close(() => {
          release()
          resolve()
        }),
      )
    },
  }
}

export function closeOnSignal(running: Running): void {
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => void running.close().then(() => process.exit(0)))
  }
}

export function explainAndExit(error: unknown): never {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
}
