import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { BoundaryError, checkDataRoot } from '../src/boundary.ts'
import { REPO_ROOT } from '../src/run.ts'
import { tempDir } from './helpers.ts'

const git = (root: string, ...args: string[]): void => {
  assert.equal(spawnSync('git', ['-C', root, ...args]).status, 0, args.join(' '))
}

function gitRepo(ignore: string): string {
  const root = tempDir()
  git(root, 'init', '--quiet')
  writeFileSync(join(root, '.gitignore'), ignore)
  return root
}

const IGNORED = '/profile.md\n/coaching/\n'

test('git の外なら使える', () => {
  const root = tempDir()
  assert.equal(checkDataRoot(root), realpathSync(root))
})

test('無視対象で、追跡中のファイルがなければ使える', () => {
  checkDataRoot(gitRepo(IGNORED))
})

test('無視対象から外れるファイルがあれば拒む', () => {
  for (const ignore of ['', '/profile.md\n', '/coaching/\n', '/profile.md\n/coaching/app/*.json\n', '/profile.md\n*.json\n', '/profile.md\n*.json\n*.tmp\n']) {
    assert.throws(() => checkDataRoot(gitRepo(ignore)), BoundaryError, JSON.stringify(ignore))
  }
})

test('無視対象でも、追跡中のファイルがあれば拒む', () => {
  for (const tracked of ['profile.md', 'coaching/plan.md']) {
    const root = gitRepo(IGNORED)
    mkdirSync(join(root, 'coaching'))
    writeFileSync(join(root, tracked), '架空')
    checkDataRoot(root)
    git(root, 'add', '--force', tracked)
    assert.throws(() => checkDataRoot(root), BoundaryError, tracked)
  }
})

test('作業ツリーの下のディレクトリと、そこへのリンクも調べる', () => {
  const inner = join(gitRepo(''), 'data')
  mkdirSync(inner)
  assert.throws(() => checkDataRoot(inner), BoundaryError)
  const link = join(tempDir(), 'link')
  symlinkSync(inner, link)
  assert.throws(() => checkDataRoot(link), BoundaryError)
})

test('coaching が別の場所へのリンクなら拒む', () => {
  const root = tempDir()
  symlinkSync(tempDir(), join(root, 'coaching'))
  assert.throws(() => checkDataRoot(root), BoundaryError)
})

test('作業ツリー内で git を実行できなければ拒む', (t) => {
  const root = gitRepo(IGNORED)
  const path = process.env['PATH']
  t.after(() => {
    process.env['PATH'] = path
  })
  process.env['PATH'] = tempDir()
  assert.throws(() => checkDataRoot(root), BoundaryError)
})

test('このリポジトリの無視規則は、データ置き場の条件を満たす', () => {
  assert.equal(checkDataRoot(REPO_ROOT), realpathSync(REPO_ROOT))
  for (const copy of ['profile.md~', 'profile.md.bak', '.profile.md.swp']) git(REPO_ROOT, 'check-ignore', '--quiet', '--no-index', copy)
})

test('条件を満たさない場所では、理由を日本語で出して起動しない', () => {
  const root = gitRepo('')
  const main = join(import.meta.dirname, '../src/main.ts')
  const env = { ...process.env, COACH_DATA_DIR: root, COACH_PORT: '0' }
  const { status, stderr } = spawnSync(process.execPath, [main], { env, encoding: 'utf8', timeout: 10_000 })
  assert.equal(status, 1)
  assert.match(stderr, /起動を止めました/)
  assert.ok(!existsSync(join(root, 'coaching')))
})
