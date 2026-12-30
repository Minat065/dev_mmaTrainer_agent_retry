import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { createContext, runInContext } from 'node:vm'

const source = readFileSync(join(import.meta.dirname, '../public/client.js'), 'utf8')

function openPage(options: { path?: string; unsaved?: boolean; permission?: string } = {}) {
  const seen = { reloads: 0, moves: [] as string[], notices: [] as string[] }
  const note = { type: 'textarea', value: '', defaultValue: '' }
  const bar = { hidden: true }
  const listeners = new Map<string, (event: object) => void>()
  let receive: (event: { data: string }) => void = () => {}

  class Notification {
    static permission = options.permission ?? 'default'

    constructor(text: string) {
      seen.notices.push(text)
    }
  }
  const window = { Notification }
  runInContext(
    source,
    createContext({
      window,
      Notification,
      HTMLSelectElement: class {},
      EventSource: class {
        addEventListener(_: string, listener: typeof receive): void {
          receive = listener
        }
      },
      location: {
        pathname: options.path ?? '/',
        search: '',
        reload: () => (seen.reloads += 1),
        replace: (path: string) => seen.moves.push(path),
      },
      addEventListener: (name: string, listener: (event: object) => void) => listeners.set(name, listener),
      document: {
        documentElement: { dataset: { revision: 'r1', path: '/', ...(options.unsaved ? { unsaved: '' } : {}) } },
        forms: [{ elements: [note] }],
        querySelector: () => bar,
        getElementById: () => null,
      },
    }),
  )
  return {
    seen,
    bar,
    note,
    update: (revision: string, notice: string | null = null) => receive({ data: JSON.stringify({ revision, notice }) }),
    submit: () => listeners.get('submit')?.({}),
  }
}

test('変化があれば読み込み直し、同じ版なら何もしない', () => {
  const page = openPage()
  page.update('r1')
  assert.equal(page.seen.reloads, 0)
  page.update('r2')
  assert.equal(page.seen.reloads, 1)
})

test('送信の結果の画面では、同じ送信を繰り返さず元の画面に移る', () => {
  const page = openPage({ path: '/condition' })
  page.update('r2')
  assert.equal(page.seen.reloads, 0)
  assert.deepEqual(page.seen.moves, ['/'])
})

test('書きかけがあれば読み込み直さず、知らせる帯を出す', () => {
  const typing = openPage()
  typing.note.value = '書きかけ'
  const rejected = openPage({ unsaved: true })
  for (const page of [typing, rejected]) {
    page.update('r2')
    assert.equal(page.seen.reloads, 0)
    assert.equal(page.bar.hidden, false)
  }
})

test('送信中は、読み込み直しで送信を取り消さない', () => {
  const page = openPage()
  page.submit()
  page.update('r2')
  assert.equal(page.seen.reloads, 0)
})

test('通知は、許可した端末だけに出す', () => {
  const allowed = openPage({ permission: 'granted' })
  const undecided = openPage()
  for (const page of [allowed, undecided]) page.update('r2', '今日のプランが届きました')
  assert.deepEqual(allowed.seen.notices, ['今日のプランが届きました'])
  assert.deepEqual(undecided.seen.notices, [])
})
