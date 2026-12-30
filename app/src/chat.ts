import { createHash } from 'node:crypto'
import { Refused } from './coach.ts'
import type { Coach, Profile, Snapshot } from './coach.ts'
import { inForce, newId, sessionsToReport, undecidedCount } from './domain.ts'
import type { ActiveStop, Condition, DayPlan, DayRecord, Decision, Instruction, Result, Session, SessionToDo } from './domain.ts'
import { RESULT_LABEL } from './draft-rules.ts'
import { FIRST_SETTINGS, rowOf, sessionsFrom, settingsFrom, settingsValues } from './forms.ts'
import type { SessionRow, SettingsValues } from './forms.ts'
import {
  CONDITION_LABEL,
  DECISION_LABEL,
  HEAD_REPORT_ADVICE,
  RECORDS_NOTE,
  RESULT_CHOICES,
  STOP_ADVICE,
  consultOf,
  dayEvents,
  longDate,
  outcomeLabel,
  recentFacts,
  stoppedSince,
  tally,
  todayOf,
  weekName,
  weekRange,
} from './presentation.ts'
import type { ConsultTopic, Fact } from './presentation.ts'
import { WEEKDAYS, addDays, dayLabel, localTime, mondayOf, parseDate, parseTime, stampLabel, timeLabel } from './time.ts'
import type { DateStr } from './time.ts'

type Name = 'today' | 'yesterday' | 'head' | 'consult' | 'day' | 'records' | 'settings' | 'setup'
export type Place = { name: Name; date: DateStr | null }
export const placeOf = (name: Name, date: DateStr | null = null): Place => ({ name, date })

export type View = Snapshot | { hasProfile: boolean }
export const viewOf = (coach: Coach): View => coach.snapshot() ?? { hasProfile: coach.hasProfile() }

type Hole = { shown: string; read: (typed: string) => string | null }
type Shown = { words: string; hole?: Hole }
type Answer<M> = Shown & { items: string[]; means: M; besideFields?: true }
type Given<M> = { answer: Answer<M>; text: string }
type Field = { label: string; text: string }
type Step = { recorded?: string; warns?: string; act?: (coach: Coach, address: string) => void; next?: Place }
type Problem = { problem: string }
type Settled = Step[] | Problem

type Question = {
  about: unknown
  labels: readonly string[]
  answers: Answer<unknown>[]
  settle: (given: Given<unknown>[], fields: Field[]) => Settled
}

type Screen = { place: Place; text: string[][]; form: string[]; questions: Question[] }

function question<M>(options: {
  about: unknown
  labels?: readonly string[]
  answers: Answer<M>[]
  settle: (given: Given<M>[], fields: Field[]) => Settled
}): Question {
  const { about, labels = [], answers, settle } = options
  return {
    about,
    labels,
    answers,
    settle: (given, fields) => {
      const inOrder = answers.flatMap((answer) =>
        given.filter((one) => one.answer === answer).map(({ text }) => ({ answer, text })),
      )
      return settle(inOrder, fields)
    },
  }
}

type Choice = Answer<(text: string) => Step>

const choose = (about: unknown, answers: Choice[]): Question =>
  question({ about, answers, settle: (given) => given.map(({ answer, text }) => answer.means(text)) })

const show = ({ words, hole }: Shown): string => (hole ? `${words} ${hole.shown}` : words)
const menu = (answers: Shown[]): string => answers.map(show).join(' / ')

const freeText = (name: string): Hole => ({
  shown: `〈${name}〉`,
  read: (typed) => /^[\s:：]+(\S.*)$/s.exec(typed)?.[1] ?? null,
})

const readTime = (typed: string): string | null => parseTime(typed.replace(/^(\d):/, '0$1:'))
const halfWidth = (typed: string): string => typed.normalize('NFKC').replace(/。$/, '').trim()
const shortTime = (time: string): string => time.replace(/^0/, '')

type TimeAnswer = Answer<(text: string) => Partial<SettingsValues>>

const timeAnswers = (values: SettingsValues): TimeAnswer[] => [
  {
    words: '朝',
    hole: { shown: shortTime(values.morning), read: (typed) => readTime(halfWidth(typed)) },
    items: ['morning'],
    means: (morning) => ({ morning }),
    besideFields: true,
  },
  {
    words: '夜',
    hole: { shown: shortTime(values.evening), read: (typed) => readTime(halfWidth(typed)) },
    items: ['evening'],
    means: (evening) => ({ evening }),
    besideFields: true,
  },
  {
    words: '相談',
    hole: {
      shown: `${WEEKDAYS[Number(values.weekday)]} ${shortTime(values.consult)}`,
      read: (typed) => {
        const [, day = '', at = ''] = /^([月火水木金土日])(?:曜日?)?\s*(\S+)$/.exec(halfWidth(typed)) ?? []
        const time = readTime(at)
        return time && `${WEEKDAYS.findIndex((label) => label === day)} ${time}`
      },
    },
    items: ['consult'],
    means: (text) => {
      const [weekday = '', consult = ''] = text.split(' ')
      return { weekday, consult }
    },
    besideFields: true,
  },
]

const settingsWith = (values: SettingsValues, given: Given<TimeAnswer['means']>[]): ReturnType<typeof settingsFrom> =>
  settingsFrom(given.reduce((merged, { answer, text }) => ({ ...merged, ...answer.means(text) }), values))

const checkIn = (today: DateStr, condition: Condition): Step => ({
  recorded: condition === 'head' ? CONDITION_LABEL.head : `今日の体調は「${CONDITION_LABEL[condition]}」`,
  act: (coach) => coach.checkIn(today, condition),
  next: placeOf('today'),
})

