import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import {
  RESULTS,
  afterClearance,
  decideInstruction,
  emptyDay,
  escalate,
  inForce,
  lastInstruction,
  latestTopics,
  sessionsToReport,
  undecidedIn,
  weeksToDraft,
} from './domain.ts'
import type {
  Condition,
  DayPlan,
  DayRecord,
  Decision,
  DraftTarget,
  Session,
  Settings,
  State,
  StopKind,
  Topic,
  TopicDecision,
  Week,
} from './domain.ts'
import { applyClaudeDraft } from './draft-claude.ts'
import type { ClaudeDrafter, ClaudeOutcome } from './draft-claude.ts'
import { draftByRules, noteTopic } from './draft-rules.ts'
import type { DraftInput } from './draft-rules.ts'
import type { Store } from './store.ts'
import { addDays, dayLabel, localDate, localTime, mondayOf, stamp } from './time.ts'
import type { Clock, DateStr } from './time.ts'

export class Refused extends Error {}

export const NOTICES = {
  plan: '今日のプランが届きました',
  undecided: '相談で決めることがあります',
  evening: '今日の結果をたずねています',
  consult: '相談の用意ができました',
} as const
export type Notice = keyof typeof NOTICES

const BEFORE_HEAD_STOP = '頭部の停止より前に決めた内容です。前提が変わったため、草案に戻しました。'

export type Update = { revision: string; notice: Notice | null }

export type Snapshot = {
  now: Date
  today: DateStr
  revision: string
  engine: 'rules' | 'claude'
  settings: Settings
  state: State
  weeks: Week[]
  drafting: DateStr[]
  day: (date: DateStr) => DayRecord | null
  profile: string | null
}

export type Profile = { abilities: string; constraints: string }

export type TopicChoice = { state: 'adopted' } | { state: 'deferred' } | { state: 'revised'; text: string }

export class Coach {
  readonly #store: Store
  readonly #clock: Clock
  readonly #claude: ClaudeDrafter | null
  readonly #onError: (error: unknown) => void
  readonly #boot = randomUUID()
  readonly #jobs = new Map<DateStr, { abort: AbortController; done: Promise<void> }>()
  readonly #listeners = new Set<(update: Update) => void>()
  #announced = ''

  constructor(options: {
    store: Store
    clock: Clock
    claude?: ClaudeDrafter | null
    onError?: (error: unknown) => void
  }) {
    this.#store = options.store
    this.#clock = options.clock
    this.#claude = options.claude ?? null
    this.#onError = options.onError ?? console.error
  }

