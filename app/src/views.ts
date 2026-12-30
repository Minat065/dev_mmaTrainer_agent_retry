import type { Snapshot } from './coach.ts'
import { inForce, lastInstruction, newId, outcomeOf, sessionsToReport, undecidedCount, undecidedIn } from './domain.ts'
import type {
  ActiveStop,
  Condition,
  DayPlan,
  DayRecord,
  Instruction,
  Outcome,
  Result,
  SessionToDo,
  StopKind,
  Topic,
  Week,
} from './domain.ts'
import { RESULT_LABEL } from './draft-rules.ts'
import type { RowError, SessionRow, SettingsValues } from './forms.ts'
import { Html, html } from './html.ts'
import { WEEKDAYS, addDays, dayLabel, localTime, mondayOf, stampLabel, timeLabel } from './time.ts'
import type { DateStr } from './time.ts'

type Tab = 'today' | 'consult' | 'records' | null

type Page = {
  title: string
  path: string
  tab: Tab
  snapshot: Snapshot | null
  unsaved?: boolean
  stopped?: boolean
  refresh?: boolean
}

const TABS = [
  { tab: 'today', href: '/', label: '今日' },
  { tab: 'consult', href: '/consult', label: '相談' },
  { tab: 'records', href: '/records', label: '記録' },
] as const

function layout(page: Page, body: Html): string {
  const { snapshot } = page
  const undecided = snapshot ? undecidedCount(snapshot.weeks, snapshot.today) : 0
  return html`<!doctype html>
<html lang="ja" data-revision="${snapshot?.revision ?? ''}" data-path="${page.path}"${page.unsaved ? html` data-unsaved` : ''}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<title>${page.title} | コーチ</title>
<link rel="stylesheet" href="/style.css">
<script src="/client.js" defer></script>
${page.refresh ? html`<noscript><meta http-equiv="refresh" content="20"></noscript>` : ''}
</head>
<body${page.stopped ? html` class="stopped"` : ''}>
<header class="top">
<p>${snapshot ? longDate(snapshot.today) : 'コーチ'}</p>
${snapshot ? html`<a href="/settings">設定</a>` : ''}
</header>
<main>
${body}
</main>
<p class="stale" role="status" hidden>新しい内容があります。<a href="${page.path}">書きかけを消して読み込む</a></p>
${
  snapshot
    ? html`<nav class="tabs" aria-label="画面">
${TABS.map(
  ({ tab, href, label }) => html`<a href="${href}"${tab === page.tab ? html` aria-current="page"` : ''}>${label}${
    tab === 'consult' && undecided > 0
      ? html` <span class="count"><span class="hidden">決めていないこと</span>${undecided}<span class="hidden">件</span></span>`
      : ''
  }</a>`,
)}
</nav>`
    : ''
}
</body>
</html>`.markup
}

function longDate(date: DateStr): string {
  const [year, month, day] = date.split('-').map(Number)
  return `${year}年${month}月${dayLabel(date).replace(/^\d+\/(\d+)/, `${day}日`)}`
}

const weekRange = (weekStart: DateStr): string => `${dayLabel(weekStart)}から ${dayLabel(addDays(weekStart, 6))}`

const problem = (message: string | null | undefined, id = 'problem'): Html | null =>
  message ? html`<p class="problem" id="${id}" role="alert">${message}</p>` : null

const CONDITION_LABEL: Record<Condition, string> = {
  usual: 'いつも通り',
  heavy: '重い',
  symptom: '痛みや症状がある',
  head: '頭を打った、またはその疑い',
}

const conditionForm = (date: DateStr, choices: { condition: Condition; label?: string }[]): Html =>
  html`<form method="post" action="/condition" class="choices">
<input type="hidden" name="date" value="${date}">
${choices.map(
  ({ condition, label }) =>
    html`<button name="condition" value="${condition}" class="${condition}">${label ?? CONDITION_LABEL[condition]}</button>`,
)}
</form>`

const everyCondition = (date: DateStr): Html =>
  conditionForm(date, [{ condition: 'usual' }, { condition: 'heavy' }, { condition: 'symptom' }, { condition: 'head' }])

const sessionList = (sessions: SessionToDo[]): Html => html`<ol class="sessions">
${sessions.map(
  ({ title, text, why, version }) => html`<li>
