import type { Snapshot } from './coach.ts'
import { inForce, lastInstruction, outcomeOf, sessionsToReport, undecidedIn } from './domain.ts'
import type {
  ActiveStop,
  Condition,
  DayPlan,
  DayRecord,
  Decision,
  Instruction,
  Outcome,
  Result,
  StopKind,
  Topic,
  Week,
} from './domain.ts'
import { RESULT_LABEL } from './draft-rules.ts'
import { addDays, dayLabel, localTime, mondayOf } from './time.ts'
import type { DateStr } from './time.ts'

export const CONDITION_LABEL: Record<Condition, string> = {
  usual: 'いつも通り',
  heavy: '重い',
  symptom: '痛みや症状がある',
  head: '頭を打った、またはその疑い',
}

export const RESULT_CHOICES: Result[] = ['done', 'partial', 'skipped']

export const STOP_WORDS: Record<StopKind, string> = { symptom: '痛みや症状', head: '頭を打った、またはその疑い' }

export const DECISION_LABEL: Record<Decision['state'], string> = { draft: '草案', adopted: '採用', revised: '修正', deferred: '保留' }

const EMERGENCY = '急に悪くなったときは、待たずに救急へ連絡してください。'

export const STOP_ADVICE: Record<StopKind, string> = {
  symptom: `医療者に確認してください。${EMERGENCY}`,
  head: `すぐに医師の診察を受けてください。${EMERGENCY}`,
}

export const HEAD_REPORT_ADVICE = `今すぐ練習をやめ、医師の診察を受けてください。${EMERGENCY}`

export const stoppedSince = (stop: ActiveStop): string =>
  `${dayLabel(stop.since)}から止めています。理由は「${STOP_WORDS[stop.kind]}」です。`

export function longDate(date: DateStr): string {
  const [year, month, day] = date.split('-').map(Number)
  return `${year}年${month}月${dayLabel(date).replace(/^\d+\/(\d+)/, `${day}日`)}`
}

export const weekRange = (weekStart: DateStr): string => `${dayLabel(weekStart)}から ${dayLabel(addDays(weekStart, 6))}`

export type TodayMain =
  | { kind: 'stopped'; stop: ActiveStop; reports: boolean }
  | { kind: 'waiting' }
  | { kind: 'undecided'; decidable: boolean; asks: boolean }
  | { kind: 'recorded'; evening: NonNullable<DayRecord['evening']>; tomorrowPlanned: boolean }
  | { kind: 'evening' }
  | { kind: 'plan'; instruction: Instruction; asks: boolean }

export type Today = {
  day: DayRecord | null
  yesterday: DateStr
  previous: DayRecord | null
  instruction: Instruction | null
  main: TodayMain
  asksYesterday: boolean
}

export function todayOf(snapshot: Snapshot): Today {
  const { today } = snapshot
  const day = snapshot.day(today)
  const yesterday = addDays(today, -1)
  const previous = snapshot.day(yesterday)
  return {
    day,
    yesterday,
    previous,
    instruction: lastInstruction(day),
    main: todayMain(snapshot, day),
    asksYesterday: lastInstruction(previous)?.kind === 'train' && !previous?.evening,
  }
}

function todayMain({ today, state, settings, now, weeks, drafting }: Snapshot, day: DayRecord | null): TodayMain {
  const plans = weeks.flatMap((week) => week.days)
  const planned = (date: DateStr): boolean => plans.some((plan) => plan.date === date && inForce(plan))
  const decidable = drafting.length > 0 || plans.some((plan) => plan.date === today)
  const instruction = lastInstruction(day)

  if (state.stop) {
    const reports = sessionsToReport(day).length > 0 && !day?.evening && localTime(now) >= settings.evening
    return { kind: 'stopped', stop: state.stop, reports }
  }
  if (!instruction) return planned(today) ? { kind: 'waiting' } : { kind: 'undecided', decidable, asks: false }
  if (day?.evening) return { kind: 'recorded', evening: day.evening, tomorrowPlanned: planned(addDays(today, 1)) }
  if (day?.eveningAskedAt && instruction.kind === 'train') return { kind: 'evening' }
  if (day?.morning) return { kind: 'plan', instruction, asks: false }
  if (instruction.kind === 'undecided') return { kind: 'undecided', decidable, asks: true }
  return { kind: 'plan', instruction, asks: true }
}

export type Fact = { date: DateStr; outcome: Outcome; day: DayRecord | null }

export function factsBetween(snapshot: Snapshot, from: DateStr, to: DateStr): Fact[] {
  const plans = new Map(snapshot.weeks.flatMap((week) => week.days).map((plan) => [plan.date, plan]))
  const facts: Fact[] = []
  for (let date = from; date <= to; date = addDays(date, 1)) {
    const day = snapshot.day(date)
    const plan = plans.get(date) ?? null
    if (day || plan) facts.push({ date, day, outcome: outcomeOf(plan, day, date, snapshot.today) })
  }
  return facts
}