const STOP_REPORTS = { symptom: { words: '痛み' }, head: { words: '頭を打った' }, confirm: { words: '記録して止める' } }
const REPORTS = [STOP_REPORTS.symptom, STOP_REPORTS.head]
const REPORT_HINT = `痛みや症状があるときは ${STOP_REPORTS.symptom.words}、頭を打ったときは ${STOP_REPORTS.head.words} とだけ送ってください。`

function reportQuestion(view: View): Question {
  const report = ({ words }: Shown, step: (today: DateStr) => Step, advice: string): Choice => ({
    words,
    items: ['condition'],
    means: () =>
      'today' in view
        ? step(view.today)
        : { warns: `${advice}\n最初の設定が終わっていないため、まだ記録できません。設定の後で、もう一度送ってください。` },
  })
  return choose(null, [
    report(STOP_REPORTS.confirm, (today) => checkIn(today, 'head'), HEAD_REPORT_ADVICE),
    report(STOP_REPORTS.head, () => ({ next: placeOf('head') }), HEAD_REPORT_ADVICE),
    report(STOP_REPORTS.symptom, (today) => checkIn(today, 'symptom'), STOP_ADVICE.symptom),
  ])
}

const go = (words: string, place: Place): Choice => ({ words, items: ['screen'], means: () => ({ next: place }) })
const YESTERDAY = go('昨日', placeOf('yesterday'))
const CONSULT = go('相談', placeOf('consult'))
const BACK = go('戻る', placeOf('today'))
const MAIN_SCREENS = [go('今日', placeOf('today')), CONSULT, go('記録', placeOf('records')), go('設定', placeOf('settings'))]

const navigation = (view: View): Question =>
  choose(null, [
    ...MAIN_SCREENS,
    YESTERDAY,
    BACK,
    ...('today' in view
      ? [mondayOf(view.today), addDays(mondayOf(view.today), 7)].map((weekStart) =>
          go(`${weekName(weekStart, view.today)}の相談`, placeOf('consult', weekStart)),
        )
      : []),
  ])

const OTHER_SCREENS = `ほかの画面: ${menu(MAIN_SCREENS)}`
const FOOTER = [OTHER_SCREENS, `体調の急な変化: ${menu(REPORTS)}`]

const titled = ({ title, version }: SessionToDo): string => (version === 'light' ? `${title}（重い日の版）` : title)
const filledLines = (...lines: string[]): string[] => lines.filter((line) => line !== '')

function planText(instruction: Instruction): string[][] {
  switch (instruction.kind) {
    case 'train':
      return [
        ['今日の練習'],
        ...instruction.sessions.map((session) =>
          filledLines(`・${titled(session)}`, session.text, `つながり: ${session.why}`),
        ),
        [instruction.reason],
      ]
    case 'rest':
      return [['今日は休み', instruction.reason]]
    case 'undecided':
      return [['今日の計画は、まだ決まっていません', `相談で決まると、ここに届きます。${CONSULT.words} と送ると開きます。`]]
    case 'stopped':
      return [['今日の練習は中止', instruction.reason]]
  }
}

type Asked = { text: string[][]; questions: Question[] }

function evening(date: DateStr, name: string, day: DayRecord | null, detailed: boolean): Asked {
  const sessions = sessionsToReport(day)
  const item = (id: string): string => `result.${id}`
  const rows = sessions.map((session, index) => ({
    session,
    number: index + 1,
    answers: RESULT_CHOICES.map(
      (result): Answer<Result> => ({ words: `${index + 1} ${RESULT_LABEL[result]}`, items: [item(session.id)], means: result }),
    ),
  }))
  const all: Answer<Result> = { words: `全部${RESULT_LABEL.done}`, items: sessions.map(({ id }) => item(id)), means: 'done' }
  const remark: Answer<null> = { words: 'ひとこと', hole: freeText('文'), items: ['remark'], means: null }

  return {
    text: [
      ...rows.map(({ session, number, answers }) => [
        `${number} ${titled(session)}`,
        ...(detailed ? filledLines(session.text) : []),
        `→ ${menu(answers)}`,
      ]),
      [
        `まとめて送るとき: ${show(all)}`,
        `結果に添えるとき: ${show(remark)}`,
        ...(sessions.length > 1 ? ['結果は、すべての練習の分を 1 回の返事に書いてください。'] : []),
      ],
    ],
    questions: [
      question<Result | null>({
        about: { date, sessions },
        answers: [...rows.flatMap(({ answers }) => answers), all, remark],
        settle: (given) => {
          const results = new Map(
            sessions.flatMap(({ id }) => {
              const result = given.find(({ answer }) => answer.items.includes(item(id)))?.answer.means
              return result ? [[id, result]] : []
            }),
          )
          const missing = rows.filter(({ session }) => !results.has(session.id))
          if (missing.length > 0) {
            const names = missing.map(({ session, number }) => `${number} ${session.title}`).join('、')
            return { problem: `結果が足りません。足りない練習は、${names} です。` }
          }
          const note = given.find(({ answer }) => answer.means === null)?.text ?? day?.evening?.note ?? ''
          return [
            {
              recorded: `${name}の結果`,
              act: (coach) => coach.recordEvening(date, results, note),
              next: placeOf('today'),
            },
          ]
        },
      }),
    ],
  }
}

const reported = ({ results, note }: { results: { title: string; result: Result }[]; note: string }): string[] => [
  ...results.map(({ title, result }) => `${title}: ${RESULT_LABEL[result]}`),
  ...(note === '' ? [] : [`ひとこと「${note}」`]),
]