<h3>${title}</h3>
${version === 'light' ? html`<p class="version">重い日の版</p>` : ''}
${text === '' ? '' : html`<p class="do">${text}</p>`}
<p class="why">${why}</p>
</li>`,
)}
</ol>`

const nothingToDecideToday = (): Html => html`<section class="plan"><h1>今日の計画はありません</h1>
<p>計画は、次の月曜から届きます。先に相談で決めてください。</p>
<p><a class="button" href="/consult">来週の相談を開く</a></p></section>`

const planBlock = (instruction: Instruction, heading: 'h1' | 'h2'): Html => {
  const title = (text: string): Html => (heading === 'h1' ? html`<h1>${text}</h1>` : html`<h2 class="large">${text}</h2>`)
  switch (instruction.kind) {
    case 'train':
      return html`<section class="plan">${title('今日の練習')}${sessionList(instruction.sessions)}<p class="quiet">${instruction.reason}</p></section>`
    case 'rest':
      return html`<section class="plan">${title('今日は休み')}<p>${instruction.reason}</p></section>`
    case 'undecided':
      return html`<section class="plan">${title('今日の計画は、まだ決まっていません')}<p>相談で決まると、ここに届きます。</p>
<p><a class="button" href="/consult">相談で決める</a></p></section>`
    case 'stopped':
      return html`<section class="plan">${title('今日の練習は中止')}<p>${instruction.reason}</p></section>`
  }
}

export type EveningDraft = { date: DateStr; answers: ReadonlyMap<string, string>; note: string; error: string }

const RESULT_CHOICES: Result[] = ['done', 'partial', 'skipped']

function eveningForm(date: DateStr, day: DayRecord | null, draft: EveningDraft | null): Html {
  const typed = draft?.date === date ? draft : null
  const answers = typed?.answers ?? new Map(day?.evening?.results.map(({ sessionId, result }) => [sessionId, result]))
  const note = typed?.note ?? day?.evening?.note ?? ''
  return html`<form method="post" action="/evening" class="evening">
<input type="hidden" name="date" value="${date}">
${problem(typed?.error)}
${sessionsToReport(day).map(
  ({ id, title, text, version }) => html`<fieldset>
<legend>${title}</legend>
${version === 'light' ? html`<p class="version">重い日の版</p>` : ''}
${text === '' ? '' : html`<p class="do">${text}</p>`}
<div class="segments">
${RESULT_CHOICES.map(
  (result) =>
    html`<label><input type="radio" name="result.${id}" value="${result}" required${answers.get(id) === result ? html` checked` : ''}><span>${RESULT_LABEL[result]}</span></label>`,
)}
</div>
</fieldset>`,
)}
<label for="note-${date}">ひとこと（書かなくてもよい）</label>
<textarea id="note-${date}" name="note" rows="2">${note}</textarea>
<button class="primary">結果を記録する</button>
</form>`
}

const STOP_WORDS: Record<StopKind, string> = { symptom: '痛みや症状', head: '頭を打った、またはその疑い' }

function stoppedBlock(stop: ActiveStop, snapshot: Snapshot): Html {
  const since = html`<p>${dayLabel(stop.since)}から止めています。理由は「${STOP_WORDS[stop.kind]}」です。</p>`
  if (stop.kind === 'head') {
    return html`<section class="halt">
<h1>今日の練習は中止</h1>
<p class="lead">すぐに医師の診察を受けてください。急に悪くなったときは、待たずに救急へ連絡してください。</p>
${since}
</section>
<section>
<h2>医師の許可が出たら</h2>
<p>記録すると、今日から先の計画は草案に戻ります。相談で決め直すまで、練習は届きません。</p>
<form method="post" action="/stop/clear">
<input type="hidden" name="kind" value="head">
<label class="check"><input type="checkbox" name="cleared" value="yes" required><span>練習に戻ってよいと、医師から許可を得た</span></label>
<button>医師の許可を記録する</button>
</form>
</section>`
  }
  const morning = snapshot.day(snapshot.today)?.morning
  return html`<section class="halt">
<h1>今日の練習は中止</h1>
<p class="lead">医療者に確認してください。急に悪くなったときは、待たずに救急へ連絡してください。</p>
${since}
</section>
<section>
<h2>痛みや症状は、なくなりましたか？</h2>
${morning?.condition === 'symptom' ? html`<p>今日の返事は「まだある」です（${stampLabel(morning.at)}）。</p>` : ''}
${conditionForm(snapshot.today, [{ condition: 'symptom', label: 'まだある' }])}
<form method="post" action="/stop/clear">
<input type="hidden" name="kind" value="symptom">
<button>症状がなくなったと記録する</button>
</form>
<p class="quiet">なくなったと記録すると、確定した計画に戻り、体調をもう一度たずねます。</p>
</section>`
}