export const recentFacts = (snapshot: Snapshot): Fact[] =>
  factsBetween(snapshot, addDays(snapshot.today, -27), snapshot.today).toReversed()

export const RECORDS_NOTE = '「記録なし」は返事がなかった日です。達成にも未達にも数えません。'

export function tally(facts: Fact[]): string {
  const results = facts.flatMap(({ outcome }) => (outcome.kind === 'reported' ? outcome.results : []))
  const counts = RESULT_CHOICES.map((result) => `${RESULT_LABEL[result]} ${results.filter((entry) => entry.result === result).length}`)
  const unrecorded = facts.filter(({ outcome }) => outcome.kind === 'unrecorded').length
  return `${counts.join('、')}。${unrecorded > 0 ? `記録なし ${unrecorded} 日は、判定不能です。` : ''}`
}

export function outcomeLabel(outcome: Exclude<Outcome, { kind: 'reported' }>): string {
  switch (outcome.kind) {
    case 'unrecorded':
      return '記録なし'
    case 'undelivered':
      return '届いていません（アプリが止まっていました）'
    case 'open':
      return '返事を待っています'
    case 'stopped':
      return `練習を中止（${STOP_WORDS[outcome.stop]}）`
    case 'rest':
      return '休み'
    case 'undecided':
      return '確定した計画なし'
  }
}

const instructionSummary = (instruction: Instruction): string =>
  instruction.kind === 'train'
    ? instruction.sessions.map(({ title, version }) => (version === 'light' ? `${title}（重い日の版）` : title)).join('、')
    : { rest: '休み', undecided: '計画が未確定', stopped: '練習を中止' }[instruction.kind]

export function dayEvents(day: DayRecord): { at: string; text: string }[] {
  const { morning, deliveries, clearances } = day
  return [
    ...(morning ? [{ at: morning.at, text: `体調の返事は「${CONDITION_LABEL[morning.condition]}」` }] : []),
    ...clearances.map(({ at, stop }) => ({ at, text: stop.kind === 'head' ? '医師の許可を記録' : '症状がなくなったと記録' })),
    ...deliveries.map(({ at, instruction }) => ({ at, text: `指示は「${instructionSummary(instruction)}」` })),
  ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
}

export type ConsultTopic = { topic: Topic; open: boolean; heldBefore: boolean }

export type ConsultWeek = {
  week: Week
  name: string
  count: number
  undecidedDays: number
  undecidedTopics: number
  resting: number
  held: number
  days: DayPlan[]
  topics: ConsultTopic[]
  factsHeading: string
  facts: Fact[]
}

export type Consult = { open: { week: Week; name: string; count: number }[]; chosen: ConsultWeek | null }

export const weekName = (weekStart: DateStr, today: DateStr): string => (weekStart === mondayOf(today) ? '今週' : '来週')

export function consultOf(snapshot: Snapshot, wanted: DateStr | null): Consult {
  const { today, weeks } = snapshot
  const open = weeks
    .filter((week) => week.weekStart >= mondayOf(today))
    .map((week) => {
      const { days, topics } = undecidedIn(week, weeks, today)
      return { week, name: weekName(week.weekStart, today), count: days.length + topics.length }
    })
  const chosen = open.find(({ week }) => week.weekStart === wanted) ?? open.find(({ count }) => count > 0) ?? open.at(-1)
  return { open, chosen: chosen ? consultWeek(snapshot, chosen.week) : null }
}

function consultWeek(snapshot: Snapshot, week: Week): ConsultWeek {
  const { today, weeks } = snapshot
  const undecided = undecidedIn(week, weeks, today)
  const days = week.days.filter(({ date }) => date >= today)
  const from = addDays(week.weekStart, -7)
  const to = addDays(week.weekStart, -1)
  return {
    week,
    name: weekName(week.weekStart, today),
    count: undecided.days.length + undecided.topics.length,
    undecidedDays: undecided.days.length,
    undecidedTopics: undecided.topics.length,
    resting: undecided.days.filter((day) => day.sessions.length === 0).length,
    held: days.filter(({ decision }) => decision.state === 'deferred').length,
    days,
    topics: week.topics.map((topic) => ({
      topic,
      open: !weeks.some((later) => later.weekStart > week.weekStart && later.topics.some(({ id }) => id === topic.id)),
      heldBefore: weeks.some(
        (other) =>
          other.weekStart < week.weekStart &&
          other.topics.some((earlier) => earlier.id === topic.id && earlier.decision.state === 'deferred'),
      ),
    })),
    factsHeading: from === mondayOf(today) ? '今週の事実' : '先週の事実',
    facts: factsBetween(snapshot, from, to < today ? to : today),
  }
}
