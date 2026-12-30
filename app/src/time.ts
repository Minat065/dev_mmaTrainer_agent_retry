export type DateStr = `${number}-${number}-${number}`
export type TimeStr = `${number}:${number}`
export type Clock = () => Date

const pad = (value: number, width = 2): string => String(value).padStart(width, '0')

export const localDate = (at: Date): DateStr =>
  `${pad(at.getFullYear(), 4)}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}` as DateStr

export const localTime = (at: Date): TimeStr => `${pad(at.getHours())}:${pad(at.getMinutes())}` as TimeStr

export function moment(date: DateStr, time: TimeStr): Date {
  const [year = 0, month = 1, day = 1] = date.split('-').map(Number)
  const [hour = 0, minute = 0] = time.split(':').map(Number)
  return new Date(year, month - 1, day, hour, minute)
}

export function addDays(date: DateStr, count: number): DateStr {
  const noon = moment(date, '12:00')
  noon.setDate(noon.getDate() + count)
  return localDate(noon)
}

export const weekdayOf = (date: DateStr): number => (moment(date, '12:00').getDay() + 6) % 7

export const mondayOf = (date: DateStr): DateStr => addDays(date, -weekdayOf(date))

export function parseDate(value: unknown): DateStr | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const date = value as DateStr
  return localDate(moment(date, '12:00')) === date ? date : null
}

export function parseTime(value: unknown): TimeStr | null {
  return typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value) ? (value as TimeStr) : null
}

export function stamp(at: Date): string {
  const offset = -at.getTimezoneOffset()
  const sign = offset < 0 ? '-' : '+'
  const zone = `${sign}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`
  return `${localDate(at)}T${localTime(at)}:${pad(at.getSeconds())}${zone}`
}

export const WEEKDAYS = ['月', '火', '水', '木', '金', '土', '日'] as const

export function dayLabel(date: DateStr): string {
  const [, month, day] = date.split('-').map(Number)
  return `${month}/${day}（${WEEKDAYS[weekdayOf(date)]}）`
}

export const timeLabel = (time: TimeStr): string => time.replace(/^0/, '')

export const stampLabel = (at: string): string => timeLabel(localTime(new Date(at)))
