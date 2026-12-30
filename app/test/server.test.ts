import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { request } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { createAppServer } from '../src/server.ts'
import { MON, NEXT_MON, SUN, TUE, WED, World, session } from './helpers.ts'

type Fields = Record<string, string | string[]>

class Browser {
  readonly world: World
  readonly base: string

  constructor(world: World, base: string) {
    this.world = world
    this.base = base
  }

  async get(path: string): Promise<{ status: number; location: string | null; body: string; headers: Headers }> {
    const response = await fetch(this.base + path, { redirect: 'manual' })
    return { status: response.status, location: response.headers.get('location'), body: await response.text(), headers: response.headers }
  }

  async post(path: string, fields: Fields, headers: Record<string, string> = { Origin: this.base }) {
    const body = new URLSearchParams(
      Object.entries(fields).flatMap(([name, value]) => [value].flat().map((item): [string, string] => [name, item])),
    )
    const response = await fetch(this.base + path, { method: 'POST', body, headers, redirect: 'manual' })
    return { status: response.status, location: response.headers.get('location'), body: await response.text() }
  }

  raw(options: { method?: string; path?: string; headers: Record<string, string>; body?: string }): Promise<number> {
    const { hostname, port } = new URL(this.base)
    return new Promise((resolve, reject) => {
      const outgoing = request({ hostname, port, method: options.method ?? 'GET', path: options.path ?? '/', headers: options.headers })
      outgoing.on('response', (response) => {
        response.resume()
        resolve(response.statusCode ?? 0)
      })
      outgoing.on('error', reject)
      outgoing.end(options.body)
    })
  }
}

async function serve(t: TestContext, world: World, options: { allowedHosts?: string[]; onError?: () => void } = {}): Promise<Browser> {
  const server = createAppServer({ coach: world.coach, root: world.root, ...options })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  return new Browser(world, `http://127.0.0.1:${(server.address() as AddressInfo).port}`)
}

const TIMES = { morning: '06:30', evening: '20:00', weekday: '6', consult: '20:30' }
const SETUP = { abilities: '架空の能力', constraints: '', ...TIMES }
const heading = (body: string): string => /<h1>(.*?)<\/h1>/.exec(body)?.[1] ?? ''

test('最初の設定から、計画を書いて届くまで、画面だけで進める', async (t) => {
  const browser = await serve(t, new World(WED, '09:00'))
  for (const path of ['/', '/consult', '/records', '/settings', `/consult/day/${WED}`]) {
    assert.equal((await browser.get(path)).location, '/setup', path)
  }
  assert.match((await browser.get('/setup')).body, /伸ばす能力/)
  const wrong = await browser.post('/setup', { ...SETUP, abilities: '残る入力', evening: '05:00' })
  assert.equal(wrong.status, 422)
  assert.match(wrong.body, /残る入力/)

  assert.equal((await browser.post('/setup', SETUP)).location, '/consult')
  assert.equal(heading((await browser.get('/consult')).body), '決めていないことが 5 件')
  assert.equal(heading((await browser.get('/')).body), '今日の計画は、まだ決まっていません')

  const form = await browser.get(`/consult/day/${WED}`)
  const id = /name="id" value="([^"]+)"/.exec(form.body)?.[1] ?? ''
  const typed = { id, title: '架空のスパーリング', detail: '3 本', why: '距離を選ぶ力', light: '1 本' }
  const saved = await browser.post(`/consult/day/${WED}`, { ...typed, action: 'save' })
  assert.equal(saved.status, 303)
  assert.equal(saved.location, `/consult?week=${MON}#d-${WED}`)

  const today = await browser.get('/')
  assert.equal(heading(today.body), '今日の体調は？')
  for (const text of ['架空のスパーリング', '3 本', '距離を選ぶ力']) assert.ok(today.body.includes(text))

  await browser.post('/condition', { date: WED, condition: 'heavy' })
  const heavy = (await browser.get('/')).body
  assert.equal(heading(heavy), '今日の練習')
  assert.match(heavy, /<p class="do">1 本<\/p>/)

  browser.world.at(WED, '20:00')
  assert.equal(heading((await browser.get('/')).body), '今日の練習は、できましたか？')
  const missing = await browser.post('/evening', { date: WED, note: '残るひとこと' })
  assert.equal(missing.status, 422)
  assert.match(missing.body, /残るひとこと/)
  await browser.post('/evening', { date: WED, [`result.${id}`]: 'partial', note: '' })
  assert.equal(heading((await browser.get('/')).body), '今日の結果を記録しました')
  assert.match((await browser.get('/records')).body, /架空のスパーリング<\/span> <span class="mark partial">一部/)
})

