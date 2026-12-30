import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { text } from 'node:stream/consumers'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { Store, WRITTEN_PATHS } from '../src/store.ts'
import { MON, Phone, SUN, World, claudeStub, session, tempDir } from './helpers.ts'

const MAIN = join(import.meta.dirname, '../src/main.ts')
const IN_USE = /データ置き場を、ほかの処理が使っています/

function preparedRoot(): string {
  const world = new World(MON, '05:00').setUp()
  world.coach.reviseDay(MON, [session('a', { title: '架空のスパー', light: '軽い版' })])
  world.coach.adoptRemaining(MON)
  return world.root
}

type Server = { url: string; end: (signal: NodeJS.Signals) => Promise<void> }

async function startServer(t: TestContext, phone: Phone): Promise<Server> {
  const [preload = '', clock = ''] = phone.command([]).args
  const env = { ...phone.command([]).env, COACH_PORT: '0' }
  const child = spawn(process.execPath, [preload, clock, MAIN], { env, stdio: ['ignore', 'pipe', 'inherit'] })
  t.after(() => child.kill('SIGKILL'))
  let output = ''
  for await (const chunk of child.stdout.setEncoding('utf8').iterator({ destroyOnReturn: false })) {
    output += chunk
    if (output.includes('止めるときは')) break
  }
  const end = async (signal: NodeJS.Signals): Promise<void> => {
    const exited = once(child, 'exit')
    child.kill(signal)
    await exited
  }
  return { url: /http:\S+/.exec(output)?.[0] ?? '', end }
}

async function chatInBackground(phone: Phone, args: string[], input: string): Promise<{ status: number | null; stdout: string }> {
  const command = phone.command(args)
  const child = spawn(process.execPath, command.args, { env: command.env, stdio: ['pipe', 'pipe', 'inherit'] })
  child.stdin.end(input)
  const [stdout, [status]] = await Promise.all([text(child.stdout), once(child, 'exit')])
  return { status, stdout }
}

test('サーバーが動いている間、チャットも 2 つ目のサーバーも始まらず、止めると同じ記録を続けられる', async (t) => {
  const phone = new Phone(preparedRoot(), MON, '09:00')
  const server = await startServer(t, phone)
  const headers = { Origin: server.url.slice(0, -1) }
  const answer = new URLSearchParams({ date: MON, condition: 'heavy' })
  assert.match(await (await fetch(new URL('/condition', server.url), { method: 'POST', body: answer, headers })).text(), /重い日の版/)

  const refused = phone.run(['--to', ''], '痛み')
  assert.equal(refused.status, 1)
  assert.equal(refused.stdout, '')
  assert.match(refused.stderr, IN_USE)
  assert.match(refused.stderr, /返事は記録していません。/)
  assert.equal(new Store(phone.root).state().stop, null)
  const second = spawnSync(process.execPath, [MAIN], { env: { ...phone.command([]).env, COACH_PORT: '0' }, encoding: 'utf8' })
  assert.equal(second.status, 1)
  assert.match(second.stderr, IN_USE)

  await server.end('SIGTERM')
  assert.match(phone.open(), /架空のスパー（重い日の版）\n軽い版/)
  phone.at(MON, '20:00').open()
  phone.send('1 一部\nひとこと チャットから書いた言葉')
  const again = await startServer(t, phone)
  const page = await (await fetch(again.url)).text()
  assert.match(page, /<span class="mark partial">一部<\/span>[\s\S]*チャットから書いた言葉/)
  await again.end('SIGTERM')
})

test('強制終了したサーバーは、データ置き場を塞いだままにしない', async (t) => {
  const phone = new Phone(preparedRoot(), MON, '09:00')
  const server = await startServer(t, phone)
  assert.match(phone.run([]).stderr, IN_USE)
  await server.end('SIGKILL')
  assert.match(phone.open(), /今日の体調は？/)
  phone.send('重い')
  assert.equal(new Store(phone.root).day(MON)?.morning?.condition, 'heavy')
})

test('同時に届いた返事は、順番に待って、どれも失わない', async () => {
  const phone = new Phone(preparedRoot(), MON, '09:00')
  phone.open()
  const notes = ['架空の一言 1', '架空の一言 2', '架空の一言 3', '架空の一言 4']
  const runs = await Promise.all(notes.map((note) => chatInBackground(phone, ['--to', phone.address], `一言 ${note}`)))
  assert.deepEqual(runs.map(({ status }) => status), [0, 0, 0, 0])
  assert.deepEqual(new Store(phone.root).state().pending.map((note) => note.text).sort(), notes)
})

test('チャットが案を待つ間、次のチャットは待ちきれなければ断り、先のチャットは最後まで終わる', async () => {
  const claude = claudeStub(`setTimeout(() => { process.exitCode = 1 }, 5_000)`)
  const phone = new Phone(preparedRoot(), SUN, '20:35')
  phone.env = { COACH_ENGINE: 'claude', COACH_CLAUDE_BIN: claude.bin }
  const first = chatInBackground(phone, ['--to', ''], '来週の相談')
  while (!existsSync(claude.record)) await wait(50)
  const second = phone.run([])
  assert.equal(second.status, 1)
  assert.match(second.stderr, IN_USE)
  const { status, stdout } = await first
  assert.equal(status, 0)
  assert.match(stdout, /来週の相談 6\/8（月）/)
})

test('ロックのファイルは、本人だけが読め、無視対象を確かめる一覧に入っている', async (t) => {
  const phone = new Phone(preparedRoot(), MON, '09:00')
  await startServer(t, phone)
  const directory = join(phone.root, 'coaching/app')
  const locks = readdirSync(directory).filter((name) => name.startsWith('lock'))
  assert.ok(locks.includes('lock'))
  assert.equal(statSync(directory).mode & 0o777, 0o700)
  for (const name of locks) {
    assert.equal(statSync(join(directory, name)).mode & 0o777, 0o600, name)
    assert.ok(WRITTEN_PATHS.includes(`coaching/app/${name}`), name)
  }
})

test('データ置き場の条件を満たさなければ、チャットもロックを作らずに止まる', () => {
  const root = tempDir()
  assert.equal(spawnSync('git', ['-C', root, 'init', '--quiet']).status, 0)
  const { status, stdout, stderr } = new Phone(root, MON, '09:00').run([])
  assert.equal(status, 1)
  assert.equal(stdout, '')
  assert.match(stderr, /起動を止めました/)
  assert.ok(!existsSync(join(root, 'coaching')))
})