const conditionQuestion = (today: DateStr): Question =>
  choose(
    { date: today },
    (['usual', 'heavy'] as const).map((condition) => ({
      words: CONDITION_LABEL[condition],
      items: ['condition'],
      means: () => checkIn(today, condition),
    })),
  )

const noteQuestion = (today: DateStr): Question =>
  choose({ date: today }, [
    {
      words: '一言',
      hole: freeText('文'),
      items: [],
      means: (text) => ({
        recorded: '相談に載せる一言',
        act: (coach, address) => coach.addNote(`n-${digest([address, text]).slice(0, 16)}`, text),
      }),
    },
  ])

function stopped(stop: ActiveStop, { today, day }: Snapshot): Asked {
  const clear = (words: string, recorded: string, next: Place): Choice => ({
    words,
    items: ['condition'],
    means: () => ({ recorded, act: (coach) => coach.clearStop(stop.kind), next }),
  })
  const halt = ['今日の練習は中止', STOP_ADVICE[stop.kind], stoppedSince(stop)]
  const morning = day(today)?.morning
  const about = { date: today, stop, answered: morning?.at }
  if (stop.kind === 'head') {
    const allowed = clear('医師の許可を得た', '医師の許可', placeOf('consult'))
    return {
      text: [
        halt,
        [
          '医師の許可が出たら、次の文をそのまま送ってください。',
          show(allowed),
          '記録すると、今日から先の計画は草案に戻ります。相談で決め直すまで、練習は届きません。',
        ],
      ],
      questions: [choose(about, [allowed])],
    }
  }
  const answers: Choice[] = [
    { words: 'まだある', items: ['condition'], means: () => checkIn(today, 'symptom') },
    clear('症状がなくなった', '症状がなくなった', placeOf('today')),
  ]
  return {
    text: [
      halt,
      [
        '痛みや症状は、なくなりましたか？',
        ...(morning?.condition === 'symptom' ? [`今日の返事は「まだある」です（${stampLabel(morning.at)}）。`] : []),
        menu(answers),
        'なくなったと記録すると、確定した計画に戻り、体調をもう一度たずねます。',
      ],
      [`頭を打ったときに送る言葉: ${show(STOP_REPORTS.head)}`],
    ],
    questions: [choose(about, answers)],
  }
}

function todayAsks(snapshot: Snapshot): Asked {
  const { today, settings } = snapshot
  const { day, main } = todayOf(snapshot)
  if (main.kind === 'stopped') {
    const halt = stopped(main.stop, snapshot)
    const before = main.reports ? evening(today, '今日', day, true) : null
    return {
      text: [...halt.text, ...(before ? [['止める前にした練習'], ...before.text] : [])],
      questions: [...halt.questions, ...(before?.questions ?? [])],
    }
  }

  const condition = conditionQuestion(today)
  const conditions = menu([...condition.answers, ...REPORTS])
  const ask = [['今日の体調は？', conditions]]
  const change = [
    [
      ...(day?.morning ? [`今日の返事は「${CONDITION_LABEL[day.morning.condition]}」です（${stampLabel(day.morning.at)}）。`] : []),
      `体調が変わったとき: ${conditions}`,
    ],
  ]
  const morning = timeLabel(settings.morning)
  switch (main.kind) {
    case 'waiting':
      return { text: [[`今日のプランは ${morning} に届きます`], ...change], questions: [condition] }
    case 'undecided': {
      const nothing = [
        '今日の計画はありません',
        `計画は、次の月曜から届きます。先に相談で決めてください。${CONSULT.words} と送ると開きます。`,
      ]
      const plan = main.decidable ? planText({ kind: 'undecided', reason: '' }) : [nothing]
      return { text: [...plan, ...(main.asks ? ask : change)], questions: [condition] }
    }
    case 'recorded': {
      const again = evening(today, '今日', day, false)
      const next = main.tomorrowPlanned
        ? `次のプランは、明日 ${morning} に届きます。`
        : `明日の計画は、まだ決まっていません。${CONSULT.words} と送ると開きます。`
      return {
        text: [['今日の結果', ...reported(main.evening)], [next], ['結果を直すとき'], ...again.text, ...change],
        questions: [condition, ...again.questions],
      }
    }
    case 'evening': {
      const results = evening(today, '今日', day, true)
      return {
        text: [['今日の練習は、できましたか？'], ...results.text, ...change],
        questions: [condition, ...results.questions],
      }
    }
    case 'plan':
      return {
        text: main.asks ? [...ask, ...planText(main.instruction)] : [...planText(main.instruction), ...change],
        questions: [condition],
      }
  }
}

function todayScreen(snapshot: Snapshot): Screen {
  const { today, now, weeks } = snapshot
  const { yesterday, asksYesterday } = todayOf(snapshot)
  const { text, questions } = todayAsks(snapshot)
  const note = noteQuestion(today)
  const undecided = undecidedCount(weeks, today)
  return {
    place: placeOf('today'),
    text: [
      [`${longDate(today)} ${timeLabel(localTime(now))}`],
      ...text,
      [
        ...(asksYesterday ? [`${dayLabel(yesterday)}の結果がまだです。${YESTERDAY.words} と送ると開きます。`] : []),
        ...(undecided > 0 ? [`決めていないことが ${undecided} 件あります。${CONSULT.words} と送ると開きます。`] : []),
        `相談に載せたいこと: ${menu(note.answers)}`,
        OTHER_SCREENS,
      ],
    ],
    form: [],
    questions: [...questions, note],
  }
}