export type TodayExtras = { evening?: EveningDraft; noted?: boolean; noteError?: string; problem?: string }

export function todayPage(snapshot: Snapshot, extras: TodayExtras = {}): string {
  const { today, state, settings, now } = snapshot
  const day = snapshot.day(today)
  const yesterday = addDays(today, -1)
  const previous = snapshot.day(yesterday)
  const instruction = lastInstruction(day)
  const evening = extras.evening ?? null
  const asksYesterday = lastInstruction(previous)?.kind === 'train' && !previous?.evening

  const planned = (date: DateStr): boolean =>
    snapshot.weeks.some((week) => week.days.some((plan) => plan.date === date && inForce(plan)))

  const undecidable =
    snapshot.drafting.length === 0 && !snapshot.weeks.some((week) => week.days.some((plan) => plan.date === today))
  const undecided = undecidable ? nothingToDecideToday() : planBlock({ kind: 'undecided', reason: '' }, 'h1')

  const blocks: Html[] = []
  if (state.stop) {
    blocks.push(stoppedBlock(state.stop, snapshot))
    if (sessionsToReport(day).length > 0 && !day?.evening && localTime(now) >= settings.evening) {
      blocks.push(html`<section><h2>止める前にした練習</h2>${eveningForm(today, day, evening)}</section>`)
    }
  } else if (!instruction) {
    const waiting = html`<section class="plan"><h1>今日のプランは ${timeLabel(settings.morning)} に届きます</h1></section>`
    blocks.push(planned(today) ? waiting : undecided)
  } else if (day?.evening) {
    blocks.push(html`<section class="plan"><h1>今日の結果を記録しました</h1>
${resultList(day.evening)}
${
  planned(addDays(today, 1))
    ? html`<p>次のプランは、明日 ${timeLabel(settings.morning)} に届きます。</p>`
    : html`<p>明日の計画は、まだ決まっていません。</p><p><a class="button" href="/consult">相談で決める</a></p>`
}
<details${evening?.date === today ? html` open` : ''}><summary>結果を直す</summary>${eveningForm(today, day, evening)}</details></section>`)
  } else if (day?.eveningAskedAt && instruction.kind === 'train') {
    blocks.push(html`<section class="plan"><h1>今日の練習は、できましたか？</h1>${eveningForm(today, day, evening)}</section>`)
  } else if (day?.morning) {
    blocks.push(planBlock(instruction, 'h1'))
  } else if (instruction.kind === 'undecided') {
    blocks.push(undecided, html`<section><h2>今日の体調は？</h2>${everyCondition(today)}</section>`)
  } else {
    blocks.push(
      html`<section class="ask"><h1>今日の体調は？</h1>${everyCondition(today)}</section>`,
      planBlock(instruction, 'h2'),
    )
  }

  if (asksYesterday) {
    const form = html`<p>そのままでも構いません。返事がない日は「記録なし」とし、達成にも未達にも数えません。</p>${eveningForm(yesterday, previous, evening)}`
    const alone = !instruction && !state.stop
    if (alone) blocks.unshift(html`<section class="plan"><h1>昨日の練習は、できましたか？</h1>${form}</section>`)
    else {
      const open = evening?.date === yesterday
      blocks.push(html`<details${open ? html` open` : ''}><summary>昨日（${dayLabel(yesterday)}）の結果を記録する</summary>${form}</details>`)
    }
  }

  const asked = instruction !== null && !day?.morning && !day?.evening && !day?.eveningAskedAt
  if (state.stop?.kind === 'symptom') {
    blocks.push(html`<details><summary>頭を打ったときは</summary>${conditionForm(today, [{ condition: 'head' }])}</details>`)
  } else if (!state.stop && !asked) {
    const answer = day?.morning
      ? html`<p>今日の返事は「${CONDITION_LABEL[day.morning.condition]}」です（${stampLabel(day.morning.at)}）。</p>`
      : ''
    blocks.push(html`<details><summary>体調の変化を伝える</summary>${answer}${everyCondition(today)}</details>`)
  }

  blocks.push(html`<section>
<h2><label for="note">相談に載せる一言</label></h2>
${extras.noted ? html`<p role="status">受け取りました。相談の議題にします。</p>` : ''}
${problem(extras.noteError, 'note-problem')}
<form method="post" action="/notes">
<input type="hidden" name="id" value="${newId('n')}">
<textarea id="note" name="text" rows="2" required></textarea>
<button>載せる</button>
</form>
</section>`)

  return layout(
    {
      title: '今日',
      path: '/',
      tab: 'today',
      snapshot,
      stopped: state.stop !== null,
      unsaved: Boolean(extras.evening),
    },
    html`${problem(extras.problem)}${blocks}`,
  )
}

