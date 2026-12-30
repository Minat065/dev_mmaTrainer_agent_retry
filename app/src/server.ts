import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { join } from 'node:path'
import { NOTICES, Refused } from './coach.ts'
import type { Coach, Snapshot, TopicChoice, Update } from './coach.ts'
import { CONDITIONS } from './domain.ts'
import {
  FIRST_SETTINGS,
  blankRow,
  field,
  readRows,
  readSettingsValues,
  rowOf,
  sessionsFrom,
  settingsFrom,
  settingsValues,
} from './forms.ts'
import { DataFileError } from './store.ts'
import { mondayOf, parseDate } from './time.ts'
import type { DateStr } from './time.ts'
import { consultPage, dayPage, headConfirmPage, messagePage, recordsPage, settingsPage, setupPage, todayPage } from './views.ts'

const BODY_LIMIT = 64 * 1024
const HEARTBEAT_MS = 25_000

const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
}

const ASSETS: Record<string, { file: string; type: string }> = {
  '/style.css': { file: 'style.css', type: 'text/css; charset=utf-8' },
  '/client.js': { file: 'client.js', type: 'text/javascript; charset=utf-8' },
}

class HttpError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

type Reply = { status: number; page: string } | { location: string }
type Visit = { coach: Coach; snapshot: Snapshot; url: URL; params: string[]; root: string }
type Submission = Visit & { form: URLSearchParams }

const ok = (page: string): Reply => ({ status: 200, page })
const invalid = (page: string): Reply => ({ status: 422, page })
const goTo = (location: string): Reply => ({ location })

function fresh(coach: Coach): Snapshot {
  const snapshot = coach.snapshot()
  if (!snapshot) throw new HttpError(409, '最初の設定が終わっていません。')
  return snapshot
}

function dateIn(value: unknown): DateStr {
  const date = parseDate(value)
  if (!date) throw new HttpError(400, '日付を読めませんでした。')
  return date
}

const consultAt = (date: DateStr): string => `/consult?week=${mondayOf(date)}#d-${date}`

function onToday(visit: Submission, act: () => Reply): Reply {
  try {
    return act()
  } catch (error) {
    if (!(error instanceof Refused)) throw error
    return { status: 409, page: todayPage(fresh(visit.coach), { problem: error.message }) }
  }
}

function onConsult(visit: Visit, weekStart: DateStr, act: () => Reply): Reply {
  try {
    return act()
  } catch (error) {
    if (!(error instanceof Refused)) throw error
    return { status: 409, page: consultPage(fresh(visit.coach), { weekStart, problem: error.message }) }
  }
}

const PAGES: [RegExp, (visit: Visit) => Reply][] = [
  [/^\/$/, ({ snapshot, url }) => ok(todayPage(snapshot, { noted: url.searchParams.has('noted') }))],
  [/^\/consult$/, ({ snapshot, url }) => ok(consultPage(snapshot, { weekStart: parseDate(url.searchParams.get('week')) }))],
  [
    /^\/consult\/day\/([\d-]+)$/,
    (visit) => {
      const date = dateIn(visit.params[0])
      return onConsult(visit, mondayOf(date), () => {
        const plan = visit.coach.editableDay(date)
        return ok(dayPage(visit.snapshot, plan, [...plan.sessions.map(rowOf), blankRow()], false, null))
      })
    },
  ],
  [/^\/records$/, ({ snapshot }) => ok(recordsPage(snapshot))],
  [
    /^\/settings$/,
    ({ snapshot, url, root }) =>
      ok(settingsPage(snapshot, settingsValues(snapshot.settings), { saved: url.searchParams.has('saved'), root })),
  ],
  [/^\/setup$/, () => goTo('/')],
  [/^\/(condition|evening|notes|stop\/clear)$/, () => goTo('/')],
  [/^\/consult\/(adopt|day\/[\d-]+\/decision|topic\/.+)$/, () => goTo('/consult')],
]