function yesterdayScreen(snapshot: Snapshot): Screen {
  const { yesterday, previous } = todayOf(snapshot)
  const base = { place: placeOf('yesterday'), form: [] }
  if (sessionsToReport(previous).length === 0) {
    return { ...base, text: [[`昨日 ${dayLabel(yesterday)}に届いた練習はありません。`], FOOTER], questions: [] }
  }
  const results = evening(yesterday, '昨日', previous, true)
  const heading = previous?.evening
    ? [`昨日 ${dayLabel(yesterday)}の結果`, ...reported(previous.evening), '直すときは、もう一度送ってください。']
    : [
        `昨日 ${dayLabel(yesterday)}の練習は、できましたか？`,
        'そのままでも構いません。返事がない日は「記録なし」とし、達成にも未達にも数えません。',
      ]
  return { ...base, text: [heading, ...results.text, FOOTER], questions: results.questions }
}

const headScreen = (): Screen => ({
  place: placeOf('head'),
  text: [
    ['頭を打った、またはその疑いがありますか？', HEAD_REPORT_ADVICE],
    [
      'まだ記録していません。どちらかを送ってください。',
      menu([STOP_REPORTS.confirm, BACK]),
      '記録すると、医師の許可を記録するまで練習は届きません。',
    ],
  ],
  form: [],
  questions: [],
})

type Decided = Exclude<Decision['state'], 'draft'>

function decide(number: number, state: Decided, act: (coach: Coach, text: string) => void): Choice {
  const words = `${number} ${DECISION_LABEL[state]}`
  return { words, items: [String(number)], means: (text) => ({ recorded: words, act: (coach) => act(coach, text) }) }
}

function topicChoices(number: number, weekStart: DateStr, { topic, open }: ConsultTopic): Choice[] {
  if (!open) return []
  const { id, proposal, decision } = topic
  const adopt = decide(number, 'adopted', (coach) => coach.decideTopic(weekStart, id, { state: 'adopted' }))
  const defer = decide(number, 'deferred', (coach) => coach.decideTopic(weekStart, id, { state: 'deferred' }))
  const revise = decide(number, 'revised', (coach, text) => coach.decideTopic(weekStart, id, { state: 'revised', text }))
  return [
    ...(proposal && decision.state !== 'adopted' ? [adopt] : []),
    ...(decision.state === 'deferred' ? [] : [defer]),
    { ...revise, hole: freeText('決めた内容') },
  ]
}

function dayChoices(number: number, plan: DayPlan): Choice[] {
  const adopt = decide(number, 'adopted', (coach) => coach.decideDay(plan.date, 'adopted'))
  const defer = decide(number, 'deferred', (coach) => coach.decideDay(plan.date, 'deferred'))
  const edit = go(`${number} ${DECISION_LABEL.revised}`, placeOf('day', plan.date))
  return [
    ...(inForce(plan) ? [] : [adopt]),
    ...(plan.decision.state === 'draft' ? [defer] : []),
    { ...edit, items: [String(number), 'rest', 'screen'] },
  ]
}

const sealed = (text: string, { state }: { state: Decision['state'] }): string => `${text}【${DECISION_LABEL[state]}】`

const topicText = (number: number, { topic, open, heldBefore }: ConsultTopic, choices: Choice[]): string[] => {
  const { title, proposal, decision } = topic
  return [
    sealed(`${number} ${title}`, decision),
    ...(heldBefore ? ['前の相談で保留にした議題です。'] : []),
    ...(proposal
      ? [
          `提案: ${proposal.recommendation}`,
          `理由: ${proposal.because}`,
          `代わりの案: ${proposal.alternative}`,
          `失うもの: ${proposal.cost}`,
        ]
      : ['載せた一言です。提案はありません。']),
    ...(decision.state === 'revised' ? [`決めた内容: ${decision.text}`] : []),
    open ? `→ ${menu(choices)}` : 'この議題は、後の週の相談に移りました。',
  ]
}

const sessionText = ({ title, detail, why, light }: Session): string[] =>
  filledLines(`・${title}`, detail, `つながり: ${why}`, `重い日: ${light ?? '決めていません。計画のまま行います。'}`)

const dayText = (number: number, plan: DayPlan, choices: Choice[]): string[] => {
  const { date, sessions, because, decision } = plan
  const empty = inForce(plan) ? '休み' : '練習はありません。このまま採用すると休みになります。'
  return [
    sealed(`${number} ${dayLabel(date)}`, decision),
    ...(sessions.length === 0 ? [empty] : sessions.flatMap(sessionText)),
    ...(inForce(plan) ? [] : filledLines(because)),
    `→ ${menu(choices)}`,
  ]
}