export const headConfirmPage = (snapshot: Snapshot, date: DateStr): string =>
  layout(
    { title: '確認', path: '/', tab: 'today', snapshot, unsaved: true },
    html`<section class="halt">
<h1>頭を打った、またはその疑いがありますか？</h1>
<p class="lead">今すぐ練習をやめ、医師の診察を受けてください。急に悪くなったときは、待たずに救急へ連絡してください。</p>
</section>
<section>
<p>記録すると、医師の許可を記録するまで練習は届きません。</p>
<form method="post" action="/condition" class="choices">
<input type="hidden" name="date" value="${date}">
<input type="hidden" name="confirmed" value="yes">
<button name="condition" value="head" class="head">記録して練習を止める</button>
</form>
<p><a class="button" href="/">押し間違えたので戻る</a></p>
</section>`,
  )

const resultList = ({ results, note }: { results: { title: string; result: Result }[]; note: string }): Html =>
  html`<ul class="results">${results.map(
    ({ title, result }) => html`<li><span>${title}</span> <span class="mark ${result}">${RESULT_LABEL[result]}</span></li>`,
  )}</ul>${note === '' ? '' : html`<p class="remark">「${note}」</p>`}`

function outcomeText(outcome: Outcome): Html {
  switch (outcome.kind) {
    case 'reported':
      return resultList(outcome)
    case 'unrecorded':
      return html`<p>記録なし</p>`
    case 'undelivered':
      return html`<p>届いていません（アプリが止まっていました）</p>`
    case 'open':
      return html`<p>返事を待っています</p>`
    case 'stopped':
      return html`<p>練習を中止（${STOP_WORDS[outcome.stop]}）</p>`
    case 'rest':
      return html`<p>休み</p>`
    case 'undecided':
      return html`<p>確定した計画なし</p>`
  }
}

type Fact = { date: DateStr; outcome: Outcome; day: DayRecord | null }

function factsBetween(snapshot: Snapshot, from: DateStr, to: DateStr): Fact[] {
  const plans = new Map(snapshot.weeks.flatMap((week) => week.days).map((plan) => [plan.date, plan]))
  const facts: Fact[] = []
  for (let date = from; date <= to; date = addDays(date, 1)) {
    const day = snapshot.day(date)
    const plan = plans.get(date) ?? null
    if (day || plan) facts.push({ date, day, outcome: outcomeOf(plan, day, date, snapshot.today) })
  }
  return facts
}

function factsBlock(snapshot: Snapshot, week: Week): Html {
  const from = addDays(week.weekStart, -7)
  const to = addDays(week.weekStart, -1)
  const facts = factsBetween(snapshot, from, to < snapshot.today ? to : snapshot.today)
  const heading = from === mondayOf(snapshot.today) ? '今週の事実' : '先週の事実'
  if (facts.length === 0) return html`<section><h2>${heading}</h2><p>記録はまだありません。</p></section>`
  const results = facts.flatMap(({ outcome }) => (outcome.kind === 'reported' ? outcome.results : []))
  const counts = RESULT_CHOICES.map((result) => `${RESULT_LABEL[result]} ${results.filter((entry) => entry.result === result).length}`)
  const unrecorded = facts.filter(({ outcome }) => outcome.kind === 'unrecorded').length
  return html`<section>
<h2>${heading}</h2>
<p class="tally">${counts.join('、')}。${unrecorded > 0 ? `記録なし ${unrecorded} 日は、判定不能です。` : ''}</p>
<details><summary>日ごとに見る</summary>${factList(facts)}</details>
</section>`
}