test('今ある profile.md の中身はたずねない', async (t) => {
  const world = new World(WED, '09:00')
  writeFileSync(join(world.root, 'profile.md'), '人が書いた設定')
  const browser = await serve(t, world)
  assert.doesNotMatch((await browser.get('/setup')).body, /伸ばす能力/)
  assert.equal((await browser.post('/setup', TIMES)).location, '/consult')
  assert.equal(world.store.profile(), '人が書いた設定')
})

test('日の編集は、足す、つながりのない練習を断る、外す、を入力を失わずに行う', async (t) => {
  const world = new World(MON, '05:00').setUp()
  world.coach.reviseDay(TUE, [session('a'), session('b')])
  const browser = await serve(t, world)
  const path = `/consult/day/${TUE}`
  const fields = {
    id: ['a', 'b', 's-new'],
    title: ['', '直した名前', '新しい練習'],
    detail: ['内容a', '内容b', '書きかけの内容'],
    why: ['つながりa', 'つながりb', ''],
    light: ['', '軽い版', ''],
  }
  const added = await browser.post(path, { ...fields, action: 'add' })
  assert.equal(added.status, 200)
  assert.equal(added.body.match(/<fieldset>/g)?.length, 4)
  assert.match(added.body, /書きかけの内容/)
  assert.match(added.body, /data-unsaved/)

  const refused = await browser.post(path, { ...fields, action: 'save' })
  assert.equal(refused.status, 422)
  assert.match(refused.body, /競技力へのつながりを 1 文で書いてください/)
  assert.match(refused.body, /書きかけの内容/)
  assert.deepEqual(world.plannedDay(TUE)?.sessions.map(({ id }) => id), ['a', 'b'])

  await browser.post(path, { ...fields, why: ['つながりa', 'つながりb', 'つながりc'], action: 'save' })
  assert.deepEqual(
    world.plannedDay(TUE)?.sessions.map(({ title, light }) => [title, light]),
    [['直した名前', '軽い版'], ['新しい練習', null]],
  )
  const nameless = await browser.post(path, { id: 's-x', title: '', detail: '名前のない内容', why: '', light: '', action: 'save' })
  assert.equal(nameless.status, 422)
  assert.match(nameless.body, /名前のない内容/)
})

test('同じ編集を二度送っても、指示は一度しか届かない', async (t) => {
  const browser = await serve(t, new World(MON, '09:00').setUp())
  const fields = { id: 's-same', title: '練習', detail: '', why: 'つながり', light: '', action: 'save' }
  await browser.post(`/consult/day/${MON}`, fields)
  await browser.post(`/consult/day/${MON}`, fields)
  assert.deepEqual(browser.world.deliveredKinds(MON), ['undecided', 'train'])
})

test('相談では、日と議題を採用、保留、修正し、残りをまとめて採用できる', async (t) => {
  const world = new World(MON, '05:00').setUp()
  world.coach.addNote('n-1', '架空の一言')
  const browser = await serve(t, world)
  assert.match((await browser.get('/')).body, /決めていないこと<\/span>8/)

  const topic = `/consult/topic/${MON}/n-1`
  assert.equal((await browser.post(topic, { decision: 'adopted' })).status, 409)
  assert.equal((await browser.post(topic, { decision: 'revised', text: ' ' })).status, 422)
  await browser.post(topic, { decision: 'revised', text: '場所を変える' })
  await browser.post(`/consult/day/${MON}/decision`, { decision: 'adopted' })
  await browser.post(`/consult/day/${TUE}/decision`, { decision: 'deferred' })
  assert.match((await browser.get('/consult')).body, /残りの 5 日をまとめて採用する[\s\S]*練習が空の 5 日は、休みになります/)
  await browser.post('/consult/adopt', { week: MON })
  const done = await browser.get('/consult')
  assert.equal(heading(done.body), 'この週は決まりました')
  assert.match(done.body, /保留の日が 1 日あります/)
  assert.match(done.body, /場所を変える/)
  assert.deepEqual(world.store.week(MON)?.days.map(({ decision }) => decision.state).slice(0, 3), ['adopted', 'deferred', 'adopted'])
})