function consultScreen(snapshot: Snapshot, wanted: DateStr | null): Screen {
  const { today, state, settings } = snapshot
  const { open, chosen } = consultOf(snapshot, wanted)
  const missing =
    wanted !== null && wanted >= mondayOf(today) && chosen?.week.weekStart !== wanted
      ? [[`${weekName(wanted, today)}の案は、まだありません。`]]
      : []
  if (!chosen) {
    const { weekday, time } = settings.consult
    const text = ['相談の用意は、まだありません', `${WEEKDAYS[weekday]}曜 ${timeLabel(time)} に用意します。`]
    return { place: placeOf('consult'), text: [text, FOOTER], form: [], questions: [] }
  }

  const { week, name, count, undecidedDays, undecidedTopics, resting, held, days, topics } = chosen
  const { weekStart } = week
  const topicRows = topics.map((entry, index) => {
    const number = index + 1
    return { entry, number, choices: topicChoices(number, weekStart, entry) }
  })
  const dayRows = days.map((plan, index) => {
    const number = topics.length + index + 1
    return { plan, number, choices: dayChoices(number, plan) }
  })
  const adoptRest: Choice[] =
    undecidedDays > 0
      ? [
          {
            words: `全部${DECISION_LABEL.adopted}`,
            items: ['rest'],
            means: () => ({ recorded: '残りの日の採用', act: (coach) => coach.adoptRemaining(weekStart) }),
          },
        ]
      : []
  const others = open.filter((other) => other.week !== week)

  return {
    place: placeOf('consult', weekStart),
    text: [
      ...missing,
      [
        `${name}の相談 ${weekRange(weekStart)}`,
        count > 0
          ? `決めていないことが ${count} 件（議題 ${undecidedTopics} 件、日ごとの計画 ${undecidedDays} 日）`
          : 'この週は決まりました',
        ...others.map((other) => `ほかの週: ${other.name}の相談（決めていないこと ${other.count} 件）`),
      ],
      [
        ...(held > 0 ? [`保留の日が ${held} 日あります。決めるまで、その日の指示は届きません。`] : []),
        ...(state.stop
          ? [
              `今は練習を止めています。${
                state.stop.kind === 'head'
                  ? '医師の許可を記録すると、今日から先の日は草案に戻ります。'
                  : '決めた計画は、止めている間は届きません。'
              }`,
            ]
          : []),
        ...(week.notice ? [week.notice] : []),
      ],
      [chosen.factsHeading, chosen.facts.length > 0 ? tally(chosen.facts) : '記録はまだありません。'],
      ...(topicRows.length > 0
        ? [
            ['議題', '議題を採用しても、日ごとの計画は変わりません。計画は、それぞれの日の修正で変えます。'],
            ...topicRows.map(({ entry, number, choices }) => topicText(number, entry, choices)),
          ]
        : []),
      ['日ごとの計画', '採用か修正をした日だけが、選手に届きます。'],
      ...dayRows.map(({ plan, number, choices }) => dayText(number, plan, choices)),
      adoptRest.map(
        (answer) =>
          `${show(answer)}: 残りの ${undecidedDays} 日をまとめて採用します。議題は含みません。${
            resting > 0 ? `練習が空の ${resting} 日は、休みになります。` : ''
          }`,
      ),
      state.pending.length > 0 ? ['次の相談に載せる一言', ...state.pending.map(({ text }) => `・${text}`)] : [],
      ['答えは、1 行に 1 つずつ書いてください。', ...FOOTER],
    ],
    form: [],
    questions: [
      choose({ topics: topics.map(({ topic }) => topic), days }, [
        ...topicRows.flatMap(({ choices }) => choices),
        ...dayRows.flatMap(({ choices }) => choices),
        ...adoptRest,
      ]),
    ],
  }
}

const DAY_FIELDS = [
  ['練習', 'title'],
  ['内容', 'detail'],
  ['つながり', 'why'],
  ['重い日', 'light'],
] as const satisfies [string, keyof SessionRow][]
const DAY_LABELS = DAY_FIELDS.map(([label]) => label)

function rowsFrom(fields: Field[], existing: Session[]): SessionRow[] | Problem {
  const rows: Partial<SessionRow>[] = []
  for (const { label, text } of fields) {
    const key = DAY_FIELDS.find(([name]) => name === label)?.[1]
    if (key === 'title') rows.push({})
    const row = rows.at(-1)
    if (!key || !row) return { problem: `「${label}:」の前に「練習:」の行を書いてください。` }
    if (row[key] !== undefined) return { problem: `${rows.length} 番目の練習に「${label}:」が 2 つあります。1 つにまとめてください。` }
    row[key] = text
  }
  const unused = [...existing]
  return rows.map(({ title = '', detail = '', why = '', light = '' }) => {
    const same = unused.findIndex((session) => session.title === title)
    const id = (same >= 0 && unused.splice(same, 1)[0]?.id) || newId('s')
    return { id, title, detail, why, light }
  })
}

const sessionForm = (row: SessionRow, reserved: Shown[]): string[] =>
  DAY_FIELDS.map(([label, key]) => {
    const [first = '', ...rest] = row[key].split('\n')
    return [`${label}: ${first}`.trimEnd(), ...rest.map((line) => protect(line, DAY_LABELS, reserved))].join('\n')
  })

