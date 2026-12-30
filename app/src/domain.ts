import { randomUUID } from 'node:crypto'
import { addDays, localTime, mondayOf, weekdayOf } from './time.ts'
import type { DateStr, TimeStr } from './time.ts'

export type Session = { id: string; title: string; detail: string; why: string; light: string | null }

export type Decision =
  | { state: 'draft' }
  | { state: 'adopted'; at: string }
  | { state: 'revised'; at: string }
  | { state: 'deferred'; at: string }

export type TopicDecision = Exclude<Decision, { state: 'revised' }> | { state: 'revised'; at: string; text: string }

export type DayPlan = { date: DateStr; sessions: Session[]; because: string; decision: Decision }

export type Proposal = { recommendation: string; because: string; alternative: string; cost: string }

export type Topic = { id: string; title: string } & (
  | { proposal: Proposal; decision: TopicDecision }
  | { proposal: null; decision: Exclude<TopicDecision, { state: 'adopted' }> }
)

export type Week = {
  weekStart: DateStr
  drafter: 'rules' | 'claude'
  notice: string | null
  draftedAt: string
  reviewedThrough: DateStr
  days: DayPlan[]
  topics: Topic[]
}

export const CONDITIONS = ['usual', 'heavy', 'symptom', 'head'] as const
export type Condition = (typeof CONDITIONS)[number]

export const STOP_KINDS = ['symptom', 'head'] as const
export type StopKind = (typeof STOP_KINDS)[number]
export type ActiveStop =
  | { kind: 'symptom'; since: DateStr }
  | { kind: 'head'; since: DateStr; symptomSince: DateStr | null }
export type Stop = ActiveStop | null

export type SessionToDo = { id: string; title: string; text: string; why: string; version: 'planned' | 'light' }

export type Instruction =
  | { kind: 'train'; sessions: SessionToDo[]; reason: string }
  | { kind: 'rest'; reason: string }
  | { kind: 'undecided'; reason: string }
  | { kind: 'stopped'; stop: StopKind; reason: string }

export const RESULTS = ['done', 'partial', 'skipped'] as const
export type Result = (typeof RESULTS)[number]
export type SessionResult = { sessionId: string; title: string; result: Result }

export type Delivery = { at: string; instruction: Instruction }
export type Clearance = { at: string; stop: ActiveStop }

export type DayRecord = {
  date: DateStr
  deliveries: Delivery[]
  morning: { at: string; condition: Condition } | null
  evening: { at: string; results: SessionResult[]; note: string } | null
  eveningAskedAt: string | null
  clearances: Clearance[]
}

export type Note = { id: string; at: string; text: string }
export type State = { stop: Stop; pending: Note[] }
export type Settings = { morning: TimeStr; evening: TimeStr; consult: { weekday: number; time: TimeStr } }

export const emptyDay = (date: DateStr): DayRecord => ({
  date,
  deliveries: [],
  morning: null,
  evening: null,
  eveningAskedAt: null,
  clearances: [],
})

export const newId = (prefix: string): string => `${prefix}-${randomUUID().slice(0, 13)}`

export const inForce = (day: DayPlan): boolean => day.decision.state === 'adopted' || day.decision.state === 'revised'

export function escalate(stop: Stop, condition: Condition, date: DateStr): Stop {
  if (condition === 'head') {
    return stop?.kind === 'head' ? stop : { kind: 'head', since: date, symptomSince: stop?.since ?? null }
  }
  if (condition === 'symptom') {
    if (!stop) return { kind: 'symptom', since: date }
    return stop.kind === 'head' ? { ...stop, symptomSince: stop.symptomSince ?? date } : stop
  }
  return stop
}

export const afterClearance = (stop: ActiveStop): Stop =>
  stop.kind === 'head' && stop.symptomSince ? { kind: 'symptom', since: stop.symptomSince } : null

const STOP_REASON: Record<StopKind, string> = {
  symptom: '痛みや症状があるため、練習を止めています。症状がなくなったと記録するまで再開しません。',
  head: '頭を打った、またはその疑いがあるため、練習を止めています。医師の許可を記録するまで再開しません。',
}

export function decideInstruction(plan: DayPlan | null, condition: Condition | null, stop: Stop): Instruction {
  if (stop?.kind === 'head' || condition === 'head') return { kind: 'stopped', stop: 'head', reason: STOP_REASON.head }
  if (stop || condition === 'symptom') return { kind: 'stopped', stop: 'symptom', reason: STOP_REASON.symptom }
  if (!plan || !inForce(plan)) return { kind: 'undecided', reason: '今日の計画は、相談でまだ確定していません。' }
  if (plan.sessions.length === 0) return { kind: 'rest', reason: '相談で決めた休みの日です。' }

  const sessions = plan.sessions.map(({ id, title, detail, why, light }): SessionToDo =>
    condition === 'heavy' && light !== null
      ? { id, title, text: light, why, version: 'light' }
      : { id, title, text: detail, why, version: 'planned' },
  )
  return { kind: 'train', sessions, reason: trainReason(sessions, condition) }
}

