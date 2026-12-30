import assert from 'node:assert/strict'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Session } from '../src/domain.ts'
import { Store } from '../src/store.ts'
import { addDays } from '../src/time.ts'
import type { DateStr, TimeStr } from '../src/time.ts'
import { MON, NEXT_MON, Phone, SUN, THU, TUE, WED, World, answers, claudeStub, session, tempDir } from './helpers.ts'

const HINT = '痛みや症状があるときは 痛み、頭を打ったときは 頭を打った とだけ送ってください。'
const STALE = '前の投稿から内容が変わりました。'

const a = session('a', { title: '架空のスパー', detail: '3 本', light: '1 本' })
const b = session('b', { title: '架空の筋力', detail: '5 回' })

const TRAINING: Partial<Record<DateStr, Session[]>> = { [MON]: [a, b], [TUE]: [a, b], [WED]: [a, b] }

function phoneAt(date: DateStr, time: TimeStr, plan = TRAINING): { phone: Phone; world: World } {
  const world = new World(MON, '05:00').setUp()
  for (const [day, sessions] of Object.entries(plan)) world.coach.reviseDay(day as DateStr, sessions ?? [])
  world.coach.adoptRemaining(MON)
  return { phone: new Phone(world.root, date, time), world: new World(date, time, { root: world.root }) }
}

function inProcess(date: DateStr, time: TimeStr, plan = TRAINING): { phone: Phone; world: World } {
  const made = phoneAt(date, time, plan)
  made.phone.inProcess = true
  return made
}

const files = (root: string): Map<string, string> =>
  new Map(
    readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && !entry.name.startsWith('lock'))
      .map((entry) => join(entry.parentPath, entry.name))
      .map((path) => [path, readFileSync(path, 'utf8')]),
  )

const stop = (phone: Phone) => new Store(phone.root).state().stop
const day = (phone: Phone, date: DateStr) => new Store(phone.root).day(date)
const planned = (phone: Phone, date: DateStr) =>
  new Store(phone.root).weeks().flatMap((week) => week.days).find((plan) => plan.date === date)
const topics = (phone: Phone, weekStart: DateStr) => new Store(phone.root).week(weekStart)?.topics ?? []
const numberOf = (post: string, name: string): string => {
  const line = post.split('\n').find((candidate) => /^\d+ /.test(candidate) && candidate.includes(name))
  assert.ok(line, `${name} が見つからない`)
  return line.split(' ')[0] ?? ''
}

