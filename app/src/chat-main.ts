import { text } from 'node:stream/consumers'
import { parseArgs } from 'node:util'
import { placeOf, render, respond, viewOf } from './chat.ts'
import type { Place } from './chat.ts'
import { ConfigError, configFrom, dataRootFrom, describe, openCoach } from './run.ts'

const SCREENS = ['today', 'consult', 'records', 'settings'] as const
const USAGE = `使い方:
  npm run -s chat -- [--screen ${SCREENS.join('|')}]
  npm run -s chat -- --to 宛先 （返事は標準入力から渡す）`

function valuesIn(args: string[]): { screen?: string; to?: string } {
  try {
    return parseArgs({ args, options: { screen: { type: 'string' }, to: { type: 'string' } } }).values
  } catch {
    throw new ConfigError(USAGE)
  }
}

function requestFrom(argv: string[]): { place: Place; to: string | undefined } {
  const { screen = 'today', to } = valuesIn(argv.at(-1) === '--to' ? [...argv, ''] : argv)
  const name = SCREENS.find((candidate) => candidate === screen)
  if (!name) throw new ConfigError(USAGE)
  return { place: placeOf(name), to }
}

let consequence = ''
try {
  const { place, to } = requestFrom(process.argv.slice(2))
  if (to !== undefined) consequence = '\n返事は記録していません。'
  const config = configFrom(process.env)
  const reply = to === undefined ? null : { to, text: await text(process.stdin) }
  const { coach, release } = openCoach({
    dataRoot: dataRootFrom(process.env),
    config,
    clock: () => new Date(),
    onError: (error) => console.error(describe(error)),
  })
  try {
    coach.reconcile()
    if (reply) consequence = '\n返事を記録できたか分かりません。今日の画面で確かめてください。'
    const turn = reply ? respond(coach, reply) : { notice: [], place }
    if (turn.place.name === 'consult') await coach.settled()
    process.stdout.write(render(turn, viewOf(coach)))
  } finally {
    coach.stop()
    await coach.settled()
    release()
  }
} catch (error) {
  console.error(`${describe(error)}${consequence}`)
  process.exitCode = 1
}