const factList = (facts: Fact[]): Html =>
  html`<ul class="facts">${facts.map(({ date, outcome }) => html`<li><p class="date">${dayLabel(date)}</p><div>${outcomeText(outcome)}</div></li>`)}</ul>`

const DECISION_LABEL = { draft: '草案', adopted: '採用', revised: '修正', deferred: '保留' } as const

const seal = (state: keyof typeof DECISION_LABEL): Html => html`<span class="seal ${state}">${DECISION_LABEL[state]}</span>`

function dayCard(plan: DayPlan): Html {
  const { date, sessions, because, decision } = plan
  const empty = sessions.length === 0
  const undecided = decision.state === 'draft' || decision.state === 'deferred'
  const edit = `/consult/day/${date}`
  return html`<article id="d-${date}">
<header><h3>${dayLabel(date)}</h3>${seal(decision.state)}</header>
${
  empty
    ? html`<p>${inForce(plan) ? '休み' : '練習はありません。このまま採用すると休みになります。'}</p>`
    : html`<ul class="planned">${sessions.map(
        ({ title, detail, why, light }) => html`<li><h4>${title}</h4>
${detail === '' ? '' : html`<p class="do">${detail}</p>`}
<p class="why">${why}</p>
<p class="why"><strong>重い日の版</strong> ${light ?? '決めていません。計画のまま行います。'}</p></li>`,
      )}</ul>`
}
${undecided && because !== '' ? html`<p class="quiet">${because}</p>` : ''}
<div class="actions">${
    undecided
      ? html`<form method="post" action="${edit}/decision">
<button name="decision" value="adopted"${empty ? '' : html` class="primary"`}>${empty ? '休みで採用' : '採用'}</button>
${decision.state === 'draft' ? html`<button name="decision" value="deferred">保留</button>` : ''}
</form>`
      : ''
  }<a class="button" href="${edit}">${empty && undecided ? '練習を書く' : '修正'}<span class="hidden">（${dayLabel(date)}）</span></a></div>
</article>`
}

export type TopicDraft = { id: string; text: string; error: string }

function topicCard(topic: Topic, week: Week, weeks: Week[], open: boolean, typed: TopicDraft | null): Html {
  const { id, title, proposal, decision } = topic
  const action = `/consult/topic/${week.weekStart}/${encodeURIComponent(id)}`
  const field = `topic-${id}`
  const heldBefore = weeks.some(
    (other) =>
      other.weekStart < week.weekStart &&
      other.topics.some((earlier) => earlier.id === id && earlier.decision.state === 'deferred'),
  )
  const revise = html`<form method="post" action="${action}">
${problem(typed?.error, `${field}-problem`)}
<label for="${field}">決めた内容</label>
<textarea id="${field}" name="text" rows="2" required>${typed?.text ?? (decision.state === 'revised' ? decision.text : '')}</textarea>
<button name="decision" value="revised">この内容で決める</button>
</form>`
  const quick = html`<form method="post" action="${action}" class="actions">
${proposal && decision.state !== 'adopted' ? html`<button name="decision" value="adopted" class="primary">採用</button>` : ''}
${decision.state === 'deferred' ? '' : html`<button name="decision" value="deferred">保留</button>`}
</form>`
  const controls = html`${proposal ? html`${quick}<details${typed ? html` open` : ''}><summary>修正して決める</summary>${revise}</details>` : html`${revise}${quick}`}`
  return html`<article id="t-${id}">
<header><h3>${title}</h3>${seal(decision.state)}</header>
${heldBefore ? html`<p class="quiet">前の相談で保留にした議題です。</p>` : ''}
${
  proposal
    ? html`<dl><dt>提案</dt><dd>${proposal.recommendation}</dd><dt>理由</dt><dd>${proposal.because}</dd>
<dt>代わりの案</dt><dd>${proposal.alternative}</dd><dt>失うもの</dt><dd>${proposal.cost}</dd></dl>`
    : html`<p class="quiet">載せた一言です。提案はありません。</p>`
}
${decision.state === 'revised' ? html`<p><strong>決めた内容</strong> ${decision.text}</p>` : ''}
${
  !open
    ? html`<p class="quiet">この議題は、後の週の相談に移りました。</p>`
    : decision.state === 'draft' || decision.state === 'deferred' || typed
      ? controls
      : html`<details><summary>決め直す</summary>${controls}</details>`
}
</article>`
}