test('頭部の停止は、医師への受診を先に出し、許可の印がなければ解けない', async (t) => {
  const world = new World(MON, '05:00').setUp()
  world.coach.reviseDay(MON, [session('a')])
  world.at(MON, '09:00')
  const browser = await serve(t, world)
  const asked = await browser.post('/condition', { date: MON, condition: 'head' })
  assert.match(asked.body, /医師の診察を受けてください/)
  assert.equal(world.store.state().stop, null)
  await browser.post('/condition', { date: MON, condition: 'head', confirmed: 'yes' })
  const stopped = (await browser.get('/')).body
  assert.equal(heading(stopped), '今日の練習は中止')
  assert.ok(stopped.indexOf('すぐに医師の診察を受けてください') < stopped.indexOf('医師の許可が出たら'))
  assert.doesNotMatch(stopped, /内容a/)

  assert.equal((await browser.post('/stop/clear', { kind: 'head' })).status, 422)
  assert.equal(world.store.state().stop?.kind, 'head')
  assert.equal((await browser.post('/stop/clear', { kind: 'symptom' })).status, 409)
  assert.equal((await browser.post('/stop/clear', { kind: 'head', cleared: 'yes' })).location, '/consult')
  assert.equal(heading((await browser.get('/')).body), '今日の計画は、まだ決まっていません')
  assert.match((await browser.get('/consult')).body, /頭部の停止より前に決めた内容です/)
})

test('相談の時刻を過ぎた日曜に始めたら、計画は月曜からだと伝える', async (t) => {
  const browser = await serve(t, new World('2026-06-07', '21:00').setUp())
  const today = (await browser.get('/')).body
  assert.equal(heading(today), '今日の計画はありません')
  assert.match(today, /次の月曜から届きます/)
})

test('昨日の結果は翌日だけたずねる', async (t) => {
  const world = new World(MON, '05:00').setUp()
  world.coach.reviseDay(MON, [session('a')])
  world.at(MON, '20:00').at(TUE, '05:00')
  const browser = await serve(t, world)
  assert.equal(heading((await browser.get('/')).body), '昨日の練習は、できましたか？')
  world.at(TUE, '07:00')
  assert.match((await browser.get('/')).body, /昨日（6\/1（月））の結果を記録する/)
  world.at(WED, '07:00')
  assert.doesNotMatch((await browser.get('/')).body, /の結果を記録する/)
  assert.equal((await browser.post('/evening', { date: MON, 'result.a': 'done', note: '' })).status, 409)
  assert.match((await browser.get('/records')).body, /<p>記録なし<\/p>/)
})

test('日付が変わる前に開いた画面からでも、頭部の返事は受け取る', async (t) => {
  const world = new World(TUE, '00:05').setUp()
  const browser = await serve(t, world)
  assert.equal((await browser.post('/condition', { date: MON, condition: 'usual' })).status, 409)
  assert.equal((await browser.post('/condition', { date: MON, condition: 'head', confirmed: 'yes' })).status, 303)
  assert.equal(world.store.state().stop?.kind, 'head')
})

test('入力した文字を、どの画面でも文字のまま出す', async (t) => {
  const attack = '"><script>alert(1)</script>&\'<img src=x>'
  const world = new World(MON, '05:00')
  const browser = await serve(t, world)
  await browser.post('/setup', { ...SETUP, abilities: attack })
  await browser.post('/notes', { id: 'n-x', text: attack })
  await browser.post(`/consult/day/${MON}`, { id: 's-x', title: attack, detail: attack, why: attack, light: attack, action: 'save' })
  world.at(MON, '06:30')
  await browser.post('/condition', { date: MON, condition: 'heavy' })
  world.at(MON, '20:00')
  const pages = [
    await browser.get('/'),
    await browser.get('/consult'),
    await browser.get(`/consult/day/${MON}`),
    await browser.post('/evening', { date: MON, note: attack }),
    await browser.post(`/consult/topic/${MON}/n-x`, { decision: 'revised', text: attack }),
  ]
  await browser.post('/evening', { date: MON, 'result.s-x': 'done', note: attack })
  pages.push(await browser.get('/'), await browser.get('/records'))
  for (const { body } of pages) {
    assert.ok(!body.includes('<script>alert'))
    assert.ok(!body.includes('<img'))
  }
  assert.ok(pages[0]?.body.includes('&lt;script&gt;alert(1)&lt;/script&gt;&amp;&#39;'))
})

