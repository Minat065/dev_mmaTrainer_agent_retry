import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { ShapeError, filled, list, nullable, oneOf, parsed, record, tagged, text } from './codec.ts'
import type { Decoder } from './codec.ts'
import { CONDITIONS, RESULTS, STOP_KINDS } from './domain.ts'
import type { ActiveStop, DayPlan, DayRecord, Instruction, Session, Settings, State, Topic, TopicDecision, Week } from './domain.ts'
import { parseDate, parseTime } from './time.ts'
import type { DateStr } from './time.ts'

export class DataFileError extends Error {
  readonly path: string

  constructor(path: string, detail: string) {
    super(`データを読めません。${path}: ${detail}`)
    this.path = path
  }
}

const date = parsed(parseDate, '実在する日付（YYYY-MM-DD）')
const time = parsed(parseTime, '時刻（HH:MM）')
const instant = parsed((value) => (typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? value : null), '日時')
const at = { at: instant }

const session: Decoder<Session> = record({ id: filled, title: filled, detail: text, why: filled, light: nullable(filled) })

const dayPlan: Decoder<DayPlan> = record({
  date,
  sessions: list(session),
  because: text,
  decision: tagged('state', { draft: {}, adopted: at, revised: at, deferred: at }),
})

const proposal = record({ recommendation: filled, because: filled, alternative: filled, cost: filled })
const topicFields = record({ id: filled, title: filled, proposal: nullable(proposal) })
const topicDecision: Decoder<TopicDecision> = tagged('state', {
  draft: {},
  adopted: at,
  revised: { at: instant, text: filled },
  deferred: at,
})

const topic: Decoder<Topic> = (value, path) => {
  const { id, title, proposal } = topicFields(value, path)
  const { decision } = record({ decision: topicDecision })(value, path)
  if (proposal) return { id, title, proposal, decision }
  if (decision.state === 'adopted') throw new ShapeError(`${path} は提案がないため、採用にできません`)
  return { id, title, proposal, decision }
}

const week: Decoder<Week> = record({
  weekStart: date,
  drafter: oneOf('rules', 'claude'),
  notice: nullable(text),
  draftedAt: instant,
  reviewedThrough: date,
  days: list(dayPlan),
  topics: list(topic),
})

const stopKind = oneOf(...STOP_KINDS)
const activeStop: Decoder<ActiveStop> = tagged('kind', {
  symptom: { since: date },
  head: { since: date, symptomSince: nullable(date) },
})

const instruction: Decoder<Instruction> = tagged('kind', {
  train: {
    sessions: list(record({ id: filled, title: filled, text, why: filled, version: oneOf('planned', 'light') })),
    reason: text,
  },
  rest: { reason: text },
  undecided: { reason: text },
  stopped: { stop: stopKind, reason: text },
})

const dayRecord: Decoder<DayRecord> = record({
  date,
  deliveries: list(record({ at: instant, instruction })),
  morning: nullable(record({ at: instant, condition: oneOf(...CONDITIONS) })),
  evening: nullable(
    record({
      at: instant,
      results: list(record({ sessionId: filled, title: filled, result: oneOf(...RESULTS) })),
      note: text,
    }),
  ),
  eveningAskedAt: nullable(instant),
  clearances: list(record({ at: instant, stop: activeStop })),
})

const state: Decoder<State> = record({
  stop: nullable(activeStop),
  pending: list(record({ id: filled, at: instant, text: filled })),
})

const settings: Decoder<Settings> = record({
  morning: time,
  evening: time,
  consult: record({ weekday: oneOf(0, 1, 2, 3, 4, 5, 6), time }),
})

const named =
  <T, K extends keyof T>(decode: Decoder<T>, key: K, expected: T[K]): Decoder<T> =>
  (value, path) => {
    const decoded = decode(value, path)
    if (decoded[key] !== expected) throw new ShapeError(`${String(key)} はファイル名と同じ日付にしてください`)
    return decoded
  }

