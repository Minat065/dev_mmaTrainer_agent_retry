import { newId } from './domain.ts'
import type { Session, Settings } from './domain.ts'
import { parseTime } from './time.ts'

export const field = (form: URLSearchParams, name: string): string =>
  (form.get(name) ?? '').replaceAll('\r\n', '\n').trim()

export type SessionRow = { id: string; title: string; detail: string; why: string; light: string }
export type RowError = { index: number; field: 'title' | 'why'; message: string }

export const blankRow = (): SessionRow => ({ id: newId('s'), title: '', detail: '', why: '', light: '' })

export const rowOf = (session: Session): SessionRow => ({ ...session, light: session.light ?? '' })

export function readRows(form: URLSearchParams): SessionRow[] {
  const column = (name: string): string[] =>
    form.getAll(name).map((value) => value.replaceAll('\r\n', '\n').trim())
  const [titles, details, whys, lights] = [column('title'), column('detail'), column('why'), column('light')]
  const seen = new Set<string>()
  return column('id').map((id, index) => {
    const usable = /^[\w-]{1,64}$/.test(id) && !seen.has(id)
    seen.add(id)
    return {
      id: usable ? id : newId('s'),
      title: titles[index] ?? '',
      detail: details[index] ?? '',
      why: whys[index] ?? '',
      light: lights[index] ?? '',
    }
  })
}

export function sessionsFrom(
  rows: SessionRow[],
  existing: ReadonlySet<string>,
): { sessions: Session[]; error: RowError | null } {
  const sessions: Session[] = []
  for (const [index, row] of rows.entries()) {
    if (row.title === '') {
      const abandoned = existing.has(row.id) || row.detail + row.why + row.light === ''
      if (abandoned) continue
      const message = '練習名を書いてください。使わないときは、この欄をすべて空にしてください。'
      return { sessions, error: { index, field: 'title', message } }
    }
    if (row.why === '') {
      const message = '競技力へのつながりを 1 文で書いてください。書けない練習は計画に入れません。'
      return { sessions, error: { index, field: 'why', message } }
    }
    sessions.push({ ...row, light: row.light === '' ? null : row.light })
  }
  return { sessions, error: null }
}

export type SettingsValues = { morning: string; evening: string; weekday: string; consult: string }

export const settingsValues = (settings: Settings): SettingsValues => ({
  morning: settings.morning,
  evening: settings.evening,
  weekday: String(settings.consult.weekday),
  consult: settings.consult.time,
})

export const FIRST_SETTINGS: SettingsValues = { morning: '06:30', evening: '20:00', weekday: '6', consult: '20:30' }

export const readSettingsValues = (form: URLSearchParams): SettingsValues => ({
  morning: field(form, 'morning'),
  evening: field(form, 'evening'),
  weekday: field(form, 'weekday'),
  consult: field(form, 'consult'),
})

export function settingsFrom(values: SettingsValues): { settings: Settings } | { error: string } {
  const morning = parseTime(values.morning)
  const evening = parseTime(values.evening)
  const time = parseTime(values.consult)
  if (!morning || !evening || !time || !/^[0-6]$/.test(values.weekday)) {
    return { error: '時刻と曜日を、すべて選んでください。' }
  }
  if (morning >= evening) return { error: '夜の時刻は、朝の時刻より後にしてください。' }
  return { settings: { morning, evening, consult: { weekday: Number(values.weekday), time } } }
}