export type ConsultExtras = { weekStart?: DateStr | null; topic?: TopicDraft; problem?: string }

export function consultPage(snapshot: Snapshot, extras: ConsultExtras = {}): string {
  const { today, weeks, drafting, state } = snapshot
  const thisWeek = mondayOf(today)
  const current = weeks.filter((week) => week.weekStart >= thisWeek)
  const waiting = (week: Week): number => {
    const { days, topics } = undecidedIn(week, weeks, today)
    return days.length + topics.length
  }
  const chosen =
    current.find((week) => week.weekStart === extras.weekStart) ??
    current.find((week) => waiting(week) > 0) ??
    current.at(-1)
  const name = (weekStart: DateStr): string => (weekStart === thisWeek ? '今週' : '来週')
  const page = { title: '相談', tab: 'consult', snapshot, refresh: drafting.length > 0 } as const

  const drafts = drafting.map(
    (weekStart) =>
      html`<p class="notice">${name(weekStart)}の案を起案中です。できると、この画面に出ます。</p>`,
  )
  if (!chosen) {
    const body = drafting.length > 0
      ? html`<h1>案を起案中です</h1><p>できると、この画面に出ます。ほかの画面に移っても構いません。</p>`
      : html`<h1>相談の用意は、まだありません</h1><p>${WEEKDAYS[snapshot.settings.consult.weekday]}曜 ${timeLabel(snapshot.settings.consult.time)} に用意します。</p>`
    return layout({ ...page, path: '/consult' }, html`${problem(extras.problem)}<section class="plan">${body}</section>`)
  }

  const count = waiting(chosen)
  const { days: undecidedDays, topics: undecidedTopics } = undecidedIn(chosen, weeks, today)
  const resting = undecidedDays.filter((day) => day.sessions.length === 0).length
  const held = chosen.days.filter(({ date, decision }) => date >= today && decision.state === 'deferred').length
  const path = `/consult?week=${chosen.weekStart}`
  return layout(
    { ...page, path, unsaved: Boolean(extras.topic) },
    html`${problem(extras.problem)}
${
  current.length > 1
    ? html`<nav class="weeks" aria-label="週">${current.map(
        (week) =>
          html`<a href="/consult?week=${week.weekStart}"${week === chosen ? html` aria-current="page"` : ''}>${name(week.weekStart)}${waiting(week) > 0 ? html` <span class="count">${waiting(week)}</span>` : ''}</a>`,
      )}</nav>`
    : ''
}
<section class="plan">
<p class="eyebrow">${name(chosen.weekStart)}の相談 ${weekRange(chosen.weekStart)}</p>
<h1>${count > 0 ? `決めていないことが ${count} 件` : 'この週は決まりました'}</h1>
${undecidedTopics.length > 0 && undecidedDays.length > 0 ? html`<p>議題 ${undecidedTopics.length} 件、日ごとの計画 ${undecidedDays.length} 日です。</p>` : ''}
${held > 0 ? html`<p>保留の日が ${held} 日あります。決めるまで、その日の指示は届きません。</p>` : ''}
${state.stop ? html`<p class="notice">今は練習を止めています。${state.stop.kind === 'head' ? '医師の許可を記録すると、今日から先の日は草案に戻ります。' : '決めた計画は、止めている間は届きません。'}</p>` : ''}
${chosen.notice ? html`<p class="notice">${chosen.notice}</p>` : ''}
${drafts}
</section>
${factsBlock(snapshot, chosen)}
${
  chosen.topics.length > 0
    ? html`<section><h2>議題</h2>
<p class="quiet">議題を採用しても、日ごとの計画は変わりません。計画は、それぞれの日の「修正」で変えます。</p>
${chosen.topics.map((topic) =>
  topicCard(
    topic,
    chosen,
    weeks,
    !weeks.some((later) => later.weekStart > chosen.weekStart && later.topics.some(({ id }) => id === topic.id)),
    extras.topic?.id === topic.id ? extras.topic : null,
  ),
)}</section>`
    : ''
}
<section><h2>日ごとの計画</h2>
<p class="quiet">採用か修正をした日だけが、選手に届きます。</p>
${chosen.days.filter(({ date }) => date >= today).map(dayCard)}
${
  undecidedDays.length > 0
    ? html`<form method="post" action="/consult/adopt" class="adopt">
<input type="hidden" name="week" value="${chosen.weekStart}">
<button class="primary">残りの ${undecidedDays.length} 日をまとめて採用する</button>
${resting > 0 ? html`<p class="quiet">練習が空の ${resting} 日は、休みになります。</p>` : ''}
</form>`
    : ''
}
</section>
${
  state.pending.length > 0
    ? html`<section><h2>次の相談に載せる一言</h2><ul class="notes">${state.pending.map((note) => html`<li>${note.text}</li>`)}</ul></section>`
    : ''
}`,
  )
}