const APP_DIR = 'coaching/app'
const PROFILE = 'profile.md'
const TEMP = `${APP_DIR}/writing.tmp`
export const LOCK = `${APP_DIR}/lock`
const file = {
  settings: `${APP_DIR}/settings.json`,
  state: `${APP_DIR}/state.json`,
  day: (date: DateStr) => `${APP_DIR}/days/${date}.json`,
  week: (weekStart: DateStr) => `${APP_DIR}/weeks/${weekStart}.json`,
}

export const WRITTEN_PATHS = [
  PROFILE,
  TEMP,
  LOCK,
  `${LOCK}-journal`,
  file.settings,
  file.state,
  file.day('2000-01-01'),
  file.week('2000-01-03'),
]

export class Store {
  readonly root: string
  #writes = 0

  constructor(root: string) {
    this.root = root
  }

  get writes(): number {
    return this.#writes
  }

  settings(): Settings | null {
    return this.#read(file.settings, settings)
  }

  state(): State {
    const found = this.#read(file.state, state)
    if (!found) throw new DataFileError(this.#path(file.state), 'ファイルがありません。練習を止めている理由が分からないため、続けられません。')
    return found
  }

  hasState(): boolean {
    return existsSync(this.#path(file.state))
  }

  day(date: DateStr): DayRecord | null {
    return this.#read(file.day(date), named(dayRecord, 'date', date))
  }

  week(weekStart: DateStr): Week | null {
    return this.#read(file.week(weekStart), named(week, 'weekStart', weekStart))
  }

  weeks(): Week[] {
    const directory = this.#path(`${APP_DIR}/weeks`)
    if (!existsSync(directory)) return []
    return readdirSync(directory)
      .map((name) => (name.endsWith('.json') ? parseDate(name.slice(0, -'.json'.length)) : null))
      .filter((weekStart) => weekStart !== null)
      .sort()
      .flatMap((weekStart) => this.week(weekStart) ?? [])
  }

  hasWeek(weekStart: DateStr): boolean {
    return existsSync(this.#path(file.week(weekStart)))
  }

  profile(): string | null {
    const path = this.#path(PROFILE)
    return existsSync(path) ? readFileSync(path, 'utf8') : null
  }

  createProfile(content: string): void {
    this.#create(PROFILE, content)
  }

  saveSettings(value: Settings): void {
    this.put(file.settings, json(value))
  }

  saveState(value: State): void {
    this.put(file.state, json(value))
  }

  saveDay(value: DayRecord): void {
    this.put(file.day(value.date), json(value))
  }

  createWeek(value: Week): void {
    this.#create(file.week(value.weekStart), json(value))
  }

  saveWeek(value: Week): void {
    this.put(file.week(value.weekStart), json(value))
  }

  protected put(relative: string, content: string): void {
    const target = this.#path(relative)
    const temp = this.#path(TEMP)
    for (const directory of [this.#path(APP_DIR), dirname(target)]) mkdirSync(directory, { recursive: true, mode: 0o700 })
    chmodSync(this.#path(APP_DIR), 0o700)
    const handle = openSync(temp, 'w', 0o600)
    try {
      writeFileSync(handle, content)
      fsyncSync(handle)
    } finally {
      closeSync(handle)
    }
    renameSync(temp, target)
    this.#writes += 1
  }

  #create(relative: string, content: string): void {
    if (existsSync(this.#path(relative))) throw new Error(`${relative} はすでにあります`)
    this.put(relative, content)
  }

  #path(relative: string): string {
    return join(this.root, relative)
  }

  #read<T>(relative: string, decode: Decoder<T>): T | null {
    const path = this.#path(relative)
    if (!existsSync(path)) return null
    const content = readFileSync(path, 'utf8')
    let value: unknown
    try {
      value = JSON.parse(content)
    } catch {
      throw new DataFileError(path, 'JSON として読めません')
    }
    try {
      return decode(value, '')
    } catch (error) {
      if (error instanceof ShapeError) throw new DataFileError(path, error.message)
      throw error
    }
  }
}

const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`