  get revision(): string {
    return [this.#boot, this.#store.writes, [...this.#jobs.keys()].join(), this.#today()].join('.')
  }

  subscribe(listener: (update: Update) => void): () => void {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  isSetUp(): boolean {
    return this.#store.settings() !== null
  }

  hasProfile(): boolean {
    return this.#store.profile() !== null
  }

  snapshot(): Snapshot | null {
    const settings = this.#store.settings()
    if (!settings) return null
    const now = this.#clock()
    return {
      now,
      today: localDate(now),
      revision: this.revision,
      engine: this.#claude ? 'claude' : 'rules',
      settings,
      state: this.#store.state(),
      weeks: this.#store.weeks(),
      drafting: [...this.#jobs.keys()],
      day: (date) => this.#store.day(date),
      profile: this.#store.profile(),
    }
  }

  reconcile(): void {
    const settings = this.#store.settings()
    if (settings) {
      const now = this.#clock()
      this.#deliver(settings, now)
      this.#placeNotes()
      this.#draft(settings, now)
    }
    if (this.revision !== this.#announced) this.#announce(null)
  }

  async settled(): Promise<void> {
    while (this.#jobs.size > 0) await Promise.all([...this.#jobs.values()].map((job) => job.done))
  }

  stop(): void {
    for (const job of this.#jobs.values()) job.abort.abort()
  }

  setUp(profile: Profile | null, settings: Settings): void {
    if (this.isSetUp()) return
    if (profile && !this.hasProfile()) this.#store.createProfile(profileText(profile))
    if (!this.#store.hasState()) this.#store.saveState({ stop: null, pending: [] })
    this.#store.saveSettings(settings)
    this.reconcile()
  }

  changeSettings(settings: Settings): void {
    this.#store.saveSettings(settings)
    this.reconcile()
  }

  checkIn(date: DateStr, condition: Condition): void {
    const now = this.#clock()
    const today = localDate(now)
    if (date !== today && condition !== 'symptom' && condition !== 'head') {
      throw new Refused('日付が変わりました。今日の体調を、もう一度選んでください。')
    }
    const state = this.#store.state()
    const stop = escalate(state.stop, condition, today)
    if (!isDeepStrictEqual(stop, state.stop)) this.#store.saveState({ ...state, stop })
    this.#store.saveDay({ ...this.#dayOf(today), morning: { at: stamp(now), condition } })
    this.reconcile()
  }

  clearStop(kind: StopKind): void {
    const now = this.#clock()
    const today = localDate(now)
    const state = this.#store.state()
    const { stop } = state
    if (!stop) return
    if (stop.kind !== kind) throw new Refused('練習を止めている理由が変わりました。今の状態を確かめてください。')

    if (kind === 'head') this.#returnToDraft(today)
    const day = this.#dayOf(today)
    const recorded = day.clearances.some((clearance) => isDeepStrictEqual(clearance.stop, stop))
    const clearances = recorded ? day.clearances : [...day.clearances, { at: stamp(now), stop }]
    this.#store.saveDay({ ...day, morning: null, clearances })
    this.#store.saveState({ ...state, stop: afterClearance(stop) })
    this.reconcile()
  }

  recordEvening(date: DateStr, answers: ReadonlyMap<string, string>, note: string): boolean {
    const now = this.#clock()
    const today = localDate(now)
    if (date !== today && date !== addDays(today, -1)) {
      throw new Refused('結果を記録できるのは、今日と昨日の分だけです。')
    }
    const day = this.#store.day(date)
    const sessions = sessionsToReport(day)
    if (!day || sessions.length === 0) throw new Refused('この日に届けた練習がないため、結果を記録できません。')

    const results = sessions.flatMap(({ id, title }) => {
      const result = RESULTS.find((candidate) => candidate === answers.get(id))
      return result ? [{ sessionId: id, title, result }] : []
    })
    if (results.length < sessions.length) return false
    this.#store.saveDay({ ...day, evening: { at: stamp(now), results, note } })
    this.reconcile()
    return true
  }

  addNote(id: string, text: string): void {
    const state = this.#store.state()
    const known = state.pending.some((note) => note.id === id) || latestTopics(this.#store.weeks()).has(id)
    if (known) return
    this.#store.saveState({ ...state, pending: [...state.pending, { id, at: stamp(this.#clock()), text }] })
    this.reconcile()
  }

  decideDay(date: DateStr, state: 'adopted' | 'deferred'): void {
    this.#changeDays(this.#weekWith(date), (day) =>
      day.date === date && !inForce(day) ? { ...day, decision: this.#decision(state) } : day,
    )
  }

  adoptRemaining(weekStart: DateStr): void {
    const week = this.#store.week(weekStart)
    if (!week) throw new Refused('この週の案が見つかりません。')
    const today = this.#today()
    this.#changeDays(week, (day) =>
      day.date >= today && day.decision.state === 'draft' ? { ...day, decision: this.#decision('adopted') } : day,
    )
  }

  reviseDay(date: DateStr, sessions: Session[]): void {
    this.#changeDays(this.#weekWith(date), (day) =>
      day.date === date ? { ...day, sessions, decision: this.#decision('revised') } : day,
    )
  }

  editableDay(date: DateStr): DayPlan {
    const day = this.#weekWith(date).days.find((candidate) => candidate.date === date)
    if (!day) throw new Refused(`${dayLabel(date)}の案は、まだありません。`)
    return day
  }

  decideTopic(weekStart: DateStr, id: string, choice: TopicChoice): void {
    const today = this.#today()
    const latest = latestTopics(this.#store.weeks()).get(id)
    if (!latest || latest.week.weekStart !== weekStart || weekStart < mondayOf(today)) {
      throw new Refused('この議題は、ほかの週の相談に移りました。')
    }
    const decision: TopicDecision = { ...choice, at: stamp(this.#clock()) }
    const { week, topic } = latest
    const decided = withDecision(topic, decision)
    this.#store.saveWeek({ ...week, topics: week.topics.map((other) => (other.id === id ? decided : other)) })
    this.reconcile()
  }

  #today(): DateStr {
    return localDate(this.#clock())
  }

  #dayOf(date: DateStr): DayRecord {
    return this.#store.day(date) ?? emptyDay(date)
  }

  #decision(state: 'adopted' | 'revised' | 'deferred'): Decision {
    return { state, at: stamp(this.#clock()) }
  }

  #announce(notice: Notice | null): void {
    this.#announced = this.revision
    for (const listener of this.#listeners) listener({ revision: this.#announced, notice })
  }

  #weekWith(date: DateStr): Week {
    if (date < this.#today()) throw new Refused('過ぎた日の計画は変えられません。')
    const week = this.#store.week(mondayOf(date))
    if (!week?.days.some((day) => day.date === date)) throw new Refused(`${dayLabel(date)}の案は、まだありません。`)
    return week
  }

  #changeDays(week: Week, change: (day: DayPlan) => DayPlan): void {
    const days = week.days.map(change)
    if (!isDeepStrictEqual(days, week.days)) this.#store.saveWeek({ ...week, days })
    this.reconcile()
  }

  #returnToDraft(today: DateStr): void {
    for (const week of this.#store.weeks()) {
      if (!week.days.some((day) => day.date >= today && inForce(day))) continue
      this.#store.saveWeek({
        ...week,
        days: week.days.map((day) =>
          day.date >= today && inForce(day) ? { ...day, because: BEFORE_HEAD_STOP, decision: { state: 'draft' } } : day,
        ),
      })
    }
  }

  #deliver(settings: Settings, now: Date): void {
    const today = localDate(now)
    const before = this.#dayOf(today)
    if (before.deliveries.length === 0 && localTime(now) < settings.morning) return

    const plan = this.#store.week(mondayOf(today))?.days.find((day) => day.date === today) ?? null
    const instruction = decideInstruction(plan, before.morning?.condition ?? null, this.#store.state().stop)
    const changed = !isDeepStrictEqual(lastInstruction(before), instruction)
    const asks =
      instruction.kind === 'train' &&
      before.evening === null &&
      before.eveningAskedAt === null &&
      localTime(now) >= settings.evening
    if (!changed && !asks) return

    this.#store.saveDay({
      ...before,
      deliveries: changed ? [...before.deliveries, { at: stamp(now), instruction }] : before.deliveries,
      eveningAskedAt: asks ? stamp(now) : before.eveningAskedAt,
    })
    if (before.deliveries.length === 0) this.#announce(instruction.kind === 'undecided' ? 'undecided' : 'plan')
    if (asks) this.#announce('evening')
  }

  #placeNotes(): void {
    const state = this.#store.state()
    if (state.pending.length === 0) return
    const today = this.#today()
    const weeks = this.#store.weeks()
    const placed = latestTopics(weeks)
    const waiting = state.pending.filter((note) => !placed.has(note.id))
    const open = weeks.findLast((week) => {
      const { days, topics } = undecidedIn(week, weeks, today)
      return days.length + topics.length > 0
    })
    if (open && waiting.length > 0) {
      this.#store.saveWeek({ ...open, topics: [...open.topics, ...waiting.map(noteTopic)] })
    }
    const pending = open ? [] : waiting
    if (pending.length < state.pending.length) this.#store.saveState({ ...state, pending })
  }

  #draft(settings: Settings, now: Date): void {
    if (this.#jobs.size > 0) return
    const [target] = this.#missingWeeks(settings, now)
    if (!target) return
    if (this.#claude) {
      this.#startClaude(this.#claude, target)
      return
    }
    this.#createWeek(draftByRules(this.#draftInput(target)))
    this.#draft(settings, now)
  }

  #missingWeeks(settings: Settings, now: Date): DraftTarget[] {
    return weeksToDraft(settings, now, localDate(now), (weekStart) => this.#store.hasWeek(weekStart))
  }

  #draftInput(target: DraftTarget): DraftInput {
    return {
      target,
      today: this.#today(),
      now: stamp(this.#clock()),
      weeks: this.#store.weeks(),
      day: (date) => this.#store.day(date),
      pending: this.#store.state().pending,
    }
  }

  #createWeek(week: Week): void {
    this.#store.createWeek(week)
    this.#placeNotes()
    this.#announce('consult')
  }

  #startClaude(claude: ClaudeDrafter, target: DraftTarget): void {
    const input = this.#draftInput(target)
    const context = {
      baseline: draftByRules(input),
      profile: this.#store.profile(),
      stop: this.#store.state().stop,
      weeks: input.weeks.slice(-4),
      days: Array.from({ length: 28 }, (_, index) => input.day(addDays(input.today, index - 27))).filter((day) => day !== null),
    }
    const abort = new AbortController()
    const run = async (): Promise<void> => {
      try {
        const outcome = await claude(context, abort.signal)
        this.#jobs.delete(target.weekStart)
        if (!abort.signal.aborted) this.#finishClaude(target, outcome)
      } catch (error) {
        this.#jobs.delete(target.weekStart)
        this.#onError(error)
      }
    }
    this.#jobs.set(target.weekStart, { abort, done: run() })
  }

  #finishClaude(target: DraftTarget, outcome: ClaudeOutcome): void {
    const settings = this.#store.settings()
    const wanted = settings && this.#missingWeeks(settings, this.#clock()).some(({ weekStart }) => weekStart === target.weekStart)
    if (wanted) {
      const baseline = draftByRules(this.#draftInput(target))
      this.#createWeek(
        outcome.ok
          ? applyClaudeDraft(baseline, outcome.draft)
          : {
              ...baseline,
              notice: `Claude による起案を使えませんでした（${outcome.reason}）。前に確定した計画をもとにした案を出しています。`,
            },
      )
    }
    this.reconcile()
  }
}

function withDecision(topic: Topic, decision: TopicDecision): Topic {
  if (topic.proposal) return { ...topic, decision }
  if (decision.state === 'adopted') throw new Refused('提案のない議題です。決めた内容を書くか、保留にしてください。')
  return { ...topic, decision }
}

const profileText = ({ abilities, constraints }: Profile): string => `# 選手プロファイル

## 伸ばす能力

${abilities}

## 制約

${constraints === '' ? '未記入' : constraints}

## 訂正

日付を付けて書き足す。新しい訂正を優先する。
`