function trainReason(sessions: SessionToDo[], condition: Condition | null): string {
  if (condition !== 'heavy') return '相談で確定した計画です。'
  const swapped = sessions.filter((session) => session.version === 'light').length
  if (swapped === 0) return '体が重い日の版を決めた練習がないため、計画のまま行います。'
  const rest = swapped < sessions.length ? '重い日の版を決めていない練習は、計画のままです。' : ''
  return `体が重いと答えたので、相談で決めておいた「重い日の版」に替えました。${rest}今日だけの変更で、明日は確定した計画に戻ります。`
}

export const lastInstruction = (day: DayRecord | null): Instruction | null => day?.deliveries.at(-1)?.instruction ?? null

export function sessionsToReport(day: DayRecord | null): SessionToDo[] {
  const trained = day?.deliveries.findLast((delivery) => delivery.instruction.kind === 'train')?.instruction
  return trained?.kind === 'train' ? trained.sessions : []
}

export type Outcome =
  | { kind: 'reported'; results: SessionResult[]; note: string }
  | { kind: 'unrecorded' }
  | { kind: 'undelivered' }
  | { kind: 'open' }
  | { kind: 'stopped'; stop: StopKind }
  | { kind: 'rest' }
  | { kind: 'undecided' }

export function outcomeOf(plan: DayPlan | null, day: DayRecord | null, date: DateStr, today: DateStr): Outcome {
  if (day?.evening) return { kind: 'reported', results: day.evening.results, note: day.evening.note }
  const delivered = lastInstruction(day)
  if (!delivered && date < today) return { kind: 'undelivered' }
  const instruction = delivered ?? decideInstruction(plan, null, null)
  if (instruction.kind === 'stopped') return { kind: 'stopped', stop: instruction.stop }
  if (instruction.kind !== 'train') return { kind: instruction.kind }
  return date < today ? { kind: 'unrecorded' } : { kind: 'open' }
}

export function consultPassed(settings: Settings, now: Date, today: DateStr): boolean {
  const weekday = weekdayOf(today)
  const { consult } = settings
  return weekday > consult.weekday || (weekday === consult.weekday && localTime(now) >= consult.time)
}

export const weekDates = (from: DateStr): DateStr[] =>
  Array.from({ length: 7 - weekdayOf(from) }, (_, index) => addDays(from, index))

export type DraftTarget = { weekStart: DateStr; dates: DateStr[] }

export function weeksToDraft(
  settings: Settings,
  now: Date,
  today: DateStr,
  exists: (weekStart: DateStr) => boolean,
): DraftTarget[] {
  const thisWeek = mondayOf(today)
  const nextWeek = addDays(thisWeek, 7)
  const passed = consultPassed(settings, now, today)
  const targets: DraftTarget[] = []
  if (!exists(thisWeek) && !(passed && weekdayOf(today) === 6)) targets.push({ weekStart: thisWeek, dates: weekDates(today) })
  if (passed && !exists(nextWeek)) targets.push({ weekStart: nextWeek, dates: weekDates(nextWeek) })
  return targets
}

export const latestTopics = (weeks: Week[]): Map<string, { week: Week; topic: Topic }> =>
  new Map(
    [...weeks]
      .sort((a, b) => a.weekStart.localeCompare(b.weekStart))
      .flatMap((week) => week.topics.map((topic) => [topic.id, { week, topic }] as const)),
  )

export type Undecided = { days: DayPlan[]; topics: Topic[] }

export function undecidedIn(week: Week, weeks: Week[], today: DateStr): Undecided {
  if (week.weekStart < mondayOf(today)) return { days: [], topics: [] }
  const latest = latestTopics(weeks)
  return {
    days: week.days.filter((day) => day.date >= today && day.decision.state === 'draft'),
    topics: week.topics.filter(
      (topic) => topic.decision.state === 'draft' && latest.get(topic.id)?.week.weekStart === week.weekStart,
    ),
  }
}

export const undecidedCount = (weeks: Week[], today: DateStr): number =>
  weeks.reduce((sum, week) => {
    const { days, topics } = undecidedIn(week, weeks, today)
    return sum + days.length + topics.length
  }, 0)