test('最初の設定から、計画が届き、夜に答えるまで、チャットだけで進める', () => {
  const phone = new Phone(tempDir(), WED, '09:00')
  assert.match(phone.open(), /能力:\n制約:\n朝 6:30\n夜 20:00\n相談 日 20:30\n\n宛先: setup\./)

  const consult = phone.send('能力：架空の能力\n2 行目\n制約：架空の制約\n朝 7:00')
  assert.match(consult, /^記録しました: 最初の設定（朝 7:00、夜 20:00、相談 日 20:30）。\n/)
  assert.match(consult, /決めていないことが 5 件/)
  const profile = readFileSync(join(phone.root, 'profile.md'), 'utf8')
  assert.match(profile, /架空の能力\n2 行目\n\n## 制約\n\n架空の制約\n/)
  assert.equal(new Store(phone.root).settings()?.morning, '07:00')

  assert.match(phone.send(`${numberOf(consult, '6/3')} 修正`), /6\/3（水）の計画/)
  const typed = '練習：架空のスパー\n内容：3 本\n間に休む\nつながり：距離を選ぶ力\n重い日：1 本'
  assert.match(phone.send(typed), /^記録しました: 6\/3（水）の計画。\n/)
  assert.match(phone.send('全部採用'), /この週は決まりました/)

  const today = phone.send('今日')
  assert.match(today, /^2026年6月3日（水） 9:00\n/)
  assert.match(today, /今日の体調は？\nいつも通り \/ 重い \/ 痛み \/ 頭を打った/)
  assert.match(today, /・架空のスパー\n3 本\n間に休む\nつながり: 距離を選ぶ力/)
  assert.match(phone.send('重い'), /架空のスパー（重い日の版）\n1 本/)

  phone.at(WED, '20:00')
  assert.match(phone.open(), /今日の練習は、できましたか？\n\n1 架空のスパー/)
  assert.match(phone.send('1 一部'), /架空のスパー: 一部/)
  assert.match(phone.open('records'), /6\/3（水）\n架空のスパー: 一部/)
})

test('今ある profile.md は、中身を出さず、書き換えずに始める', () => {
  const text = '人が書いた架空の設定'
  for (const [reply, morning] of [['始める', '06:30'], ['朝 7:15', '07:15'], ['始める\n朝 5:45', '05:45']] as const) {
    const phone = new Phone(tempDir(), WED, '09:00')
    phone.inProcess = true
    writeFileSync(join(phone.root, 'profile.md'), text)
    const posts = [phone.open(), phone.send(reply), phone.open('settings'), phone.open('records'), phone.open()]
    assert.doesNotMatch(posts[0] ?? '', /能力:/)
    for (const post of posts) assert.ok(!post.includes(text))
    assert.equal(new Store(phone.root).settings()?.morning, morning, reply)
    assert.equal(readFileSync(join(phone.root, 'profile.md'), 'utf8'), text)
  }
})

test('最初の設定で足りないものは、書いた文を残してたずね、何も作らない', () => {
  const phone = new Phone(tempDir(), WED, '09:00')
  phone.inProcess = true
  phone.open()
  for (const [reply, reason] of [
    ['能力:\n制約: 架空の制約', /伸ばす能力を「能力:」の後に書いてください/],
    ['能力: 架空の能力', /「制約:」の行も書いてください/],
    ['能力: 架空の能力\n制約:\n夜 5:00', /夜の時刻は、朝の時刻より後にしてください/],
  ] as const) {
    const post = phone.send(reply)
    assert.match(post, reason)
    assert.ok(post.includes(reply))
    assert.deepEqual(files(phone.root), new Map())
  }
  assert.match(phone.send('痛み'), /医療者に確認してください.*\n最初の設定が終わっていないため、まだ記録できません/)
  assert.match(phone.send('能力: 架空の能力\n制約:'), /^記録しました: 最初の設定/)

  const existing = new Phone(tempDir(), WED, '09:00')
  existing.inProcess = true
  writeFileSync(join(existing.root, 'profile.md'), '架空の設定')
  existing.open()
  assert.match(existing.send('始める\n痛み'), /まだ記録できません[\s\S]*次の行は記録していません。\n始める\n/)
  assert.equal(new Store(existing.root).settings(), null)
})

test('夜は、すべての練習の結果がそろったときだけ記録し、後から直せる', () => {
  const { phone } = phoneAt(MON, '20:05')
  phone.open()
  const short = phone.send('1 できた\nひとこと 残る言葉')
  assert.match(short, /足りない練習は、2 架空の筋力 です/)
  assert.match(short, /残る言葉/)
  assert.equal(day(phone, MON)?.evening, null)

  phone.send('２　できなかった。\n「1 できた」\n\nひとこと 相手が休んだ。')
  assert.deepEqual(day(phone, MON)?.evening?.results.map(({ result }) => result), ['done', 'skipped'])
  assert.equal(day(phone, MON)?.evening?.note, '相手が休んだ。')

  assert.match(phone.send('1 一部\n全部できた'), /「1 一部」と「全部できた」は、一緒には送れません/)
  phone.send('全部できた')
  assert.deepEqual(day(phone, MON)?.evening?.results.map(({ result }) => result), ['done', 'done'])
  assert.equal(day(phone, MON)?.evening?.note, '相手が休んだ。')
})

test('返事のない昨日を知らせ、昨日の画面から記録できる', () => {
  const { phone } = phoneAt(MON, '20:05')
  phone.open()
  phone.at(TUE, '05:00')
  assert.match(phone.open(), /今日のプランは 6:30 に届きます[\s\S]*6\/1（月）の結果がまだです。昨日 と送ると開きます。/)
  assert.match(phone.send('昨日'), /昨日 6\/1（月）の練習は、できましたか？/)
  const after = phone.send('1 できた\n2 一部')
  assert.match(after, /^記録しました: 昨日の結果。\n\n2026年6月2日（火） 5:00/)
  assert.doesNotMatch(after, /結果がまだです/)
  assert.deepEqual(day(phone, MON)?.evening?.results.map(({ result }) => result), ['done', 'partial'])
  assert.equal(day(phone, TUE)?.evening ?? null, null)
})

test('症状の停止は、まだある、と答えても続き、なくなったと記録すると計画に戻る', () => {
  const { phone } = phoneAt(MON, '09:00')
  phone.open()
  const stopped = phone.send('痛み')
  assert.match(stopped, /今日の練習は中止\n医療者に確認してください/)
  assert.doesNotMatch(stopped, /架空のスパー/)
  assert.match(phone.send('いつも通り'), /読めなかった行:「いつも通り」/)
  phone.at(TUE, '07:00').open()
  phone.send('まだある')
  assert.deepEqual(stop(phone), { kind: 'symptom', since: MON })
  assert.equal(day(phone, TUE)?.morning?.condition, 'symptom')
  assert.match(phone.send('症状がなくなった'), /今日の体調は？[\s\S]*架空のスパー/)
  assert.equal(stop(phone), null)
})

test('頭部の停止は、確認してから記録し、決まった一文だけで解け、計画は草案に戻る', () => {
  const { phone } = inProcess(MON, '09:00')
  phone.open()
  const asked = phone.send('頭を打った')
  assert.ok(asked.indexOf('医師の診察を受けてください') < asked.indexOf('記録して止める / 戻る'))
  assert.equal(stop(phone), null)
  assert.match(phone.send('戻る'), /今日の体調は？/)
  assert.equal(stop(phone), null)

  phone.send('頭を打った')
  const stopped = phone.send('記録して止める')
  assert.ok(stopped.indexOf('すぐに医師の診察を受けてください') < stopped.indexOf('医師の許可を得た'))
  for (const wrong of ['医師の許可', '許可を得た', '症状がなくなった', 'いつも通り', '医師の許可を得ていない']) {
    assert.match(phone.send(wrong), new RegExp(`読めなかった行:「${wrong}」`))
    assert.equal(stop(phone)?.kind, 'head', wrong)
  }
  assert.match(phone.send('医師の許可を得た'), /頭部の停止より前に決めた内容です/)
  assert.equal(stop(phone), null)
  assert.match(phone.open(), /今日の計画は、まだ決まっていません/)
})

test('痛みと頭部の返事は、宛先がなくても、古くても、読めなくても受け取る', () => {
  const { phone: earlier } = inProcess(MON, '09:00')
  earlier.open('consult')
  const old = earlier.address
  for (const to of ['', old, 'today.00000000', 'day-2026-02-30.0', '$(whoami)', '宛先: today.1']) {
    const { phone } = inProcess(MON, '09:00')
    assert.match(phone.send('頭を打った', to), /頭を打った、またはその疑いがありますか？/, to)
    assert.match(phone.send('記録して止める', to), /^記録しました: 頭を打った、またはその疑い。/, to)
    assert.equal(stop(phone)?.kind, 'head', to)
    const { phone: other } = inProcess(MON, '09:00')
    assert.match(other.send('痛み。', to), /今日の練習は中止/, to)
    assert.equal(stop(other)?.kind, 'symptom', to)
  }
  for (const args of [['--to'], ['--to', ''], ['--to', old]]) {
    const { phone } = phoneAt(MON, '09:00')
    const { status, stdout } = phone.run(args, '「記録して止める」')
    assert.equal(status, 0)
    assert.match(stdout, /今日の練習は中止/)
    assert.equal(stop(phone)?.kind, 'head')
  }
})

test('古い返事に痛みとほかの行が混ざっていたら、痛みだけを記録し、残りを知らせる', () => {
  const { phone } = phoneAt(MON, '09:00')
  phone.open()
  const old = phone.address
  phone.at(TUE, '09:00')
  const post = phone.send('重い\n痛み', old)
  assert.match(post, /^記録しました: 今日の体調は「痛みや症状がある」。\n前の投稿から.*\n次の行は記録していません。\n重い\n/)
  assert.equal(stop(phone)?.kind, 'symptom')
  assert.equal(day(phone, TUE)?.morning?.condition, 'symptom')
})

test('返事のほかの行に問題があっても、練習を止める報告は記録し、記録しなかった行を知らせる', () => {
  for (const [rest, reason] of [
    ['膝をぶつけた', /読めなかった行:「膝をぶつけた」/],
    ['1 できた', /結果が足りません/],
    ['1 できた\n1 一部', /一緒には送れません/],
    ['重い', /一緒には送れません/],
    ['1 できた\n膝をぶつけた', /読めなかった行:「膝をぶつけた」/],
  ] as const) {
    for (const [report, kind] of [['痛み', 'symptom'], ['記録して止める', 'head']] as const) {
      const { phone } = inProcess(MON, '20:05')
      phone.open()
      const post = phone.send(`${rest}\n${report}`)
      assert.match(post, /^記録しました: /, rest)
      assert.match(post, reason)
      assert.ok(post.includes(`次の行は記録していません。\n${rest}\n\n`), post)
      assert.match(post, /今日の練習は中止/)
      assert.equal(stop(phone)?.kind, kind, rest)
      assert.equal(day(phone, MON)?.evening, null)
    }
  }
  const { phone } = inProcess(MON, '20:05')
  phone.open()
  assert.match(phone.send('全部できた\n痛み'), /^記録しました: .*痛みや症状がある.*今日の結果/)
  assert.match(phone.send('頭を打った\n痛み'), /頭を打った、またはその疑いがありますか？/)
})

test('同じ日にもう一度止めたら、前の停止への返事では解けない', () => {
  for (const [report, clear] of [['痛み', '症状がなくなった'], ['記録して止める', '医師の許可を得た']] as const) {
    const { phone } = inProcess(MON, '10:00')
    phone.open()
    phone.send(report)
    const old = phone.address
    phone.send(clear)
    assert.equal(stop(phone), null)
    phone.at(MON, '15:00').open()
    phone.send(report)
    const latest = phone.address
    assert.ok(phone.send(clear, old).includes(STALE))
    assert.notEqual(stop(phone), null)
    phone.send(clear, latest)
    assert.equal(stop(phone), null)
  }
})

test('書き方を間違えた項目や時刻を、前の項目の内容として記録しない', () => {
  const phone = new Phone(tempDir(), WED, '09:00')
  phone.inProcess = true
  phone.open()
  for (const typo of ['朝 7時半', '相談 土 20時', '夜２１時', '能力 もう一つ']) {
    const post = phone.send(`能力: 架空の能力\n制約:\n${typo}`)
    assert.ok(post.includes(`読めなかった行:「${typo}」`), typo)
    assert.match(post, /時刻は 6:30 の形で/)
    assert.deepEqual(files(phone.root), new Map())
  }
  assert.match(phone.send('能力: 架空の能力\n制約:\n夜 8時以降は使えない'), /^記録しました/)
  assert.match(readFileSync(join(phone.root, 'profile.md'), 'utf8'), /夜 8時以降は使えない/)

  const { phone: other } = inProcess(MON, '09:00')
  other.open('consult')
  other.send('2 修正')
  const before = files(other.root)
  for (const typo of ['練習 新しい練習', '練習；新しい練習', '内容　3 本']) {
    const post = other.send(`練習: 名前\nつながり: 架空\n重い日:\n${typo}`)
    assert.ok(post.includes(`読めなかった行:「${typo}」`), typo)
    assert.deepEqual(files(other.root), before)
  }
})

test('日付が変わる前の投稿への返事は、何も書き換えず、今の画面を出す', () => {
  const { phone } = phoneAt(MON, '20:05')
  phone.open()
  const old = phone.address
  phone.at(TUE, '09:00').open()
  const before = files(phone.root)
  assert.ok(phone.send('重い', old).includes(STALE))
  assert.deepEqual(files(phone.root), before)
  phone.inProcess = true
  for (const reply of ['重い', 'いつも通り', '全部できた', '1 できた\n2 できた', '一言 架空の一言', '重い\n今日']) {
    const post = phone.send(reply, old)
    assert.ok(post.includes(`何も記録していません。\n${STALE}`), reply)
    assert.ok(post.includes(HINT))
    assert.ok(post.includes(reply))
    assert.match(post, /2026年6月2日（火） 9:00/)
    assert.deepEqual(files(phone.root), before, reply)
  }
  assert.match(phone.send('重い', ''), /宛先が分かりません/)
  assert.deepEqual(files(phone.root), before)
  phone.open()
  phone.send('重い')
  assert.equal(day(phone, TUE)?.morning?.condition, 'heavy')
})

test('議題が増えて番号がずれたら、前の番号の返事はどの項目にも当たらない', () => {
  const { phone, world } = inProcess(SUN, '20:35', { [SUN]: [a] })
  const post = phone.open('consult')
  const monday = `${numberOf(post, '6/8')} 採用`
  const old = phone.address
  world.at(SUN, '20:35').coach.addNote('n-shift', '画面から載せた架空の一言')
  const before = files(phone.root)
  for (const reply of [monday, '1 保留', '1 修正 内容', '全部採用']) assert.ok(phone.send(reply, old).includes(STALE), reply)
  assert.deepEqual(files(phone.root), before)

  phone.send(`${numberOf(phone.open('consult'), '6/8')} 採用`)
  assert.deepEqual(
    new Store(phone.root).week(NEXT_MON)?.days.map(({ decision }) => decision.state),
    ['adopted', 'draft', 'draft', 'draft', 'draft', 'draft', 'draft'],
  )
})

test('番号が同じでも、中身が変わった項目には当たらない', () => {
  const { phone, world } = inProcess(MON, '09:00', {})
  world.coach.reviseDay(MON, [a])
  world.coach.reviseDay(TUE, [a])
  phone.open('consult')
  phone.send('2 修正')
  const old = phone.address
  world.coach.reviseDay(TUE, [b])
  const post = phone.send('練習: 書いた内容\nつながり: 残る言葉', old)
  assert.ok(post.includes(STALE))
  assert.match(post, /残る言葉[\s\S]*練習: 架空の筋力/)
  assert.deepEqual(planned(phone, TUE)?.sessions, [b])
})

test('読めない行が 1 つでもあれば何も記録せず、その行と、痛みの伝え方を示す', () => {
  const { phone } = inProcess(MON, '09:00')
  phone.open()
  const before = files(phone.root)
  for (const [reply, unread] of [
    ['膝が痛い', '膝が痛い'],
    ['重い\n膝が痛い', '膝が痛い'],
    ['痛みはない', '痛みはない'],
    ['痛みます', '痛みます'],
    ['頭を打ったかも', '頭を打ったかも'],
    ['軽い', '軽い'],
    ['1 できた', '1 できた'],
    ['一言', '一言'],
    ['一言一句', '一言一句'],
  ] as const) {
    const post = phone.send(reply)
    assert.ok(post.includes(`読めなかった行:「${unread}」`), reply)
    assert.ok(post.includes(HINT), reply)
    assert.deepEqual(files(phone.root), before, reply)
  }
  for (const reply of ['重い\nいつも通り', '今日\n相談']) {
    assert.match(phone.send(reply), /一緒には送れません/, reply)
    assert.deepEqual(files(phone.root), before, reply)
  }
  assert.match(phone.send(' \n　\n'), /返事が空です/)
})

test('携帯の入力の揺れは受け取る', () => {
  for (const typed of ['重い', ' 重い ', '　重い　', '「重い」', '重い。', '「重い」。', '「重い。」', '\n\n重い\r\n\r\n', '重い\n重い']) {
    const { phone } = inProcess(MON, '09:00')
    phone.open()
    phone.send(typed)
    assert.equal(day(phone, MON)?.morning?.condition, 'heavy', JSON.stringify(typed))
  }
})

test('コマンドに見える文字も、文字のまま残し、文字のまま出す', () => {
  const attack = '$(touch pwned) `id` "\'; rm -rf / && echo ${HOME} <b>\\n%s'
  const { phone } = phoneAt(MON, '09:00')
  phone.open()
  phone.send(`一言 ${attack}`)
  phone.at(MON, '20:00').open()
  assert.match(phone.send(`全部できた\nひとこと ${attack}`), /^記録しました/)
  assert.equal(day(phone, MON)?.evening?.note, attack)
  assert.equal(new Store(phone.root).state().pending[0]?.text, attack)
  assert.ok(phone.open().includes(`ひとこと「${attack}」`))
  assert.ok(phone.send(attack).includes(`読めなかった行:「${attack}」`))

  phone.open('consult')
  phone.send('2 修正')
  phone.send(`練習: ${attack}\n内容: ${attack}\n${attack}\nつながり: ${attack}`)
  const [written] = planned(phone, TUE)?.sessions ?? []
  assert.deepEqual([written?.title, written?.detail, written?.why], [attack, `${attack}\n${attack}`, attack])
})

test('同じ一言が二度届いても、載るのは一度だけで、別の一言は載る', () => {
  const { phone, world } = phoneAt(MON, '09:00')
  phone.open()
  const to = phone.address
  for (const _ of [1, 2, 3]) assert.match(phone.send('一言 架空の一言。', to), /^記録しました: 相談に載せる一言。/)
  phone.send('一言 別の一言\n一言：もう一つ', to)
  for (const text of ['架空の一言。', '別の一言', 'もう一つ']) assert.equal(world.openNotes(text), 1, text)
  phone.at(SUN, '20:35').open('consult')
  phone.send('一言 架空の一言。', to)
  assert.equal(world.openNotes('架空の一言。'), 1)
})

const formIn = (post: string): string => /\n\n(練習:[\s\S]*)\n\n宛先: /.exec(post)?.[1] ?? ''

test('日の画面が出した形をそのまま送り返すと、練習は変わらない', () => {
  const tricky = [
    session('a', { title: '架空のスパー', detail: '1 行目\n\n3 行目\n練習: 名前ではない行\n重い日：これも違う', light: '軽い版\n2 行目' }),
    session('b', { title: '架空の筋力', detail: '', why: 'つながり\n痛み\n頭を打った。\n休み\n記録' }),
    session('c', { title: '架空のスパー', detail: '\\練習: 印つき\n\\\\痛み\n\\n はそのまま\n宛先: today.12345678', light: '戻る' }),
  ]
  const { phone } = inProcess(MON, '09:00', { [TUE]: tricky })
  for (const wholePost of [false, true]) {
    phone.open('consult')
    const post = phone.send('2 修正')
    phone.send(wholePost ? post : formIn(post))
    assert.deepEqual(planned(phone, TUE)?.sessions, tricky)
    assert.equal(planned(phone, TUE)?.decision.state, 'revised')
  }
})

test('日の編集は、名前が同じ練習の id を保ち、足す、外す、休みにする、を受け取る', () => {
  const { phone } = inProcess(MON, '09:00')
  const edit = (text: string): string => {
    phone.open('consult')
    phone.send('2 修正')
    return phone.send(text)
  }
  edit('練習: 新しい練習\nつながり: 架空のつながり\n練習: 架空の筋力\n内容: 直した内容\nつながり: つながりb')
  const [added, kept, ...rest] = planned(phone, TUE)?.sessions ?? []
  assert.deepEqual(rest, [])
  assert.deepEqual(kept, { ...b, detail: '直した内容' })
  assert.equal(added?.title, '新しい練習')
  assert.ok(added && ![a.id, b.id].includes(added.id))

  assert.match(edit('休み'), /2 6\/2（火）【修正】\n休み/)
  assert.deepEqual(planned(phone, TUE)?.sessions, [])
  assert.match(edit('戻る'), /今週の相談/)
})

test('日の編集に失敗したら、理由と書いた文を出し、何も変えない', () => {
  const { phone } = inProcess(MON, '09:00')
  phone.open('consult')
  phone.send('2 修正')
  const before = files(phone.root)
  for (const [reply, reason] of [
    ['練習: 架空のスパー\n内容: 残る内容', /1 番目の練習: 競技力へのつながりを 1 文で書いてください/],
    ['練習:\n内容: 残る内容\nつながり: 残る', /1 番目の練習: 練習名を書いてください/],
    ['練習:\n内容:\nつながり:\n重い日:', /練習が 1 つも書かれていません/],
    ['内容: 残る内容', /「内容:」の前に「練習:」の行を書いてください/],
    ['練習: 名前\n内容: 残る\n内容: 残る 2\nつながり: 残る', /1 番目の練習に「内容:」が 2 つあります/],
    ['書き出し\n練習: 名前\nつながり: 残る', /読めなかった行:「書き出し」/],
    ['練習: 名前\n内容: 残る\n痛み\nつながり: 残る', /「痛み」だけの行が、内容の続きなのか別の返事なのかを区別できません/],
    ['休み\n練習: 名前\nつながり: 残る', /「休み」だけの行が/],
  ] as const) {
    const post = phone.send(reply)
    assert.match(post, reason, reply)
    assert.ok(post.includes(`送られた文:\n${reply}\n`), reply)
    assert.ok(post.includes(HINT), reply)
    assert.ok(formIn(post).includes('練習: 架空のスパー\n内容: 3 本'), reply)
    assert.deepEqual(files(phone.root), before, reply)
  }
})

test('相談では、議題と日を続き番号で決め、残りの採用に議題を含めない', () => {
  const { phone, world } = phoneAt(MON, '20:05', { [MON]: [a], [TUE]: [b], [SUN]: [a] })
  world.at(MON, '20:05').coach.recordEvening(MON, answers({ a: 'skipped' }), '架空の理由')
  world.coach.addNote('n-1', '架空の一言')
  phone.at(SUN, '20:35')
  const post = phone.open('consult')
  assert.match(post, /今週の事実\nできた 0、一部 0、できなかった 1。/)
  assert.match(post, /提案: .*\n理由: .*架空の理由.*\n代わりの案: .*\n失うもの: /)
  assert.match(post, /・架空のスパー\n3 本\nつながり: つながりa\n重い日: 1 本/)
  assert.match(post, /全部採用: 残りの 7 日をまとめて採用します。議題は含みません。練習が空の 4 日は、休みになります。/)
  const missed = numberOf(post, '架空のスパー」が計画どおりに')
  const note = numberOf(post, '架空の一言')
  const tuesday = numberOf(post, '6/9')
  assert.match(phone.send(`${note} 採用`), new RegExp(`読めなかった行:「${note} 採用」`))

  const decided = phone.send(`全部採用\n${tuesday} 保留\n${missed} 採用`)
  assert.deepEqual(topics(phone, NEXT_MON).map(({ decision }) => decision.state).sort(), ['adopted', 'draft'])
  assert.deepEqual(
    new Store(phone.root).week(NEXT_MON)?.days.map(({ decision }) => decision.state),
    ['adopted', 'deferred', 'adopted', 'adopted', 'adopted', 'adopted', 'adopted'],
  )
  assert.match(decided, new RegExp(`^${note} 架空の一言【草案】`, 'm'))

  phone.send(`${note} 修正 場所を「A」に変える。\n${missed} 保留\n${tuesday} 採用`)
  const [first, second] = topics(phone, NEXT_MON).toSorted((left, right) => left.id.localeCompare(right.id))
  assert.equal(first?.decision.state, 'deferred')
  assert.ok(second?.decision.state === 'revised' && second.decision.text === '場所を「A」に変える。')
  assert.equal(planned(phone, addDays(NEXT_MON, 1))?.decision.state, 'adopted')
})

test('2 つの週が開いているときは、それぞれの相談を開ける', () => {
  const { phone, world } = inProcess(SUN, '20:35')
  world.at(SUN, '20:35').coach.reviseDay(SUN, [])
  assert.match(phone.send('今週の相談', ''), /今週の相談 6\/1（月）[\s\S]*ほかの週: 来週の相談（決めていないこと \d+ 件）/)
  assert.match(phone.send('来週の相談'), /来週の相談 6\/8（月）/)
  assert.match(phone.send('全部採用'), /来週の相談 6\/8（月）/)
  phone.at(NEXT_MON, '09:00')
  assert.match(phone.send('来週の相談'), /来週の案は、まだありません。\n\n今週の相談 6\/8（月）/)
})

test('設定は、送った時刻だけを変え、成り立たない時刻は断る', () => {
  const { phone } = inProcess(MON, '09:00')
  phone.open('settings')
  phone.send('朝　７：１５\n相談 土曜 19:00')
  assert.deepEqual(new Store(phone.root).settings(), { morning: '07:15', evening: '20:00', consult: { weekday: 5, time: '19:00' } })
  assert.match(phone.send('夜 6:00'), /夜の時刻は、朝の時刻より後にしてください/)
  assert.match(phone.send('朝 25:00'), /読めなかった行:「朝 25:00」/)
  assert.match(phone.send('朝 7:00\n朝 8:00'), /一緒には送れません/)
  assert.equal(new Store(phone.root).settings()?.morning, '07:15')
  const post = phone.send('夜 21:00')
  phone.send(post.replace('夜 21:00', '夜 21:30'))
  assert.equal(new Store(phone.root).settings()?.evening, '21:30')
})

test('Claude の案ができるまで待ってから、相談の画面を出す', () => {
  const claude = claudeStub(`
const { baseline } = JSON.parse(stdin.slice(stdin.indexOf('{')))
const days = baseline.days.map(({ date, sessions }) => ({ date, sessions, because: '代わりの Claude が作った案' }))
setTimeout(() => console.log(JSON.stringify({ is_error: false, structured_output: { days, topics: [] } })), 300)`)
  const { phone } = phoneAt(SUN, '20:35', { [SUN]: [a] })
  phone.env = { COACH_ENGINE: 'claude', COACH_CLAUDE_BIN: claude.bin }
  assert.match(phone.send('来週の相談', ''), /来週の相談 6\/8（月）[\s\S]*代わりの Claude が作った案/)
})

test('Claude の案を待たずに、止める報告を記録して答え、案は相談を開いたときに作る', () => {
  const claude = claudeStub('setTimeout(() => {}, 60_000)')
  const { phone } = phoneAt(SUN, '20:35', { [SUN]: [a] })
  phone.env = { COACH_ENGINE: 'claude', COACH_CLAUDE_BIN: claude.bin }
  const started = Date.now()
  assert.match(phone.send('痛み', ''), /今日の練習は中止/)
  assert.ok(Date.now() - started < 30_000)
  assert.equal(stop(phone)?.kind, 'symptom')
  assert.ok(!new Store(phone.root).hasWeek(NEXT_MON))
  phone.env = {}
  assert.match(phone.send('来週の相談'), /来週の相談 6\/8（月）/)
})

test('選手のデータも、送られた文も、端末のログに出さない', () => {
  const secret = '架空の秘密'
  const failed = (phone: Phone, args: string[], input = ''): string => {
    const { status, stdout, stderr } = phone.run(args, input)
    assert.equal(status, 1)
    assert.equal(stdout, '')
    assert.ok(!stderr.includes(secret), stderr)
    return stderr
  }
  const { phone, world } = phoneAt(MON, '09:00', { [MON]: [{ ...a, title: secret }] })
  assert.match(failed(phone, [secret]), /使い方/)
  assert.match(failed(phone, ['--reply', secret]), /使い方/)
  assert.match(failed(phone, ['--screen', secret]), /使い方/)

  const path = join(world.root, `coaching/app/weeks/${MON}.json`)
  writeFileSync(path, readFileSync(path, 'utf8').replace('"revised"', `"${secret}"`))
  const before = files(phone.root)
  const broken = failed(phone, ['--to', 'today.00000000'], `${secret}\n頭を打った`)
  assert.ok(broken.includes(path))
  assert.match(broken, /返事は記録していません。/)
  assert.deepEqual(files(phone.root), before)

  phone.env = { COACH_ENGINE: 'other' }
  assert.match(failed(phone, ['--to', ''], secret), /COACH_ENGINE は rules か claude にしてください。\n返事は記録していません。/)
})

test('届いた練習も、昨日の返事もない日に昨日を開いても、答えを求めない', () => {
  const { phone } = phoneAt(THU, '09:00')
  assert.match(phone.send('昨日', ''), /昨日 6\/3（水）に届いた練習はありません。/)
  assert.match(phone.send('全部できた'), /読めなかった行:「全部できた」/)
})
