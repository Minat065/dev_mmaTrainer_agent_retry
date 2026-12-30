import type { Snapshot } from './coach.ts'
import { inForce, newId, sessionsToReport, undecidedCount } from './domain.ts'
import type { ActiveStop, Condition, DayPlan, DayRecord, Decision, Instruction, Outcome, Result, SessionToDo } from './domain.ts'
import { RESULT_LABEL } from './draft-rules.ts'
import type { RowError, SessionRow, SettingsValues } from './forms.ts'
import { Html, html } from './html.ts'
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
import type { ConsultTopic, ConsultWeek, Fact } from './presentation.ts'
import { WEEKDAYS, dayLabel, mondayOf, stampLabel, timeLabel } from './time.ts'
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

const problem = (message: string | null | undefined, id = 'problem'): Html | null =>
  message ? html`<p class="problem" id="${id}" role="alert">${message}</p>` : null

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

function stoppedBlock(stop: ActiveStop, snapshot: Snapshot): Html {
  const halt = html`<section class="halt">
<h1>今日の練習は中止</h1>
<p class="lead">${STOP_ADVICE[stop.kind]}</p>
<p>${stoppedSince(stop)}</p>
</section>`
  if (stop.kind === 'head') {
    return html`${halt}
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
  return html`${halt}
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
  const { today, state, settings } = snapshot
  const { day, yesterday, previous, instruction, main, asksYesterday } = todayOf(snapshot)
  const evening = extras.evening ?? null

  const blocks: Html[] = []
  switch (main.kind) {
    case 'stopped':
      blocks.push(stoppedBlock(main.stop, snapshot))
      if (main.reports) blocks.push(html`<section><h2>止める前にした練習</h2>${eveningForm(today, day, evening)}</section>`)
      break
    case 'waiting':
      blocks.push(html`<section class="plan"><h1>今日のプランは ${timeLabel(settings.morning)} に届きます</h1></section>`)
      break
    case 'undecided':
      blocks.push(main.decidable ? planBlock({ kind: 'undecided', reason: '' }, 'h1') : nothingToDecideToday())
      if (main.asks) blocks.push(html`<section><h2>今日の体調は？</h2>${everyCondition(today)}</section>`)
      break
    case 'recorded':
      blocks.push(html`<section class="plan"><h1>今日の結果を記録しました</h1>
${resultList(main.evening)}
${
  main.tomorrowPlanned
    ? html`<p>次のプランは、明日 ${timeLabel(settings.morning)} に届きます。</p>`
    : html`<p>明日の計画は、まだ決まっていません。</p><p><a class="button" href="/consult">相談で決める</a></p>`
}
<details${evening?.date === today ? html` open` : ''}><summary>結果を直す</summary>${eveningForm(today, day, evening)}</details></section>`)
      break
    case 'evening':
      blocks.push(html`<section class="plan"><h1>今日の練習は、できましたか？</h1>${eveningForm(today, day, evening)}</section>`)
      break
    case 'plan':
      if (main.asks) blocks.push(html`<section class="ask"><h1>今日の体調は？</h1>${everyCondition(today)}</section>`)
      blocks.push(planBlock(main.instruction, main.asks ? 'h2' : 'h1'))
      break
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
<p class="lead">${HEAD_REPORT_ADVICE}</p>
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

const outcomeText = (outcome: Outcome): Html =>
  outcome.kind === 'reported' ? resultList(outcome) : html`<p>${outcomeLabel(outcome)}</p>`

function factsBlock({ factsHeading, facts }: ConsultWeek): Html {
  if (facts.length === 0) return html`<section><h2>${factsHeading}</h2><p>記録はまだありません。</p></section>`
  return html`<section>
<h2>${factsHeading}</h2>
<p class="tally">${tally(facts)}</p>
<details><summary>日ごとに見る</summary>${factList(facts)}</details>
</section>`
}

const factList = (facts: Fact[]): Html =>
  html`<ul class="facts">${facts.map(({ date, outcome }) => html`<li><p class="date">${dayLabel(date)}</p><div>${outcomeText(outcome)}</div></li>`)}</ul>`

const seal = (state: Decision['state']): Html => html`<span class="seal ${state}">${DECISION_LABEL[state]}</span>`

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

function topicCard({ topic, open, heldBefore }: ConsultTopic, weekStart: DateStr, typed: TopicDraft | null): Html {
  const { id, title, proposal, decision } = topic
  const action = `/consult/topic/${weekStart}/${encodeURIComponent(id)}`
  const field = `topic-${id}`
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
  const { today, drafting, state } = snapshot
  const { open, chosen } = consultOf(snapshot, extras.weekStart ?? null)
  const page = { title: '相談', tab: 'consult', snapshot, refresh: drafting.length > 0 } as const

  const drafts = drafting.map(
    (weekStart) =>
      html`<p class="notice">${weekName(weekStart, today)}の案を起案中です。できると、この画面に出ます。</p>`,
  )
  if (!chosen) {
    const body = drafting.length > 0
      ? html`<h1>案を起案中です</h1><p>できると、この画面に出ます。ほかの画面に移っても構いません。</p>`
      : html`<h1>相談の用意は、まだありません</h1><p>${WEEKDAYS[snapshot.settings.consult.weekday]}曜 ${timeLabel(snapshot.settings.consult.time)} に用意します。</p>`
    return layout({ ...page, path: '/consult' }, html`${problem(extras.problem)}<section class="plan">${body}</section>`)
  }

  const { week, name, count, undecidedDays, undecidedTopics, resting, held, days, topics } = chosen
  const { weekStart } = week
  return layout(
    { ...page, path: `/consult?week=${weekStart}`, unsaved: Boolean(extras.topic) },
    html`${problem(extras.problem)}
${
  open.length > 1
    ? html`<nav class="weeks" aria-label="週">${open.map(
        (other) =>
          html`<a href="/consult?week=${other.week.weekStart}"${other.week === week ? html` aria-current="page"` : ''}>${other.name}${other.count > 0 ? html` <span class="count">${other.count}</span>` : ''}</a>`,
      )}</nav>`
    : ''
}
<section class="plan">
<p class="eyebrow">${name}の相談 ${weekRange(weekStart)}</p>
<h1>${count > 0 ? `決めていないことが ${count} 件` : 'この週は決まりました'}</h1>
${undecidedTopics > 0 && undecidedDays > 0 ? html`<p>議題 ${undecidedTopics} 件、日ごとの計画 ${undecidedDays} 日です。</p>` : ''}
${held > 0 ? html`<p>保留の日が ${held} 日あります。決めるまで、その日の指示は届きません。</p>` : ''}
${state.stop ? html`<p class="notice">今は練習を止めています。${state.stop.kind === 'head' ? '医師の許可を記録すると、今日から先の日は草案に戻ります。' : '決めた計画は、止めている間は届きません。'}</p>` : ''}
${week.notice ? html`<p class="notice">${week.notice}</p>` : ''}
${drafts}
</section>
${factsBlock(chosen)}
${
  topics.length > 0
    ? html`<section><h2>議題</h2>
<p class="quiet">議題を採用しても、日ごとの計画は変わりません。計画は、それぞれの日の「修正」で変えます。</p>
${topics.map((entry) => topicCard(entry, weekStart, extras.topic?.id === entry.topic.id ? extras.topic : null))}</section>`
    : ''
}
<section><h2>日ごとの計画</h2>
<p class="quiet">採用か修正をした日だけが、選手に届きます。</p>
${days.map(dayCard)}
${
  undecidedDays > 0
    ? html`<form method="post" action="/consult/adopt" class="adopt">
<input type="hidden" name="week" value="${weekStart}">
<button class="primary">残りの ${undecidedDays} 日をまとめて採用する</button>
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
  const facts = recentFacts(snapshot)
  const starts = [...new Set(facts.map(({ date }) => mondayOf(date)))]
  return layout(
    { title: '記録', path: '/records', tab: 'records', snapshot },
    html`<section class="plan"><h1>直近 4 週間の記録</h1>
<p>${facts.length > 0 ? RECORDS_NOTE : '記録はまだありません。'}</p></section>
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
