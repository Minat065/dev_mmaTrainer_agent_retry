import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { REPO_ROOT } from '../src/run.ts'
import { claudeStub, tempDir } from './helpers.ts'

type Demo = { output: string; url: string; root: string; stop: () => Promise<number | null> }

async function startDemo(t: TestContext, args: string[], env: Record<string, string> = {}): Promise<Demo> {
  const child = spawn(process.execPath, [join(import.meta.dirname, '../src/demo.ts'), ...args], {
    env: { ...process.env, TMPDIR: tempDir(), COACH_PORT: '0', COACH_ENGINE: 'rules', ...env },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  t.after(() => child.kill('SIGKILL'))
  let output = ''
  await new Promise<void>((resolve, reject) => {
    child.on('exit', (code) => reject(new Error(`デモが終わった: ${code}`)))
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      output += chunk
      if (output.includes('アプリの中の日時')) resolve()
    })
  })
  const stop = async (): Promise<number | null> => {
    const exited = once(child, 'exit')
    child.kill('SIGTERM')
    return (await exited)[0]
  }
  return { output, url: /http:\S+/.exec(output)?.[0] ?? '', root: /データ: (\S+)/.exec(output)?.[1] ?? '', stop }
}

const page = async (demo: Demo, path: string): Promise<string> => {
  const response = await fetch(new URL(path, demo.url))
  assert.equal(response.status, 200)
  return response.text()
}

const scenes: [string[], string, RegExp][] = [
  [['--scene', 'morning', '--at', '06:30'], '/', /<h1>今日の体調は？<\/h1>[\s\S]*限定スパーリング/],
  [['--scene', 'evening'], '/', /<h1>今日の練習は、できましたか？<\/h1>[\s\S]*重い日の版/],
  [['--scene', 'consult'], '/consult', /<h1>決めていないことが \d+ 件<\/h1>[\s\S]*記録のない練習日が 1 日ある[\s\S]*来週だけ昼に使える/],
  [['--scene', 'first-run'], '/', /<h1>最初に、これだけ決めます<\/h1>/],
  [['--at', '05:00'], '/records', /<h1>直近 4 週間の記録<\/h1>[\s\S]*<p>記録なし<\/p>[\s\S]*class="mark partial"/],
]
for (const [args, path, expected] of scenes) {
  test(`デモ ${args.join(' ')}`, async (t) => {
    const demo = await startDemo(t, args)
    assert.match(await page(demo, path), expected)
    assert.ok(existsSync(demo.root))
    assert.ok(!realpathSync(demo.root).startsWith(realpathSync(REPO_ROOT)))
    assert.doesNotMatch(demo.output, /スパーリング|筋力/)
    assert.equal(await demo.stop(), 0)
  })
}

test('環境変数で選んだ Claude が、リポジトリの場所で案を作り、画面に出る', async (t) => {
  const claude = claudeStub(`
const { baseline } = JSON.parse(stdin.slice(stdin.indexOf('{')))
const days = baseline.days.map(({ date, sessions }) => ({ date, sessions, because: '代わりの Claude が作った案' }))
setTimeout(() => console.log(JSON.stringify({ is_error: false, structured_output: { days, topics: [] } })), 1500)`)
  const demo = await startDemo(t, ['--scene', 'consult'], { COACH_ENGINE: 'claude', COACH_CLAUDE_BIN: claude.bin })
  assert.match(await page(demo, '/consult'), /来週の案を起案中です/)

  let body = ''
  for (let tries = 0; tries < 50 && !body.includes('代わりの Claude'); tries += 1) {
    await wait(200)
    body = await page(demo, '/consult')
  }
  assert.match(body, /代わりの Claude が作った案/)
  assert.match(body, /限定スパーリング/)
  assert.equal(realpathSync(claude.seen().cwd), realpathSync(REPO_ROOT))
  assert.equal(await demo.stop(), 0)
})
