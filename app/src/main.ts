import { closeOnSignal, configFrom, dataRootFrom, explainAndExit, run } from './run.ts'

try {
  const running = await run({ dataRoot: dataRootFrom(process.env), config: configFrom(process.env), clock: () => new Date() })
  closeOnSignal(running)
  console.log(`コーチを起動しました。${running.url}`)
  console.log('止めるときは Ctrl+C を押してください。')
} catch (error) {
  explainAndExit(error)
}
