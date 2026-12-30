import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CONDITIONS, decideInstruction } from '../src/domain.ts'
import type { Condition, DayPlan, Stop } from '../src/domain.ts'
import { MON, plan, session } from './helpers.ts'

const withLight = session('a', { light: '軽い版a' })
const withoutLight = session('b')
const symptom: Stop = { kind: 'symptom', since: MON }
const head: Stop = { kind: 'head', since: MON, symptomSince: null }

const cases: [string, DayPlan | null, Condition | null, Stop, unknown][] = [
  ['採用した日は計画のまま', plan('adopted', [withLight, withoutLight]), null, null, ['planned 内容a', 'planned 内容b']],
  ['修正した日は計画のまま', plan('revised', [withLight]), 'usual', null, ['planned 内容a']],
  ['重い日は決めた版だけ替える', plan('adopted', [withLight, withoutLight]), 'heavy', null, ['light 軽い版a', 'planned 内容b']],
  ['重くても版がなければ計画のまま', plan('adopted', [withoutLight]), 'heavy', null, ['planned 内容b']],
  ['空の日は休み', plan('adopted', []), 'usual', null, 'rest'],
  ['重くても休みは休み', plan('adopted', []), 'heavy', null, 'rest'],
  ['草案は届けない', plan('draft', [withLight]), 'usual', null, 'undecided'],
  ['保留は届けない', plan('deferred', [withLight]), 'usual', null, 'undecided'],
  ['計画がない', null, 'usual', null, 'undecided'],
  ['痛みや症状で止める', plan('adopted', [withLight]), 'symptom', null, 'stopped symptom'],
  ['頭で止める', plan('adopted', [withLight]), 'head', null, 'stopped head'],
  ['頭の返事は症状の停止に優先する', plan('adopted', [withLight]), 'head', symptom, 'stopped head'],
  ['計画がなくても止める', null, null, head, 'stopped head'],
]

for (const [name, day, condition, stop, expected] of cases) {
  test(name, () => {
    const instruction = decideInstruction(day, condition, stop)
    const actual =
      instruction.kind === 'train'
        ? instruction.sessions.map(({ version, text }) => `${version} ${text}`)
        : instruction.kind === 'stopped'
          ? `stopped ${instruction.stop}`
          : instruction.kind
    assert.deepEqual(actual, expected)
    assert.match(instruction.reason, /。$/)
  })
}

test('どの返事でも、止めた練習は始まらない', () => {
  for (const condition of [null, ...CONDITIONS]) {
    assert.equal(decideInstruction(plan('adopted', [withLight]), condition, symptom).kind, 'stopped')
    const stopped = decideInstruction(plan('adopted', [withLight]), condition, head)
    assert.equal(stopped.kind === 'stopped' && stopped.stop, 'head')
  }
})