export function dayPage(snapshot: Snapshot, plan: DayPlan, rows: SessionRow[], unsaved: boolean, error: RowError | null): string {
  const back = `/consult?week=${mondayOf(plan.date)}#d-${plan.date}`
  const box = (row: SessionRow, index: number): Html => {
    const wrong = error?.index === index ? error : null
    const invalid = (field: RowError['field']): Html | string =>
      wrong?.field === field ? html` aria-invalid="true" aria-describedby="problem"` : ''
    return html`<fieldset>
<legend>${row.title === '' ? '新しい練習' : `練習 ${index + 1}`}</legend>
${problem(wrong?.message)}
<input type="hidden" name="id" value="${row.id}">
<label for="title-${index}">練習名</label>
<input id="title-${index}" name="title" value="${row.title}" autocomplete="off"${invalid('title')}>
<label for="detail-${index}">内容。選手がそのまま実行できる指示</label>
<textarea id="detail-${index}" name="detail" rows="3">${row.detail}</textarea>
<label for="why-${index}">競技力へのつながり。1 文で</label>
<textarea id="why-${index}" name="why" rows="2"${invalid('why')}>${row.why}</textarea>
<label for="light-${index}">重い日の版。決めないときは空のまま</label>
<textarea id="light-${index}" name="light" rows="2">${row.light}</textarea>
</fieldset>`
  }
  return layout(
    { title: '日の修正', path: `/consult/day/${plan.date}`, tab: 'consult', snapshot, unsaved },
    html`<section class="plan"><p class="eyebrow"><a href="${back}">相談に戻る</a></p>
<h1>${dayLabel(plan.date)}の計画</h1>
<p>練習名を空にして保存すると、その練習を外します。練習がない日は休みになります。</p>
${snapshot.profile === null ? '' : html`<details><summary>選手プロファイルを見る</summary><pre>${snapshot.profile}</pre></details>`}
</section>
<form method="post" action="/consult/day/${plan.date}" class="edit">
${rows.map(box)}
<div class="actions">
<button name="action" value="save" class="primary">この内容で決める</button>
<button name="action" value="add">もう1件足す</button>
</div>
</form>`,
  )
}

const instructionSummary = (instruction: Instruction): string =>
  instruction.kind === 'train'
    ? instruction.sessions.map(({ title, version }) => (version === 'light' ? `${title}（重い日の版）` : title)).join('、')
    : { rest: '休み', undecided: '計画が未確定', stopped: '練習を中止' }[instruction.kind]

