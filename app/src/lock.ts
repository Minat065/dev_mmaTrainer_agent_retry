import { chmodSync, closeSync, existsSync, mkdirSync, openSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { LOCK } from './store.ts'

const WAIT_MS = 3_000
const SQLITE_BUSY = 5

export class LockedError extends Error {}

const isBusy = (error: unknown): boolean =>
  error instanceof Error && 'errcode' in error && (Number(error.errcode) & 0xff) === SQLITE_BUSY

export function lockDataRoot(root: string): () => void {
  const path = join(root, LOCK)
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  chmodSync(dirname(path), 0o700)
  if (!existsSync(path)) closeSync(openSync(path, 'a', 0o600))

  const database = new DatabaseSync(path, { timeout: WAIT_MS })
  try {
    database.exec('BEGIN EXCLUSIVE')
  } catch (error) {
    database.close()
    if (!isBusy(error)) throw error
    throw new LockedError(
      `データ置き場を、ほかの処理が使っています。起動中のアプリを止めるか、ほかのチャットの処理が終わるのを待ってから、もう一度実行してください。\n場所: ${root}`,
    )
  }
  return () => database.close()
}
