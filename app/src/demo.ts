import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { Coach } from './coach.ts'
import type { Condition, Result, Session, Settings } from './domain.ts'
import { newId, sessionsToReport } from './domain.ts'
import { ConfigError, closeOnSignal, configFrom, explainAndExit, run } from './run.ts'
import { Store } from './store.ts'
import { addDays, localDate, mondayOf, moment, parseTime, weekdayOf } from './time.ts'
import type { DateStr, TimeStr } from './time.ts'

const SCENES = {
  morning: { time: '06:30', weekday: 1 },
  evening: { time: '20:05', weekday: 1 },
  consult: { time: '20:35', weekday: 6 },
  'first-run': { time: '09:00', weekday: null },
} as const satisfies Record<string, { time: TimeStr; weekday: number | null }>
type Scene = keyof typeof SCENES

const SETTINGS: Settings = { morning: '06:30', evening: '20:00', consult: { weekday: 6, time: '20:30' } }

const PROFILE = {
  abilities: '架空の選手「デモ選手」の設定です。\n相手の打撃に合わせてタックルに入る力\nケージ際で倒されずに離れる力',
  constraints: '日曜は練習場が閉まる。\n使えるのは夜だけ。',
}

const session = (id: string, title: string, detail: string, why: string, light: string | null): Session => ({
  id: `s-demo-${id}`,
  title,
  detail,
  why,
  light,
})

const spar = session(
  'spar',
  '限定スパーリング',
  '相手は打撃だけ、自分はタックルだけ。\n1 本ごとに、入る前の距離を口に出す。',
  '打撃に合わせて入る距離を、試合に近い速さで選べるようにする。',
  '同じ設定を、当てない速さで行う。',
)
const cage = session(
  'cage',
  'ケージ際の攻防',
  '背中を付けた姿勢から始める。\n両手を差し返して離れたら、最初に戻る。',
  '倒されずに離れる力を伸ばし、判定で失う時間を減らす。',
  null,
)
const strength = session(
  'strength',
  '筋力',
  'スクワット、懸垂、ベンチプレスの順に行う。\n重量は記録用紙の前回の欄に合わせる。',
  '組んだときに押し負けない土台を保つ。',
  'スクワットだけ行い、残りは次の回に回す。',
)
const drill = session(
  'drill',
  'タックルの反復',
  '左右の構えから交互に入る。\n入る前に、必ずジャブを 1 回見せる。',
  '打撃からタックルへのつなぎを、考えずに出せるようにする。',
  '相手を立たせず、足運びだけを行う。',
)

const PLAN: Session[][] = [[drill, strength], [spar, cage], [], [strength], [spar], [cage], []]

type Reply = {
  condition?: Condition
  results?: Partial<Record<string, Result>>
  remark?: string
  forConsult?: string
  silent?: true
}

const REPLIES: Reply[][] = [
  [{}, { condition: 'heavy' }, {}, { results: { [strength.id]: 'partial' }, remark: '練習場が混んでいた。' }, {}, {}, {}],
  [{}, { condition: 'heavy', results: { [spar.id]: 'partial' } }, {}, { silent: true }, {}, {}, {}],
  [
    {},
    { condition: 'heavy' },
    { forConsult: '土曜の練習場が、来週だけ昼に使える。' },
    { silent: true },
    { results: { [spar.id]: 'skipped' }, remark: '相手の都合がつかなかった。' },
    {},
    {},
  ],
]

function sceneDate(scene: Scene | null, today: DateStr): DateStr {
  const weekday = scene ? SCENES[scene].weekday : null
  return weekday === null ? today : addDays(today, (weekday - weekdayOf(today) + 7) % 7)
}

function seed(root: string, date: DateStr, time: TimeStr): void {
  let now = moment(date, time)
  const store = new Store(root)
  const coach = new Coach({ store, clock: () => now })
  const firstWeek = addDays(mondayOf(date), -14)

  now = moment(addDays(firstWeek, -1), '21:00')
  coach.setUp(PROFILE, SETTINGS)
  for (const [weekday, sessions] of PLAN.entries()) coach.reviseDay(addDays(firstWeek, weekday), sessions)

  const reached = (at: TimeStr, day: DateStr): boolean => {
    if (day === date && at >= time) return false
    now = moment(day, at)
    coach.reconcile()
    return true
  }
  const replies = REPLIES.flat()
  for (let day = firstWeek; day <= date; day = addDays(day, 1)) {
    const reply = replies.shift() ?? {}
    if (!reached('06:30', day)) return
    if (!reached('06:40', day)) return
    coach.checkIn(day, reply.condition ?? 'usual')
    if (reply.forConsult) coach.addNote(newId('n'), reply.forConsult)
    if (!reached('20:00', day)) return
    const sessions = sessionsToReport(store.day(day))
    if (day < date && sessions.length > 0 && !reply.silent && reached('20:10', day)) {
      const answers = new Map(sessions.map(({ id }) => [id, reply.results?.[id] ?? 'done']))
      coach.recordEvening(day, answers, reply.remark ?? '')
    }
    if (weekdayOf(day) === 6 && day < date && reached('20:30', day)) {
      const nextWeek = addDays(day, 1)
      for (const topic of store.week(nextWeek)?.topics ?? []) coach.decideTopic(nextWeek, topic.id, { state: 'adopted' })
      coach.adoptRemaining(nextWeek)
    }
  }
}

try {
  const { values } = parseArgs({ options: { at: { type: 'string' }, scene: { type: 'string' } } })
  const wanted = values.scene ?? (values.at === undefined ? 'morning' : null)
  const scene = wanted === null ? null : (Object.keys(SCENES) as Scene[]).find((name) => name === wanted)
  if (scene === undefined) throw new ConfigError(`--scene は ${Object.keys(SCENES).join('、')} のどれかにしてください。`)
  const time = parseTime(values.at ?? SCENES[scene ?? 'morning'].time)
  if (!time) throw new ConfigError('--at は 06:30 の形で指定してください。')

  const date = sceneDate(scene, localDate(new Date()))
  const root = mkdtempSync(join(tmpdir(), 'coach-demo-'))
  if (scene !== 'first-run') seed(root, date, time)

  const shift = moment(date, time).getTime() - Date.now()
  const running = await run({ dataRoot: root, config: configFrom(process.env), clock: () => new Date(Date.now() + shift) })
  closeOnSignal(running)
  console.log(`デモを起動しました。${running.url}`)
  console.log(`架空の選手のデータ: ${root}`)
  console.log(`アプリの中の日時: ${date} ${time}`)
} catch (error) {
  explainAndExit(error)
}
