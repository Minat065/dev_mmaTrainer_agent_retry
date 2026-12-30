import assert from 'node:assert/strict'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { claudeDrafter } from '../src/draft-claude.ts'
import { addDays } from '../src/time.ts'
import { MON, NEXT_MON, SUN, TUE, World, answers, claudeStub as stub, session, tempDir } from './helpers.ts'

const SECRET = '架空の秘密の制約'

const week = (over: Record<number, unknown> = {}) =>
  Array.from({ length: 7 }, (_, index) => ({
    date: addDays(NEXT_MON, index),
    because: `理由${index}`,
    sessions: [],
    ...(over[index] as object | undefined),
  }))

const envelope = (structured_output: unknown, over: object = {}): string =>
  `process.stdout.write(${JSON.stringify(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, structured_output, ...over }))})`

function worldWith(bin: string, timeoutMs = 10_000): World {
  const prepared = new World(MON, '05:00').setUp()
  prepared.coach.reviseDay(MON, [session('a')])
  prepared.coach.adoptRemaining(MON)
  prepared.coach.addNote('n-1', '載せた一言')
  prepared.at(MON, '20:10').coach.recordEvening(MON, answers({ a: 'done' }), '')
  writeFileSync(join(prepared.root, 'profile.md'), SECRET)
  return new World(MON, '05:00', { root: prepared.root, claude: claudeDrafter({ bin, cwd: tempDir(), timeoutMs }) })
}

test('Claude の案を草案として使い、続ける練習の id と載せた一言を保つ', async () => {
  const claude = stub(
    envelope({
      days: week({
        0: {
          sessions: [
            { id: 'a', title: '続ける練習', detail: '内容', why: 'つながり', light: '軽い版' },
            { id: null, title: '新しい練習', detail: '', why: 'つながり', light: null },
          ],
        },
      }).toReversed(),
      topics: [
        { id: 'n-1', title: '別の題', recommendation: '案', because: '理由', alternative: '別案', cost: '代償' },
        { id: null, title: '新しい議題', recommendation: '案', because: '理由', alternative: '別案', cost: '代償' },
      ],
    }),
  )
  const world = worldWith(claude.bin).at(SUN, '20:30')
  assert.deepEqual(world.coach.snapshot()?.drafting, [NEXT_MON])
  assert.equal(world.store.week(NEXT_MON), null)
  world.coach.reconcile()
  await world.coach.settled()

  const drafted = world.store.week(NEXT_MON)
  assert.equal(drafted?.drafter, 'claude')
  assert.equal(drafted?.notice, null)
  assert.ok(drafted?.days.every(({ decision }) => decision.state === 'draft'))
  assert.deepEqual(drafted?.days[0]?.sessions.map(({ id, title }) => [id === 'a', title]), [[true, '続ける練習'], [false, '新しい練習']])
  assert.deepEqual(
    drafted?.topics.map(({ title, proposal, decision }) => [title, proposal?.recommendation, decision.state]),
    [['載せた一言', '案', 'draft'], ['新しい議題', '案', 'draft']],
  )
  assert.deepEqual(world.store.state().pending, [])

  const { argv, stdin } = claude.seen()
  assert.ok(stdin.includes(SECRET))
  assert.ok(!argv.join(' ').includes(SECRET))
  assert.equal(argv[0], '-p')
  for (const flag of ['--no-session-persistence', '--strict-mcp-config']) assert.ok(argv.includes(flag))
  assert.equal(argv[argv.indexOf('--tools') + 1], 'Skill')
})

test('起案中に書いた一言も、案の議題になる', async () => {
  const claude = stub(envelope({ days: week(), topics: [] }))
  const world = worldWith(claude.bin).at(SUN, '20:30')
  world.coach.addNote('n-2', '起案中の一言')
  await world.coach.settled()
  assert.deepEqual(world.topics(NEXT_MON).map(({ title }) => title), ['載せた一言', '起案中の一言'])
})

const blankWhy = { sessions: [{ id: null, title: '練習', detail: '', why: ' ', light: null }] }
const failures: [string, string, RegExp][] = [
  ['API の失敗', envelope(undefined, { is_error: true }), /エラーを返した/],
  ['終了コード 1', `${envelope({ days: week(), topics: [] })}; process.exitCode = 1`, /エラーを返した/],
  ['JSON ではない', 'process.stdout.write("できました")', /形が決まりと違った/],
  ['中身がない', envelope(undefined), /形が決まりと違った/],
  ['日が足りない', envelope({ days: week().slice(1), topics: [] }), /形が決まりと違った/],
  ['日が重なる', envelope({ days: [...week(), ...week().slice(0, 1)], topics: [] }), /形が決まりと違った/],
  ['別の週の日', envelope({ days: week({ 0: { date: TUE } }), topics: [] }), /形が決まりと違った/],
  ['つながりが空', envelope({ days: week({ 2: blankWhy }), topics: [] }), /形が決まりと違った/],
]
for (const [name, body, reason] of failures) {
  test(`Claude が失敗したら規則の案と理由を出す: ${name}`, async () => {
    const world = worldWith(stub(body).bin).at(SUN, '20:30')
    await world.coach.settled()
    const drafted = world.store.week(NEXT_MON)
    assert.equal(drafted?.drafter, 'rules')
    assert.match(drafted?.notice ?? '', reason)
    assert.deepEqual(drafted?.days[0]?.sessions, [session('a')])
    assert.deepEqual(drafted?.topics.map(({ title }) => title), ['載せた一言'])
  })
}

test('時間内に終わらない Claude と、起動できない Claude を待ち続けない', async () => {
  const slow = worldWith(stub('setInterval(() => {}, 1000)').bin, 300).at(SUN, '20:30')
  await slow.coach.settled()
  assert.match(slow.store.week(NEXT_MON)?.notice ?? '', /時間内に終わらなかった/)

  const missing = worldWith(join(tempDir(), 'no-such-claude')).at(SUN, '20:30')
  await missing.coach.settled()
  assert.match(missing.store.week(NEXT_MON)?.notice ?? '', /起動できなかった/)
})

test('起案中に止めたら何も書かず、次の起動で作り直す', async () => {
  const world = worldWith(stub('setInterval(() => {}, 1000)').bin).at(SUN, '20:30')
  world.coach.stop()
  await world.coach.settled()
  assert.ok(!existsSync(join(world.root, 'coaching/app/weeks', `${NEXT_MON}.json`)))

  const claude = stub(envelope({ days: week(), topics: [] }))
  const next = new World(SUN, '20:40', { root: world.root, claude: claudeDrafter({ bin: claude.bin, cwd: tempDir(), timeoutMs: 10_000 }) })
  next.coach.reconcile()
  await next.coach.settled()
  assert.equal(next.store.week(NEXT_MON)?.drafter, 'claude')
})

test('失敗しても、選手のデータをログに出さない', async (t) => {
  const logged: unknown[] = []
  for (const method of ['log', 'error', 'warn'] as const) t.mock.method(console, method, (...values: unknown[]) => logged.push(...values))
  const world = worldWith(stub(`process.stderr.write(stdin); process.stdout.write(stdin); process.exitCode = 1`).bin).at(SUN, '20:30')
  await world.coach.settled()
  assert.equal(world.store.week(NEXT_MON)?.drafter, 'rules')
  assert.deepEqual(logged, [])
})