function dayScreen(snapshot: Snapshot, date: DateStr | null): Screen {
  const plan = snapshot.weeks.flatMap((week) => week.days).find((day) => day.date === date && day.date >= snapshot.today)
  if (!plan) return consultScreen(snapshot, date && mondayOf(date))
  const consult = placeOf('consult', mondayOf(plan.date))
  const revise = (sessions: Session[]): Step => ({
    recorded: `${dayLabel(plan.date)}の計画`,
    act: (coach) => coach.reviseDay(plan.date, sessions),
    next: consult,
  })
  const rest: Choice = { words: '休み', items: ['day'], means: () => revise([]) }
  const back: Choice = { ...go(BACK.words, consult), items: ['day', 'screen'] }
  const reserved = [rest, back, ...navigation(snapshot).answers, ...reportQuestion(snapshot).answers]
  const { sessions } = plan
  const form =
    sessions.length > 0
      ? sessions.flatMap((session) => sessionForm(rowOf(session), reserved))
      : DAY_LABELS.map((label) => `${label}:`)
  return {
    place: placeOf('day', plan.date),
    text: [
      [
        sealed(`${dayLabel(plan.date)}の計画`, plan.decision),
        ...(sessions.length > 0 ? [] : [inForce(plan) ? '休みの日です。' : '練習はありません。']),
      ],
      [
        '下の文をコピーし、書き直して送ると、この日の計画が決まります。',
        '送った内容が、この日の全部になります。書かなかった練習は外れます。',
        '練習を足すときは、同じ 4 つの項目を続けて書きます。',
        '重い日は、体が重い日に行う版です。決めないときは空のままにします。',
        `休みにするときは ${rest.words}、やめるときは ${back.words} とだけ送ってください。`,
        ...(form.some((line) => /^\\/m.test(line)) ? ['行の先頭の \\ は、その行が内容の一部だという印です。残してください。'] : []),
      ],
      FOOTER,
    ],
    form,
    questions: [
      question({
        about: { date: plan.date, sessions, decision: plan.decision },
        labels: DAY_LABELS,
        answers: [rest, back],
        settle: (given, fields) => {
          if (fields.length === 0) return given.map(({ answer, text }) => answer.means(text))
          const rows = rowsFrom(fields, sessions)
          if ('problem' in rows) return rows
          const checked = sessionsFrom(rows, new Set())
          if (checked.error) return { problem: `${checked.error.index + 1} 番目の練習: ${checked.error.message}` }
          if (checked.sessions.length === 0) {
            return { problem: `練習が 1 つも書かれていません。休みにするときは ${rest.words} とだけ送ってください。` }
          }
          return [revise(checked.sessions)]
        },
      }),
    ],
  }
}

const factText = ({ date, outcome, day }: Fact): string[] => [
  ...(outcome.kind === 'reported' ? [dayLabel(date), ...reported(outcome)] : [`${dayLabel(date)} ${outcomeLabel(outcome)}`]),
  ...(day ? dayEvents(day).map(({ at, text }) => `${stampLabel(at)} ${text}`) : []),
]

function recordsScreen(snapshot: Snapshot): Screen {
  const facts = recentFacts(snapshot)
  const starts = [...new Set(facts.map(({ date }) => mondayOf(date)))]
  return {
    place: placeOf('records'),
    text: [
      ['直近 4 週間の記録', facts.length > 0 ? RECORDS_NOTE : '記録はまだありません。'],
      ...starts.flatMap((weekStart) => [
        [weekRange(weekStart)],
        ...facts.filter(({ date }) => mondayOf(date) === weekStart).map(factText),
      ]),
      FOOTER,
    ],
    form: [],
    questions: [],
  }
}

function settingsScreen({ settings, engine }: Snapshot): Screen {
  const values = settingsValues(settings)
  const answers = timeAnswers(values)
  return {
    place: placeOf('settings'),
    text: [
      [
        '設定',
        engine === 'claude'
          ? '週次の案は Claude が作ります。選手プロファイルと直近の記録を Anthropic に送ります。'
          : '週次の案は、確定した計画と記録から規則で作ります。',
      ],
      FOOTER,
      ['朝はプランを届ける時刻、夜は結果をたずねる時刻、相談は週次相談を用意する曜日と時刻です。', '変える行だけを書き直して送ってください。'],
    ],
    form: answers.map(show),
    questions: [
      question({
        about: values,
        answers,
        settle: (given) => {
          const checked = settingsWith(values, given)
          if ('error' in checked) return { problem: checked.error }
          return [{ recorded: '時刻', act: (coach) => coach.changeSettings(checked.settings) }]
        },
      }),
    ],
  }
}

const PROFILE_LABELS = { abilities: '能力', constraints: '制約' }

function profileFrom(fields: Field[]): Profile | Problem {
  const find = (label: string): string[] => fields.filter((field) => field.label === label).map(({ text }) => text)
  const [abilities = '', ...moreAbilities] = find(PROFILE_LABELS.abilities)
  const [constraints, ...moreConstraints] = find(PROFILE_LABELS.constraints)
  if (abilities === '') return { problem: '伸ばす能力を「能力:」の後に書いてください。' }
  if (constraints === undefined) return { problem: '「制約:」の行も書いてください。制約がなければ、後を空のままにします。' }
  if (moreAbilities.length + moreConstraints.length > 0) return { problem: '同じ項目が 2 つあります。1 つにまとめてください。' }
  return { abilities, constraints }
}

function setupScreen({ hasProfile }: { hasProfile: boolean }): Screen {
  const times = timeAnswers(FIRST_SETTINGS)
  const start: TimeAnswer = { words: '始める', items: ['start'], means: () => ({}) }
  const intro = hasProfile
    ? [
        '選手プロファイル（profile.md）は、今あるものを使います。アプリは書き換えません。',
        `下の時刻でよければ ${start.words} と送ってください。変えるときは、変える行だけを書き直して送ってください。`,
      ]
    : [
        '下の文をコピーし、書き足して送ってください。何行書いても構いません。',
        '能力には、試合で必要になる力を書きます。練習を決めるときの基準になります。',
        '制約には、練習できない曜日、使える場所、医療者から止められていることなどを書きます。なければ空のままにします。',
        '時刻は、変えなければ下のとおりになります。',
      ]
  return {
    place: placeOf('setup'),
    text: [
      ['最初に、これだけ決めます', '答えると、すぐに最初の相談が始まります。'],
      intro,
      ['朝はプランを届ける時刻、夜は結果をたずねる時刻、相談は週次相談を用意する曜日と時刻です。'],
    ],
    form: [...(hasProfile ? [] : Object.values(PROFILE_LABELS).map((label) => `${label}:`)), ...times.map(show)],
    questions: [
      question({
        about: { hasProfile, times: FIRST_SETTINGS },
        labels: hasProfile ? [] : Object.values(PROFILE_LABELS),
        answers: hasProfile ? [...times, start] : times,
        settle: (given, fields) => {
          const profile = hasProfile ? null : profileFrom(fields)
          if (profile && 'problem' in profile) return profile
          const checked = settingsWith(FIRST_SETTINGS, given)
          if ('error' in checked) return { problem: checked.error }
          return [
            {
              recorded: `最初の設定（${timeAnswers(settingsValues(checked.settings)).map(show).join('、')}）`,
              act: (coach) => coach.setUp(profile, checked.settings),
              next: placeOf('consult'),
            },
          ]
        },
      }),
    ],
  }
}