const ACTIONS: [RegExp, (submission: Submission) => Reply][] = [
  [
    /^\/condition$/,
    (visit) => {
      const { coach, form } = visit
      const condition = CONDITIONS.find((candidate) => candidate === form.get('condition'))
      if (!condition) throw new HttpError(400, '体調の返事を読めませんでした。')
      const date = dateIn(form.get('date'))
      if (condition === 'head' && form.get('confirmed') !== 'yes') return ok(headConfirmPage(visit.snapshot, date))
      return onToday(visit, () => {
        coach.checkIn(date, condition)
        return goTo('/')
      })
    },
  ],
  [
    /^\/stop\/clear$/,
    (visit) => {
      const { coach, form } = visit
      const kind = form.get('kind')
      if (kind !== 'symptom' && kind !== 'head') throw new HttpError(400, '記録する内容を読めませんでした。')
      if (kind === 'head' && form.get('cleared') !== 'yes') {
        const message = '医師から許可を得たことを確かめ、欄に印を付けてください。'
        return invalid(todayPage(fresh(coach), { problem: message }))
      }
      return onToday(visit, () => {
        coach.clearStop(kind)
        return goTo(kind === 'head' ? '/consult' : '/')
      })
    },
  ],
  [
    /^\/evening$/,
    (visit) => {
      const { coach, form } = visit
      const date = dateIn(form.get('date'))
      const answers = new Map(
        [...form].filter(([name]) => name.startsWith('result.')).map(([name, value]) => [name.slice('result.'.length), value]),
      )
      const note = field(form, 'note')
      return onToday(visit, () => {
        if (coach.recordEvening(date, answers, note)) return goTo('/')
        const error = 'すべての練習について、結果を 1 つずつ選んでください。'
        return invalid(todayPage(fresh(coach), { evening: { date, answers, note, error } }))
      })
    },
  ],
  [
    /^\/notes$/,
    ({ coach, form }) => {
      const id = form.get('id') ?? ''
      const text = field(form, 'text')
      if (text === '') return invalid(todayPage(fresh(coach), { noteError: '一言を書いてから、載せてください。' }))
      if (!/^n-[\w-]{1,64}$/.test(id)) throw new HttpError(400, '一言を読めませんでした。')
      coach.addNote(id, text)
      return goTo('/?noted=1')
    },
  ],
  [
    /^\/consult\/adopt$/,
    (visit) => {
      const weekStart = dateIn(visit.form.get('week'))
      return onConsult(visit, weekStart, () => {
        visit.coach.adoptRemaining(weekStart)
        return goTo(`/consult?week=${weekStart}`)
      })
    },
  ],
  [
    /^\/consult\/day\/([\d-]+)\/decision$/,
    (visit) => {
      const date = dateIn(visit.params[0])
      const decision = visit.form.get('decision')
      if (decision !== 'adopted' && decision !== 'deferred') throw new HttpError(400, '決定を読めませんでした。')
      return onConsult(visit, mondayOf(date), () => {
        visit.coach.decideDay(date, decision)
        return goTo(consultAt(date))
      })
    },
  ],
  [
    /^\/consult\/day\/([\d-]+)$/,
    (visit) => {
      const { coach, form, snapshot } = visit
      const date = dateIn(visit.params[0])
      return onConsult(visit, mondayOf(date), () => {
        const plan = coach.editableDay(date)
        const rows = readRows(form)
        if (form.get('action') === 'add') return ok(dayPage(snapshot, plan, [...rows, blankRow()], true, null))
        const { sessions, error } = sessionsFrom(rows, new Set(plan.sessions.map(({ id }) => id)))
        if (error) return invalid(dayPage(snapshot, plan, rows, true, error))
        coach.reviseDay(date, sessions)
        return goTo(consultAt(date))
      })
    },
  ],
  [
    /^\/consult\/topic\/([\d-]+)\/([^/]+)$/,
    (visit) => {
      const { coach, form, params } = visit
      const weekStart = dateIn(params[0])
      const id = params[1] ?? ''
      const text = field(form, 'text')
      const state = form.get('decision')
      if (state === 'revised' && text === '') {
        const error = '決めた内容を書いてください。'
        return invalid(consultPage(fresh(coach), { weekStart, topic: { id, text, error } }))
      }
      const choices: Record<string, TopicChoice> = {
        adopted: { state: 'adopted' },
        deferred: { state: 'deferred' },
        revised: { state: 'revised', text },
      }
      const choice = choices[state ?? '']
      if (!choice) throw new HttpError(400, '決定を読めませんでした。')
      return onConsult(visit, weekStart, () => {
        coach.decideTopic(weekStart, id, choice)
        return goTo(`/consult?week=${weekStart}#t-${encodeURIComponent(id)}`)
      })
    },
  ],
  [
    /^\/settings$/,
    ({ coach, form, root }) => {
      const values = readSettingsValues(form)
      const checked = settingsFrom(values)
      if ('error' in checked) return invalid(settingsPage(fresh(coach), values, { error: checked.error, root }))
      coach.changeSettings(checked.settings)
      return goTo('/settings?saved=1')
    },
  ],
  [/^\/setup$/, () => goTo('/consult')],
]

function setUp(coach: Coach, form: URLSearchParams | null): Reply {
  const hasProfile = coach.hasProfile()
  if (!form) return ok(setupPage(hasProfile, { abilities: '', constraints: '', times: FIRST_SETTINGS }, null))
  const values = { abilities: field(form, 'abilities'), constraints: field(form, 'constraints'), times: readSettingsValues(form) }
  const checked = settingsFrom(values.times)
  if ('error' in checked) return invalid(setupPage(hasProfile, values, checked.error))
  if (!hasProfile && values.abilities === '') return invalid(setupPage(hasProfile, values, '伸ばす能力を書いてください。'))
  coach.setUp(hasProfile ? null : values, checked.settings)
  return goTo('/consult')
}

function decodePath(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    throw new HttpError(400, 'アドレスを読めませんでした。')
  }
}

