import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { addDays, localDate, mondayOf, moment, parseDate, parseTime, stamp } from '../src/time.ts'

afterEach(() => {
  process.env['TZ'] = 'Asia/Tokyo'
})

test('日付は UTC ではなく手元の暦で決まる', () => {
  process.env['TZ'] = 'Asia/Tokyo'
  const dawn = new Date('2026-06-02T21:30:00Z')
  assert.equal(localDate(dawn), '2026-06-03')
  assert.equal(stamp(dawn), '2026-06-03T06:30:00+09:00')
})

test('夏時間の切り替えをまたいでも、1 日ずつ進む', () => {
  process.env['TZ'] = 'America/New_York'
  assert.equal(addDays('2026-10-31', 1), '2026-11-01')
  assert.equal(addDays('2026-11-01', 1), '2026-11-02')
  assert.equal(addDays('2026-03-09', -1), '2026-03-08')
  assert.equal(moment('2026-11-02', '00:00').getTime() - moment('2026-11-01', '00:00').getTime(), 25 * 3_600_000)
})

test('週は月と年をまたぐ', () => {
  assert.equal(mondayOf('2027-01-03'), '2026-12-28')
  assert.equal(mondayOf('2026-06-01'), '2026-06-01')
  assert.equal(addDays('2026-12-28', 7), '2027-01-04')
  assert.equal(addDays('2028-02-28', 1), '2028-02-29')
})

test('実在しない日付と時刻を拒む', () => {
  for (const value of ['2026-02-30', '2026-13-01', '26-01-01', '../../etc', '', null, 20260101]) assert.equal(parseDate(value), null)
  for (const value of ['24:00', '6:30', '06:60', '', undefined]) assert.equal(parseTime(value), null)
  assert.equal(parseDate('2026-12-31'), '2026-12-31')
  assert.equal(parseTime('06:30'), '06:30')
})