const SCREENS: Record<Name, (snapshot: Snapshot, date: DateStr | null) => Screen> = {
  today: todayScreen,
  yesterday: yesterdayScreen,
  head: headScreen,
  consult: consultScreen,
  day: dayScreen,
  records: recordsScreen,
  settings: settingsScreen,
  setup: todayScreen,
}

const screenAt = ({ name, date }: Place, view: View): Screen =>
  'today' in view ? SCREENS[name](view, date) : setupScreen(view)

const digest = (value: unknown): string =>
  createHash('sha256')
    .update(JSON.stringify(value, (key, inner: unknown) => (key === 'at' ? undefined : inner)))
    .digest('hex')

function addressOf({ place, questions }: Screen): string {
  const key = place.date ? `${place.name}-${place.date}` : place.name
  const meaning = questions.map(({ about, answers }) => [about, answers.map(({ words }) => words)])
  return `${key}.${digest([key, meaning]).slice(0, 8)}`
}

function placeIn(address: string): Place | null {
  const [, name, date] = /^([a-z]+)(?:-([\d-]+))?\.[0-9a-f]+$/.exec(address) ?? []
  const known = (Object.keys(SCREENS) as Name[]).find((candidate) => candidate === name)
  return known ? placeOf(known, parseDate(date)) : null
}

const ADDRESS_LINE = /^\s*宛先\s*[:：]\s*(\S+)\s*$/

const unwrapped = (line: string): string => /^「(.*)」。?$/s.exec(line.trim())?.[1]?.trim() ?? line.trim()

const FULL_WIDTH_DIGITS = '０１２３４５６７８９'
const spelled = (words: string): RegExp =>
  new RegExp(`^${words.replace(/\d/g, (digit) => `[${digit}${FULL_WIDTH_DIGITS[Number(digit)]}]`).replaceAll(' ', '\\s*')}`)

function textFor({ words, hole }: Shown, line: string): string | null {
  const typed = unwrapped(line)
  const start = spelled(words).exec(typed)?.[0]
  if (start === undefined) return null
  const rest = typed.slice(start.length)
  if (hole) return hole.read(rest)
  return /^[\s。]*$/.test(rest) ? '' : null
}

function fieldIn(line: string, labels: readonly string[]): Field | null {
  const [, label, text = ''] = /^\s*([^\s:：]+)\s*[:：](.*)$/s.exec(line) ?? []
  return label !== undefined && labels.includes(label) ? { label, text } : null
}

const TIME_LIKE = /^(?:[月火水木金土日](?:曜日?)?)?\s*(?=.*\d)[\d時分半:.\s]+$/

function isMistyped(line: string, labels: readonly string[], answers: (Shown & { besideFields?: true })[]): boolean {
  const typed = line.normalize('NFKC').trim()
  const after = (word: string): string | null => (typed.startsWith(word) ? typed.slice(word.length) : null)
  return (
    labels.some((label) => /^(?:\s*;|\s|$)/.test(after(label) ?? '-')) ||
    answers.some(({ words, besideFields }) => besideFields && TIME_LIKE.test(after(words)?.trim() ?? ''))
  )
}

function isReserved(line: string, labels: readonly string[], answers: Shown[]): boolean {
  const bare = line.replace(/^\\+/, '')
  return (
    ADDRESS_LINE.test(bare) ||
    fieldIn(bare, labels) !== null ||
    isMistyped(bare, labels, answers) ||
    answers.some((answer) => textFor(answer, bare) !== null)
  )
}

const protect = (line: string, labels: readonly string[], answers: Shown[]): string =>
  isReserved(line, labels, answers) ? `\\${line}` : line

const unprotect = (line: string, labels: readonly string[], answers: Shown[]): string =>
  line.startsWith('\\') && isReserved(line, labels, answers) ? line.slice(1) : line

type Taken = { question: Question; line: string; given: Given<unknown> }
type Reading = { taken: Taken[]; fields: Field[]; unread: string[] }

function takenFrom(line: string, questions: Question[]): Taken | null {
  for (const question of questions) {
    for (const answer of question.answers) {
      const text = textFor(answer, line)
      if (text !== null) return { question, line: line.trim(), given: { answer, text } }
    }
  }
  return null
}

function read(lines: string[], questions: Question[], printed: (line: string) => boolean): Reading {
  const labels = questions.flatMap((question) => question.labels)
  const answers = questions.flatMap((question) => question.answers)
  const reading: Reading = { taken: [], fields: [], unread: [] }
  let field: Field | null = null
  for (const line of lines) {
    const opened = fieldIn(line, labels)
    if (opened) {
      field = opened
      reading.fields.push(field)
      continue
    }
    const taken = takenFrom(line, questions)
    if (field && !taken) {
      if (isMistyped(line, labels, answers)) reading.unread.push(line.trim())
      else field.text += `\n${unprotect(line, labels, answers)}`
      continue
    }
    field = null
    if (taken) {
      const again = reading.taken.some(({ given }) => given.answer === taken.given.answer && given.text === taken.given.text)
      if (!again) reading.taken.push(taken)
    } else if (line.trim() !== '' && !printed(line.trim())) {
      reading.unread.push(line.trim())
    }
  }
  return { ...reading, fields: reading.fields.map(({ label, text }) => ({ label, text: text.trim() })) }
}