function matchRoute<V>(routes: [RegExp, (visit: V) => Reply][], path: string) {
  for (const [pattern, handle] of routes) {
    const match = pattern.exec(path)
    if (match) return { handle, params: match.slice(1).map(decodePath) }
  }
  throw new HttpError(404, 'この画面はありません。')
}

const hostnameOf = (host: string | undefined): string | null => /^([\w.-]+)(?::\d+)?$/.exec(host ?? '')?.[1]?.toLowerCase() ?? null

function originMatches(request: IncomingMessage): boolean {
  const { origin, host } = request.headers
  const site = request.headers['sec-fetch-site']
  if (site !== undefined && site !== 'same-origin' && site !== 'none') return false
  return origin === undefined || (URL.canParse(origin) && new URL(origin).host === host?.toLowerCase())
}

async function readForm(request: IncomingMessage): Promise<URLSearchParams> {
  if (!/^application\/x-www-form-urlencoded\b/i.test(request.headers['content-type'] ?? '')) {
    throw new HttpError(415, 'この形の送信は受け取れません。')
  }
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size > BODY_LIMIT) throw new HttpError(413, '送られた内容が長すぎます。短くして、もう一度送ってください。')
    chunks.push(chunk)
  }
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8'))
}

export type ServerOptions = { coach: Coach; root: string; allowedHosts?: string[]; onError?: (error: unknown) => void }

export function createAppServer({ coach, root, allowedHosts = [], onError = console.error }: ServerOptions): Server {
  const hosts = new Set(['localhost', '127.0.0.1', ...allowedHosts])
  const publicDir = join(import.meta.dirname, '../public')

  const respond = (response: ServerResponse, reply: Reply): void => {
    if ('location' in reply) {
      response.writeHead(303, { ...SECURITY_HEADERS, 'Cache-Control': 'no-store', Location: reply.location }).end()
      return
    }
    response
      .writeHead(reply.status, { ...SECURITY_HEADERS, 'Cache-Control': 'no-store', 'Content-Type': 'text/html; charset=utf-8' })
      .end(reply.page)
  }

  const stream = (response: ServerResponse): void => {
    response.writeHead(200, { ...SECURITY_HEADERS, 'Cache-Control': 'no-store', 'Content-Type': 'text/event-stream' })
    const send = ({ revision, notice }: Update): void => {
      response.write(`data: ${JSON.stringify({ revision, notice: notice && NOTICES[notice] })}\n\n`)
    }
    const unsubscribe = coach.subscribe(send)
    const heartbeat = setInterval(() => response.write(':\n\n'), HEARTBEAT_MS)
    response.on('close', () => {
      clearInterval(heartbeat)
      unsubscribe()
    })
    send({ revision: coach.revision, notice: null })
  }

  const serve = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const hostname = hostnameOf(request.headers.host)
    if (!hostname || !hosts.has(hostname)) throw new HttpError(421, 'このホスト名では開けません。')
    const url = new URL(request.url ?? '/', 'http://localhost')
    const path = url.pathname

    if (request.method === 'POST') {
      if (!originMatches(request)) throw new HttpError(403, 'ほかのサイトからの送信は受け取れません。')
      const form = await readForm(request)
      const snapshot = coach.snapshot()
      if (!snapshot) return respond(response, path === '/setup' ? setUp(coach, form) : goTo('/setup'))
      const { handle, params } = matchRoute(ACTIONS, path)
      return respond(response, handle({ coach, snapshot, url, params, root, form }))
    }

    if (request.method !== 'GET' && request.method !== 'HEAD') throw new HttpError(405, 'この操作は受け取れません。')
    const asset = Object.hasOwn(ASSETS, path) ? ASSETS[path] : undefined
    if (asset) {
      response
        .writeHead(200, { ...SECURITY_HEADERS, 'Cache-Control': 'no-cache', 'Content-Type': asset.type })
        .end(readFileSync(join(publicDir, asset.file)))
      return
    }
    if (path === '/favicon.ico') {
      response.writeHead(204, SECURITY_HEADERS).end()
      return
    }
    if (path === '/events') return stream(response)
    const snapshot = coach.snapshot()
    if (!snapshot) return respond(response, path === '/setup' ? setUp(coach, null) : goTo('/setup'))
    const { handle, params } = matchRoute(PAGES, path)
    return respond(response, handle({ coach, snapshot, url, params, root }))
  }

  const failure = (error: unknown): Reply => {
    if (error instanceof HttpError) return { status: error.status, page: messagePage(null, 'できませんでした', error.message) }
    onError(error)
    if (error instanceof DataFileError) {
      const advice = 'ファイルは書き換えていません。中身を直してから、画面を開き直してください。'
      return { status: 500, page: messagePage(null, 'データを読めません', `${error.message}\n${advice}`) }
    }
    return { status: 500, page: messagePage(null, '問題が起きました', '端末の表示を確かめてください。') }
  }

  return createServer((request, response) => {
    serve(request, response).catch((error: unknown) => {
      if (response.headersSent) {
        response.destroy()
        return
      }
      if (error instanceof HttpError && error.status === 413) response.setHeader('Connection', 'close')
      respond(response, failure(error))
    })
  })
}
