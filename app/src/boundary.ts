import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { WRITTEN_PATHS } from './store.ts'

export class BoundaryError extends Error {}

function insideWorktree(directory: string): boolean {
  if (existsSync(join(directory, '.git'))) return true
  const parent = dirname(directory)
  return parent !== directory && insideWorktree(parent)
}

function git(root: string, args: string[]): { status: number; stdout: string } {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')))
  const { status, stdout, error } = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', env })
  if (error || status === null || status > 1) {
    throw new BoundaryError(
      `起動を止めました。データ置き場は git の作業ツリー内にありますが、git を実行できず、選手のデータが公開されないことを確かめられません。\n場所: ${root}`,
    )
  }
  return { status, stdout }
}

export function checkDataRoot(path: string): string {
  const root = realpathSync(path)
  for (const directory of ['coaching', 'coaching/app']) {
    if (lstatSync(join(root, directory), { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new BoundaryError(`起動を止めました。${directory} がシンボリックリンクのため、書き込み先を確かめられません。\n場所: ${root}`)
    }
  }
  if (!insideWorktree(root)) return root

  const exposed = WRITTEN_PATHS.filter((written) => git(root, ['check-ignore', '-q', '--no-index', '--', written]).status !== 0)
  const tracked = git(root, ['ls-files', '--', 'profile.md', 'coaching']).stdout.trim()
  if (exposed.length === 0 && tracked === '') return root

  throw new BoundaryError(
    [
      '起動を止めました。データ置き場は git の作業ツリー内にあり、選手のデータが commit されるおそれがあります。',
      `場所: ${root}`,
      ...(exposed.length > 0 ? ['.gitignore に /profile.md と /coaching/ を加えてください。'] : []),
      ...(tracked === '' ? [] : ['次のファイルが git で追跡されています。追跡を外してください。', tracked]),
      'または、COACH_DATA_DIR で git の外のディレクトリを指定してください。',
    ].join('\n'),
  )
}