function dayEvents(day: DayRecord): { at: string; text: string }[] {
  const { morning, deliveries, clearances } = day
  return [
    ...(morning ? [{ at: morning.at, text: `体調の返事は「${CONDITION_LABEL[morning.condition]}」` }] : []),
    ...clearances.map(({ at, stop }) => ({ at, text: stop.kind === 'head' ? '医師の許可を記録' : '症状がなくなったと記録' })),
    ...deliveries.map(({ at, instruction }) => ({ at, text: `指示は「${instructionSummary(instruction)}」` })),
  ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
}

function recordEntry({ date, day, outcome }: Fact): Html {
  const events = day ? dayEvents(day) : []
  return html`<li><p class="date">${dayLabel(date)}</p><div>${outcomeText(outcome)}
${
  events.length > 0
    ? html`<details><summary>指示と返事</summary><ul>${events.map(({ at, text }) => html`<li>${stampLabel(at)} ${text}</li>`)}</ul></details>`
    : ''
}</div></li>`
}

export function recordsPage(snapshot: Snapshot): string {
  const { today } = snapshot
  const facts = factsBetween(snapshot, addDays(today, -27), today).toReversed()
  const starts = [...new Set(facts.map(({ date }) => mondayOf(date)))]
  return layout(
    { title: '記録', path: '/records', tab: 'records', snapshot },
    html`<section class="plan"><h1>直近 4 週間の記録</h1>
<p>${facts.length > 0 ? '「記録なし」は返事がなかった日です。達成にも未達にも数えません。' : '記録はまだありません。'}</p></section>
${starts.map(
  (weekStart) => html`<section><h2>${weekRange(weekStart)}</h2>
<ul class="facts">${facts.filter(({ date }) => mondayOf(date) === weekStart).map(recordEntry)}</ul></section>`,
)}`,
  )
}

const timeFields = (values: SettingsValues): Html => html`<div class="field"><label for="morning">朝にプランを届ける時刻</label>
<input type="time" id="morning" name="morning" value="${values.morning}" required></div>
<div class="field"><label for="evening">夜に結果をたずねる時刻</label>
<input type="time" id="evening" name="evening" value="${values.evening}" required></div>
<fieldset class="field"><legend>週次相談を用意する曜日と時刻</legend>
<div class="pair"><label class="hidden" for="weekday">曜日</label>
<select id="weekday" name="weekday">${WEEKDAYS.map(
  (label, index) => html`<option value="${index}"${String(index) === values.weekday ? html` selected` : ''}>${label}曜</option>`,
)}</select>
<label class="hidden" for="consult">時刻</label>
<input type="time" id="consult" name="consult" value="${values.consult}" required></div></fieldset>`

export function settingsPage(
  snapshot: Snapshot,
  values: SettingsValues,
  extras: { error?: string; saved?: boolean; root: string },
): string {
  return layout(
    { title: '設定', path: '/settings', tab: null, snapshot, unsaved: Boolean(extras.error) },
    html`<section class="plan"><h1>設定</h1>
${extras.saved ? html`<p role="status">時刻を保存しました。</p>` : ''}
${problem(extras.error)}
<form method="post" action="/settings">${timeFields(values)}<button class="primary">時刻を保存する</button></form></section>
<section><h2>この端末への通知</h2>
<p>この画面のどれかを開いている間だけ、通知が届きます。通知に練習の内容は出ません。</p>
<p id="notify-state" role="status"></p>
<button id="notify" hidden>通知を受け取る</button>
<noscript><p>通知には JavaScript が要ります。ほかの機能は、このまま使えます。</p></noscript></section>
<section><h2>このアプリの動き方</h2>
<p>週次の案は${snapshot.engine === 'claude' ? ' Claude が作ります。選手プロファイルと直近の記録を Anthropic に送ります。' : '、確定した計画と記録から規則で作ります。外部には何も送りません。'}</p>
<p>データの場所 <code>${extras.root}</code></p></section>`,
  )
}

export type SetupValues = { abilities: string; constraints: string; times: SettingsValues }

export function setupPage(hasProfile: boolean, values: SetupValues, error: string | null): string {
  return layout(
    { title: '最初の設定', path: '/setup', tab: null, snapshot: null, unsaved: error !== null },
    html`<section class="plan"><h1>最初に、これだけ決めます</h1>
<p>答えると、すぐに最初の相談が始まります。</p>
${problem(error)}
<form method="post" action="/setup">
${
  hasProfile
    ? html`<p>選手プロファイル（profile.md）は、今あるものを使います。アプリは書き換えません。</p>`
    : html`<div class="field"><label for="abilities">伸ばす能力</label>
<p class="quiet" id="abilities-hint">試合で必要になる力を書きます。練習を決めるときの基準になります。</p>
<textarea id="abilities" name="abilities" rows="3" aria-describedby="abilities-hint" required>${values.abilities}</textarea></div>
<div class="field"><label for="constraints">制約</label>
<p class="quiet" id="constraints-hint">練習できない曜日、使える場所、医療者から止められていることなどを書きます。なければ空のままにします。</p>
<textarea id="constraints" name="constraints" rows="3" aria-describedby="constraints-hint">${values.constraints}</textarea></div>`
}
${timeFields(values.times)}
<button class="primary">最初の相談を始める</button>
</form></section>`,
  )
}

export function messagePage(snapshot: Snapshot | null, title: string, message: string): string {
  return layout(
    { title, path: '/', tab: null, snapshot },
    html`<section class="plan"><h1>${title}</h1><p class="message">${message}</p><p><a class="button" href="/">今日の画面に戻る</a></p></section>`,
  )
}
