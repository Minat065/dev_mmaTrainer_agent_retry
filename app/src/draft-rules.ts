import { inForce, latestTopics, outcomeOf } from './domain.ts'
import type { DayPlan, DayRecord, DraftTarget, Note, SessionResult, Topic, Week } from './domain.ts'
import { addDays, dayLabel, weekdayOf } from './time.ts'
import type { DateStr } from './time.ts'

export type DraftInput = {
  target: DraftTarget
  today: DateStr
  now: string
  weeks: Week[]
  day: (date: DateStr) => DayRecord | null
  pending: Note[]
}

export const RESULT_LABEL: Record<SessionResult['result'], string> = {
  done: 'できた',
  partial: '一部',
  skipped: 'できなかった',
}

export const noteTopic = (note: Note): Topic => ({
  id: note.id,
  title: note.text,
  proposal: null,
  decision: { state: 'draft' },
})

export function draftByRules(input: DraftInput): Week {
  const { target, weeks, pending } = input
  const earlier = weeks.filter((week) => week.weekStart < target.weekStart)
  const days = target.dates.map((date) => carryDay(date, earlier))
  const reviewedThrough = input.day(input.today)?.evening ? input.today : addDays(input.today, -1)
  const review = reviewDays(input, earlier, reviewedThrough)
  const open = openTopics(earlier)
  const found = [...missedTopics(review, days), ...unrecordedTopic(review)].map((topic) =>
    withEarlierFacts(topic, open.find(({ id }) => id === topic.id)),
  )
  const topics = [...found, ...pending.map(noteTopic), ...open]
  return {
    weekStart: target.weekStart,
    drafter: 'rules',
    notice: null,
    draftedAt: input.now,
    reviewedThrough,
    days,
    topics: topics.filter((topic, index) => topics.findIndex(({ id }) => id === topic.id) === index),
  }
}

function carryDay(date: DateStr, earlier: Week[]): DayPlan {
  const source = earlier
    .flatMap((week) => week.days)
    .filter((day) => inForce(day) && weekdayOf(day.date) === weekdayOf(date))
    .sort((a, b) => a.date.localeCompare(b.date))
    .at(-1)
  return {
    date,
    sessions: source?.sessions ?? [],
    because: source
      ? `変更を裏づける記録がないため、${dayLabel(source.date)}に確定した計画を据え置きます。`
      : 'この曜日に確定した計画が、まだありません。',
    decision: { state: 'draft' },
  }
}

type ReviewedDay = { date: DateStr; outcome: ReturnType<typeof outcomeOf> }

function reviewDays({ today, day }: DraftInput, earlier: Week[], through: DateStr): ReviewedDay[] {
  const last = earlier.at(-1)
  if (!last) return []
  const plans = new Map(earlier.flatMap((week) => week.days).map((plan) => [plan.date, plan]))
  const review: ReviewedDay[] = []
  for (let date = addDays(last.reviewedThrough, -1); date <= through; date = addDays(date, 1)) {
    const record = day(date)
    const answeredLater = record?.evening && Date.parse(record.evening.at) > Date.parse(last.draftedAt)
    if (date <= last.reviewedThrough && !answeredLater) continue
    review.push({ date, outcome: outcomeOf(plans.get(date) ?? null, record, date, today) })
  }
  return review
}

function missedTopics(review: ReviewedDay[], days: DayPlan[]): Topic[] {
  const missed = new Map<string, { title: string; facts: string[] }>()
  for (const { date, outcome } of review) {
    if (outcome.kind !== 'reported') continue
    for (const { sessionId, title, result } of outcome.results) {
      if (result === 'done') continue
      const remark = outcome.note === '' ? '' : `その日のひとことは「${outcome.note.replace(/。$/, '')}」。`
      const facts = missed.get(sessionId)?.facts ?? []
      missed.set(sessionId, { title, facts: [...facts, `${dayLabel(date)}は${RESULT_LABEL[result]}。${remark}`] })
    }
  }
  return [...missed].map(([sessionId, { title, facts }]): Topic => {
    const kept = days.some((day) => day.sessions.some((session) => session.id === sessionId))
    return {
      id: `missed-${sessionId}`,
      title: `「${title}」が計画どおりに終わらなかった`,
      decision: { state: 'draft' },
      proposal: kept
        ? {
            recommendation: '同じ内容で計画に残し、終わらなかった理由を選手に聞く。',
            because: `${facts.join('')}内容を変える根拠になる記録は、まだない。`,
            alternative: '日の「修正」で、内容を変えるか外す。',
            cost: '理由が分からないまま残すと、また終わらない可能性がある。',
          }
        : {
            recommendation: 'この週の案には入れず、終わらなかった理由を選手に聞く。',
            because: `${facts.join('')}この曜日に確定した計画に、この練習がない。`,
            alternative: '日の「修正」で、もう一度入れる。',
            cost: '入れない間、この練習で伸ばす能力は計画に入らない。',
          },
    }
  })
}

function unrecordedTopic(review: ReviewedDay[]): Topic[] {
  const dates = review.filter(({ outcome }) => outcome.kind === 'unrecorded').map(({ date }) => dayLabel(date))
  if (dates.length === 0) return []
  return [
    {
      id: 'unrecorded',
      title: `記録のない練習日が ${dates.length} 日ある`,
      decision: { state: 'draft' },
      proposal: {
        recommendation: '判定不能とし、達成にも未達にも数えない。計画は変えない。',
        because: `${dates.join('、')}は結果の返事がない。できたかどうかを記録から判断できない。`,
        alternative: '選手に聞き、分かったことを「今日」の一言に残す。',
        cost: 'この日の練習が足りていたかは、分からないまま残る。',
      },
    },
  ]
}

function withEarlierFacts(topic: Topic, earlier: Topic | undefined): Topic {
  if (!topic.proposal || !earlier?.proposal) return topic
  const because = `${topic.proposal.because}\n前の相談で決めなかった分: ${earlier.proposal.because}`
  return { ...topic, proposal: { ...topic.proposal, because } }
}

const openTopics = (earlier: Week[]): Topic[] =>
  [...latestTopics(earlier).values()]
    .map(({ topic }) => topic)
    .filter(({ decision }) => decision.state === 'draft' || decision.state === 'deferred')
    .map((topic): Topic => ({ ...topic, decision: { state: 'draft' } }))
