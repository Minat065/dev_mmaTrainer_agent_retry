import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { placeOf, render, respond, viewOf } from '../src/chat.ts'
import type { Turn } from '../src/chat.ts'
import { Coach } from '../src/coach.ts'
import type { DayPlan, Decision, Instruction, Session, Settings, Topic } from '../src/domain.ts'
import { lastInstruction, latestTopics } from '../src/domain.ts'
import type { ClaudeDrafter } from '../src/draft-claude.ts'
import { Store } from '../src/store.ts'
import { moment } from '../src/time.ts'
import type { DateStr, TimeStr } from '../src/time.ts'

process.env['TZ'] = 'Asia/Tokyo'

export const SETTINGS: Settings = { morning: '06:30', evening: '20:00', consult: { weekday: 6, time: '20:30' } }
export const PROFILE = { abilities: '架空の能力', constraints: '架空の制約' }

export const MON: DateStr = '2026-06-01'
export const TUE: DateStr = '2026-06-02'
export const WED: DateStr = '2026-06-03'
export const THU: DateStr = '2026-06-04'
export const FRI: DateStr = '2026-06-05'
export const SAT: DateStr = '2026-06-06'
export const SUN: DateStr = '2026-06-07'
export const NEXT_MON: DateStr = '2026-06-08'
export const NEXT_WED: DateStr = '2026-06-10'
export const NEXT_SUN: DateStr = '2026-06-14'

const created: string[] = []
process.on('exit', () => {
  for (const dir of created) rmSync(dir, { recursive: true, force: true })
})

export function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'coach-test-'))
  created.push(dir)
  return dir
}

type ClaudeStub = { bin: string; record: string; seen: () => { argv: string[]; stdin: string; cwd: string } }

export function claudeStub(body: string): ClaudeStub {
  const dir = tempDir()
  const bin = join(dir, 'claude-stub')
  const record = join(dir, 'seen.json')
  writeFileSync(
    bin,
    `#!${process.execPath}
const { writeFileSync, readFileSync } = require('node:fs')
const stdin = readFileSync(0, 'utf8')
writeFileSync(${JSON.stringify(record)}, JSON.stringify({ argv: process.argv.slice(2), stdin, cwd: process.cwd() }))
${body}
`,
    { mode: 0o700 },
  )
  return { bin, record, seen: () => JSON.parse(readFileSync(record, 'utf8')) }
}

export const session = (id: string, over: Partial<Session> = {}): Session => ({
  id,
  title: `練習${id}`,
  detail: `内容${id}`,
  why: `つながり${id}`,
  light: null,
  ...over,
})

export const plan = (state: Decision['state'], sessions: Session[], date: DateStr = WED): DayPlan => ({
  date,
  sessions,
  because: '',
  decision: state === 'draft' ? { state } : { state, at: '2026-06-01T09:00:00+09:00' },
})

export class World {
  readonly root: string
  now: Date
  store: Store
  coach: Coach
  readonly #claude: ClaudeDrafter | null

  constructor(date: DateStr, time: TimeStr, options: { root?: string; claude?: ClaudeDrafter; store?: Store } = {}) {
    this.root = options.root ?? options.store?.root ?? tempDir()
    this.now = moment(date, time)
    this.#claude = options.claude ?? null
    this.store = options.store ?? new Store(this.root)
    this.coach = this.#open()
  }

  #open(): Coach {
    return new Coach({ store: this.store, clock: () => this.now, claude: this.#claude })
  }

  at(date: DateStr, time: TimeStr): this {
    this.now = moment(date, time)
    this.coach.reconcile()
    return this
  }

  restart(): this {
    this.store = new Store(this.root)
    this.coach = this.#open()
    this.coach.reconcile()
    return this
  }

  setUp(): this {
    this.coach.setUp(PROFILE, SETTINGS)
    return this
  }

  instruction(date: DateStr): Instruction | null {
    return lastInstruction(this.store.day(date))
  }

  deliveredKinds(date: DateStr): string[] {
    return this.store.day(date)?.deliveries.map(({ instruction }) => instruction.kind) ?? []
  }

  plannedDay(date: DateStr): DayPlan | undefined {
    return this.store.weeks().flatMap((week) => week.days).find((day) => day.date === date)
  }

  topics(weekStart: DateStr): Topic[] {
    return this.store.week(weekStart)?.topics ?? []
  }

  openNotes(text: string): number {
    const onTheTable = [...latestTopics(this.store.weeks()).values()].filter(({ topic }) => topic.title === text).length
    return onTheTable + this.store.state().pending.filter((note) => note.text === text).length
  }
}

const CHAT = join(import.meta.dirname, '../src/chat-main.ts')
const CLOCK = join(import.meta.dirname, 'fixed-clock.ts')

export type ChatRun = { status: number | null; stdout: string; stderr: string }

export class Phone {
  readonly root: string
  address = ''
  env: Record<string, string> = {}
  inProcess = false
  #now: Date

  constructor(root: string, date: DateStr, time: TimeStr) {
    this.root = root
    this.#now = moment(date, time)
  }

  at(date: DateStr, time: TimeStr): this {
    this.#now = moment(date, time)
    return this
  }

  command(args: string[]): { args: string[]; env: NodeJS.ProcessEnv } {
    const env = { ...process.env, COACH_ENGINE: 'rules', ...this.env, COACH_DATA_DIR: this.root, TEST_NOW: this.#now.toISOString() }
    return { args: ['--import', CLOCK, CHAT, ...args], env }
  }

  run(args: string[], input = ''): ChatRun {
    const command = this.command(args)
    const { status, stdout, stderr } = spawnSync(process.execPath, command.args, { env: command.env, input, encoding: 'utf8' })
    return { status, stdout, stderr }
  }

  open(screen: 'today' | 'consult' | 'records' | 'settings' = 'today'): string {
    if (this.inProcess) return this.#posted(this.#turn(() => ({ notice: [], place: placeOf(screen) })))
    return this.#finished(this.run(['--screen', screen]))
  }

  send(text: string, to = this.address): string {
    if (this.inProcess) return this.#posted(this.#turn((coach) => respond(coach, { to, text })))
    return this.#finished(this.run(['--to', to], text))
  }

  #turn(take: (coach: Coach) => Turn): string {
    const coach = new Coach({ store: new Store(this.root), clock: () => this.#now })
    coach.reconcile()
    return render(take(coach), viewOf(coach))
  }

  #finished({ status, stdout, stderr }: ChatRun): string {
    assert.equal(stderr, '')
    assert.equal(status, 0)
    return this.#posted(stdout)
  }

  #posted(post: string): string {
    const address = /\n宛先: (\S+)\n$/.exec(post)?.[1]
    assert.ok(address, post)
    this.address = address
    return post
  }
}

export const answers = (entries: Record<string, string>): Map<string, string> => new Map(Object.entries(entries))
