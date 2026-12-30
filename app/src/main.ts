import { mkdirSync } from 'node:fs'
import { REPO_ROOT, closeOnSignal, configFrom, explainAndExit, run } from './run.ts'

try {
  const dataRoot = process.env['COACH_DATA_DIR'] || REPO_ROOT
  mkdirSync(dataRoot, { recursive: true, mode: 0o700 })
  const running = await run({ dataRoot, config: configFrom(process.env), clock: () => new Date() })
  closeOnSignal(running)
  console.log(`コーチを起動しました。${running.url}`)
  console.log('止めるときは Ctrl+C を押してください。')
} catch (error) {
  explainAndExit(error)
}