test('知らない Host を拒み、許可した名前だけを足す', async (t) => {
  const browser = await serve(t, new World(MON, '09:00').setUp(), { allowedHosts: ['coach.example'] })
  for (const host of ['evil.example', 'localhost.evil.example', '127.0.0.1.evil.example', '[::1]', 'localhost@evil.example']) {
    assert.equal(await browser.raw({ headers: { Host: host } }), 421, host)
  }
  for (const host of ['localhost', 'LOCALHOST:4747', '127.0.0.1:1', 'coach.example']) {
    assert.equal(await browser.raw({ headers: { Host: host } }), 200, host)
  }
})

test('別の生成元からの書き込みを拒み、何も書かない', async (t) => {
  const world = new World(MON, '09:00').setUp()
  const browser = await serve(t, world)
  const fields = { date: MON, condition: 'head', confirmed: 'yes' }
  const rejected: Record<string, string>[] = [
    { Origin: 'http://evil.example' },
    { Origin: 'null' },
    { Origin: 'http://127.0.0.1:1' },
    { Origin: browser.base, 'Sec-Fetch-Site': 'cross-site' },
    { 'Sec-Fetch-Site': 'same-site' },
  ]
  for (const headers of rejected) assert.equal((await browser.post('/condition', fields, headers)).status, 403, JSON.stringify(headers))
  assert.equal(world.store.state().stop, null)
  assert.equal((await browser.post('/condition', fields)).status, 303)
})

test('長すぎる送信と、フォームではない送信を拒む', async (t) => {
  const world = new World(MON, '09:00').setUp()
  const browser = await serve(t, world)
  assert.equal((await browser.post('/notes', { id: 'n-1', text: 'あ'.repeat(30_000) })).status, 413)
  const json = { 'Content-Type': 'application/json', Host: 'localhost' }
  assert.equal(await browser.raw({ method: 'POST', path: '/notes', headers: json, body: '{}' }), 415)
  assert.equal(await browser.raw({ method: 'DELETE', headers: { Host: 'localhost' } }), 405)
  assert.equal(world.openNotes('あ'.repeat(30_000)), 0)
})

test('画面はブラウザに保存させず、外の部品を読ませない', async (t) => {
  const browser = await serve(t, new World(MON, '09:00').setUp())
  const { headers, body } = await browser.get('/')
  assert.equal(headers.get('cache-control'), 'no-store')
  assert.match(headers.get('content-security-policy') ?? '', /default-src 'none'/)
  assert.doesNotMatch(body, / style="| on\w+="|https?:\/\//)
  assert.equal((await browser.get('/style.css')).status, 200)
  assert.equal((await browser.get('/client.js')).status, 200)
  for (const path of ['/../package.json', '/%2e%2e/package.json', '/consult/day/2026-02-30', '/none']) {
    assert.ok([400, 404].includes((await browser.get(path)).status), path)
  }
})

test('壊れたデータは、場所を示す画面になる', async (t) => {
  const world = new World(MON, '09:00').setUp()
  const browser = await serve(t, world, { onError: () => {} })
  const path = join(world.root, 'coaching/app/state.json')
  writeFileSync(path, '{')
  const { status, body } = await browser.get('/')
  assert.equal(status, 500)
  assert.ok(body.includes(path))
})

test('変化は開いている画面に届き、知らせる文に練習の内容を含まない', async (t) => {
  const world = new World(MON, '05:00').setUp()
  world.coach.reviseDay(MON, [session('a')])
  const browser = await serve(t, world)
  const revision = /data-revision="([^"]+)"/.exec((await browser.get('/')).body)?.[1]
  const response = await fetch(`${browser.base}/events`)
  const reader = response.body?.pipeThrough(new TextDecoderStream()).getReader()
  const next = async () => JSON.parse(((await reader?.read())?.value ?? '').replace(/^data: /, ''))

  assert.deepEqual(await next(), { revision, notice: null })
  world.at(MON, '06:30')
  const update = await next()
  assert.equal(update.notice, '今日のプランが届きました')
  assert.notEqual(update.revision, revision)
  await reader?.cancel()
})

test('起案中の画面を出し、ほかの画面は使える', async (t) => {
  const prepared = new World(SUN, '05:00').setUp()
  const world = new World(SUN, '20:30', { root: prepared.root, claude: (_, signal) => new Promise((resolve) => signal.addEventListener('abort', () => resolve({ ok: false, reason: '' }))) })
  world.coach.reconcile()
  t.after(() => world.coach.stop())
  const browser = await serve(t, world)
  assert.match((await browser.get('/consult')).body, /来週の案を起案中です/)
  assert.equal((await browser.get('/')).status, 200)
  assert.equal(world.store.week(NEXT_MON), null)
})