function clashIn(taken: Taken[], fields: Field[]): string | null {
  const claims = new Map<string, Taken>()
  for (const one of taken) {
    for (const item of one.given.answer.items) {
      const earlier = claims.get(item)
      if (earlier && (earlier.given.answer.means !== one.given.answer.means || earlier.given.text !== one.given.text)) {
        return `「${earlier.line}」と「${one.line}」は、一緒には送れません。どちらかだけを送ってください。`
      }
      claims.set(item, one)
    }
  }
  const apart = fields.length > 0 ? taken.find(({ given }) => !given.answer.besideFields) : undefined
  return apart
    ? `「${apart.line}」だけの行が、内容の続きなのか別の返事なのかを区別できません。続きなら前の行につなげ、別の返事ならそれだけを送ってください。`
    : null
}

export type Reply = { to: string; text: string }
export type Turn = { notice: string[]; place: Place }

const RECORDED = '記録しました: '
const FORM_HINT = '項目は名前の後に「:」を付け、時刻は 6:30 の形で書いてください。'

export function respond(coach: Coach, reply: Reply): Turn {
  const view = viewOf(coach)
  const to = ADDRESS_LINE.exec(reply.to)?.[1] ?? reply.to.trim()
  const written = reply.text.replace(/\r\n?/g, '\n').split('\n')
  const lines = written.filter((line) => !ADDRESS_LINE.test(line))
  const copied = written.flatMap((line) => ADDRESS_LINE.exec(line)?.[1] ?? [])

  const from = placeIn(to)
  const screen = screenAt(from ?? placeOf('today'), view)
  const fresh = addressOf(screen) === to && copied.every((address) => address === to)
  const own = fresh ? screen.questions : []
  const screens = navigation(view)
  const reports = reportQuestion(view)
  const copyable = fresh && screen.form.length > 0
  const printed = (line: string): boolean => copyable && (line.startsWith(RECORDED) || screen.text.flat().includes(line))
  const { taken, fields, unread } = read(lines, [...own, screens, reports], printed)

  const unchanged = (...reasons: string[]): Turn => {
    const typed = lines.join('\n').trim()
    const quoted = typed === '' || reasons.some((reason) => reason.includes(`「${typed}」`))
    return {
      notice: ['何も記録していません。', ...reasons, REPORT_HINT, ...(quoted ? [] : ['', '送られた文:', typed])],
      place: screen.place,
    }
  }

  const outdated = from ? '前の投稿から内容が変わりました。' : '宛先が分かりません。'
  const urgent = taken.filter(({ question }) => question === reports)
  const others = taken.filter((one) => !urgent.includes(one))
  const settle = (question: Question): Settled => {
    const given = taken.filter((one) => one.question === question).map((one) => one.given)
    return given.length > 0 || (question.labels.length > 0 && fields.length > 0) ? question.settle(given, fields) : []
  }

  const whole = (): Step[] | { reasons: string[] } => {
    if (!fresh && unread.length > 0) return { reasons: [`${outdated}今の画面を見て、もう一度送ってください。`] }
    const clash = others.length + fields.length > 0 ? clashIn(taken, fields) : null
    const reasons = [...(clash ? [clash] : []), ...unread.map((line) => `読めなかった行:「${line}」`)]
    if (fields.length > 0 && unread.length > 0) reasons.push(FORM_HINT)
    if (reasons.length > 0) return { reasons }
    if (taken.length === 0 && fields.length === 0) return { reasons: ['返事が空です。'] }
    if (urgent.length > 0 && !('today' in view)) return { reasons: [] }
    const steps: Step[] = []
    for (const question of [reports, screens, ...own]) {
      const settled = settle(question)
      if ('problem' in settled) return { reasons: [settled.problem] }
      steps.push(...settled)
    }
    return steps
  }

  const planned = whole()
  const failed = 'reasons' in planned ? planned.reasons : null
  const steps = 'reasons' in planned ? settle(reports) : planned
  if ('problem' in steps) return unchanged(steps.problem)
  if (failed && (urgent.length === 0 || fields.length > 0)) return unchanged(...failed)
  const skipped = failed ? [...others.map(({ line }) => line), ...unread] : []

  const recorded: string[] = []
  const notices: string[] = []
  try {
    for (const step of steps) {
      step.act?.(coach, to)
      if (step.recorded) recorded.push(step.recorded)
      if (step.warns) notices.push(step.warns)
    }
  } catch (error) {
    if (!(error instanceof Refused)) throw error
    notices.push(error.message)
  }
  if (failed && skipped.length > 0) notices.push(...failed, '次の行は記録していません。', ...skipped)
  return {
    notice: [...(recorded.length > 0 ? [`${RECORDED}${recorded.join('、')}。`] : []), ...notices],
    place: steps.find(({ next }) => next)?.next ?? screen.place,
  }
}

export function render({ notice, place }: Turn, view: View): string {
  const screen = screenAt(place, view)
  const blocks = [notice, ...screen.text, screen.form, [`宛先: ${addressOf(screen)}`]]
  return `${blocks
    .filter((block) => block.length > 0)
    .map((block) => block.join('\n'))
    .join('\n\n')}\n`
}
