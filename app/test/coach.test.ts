import assert from 'node:assert/strict'
import { readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { Refused } from '../src/coach.ts'
import { DataFileError, Store } from '../src/store.ts'
import { addDays } from '../src/time.ts'
import type { DateStr } from '../src/time.ts'
import {
  FRI,
  MON,
  NEXT_MON,
  NEXT_SUN,
  NEXT_WED,
  PROFILE,
  SAT,
  SETTINGS,
  SUN,
  THU,
  TUE,
  WED,
  World,
  answers,
  session,
} from './helpers.ts'

const a = session('a', { light: '軽い版a' })
const b = session('b')

const trainingWeek = (): World => {
  const world = new World(MON, '05:00').setUp()
  for (const date of [MON, TUE, WED, THU]) world.coach.reviseDay(date, [a, b])
  world.coach.adoptRemaining(MON)
  return world
}

const texts = (world: World, date: DateStr): string[] => {
  const instruction = world.instruction(date)
  return instruction?.kind === 'train' ? instruction.sessions.map(({ text }) => text) : []
}

test('朝の時刻を過ぎるまで届けず、過ぎたら一度だけ届ける', () => {
  const world = trainingWeek()
  world.at(MON, '06:29')
  assert.deepEqual(world.deliveredKinds(MON), [])
  world.at(MON, '06:30').at(MON, '06:31').restart().at(MON, '12:00')
  assert.deepEqual(world.deliveredKinds(MON), ['train'])
  assert.equal(world.store.day(MON)?.deliveries[0]?.at, '2026-06-01T06:30:00+09:00')
})

test('止まっていた間に過ぎた分は、起動したときに届ける', () => {
  const world = trainingWeek()
  world.now = new Date('2026-06-02T12:15:00+09:00')
  world.restart()
  assert.deepEqual(world.deliveredKinds(TUE), ['train'])
  assert.deepEqual(world.deliveredKinds(MON), [])
})

test('草案と保留は届かず、採用すると届く', () => {
  const world = new World(MON, '05:00').setUp()
  world.coach.decideDay(TUE, 'deferred')
  world.at(TUE, '07:00')
  assert.deepEqual(world.deliveredKinds(TUE), ['undecided'])
  world.at(WED, '07:00')
  assert.deepEqual(world.deliveredKinds(WED), ['undecided'])
  world.coach.decideDay(WED, 'adopted')
  assert.deepEqual(world.deliveredKinds(WED), ['undecided', 'rest'])
})

test('重い返事は今日だけ替え、いつも通りで戻る', () => {
  const world = trainingWeek().at(MON, '06:30')
  world.coach.checkIn(MON, 'heavy')
  assert.deepEqual(texts(world, MON), ['軽い版a', '内容b'])
  world.coach.checkIn(MON, 'usual')
  assert.deepEqual(texts(world, MON), ['内容a', '内容b'])
  world.coach.checkIn(MON, 'heavy')
  assert.equal(world.deliveredKinds(MON).length, 4)
  world.at(TUE, '06:30')
  assert.deepEqual(texts(world, TUE), ['内容a', '内容b'])
})

test('症状の停止は翌日も続き、いつも通りでは解けず、記録すると計画に戻る', () => {
  const world = trainingWeek().at(MON, '15:00')
  world.coach.checkIn(MON, 'symptom')
  assert.equal(world.instruction(MON)?.kind, 'stopped')
  world.at(TUE, '06:30')
  world.coach.checkIn(TUE, 'usual')
  assert.deepEqual(world.deliveredKinds(TUE), ['stopped'])
  assert.deepEqual(world.store.state().stop, { kind: 'symptom', since: MON })

  world.coach.clearStop('symptom')
  assert.equal(world.store.state().stop, null)
  assert.equal(world.store.day(TUE)?.morning, null)
  assert.deepEqual(texts(world, TUE), ['内容a', '内容b'])
})

test('頭部の停止は症状の記録では解けず、許可の後も計画を決め直すまで再開しない', () => {
  const world = trainingWeek().at(MON, '15:00')
  world.coach.checkIn(MON, 'symptom')
  world.coach.checkIn(MON, 'head')
  world.coach.checkIn(MON, 'symptom')
  assert.equal(world.store.state().stop?.kind, 'head')
  assert.throws(() => world.coach.clearStop('symptom'), Refused)

  world.at(WED, '09:00')
  world.coach.clearStop('head')
  assert.deepEqual(world.store.state().stop, { kind: 'symptom', since: MON })
  assert.equal(world.instruction(WED)?.kind, 'stopped')
  world.coach.clearStop('symptom')
  assert.equal(world.store.state().stop, null)
  assert.equal(world.instruction(WED)?.kind, 'undecided')
  assert.equal(world.plannedDay(TUE)?.decision.state, 'revised')
  for (const date of [WED, THU, FRI, SAT, SUN]) assert.equal(world.plannedDay(date)?.decision.state, 'draft')
  world.at(THU, '07:00')
  assert.equal(world.instruction(THU)?.kind, 'undecided')
  world.coach.decideDay(THU, 'adopted')
  assert.deepEqual(texts(world, THU), ['内容a', '内容b'])
  world.coach.clearStop('head')
  assert.deepEqual(texts(world, THU), ['内容a', '内容b'])
})

class Crash extends Error {}

class CrashingStore extends Store {
  allowed = Number.POSITIVE_INFINITY

  protected override put(relative: string, content: string): void {
    if (this.allowed <= 0) throw new Crash()
    this.allowed -= 1
    super.put(relative, content)
  }
}

function crashAtEveryWrite(prepare: () => World, act: (world: World) => void, check: (world: World, writes: number) => void): void {
  for (let writes = 0; writes < 20; writes += 1) {
    const world = prepare()
    const store = new CrashingStore(world.root)
    store.allowed = writes
    const crashing = new World(MON, '00:00', { store })
    crashing.now = world.now
    let crashed = false
    try {
      act(crashing)
    } catch (error) {
      if (!(error instanceof Crash)) throw error
      crashed = true
    }
    check(world.restart(), writes)
    if (!crashed) {
      assert.ok(writes > 0)
      return
    }
  }
  assert.fail('書き込みが終わらない')
}

test('医師の許可の記録がどこで途切れても、決め直す前に練習は始まらない', () => {
  crashAtEveryWrite(
    () => {
      const world = trainingWeek().at(MON, '15:00')
      world.coach.checkIn(MON, 'head')
      return world.at(TUE, '09:00')
    },
    (world) => world.coach.clearStop('head'),
    (world) => {
      assert.notEqual(world.instruction(TUE)?.kind, 'train')
      for (const date of [WED, THU]) assert.notEqual(world.at(date, '09:00').instruction(date)?.kind, 'train')
    },
  )
})

test('頭部の返事の保存が途切れても、届いた後なら止まったままになる', () => {
  crashAtEveryWrite(
    () => trainingWeek().at(MON, '15:00'),
    (world) => world.coach.checkIn(MON, 'head'),
    (world, writes) => assert.equal(world.instruction(MON)?.kind, writes === 0 ? 'train' : 'stopped'),
  )
})

const NOTE = '来週は使える場所が変わる'

test('決めていない週がある間に書いた一言は、すぐその週の議題になる', () => {
  const world = new World(MON, '09:00').setUp()
  world.coach.addNote('n-1', NOTE)
  world.coach.addNote('n-1', NOTE)
  assert.deepEqual(world.topics(MON).map(({ title, proposal }) => [title, proposal]), [[NOTE, null]])
  assert.deepEqual(world.store.state().pending, [])
})

test('すべて決めた後の一言は、次の案の議題になる', () => {
  const world = trainingWeek()
  world.coach.addNote('n-1', NOTE)
  assert.equal(world.store.state().pending.length, 1)
  assert.equal(world.topics(MON).length, 0)
  world.at(SUN, '20:30')
  assert.equal(world.topics(NEXT_MON).filter(({ title }) => title === NOTE).length, 1)
  assert.deepEqual(world.store.state().pending, [])
})

test('一言は、保存がどこで途切れても失われず、重複しない', () => {
  const check = (world: World, writes: number): void => {
    const expected = writes === 0 ? 0 : 1
    assert.equal(world.openNotes(NOTE), expected)
    world.at(SUN, '20:30').at(NEXT_SUN, '20:30')
    assert.equal(world.openNotes(NOTE), expected)
  }
  const add = (world: World): void => world.coach.addNote('n-1', NOTE)
  crashAtEveryWrite(() => new World(MON, '05:00').setUp(), add, check)
  crashAtEveryWrite(trainingWeek, add, check)
})

test('週次の案を作る途中で途切れても、一言は失われず、重複しない', () => {
  crashAtEveryWrite(
    () => {
      const world = trainingWeek()
      world.coach.addNote('n-1', NOTE)
      world.now = new Date('2026-06-07T20:30:00+09:00')
      return world
    },
    (world) => world.coach.reconcile(),
    (world) => {
      assert.equal(world.openNotes(NOTE), 1)
      assert.equal(world.topics(NEXT_MON).filter(({ title }) => title === NOTE).length, 1)
    },
  )
})

test('夜の時刻に一度だけたずね、翌日だけ書き足せて、その後は受け取らない', () => {
  const world = trainingWeek().at(MON, '19:59')
  assert.equal(world.store.day(MON)?.eveningAskedAt, null)
  world.at(MON, '20:00').at(MON, '21:00')
  assert.equal(world.store.day(MON)?.eveningAskedAt, '2026-06-01T20:00:00+09:00')

  world.at(TUE, '08:00')
  assert.equal(world.store.day(MON)?.evening, null)
  assert.equal(world.coach.recordEvening(MON, answers({ a: 'done' }), ''), false)
  assert.equal(world.store.day(MON)?.evening, null)
  assert.equal(world.coach.recordEvening(MON, answers({ a: 'done', b: 'partial' }), 'ひとこと'), true)
  assert.deepEqual(
    world.store.day(MON)?.evening?.results.map(({ title, result }) => [title, result]),
    [['練習a', 'done'], ['練習b', 'partial']],
  )

  world.at(WED, '08:00')
  assert.throws(() => world.coach.recordEvening(MON, answers({ a: 'done', b: 'done' }), ''), Refused)
  assert.throws(() => world.coach.recordEvening(THU, answers({ a: 'done', b: 'done' }), ''), Refused)
})

test('休みの日には結果をたずねない', () => {
  const world = trainingWeek().at(FRI, '21:00')
  assert.deepEqual(world.deliveredKinds(FRI), ['rest'])
  assert.equal(world.store.day(FRI)?.eveningAskedAt, null)
  assert.throws(() => world.coach.recordEvening(FRI, answers({}), ''), Refused)
})

test('結果は、その日に最後に届けた練習に付く', () => {
  const world = trainingWeek().at(MON, '10:00')
  world.coach.reviseDay(MON, [session('c')])
  assert.equal(world.coach.recordEvening(MON, answers({ a: 'done', b: 'done' }), ''), false)
  assert.equal(world.coach.recordEvening(MON, answers({ c: 'done' }), ''), true)
})

test('週次の案は、同じ曜日の確定した計画を据え置き、できなかった練習と記録のない日を議題にする', () => {
  const world = trainingWeek()
  world.at(MON, '20:10').coach.recordEvening(MON, answers({ a: 'skipped', b: 'done' }), '相手がいなかった')
  world.at(TUE, '20:10').coach.recordEvening(TUE, answers({ a: 'partial', b: 'done' }), '')
  world.at(WED, '20:10')
  world.at(THU, '20:10').coach.recordEvening(THU, answers({ a: 'done', b: 'done' }), '')
  world.at(SUN, '20:29')
  assert.equal(world.store.week(NEXT_MON), null)
  world.at(SUN, '20:30')

  const week = world.store.week(NEXT_MON)
  assert.equal(week?.days.length, 7)
  assert.ok(week?.days.every(({ decision }) => decision.state === 'draft'))
  assert.deepEqual(week?.days[0]?.sessions, [a, b])
  assert.match(week?.days[0]?.because ?? '', /6\/1（月）.*据え置き/)
  assert.deepEqual(week?.days[4]?.sessions, [])
  assert.deepEqual(
    week?.topics.map(({ title }) => title),
    ['「練習a」が計画どおりに終わらなかった', '記録のない練習日が 1 日ある'],
  )
  assert.match(week?.topics[0]?.proposal?.because ?? '', /6\/1（月）はできなかった.*相手がいなかった.*6\/2（火）は一部/)
  assert.match(week?.topics[1]?.proposal?.because ?? '', /6\/3（水）/)
})

test('相談の後に記録した結果は、次の相談の議題になり、二度は出ない', () => {
  const world = trainingWeek()
  world.coach.reviseDay(SUN, [session('s')])
  world.at(SUN, '20:30')
  const title = '「練習s」が計画どおりに終わらなかった'
  const has = (weekStart: DateStr): boolean => world.topics(weekStart).some((topic) => topic.title === title)
  world.coach.recordEvening(SUN, answers({ s: 'skipped' }), '')
  assert.equal(has(NEXT_MON), false)
  world.at(NEXT_SUN, '20:30')
  const second = addDays(NEXT_MON, 7)
  assert.equal(has(second), true)
  world.coach.decideTopic(second, 'missed-s', { state: 'adopted' })
  world.at(addDays(NEXT_SUN, 7), '20:30')
  assert.equal(has(addDays(second, 7)), false)
})

test('案を作った後に昨日の結果を書き足しても、次の相談の議題になる', () => {
  const world = trainingWeek()
  world.coach.reviseDay(SAT, [session('s')])
  world.at(SAT, '20:00').at(SUN, '20:30')
  world.now = new Date('2026-06-07T21:00:00+09:00')
  world.coach.recordEvening(SAT, answers({ s: 'skipped' }), '')
  world.at(NEXT_SUN, '20:30')
  assert.ok(world.topics(addDays(NEXT_MON, 7)).some(({ title }) => title === '「練習s」が計画どおりに終わらなかった'))
})

test('保留にした議題と同じことがまた起きたら、前の事実も残す', () => {
  const world = trainingWeek()
  world.at(MON, '20:10').coach.recordEvening(MON, answers({ a: 'skipped', b: 'done' }), '')
  world.at(SUN, '20:30').coach.decideTopic(NEXT_MON, 'missed-a', { state: 'deferred' })
  world.coach.adoptRemaining(NEXT_MON)
  world.at(NEXT_MON, '20:10').coach.recordEvening(NEXT_MON, answers({ a: 'partial', b: 'done' }), '')
  world.at(NEXT_SUN, '20:30')
  const topics = world.topics(addDays(NEXT_MON, 7)).filter(({ id }) => id === 'missed-a')
  assert.equal(topics.length, 1)
  assert.match(topics[0]?.proposal?.because ?? '', /6\/8（月）は一部[\s\S]*6\/1（月）はできなかった/)
})

test('アプリが止まっていて届かなかった日は、記録のない練習日に数えない', () => {
  const world = trainingWeek().at(MON, '15:00')
  world.coach.checkIn(MON, 'head')
  world.at(SUN, '20:30')
  assert.deepEqual(world.topics(NEXT_MON), [])
})

test('据え置きの元は、最後に確定した週までさかのぼる', () => {
  const world = trainingWeek().at(SUN, '20:30')
  world.coach.decideDay(NEXT_MON, 'deferred')
  world.at(NEXT_SUN, '20:30')
  const monday = world.store.week(addDays(NEXT_MON, 7))?.days[0]
  assert.deepEqual(monday?.sessions, [a, b])
  assert.match(monday?.because ?? '', /6\/1（月）/)
})

test('保留と草案の議題だけを、次の週に引き継ぐ', () => {
  const world = new World(MON, '05:00').setUp()
  for (const [id, text] of [['n-1', '保留する'], ['n-2', '決める'], ['n-3', 'そのまま']] as const) world.coach.addNote(id, text)
  assert.throws(() => world.coach.decideTopic(MON, 'n-1', { state: 'adopted' }), Refused)
  world.coach.decideTopic(MON, 'n-1', { state: 'deferred' })
  world.coach.decideTopic(MON, 'n-2', { state: 'revised', text: '続ける' })
  world.at(SUN, '20:30')
  assert.deepEqual(
    world.topics(NEXT_MON).map(({ title, decision }) => [title, decision.state]),
    [['保留する', 'draft'], ['そのまま', 'draft']],
  )
  assert.throws(() => world.coach.decideTopic(MON, 'n-1', { state: 'revised', text: '古い週' }), Refused)
})

test('今ある週の案を上書きしない', () => {
  const world = trainingWeek()
  const before = readFileSync(join(world.root, 'coaching/app/weeks', `${MON}.json`), 'utf8')
  world.at(TUE, '09:00').restart()
  assert.equal(readFileSync(join(world.root, 'coaching/app/weeks', `${MON}.json`), 'utf8'), before)
})

test('途中から始めた週は今日から先だけ、相談の時刻を過ぎた日曜は来週だけを作る', () => {
  const midweek = new World(WED, '09:00').setUp()
  assert.deepEqual(midweek.store.weeks().map(({ weekStart, days }) => [weekStart, days[0]?.date, days.length]), [[MON, WED, 5]])
  const sundayMorning = new World(SUN, '09:00').setUp()
  assert.deepEqual(sundayMorning.store.weeks().map(({ weekStart, days }) => [weekStart, days.length]), [[MON, 1]])
  const sundayNight = new World(SUN, '20:30').setUp()
  assert.deepEqual(sundayNight.store.weeks().map(({ weekStart, days }) => [weekStart, days.length]), [[NEXT_MON, 7]])
})

test('年をまたぐ週の計画を届ける', () => {
  const world = new World('2026-12-27', '20:30').setUp()
  world.coach.reviseDay('2027-01-01', [a])
  world.at('2027-01-01', '06:30')
  assert.deepEqual(texts(world, '2027-01-01'), ['内容a'])
  world.at('2027-01-03', '20:30')
  assert.deepEqual(world.store.week('2027-01-04')?.days[4]?.sessions, [a])
})

test('過ぎた日は変えられず、今日から先の決めた日は直せる', () => {
  const world = trainingWeek().at(TUE, '09:00')
  assert.throws(() => world.coach.reviseDay(MON, []), Refused)
  assert.throws(() => world.coach.decideDay(MON, 'adopted'), Refused)
  assert.throws(() => world.coach.reviseDay(NEXT_WED, []), Refused)
  world.coach.reviseDay(TUE, [b])
  assert.deepEqual(texts(world, TUE), ['内容b'])
})

test('まとめて採用しても、保留と決めた日は変わらない', () => {
  const world = new World(MON, '05:00').setUp()
  world.coach.reviseDay(MON, [a])
  world.coach.decideDay(TUE, 'deferred')
  world.coach.adoptRemaining(MON)
  assert.deepEqual(
    world.store.week(MON)?.days.map(({ decision }) => decision.state),
    ['revised', 'deferred', 'adopted', 'adopted', 'adopted', 'adopted', 'adopted'],
  )
})

test('今ある profile.md を書き換えない', () => {
  const world = new World(MON, '09:00')
  const path = join(world.root, 'profile.md')
  writeFileSync(path, '人が書いた設定\n')
  world.coach.setUp(PROFILE, SETTINGS)
  assert.equal(readFileSync(path, 'utf8'), '人が書いた設定\n')
})

test('壊れたファイルは、場所を示して読むのをやめ、書き換えない', () => {
  const breakages: [string, string][] = [
    ['settings.json', '{'],
    ['state.json', '{"stop":{"kind":"unknown","since":"2026-06-01"},"pending":[]}'],
    [`weeks/${MON}.json`, '[]'],
    [`days/${MON}.json`, `{"date":"${TUE}"}`],
  ]
  for (const [name, content] of breakages) {
    const world = trainingWeek().at(MON, '07:00')
    const path = join(world.root, 'coaching/app', name)
    writeFileSync(path, content)
    assert.throws(
      () => world.restart(),
      (error) => error instanceof DataFileError && error.message.includes(path),
      name,
    )
    assert.equal(readFileSync(path, 'utf8'), content)
  }
})

test('止めている理由のファイルが消えたら、練習を再開せずに知らせる', () => {
  const world = trainingWeek().at(MON, '15:00')
  world.coach.checkIn(MON, 'head')
  const path = join(world.root, 'coaching/app/state.json')
  rmSync(path)
  assert.throws(() => world.at(TUE, '09:00'), (error) => error instanceof DataFileError && error.message.includes(path))
  assert.equal(world.store.day(TUE), null)
})

test('書くのは profile.md と coaching/app だけで、本人だけが読める', () => {
  const world = trainingWeek().at(MON, '21:00')
  const files = readdirSync(world.root, { recursive: true, withFileTypes: true })
  for (const entry of files) {
    const path = join(entry.parentPath, entry.name)
    const relative = path.slice(world.root.length + 1)
    assert.ok(relative === 'profile.md' || relative === 'coaching' || relative.startsWith('coaching/app'), relative)
    assert.equal(statSync(path).mode & 0o777, entry.isDirectory() ? 0o700 : 0o600, relative)
  }
  assert.ok(files.some(({ name }) => name === 'profile.md'))
})
