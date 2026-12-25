// The whole factory with the real models, on a machine made for it: one small issue goes from ready to merged on a
// real OpenCode server. GitHub, the event store and the pool are stand-ins (world.ts), so no repository is touched.
// It costs about half a dollar, and says what each agent cost. Not part of `npm test`.
//
//   node plugins/factory-loop-opencode/tests/real-run.ts --key-file=/path/to/an/openrouter/key [--kill] [--max-usd=2] [--minutes=45] [--out=/tmp/real-run]
//
// Agents of a real model get a shell here, as in the factory. Run it in a container that holds nothing but the key,
// and give that key a spending limit of its own.
//
// --kill: the server is killed while the builder works, and started again. --out: where everything the run leaves
// is kept: what each agent said and did, the comments, the change. It ends with one line for each thing that must
// hold, and exit code 0 when all do.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { missing, sleep, withOpenCode } from './harness.ts'
import type { Json, Server } from './harness.ts'
import { RELEASE, worldIn } from './world.ts'
import type { World } from './world.ts'

const PLUGIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const FACTORY = 'acme__widgets'
// for a session that names no model; the factory's agents all do
const SPARE = 'openrouter/deepseek/deepseek-v4.1-flash-1214'

// --- the work -----------------------------------------------------------------------------------------

const TITLE = 'parseDuration: read days, weeks and combined forms'
const BODY = `\`parseDuration\` reads one number and one unit: \`90s\`, \`5m\`, \`2h\`. People write \`1h30m\` and \`2d\` in their settings, and get an error.

## Done when

- \`d\` (days) and \`w\` (weeks) are units too.
- Units can be combined, largest first, each at most once: \`1h30m\` is 5400, \`1w2d\` is 777600.
- \`30m1h\`, \`1h1h\` and \`1h 30m\` still throw a \`RangeError\`.
- Tests cover each of these.
`
// what the merged code must do, whatever its tests say; null: a RangeError
const EXPECTED: Record<string, number | null> = { '90s': 90, '5m': 300, '2h': 7200, '2d': 172800, '1w': 604800, '1h30m': 5400, '1w2d': 777600, '30m1h': null, '1h1h': null, '1h 30m': null, '': null, '5': null, 'm': null, '-5m': null, '1h30': null, 'x1h': null }

// The repository. Its gate asks for a line in CHANGELOG.md, which only CONTRIBUTING.md mentions, so a builder is
// often sent back once.
const FILES: Record<string, string> = {
  'package.json': `${JSON.stringify({ name: 'widgets', version: '1.0.0', type: 'module', scripts: { test: 'node --test', gate: 'node tools/check-docs.js && node tools/check-changelog.js && node --test' } }, null, 2)}\n`,
  'README.md': '# widgets\n\nSmall helpers for times and lists. Run the tests with `npm test`. Every form that `parseDuration` reads is listed in `docs/duration.md`.\n',
  'CONTRIBUTING.md': '# Contributing\n\nEach change adds its own line to `CHANGELOG.md`, under "Unreleased".\n',
  'CHANGELOG.md': '# Changelog\n\n## Unreleased\n\n## 1.0.0\n\n- First release.\n',
  'docs/duration.md': '# Durations\n\n| unit | means |\n|---|---|\n| s | seconds |\n| m | minutes |\n| h | hours |\n',
  'src/duration.js': `const UNITS = { s: 1, m: 60, h: 3600 }

// parseDuration: '90s' is 90, '5m' is 300. Throws a RangeError on anything else.
export function parseDuration(text) {
  const found = /^(\\d+)([smh])$/.exec(text)
  if (found === null) throw new RangeError(\`not a duration: \${text}\`)
  return Number(found[1]) * UNITS[found[2]]
}
`,
  'src/list.js': 'export const last = list => list[list.length - 1]\n',
  'test/duration.test.js': `import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseDuration } from '../src/duration.js'

test('reads one unit', () => {
  assert.equal(parseDuration('90s'), 90)
  assert.equal(parseDuration('5m'), 300)
  assert.equal(parseDuration('2h'), 7200)
})

test('refuses what is no duration', () => {
  for (const text of ['', '5', 'm', '-5m', '5 m']) assert.throws(() => parseDuration(text), RangeError)
})
`,
  'tools/check-docs.js': `// the units that people write are all in docs/duration.md
import { readFileSync } from 'node:fs'
import { parseDuration } from '../src/duration.js'

const reads = unit => {
  try {
    return parseDuration('1' + unit) > 0
  } catch {
    return false
  }
}
const docs = readFileSync('docs/duration.md', 'utf8')
const missing = [...'smhdwy'].filter(u => reads(u) && !docs.includes(\`| \${u} |\`))
if (missing.length > 0) {
  console.error(\`docs/duration.md has no row for: \${missing.join(', ')}\`)
  process.exit(1)
}
`,
  'tools/check-changelog.js': `// a change says what it is about in CHANGELOG.md
import { readFileSync } from 'node:fs'

const unreleased = /## Unreleased\\n([^]*?)\\n## /.exec(readFileSync('CHANGELOG.md', 'utf8'))?.[1] ?? ''
if (!/^- \\S/m.test(unreleased)) {
  console.error('CHANGELOG.md has no line for this change under "Unreleased"')
  process.exit(1)
}
`,
}

// --- the run --------------------------------------------------------------------------------------------

const option = (name: string) => process.argv.slice(2).find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3)
const isKill = process.argv.includes('--kill')
const keyFile = option('key-file')
const maxUsd = Number(option('max-usd') ?? 2)
const maxMs = Number(option('minutes') ?? 45) * 60_000
const out = path.resolve(option('out') ?? '/tmp/real-run')

const linesOf = (file: string): Json[] => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(l => l !== '').map(l => JSON.parse(l)) : [])
const began = Date.now()
const say = (...text: unknown[]) => console.log(`${((Date.now() - began) / 1000).toFixed(0).padStart(5)} s`, ...text)

type Entry = { kind: string; key: string; status: string }
const entriesOf = (w: World): Entry[] =>
  w.calls().filter(c => c.program === 'fabriek-event' && c.args[1] === 'loop_entry').map(c => JSON.parse(c.args[c.args.indexOf('--data') + 1] as string))

// used: what OpenRouter itself says that the key has spent, in dollars.
async function used(key: string): Promise<number> {
  const r = await fetch('https://openrouter.ai/api/v1/key', { headers: { authorization: `Bearer ${key}` } })
  if (!r.ok) throw new Error(`OpenRouter does not take the key: HTTP ${r.status}`)
  return ((await r.json()) as { data: { usage: number } }).data.usage
}

// behaves: whether the merged code reads and refuses what the issue says; the text says where it does not.
async function behaves(source: string): Promise<string> {
  const { parseDuration } = (await import(`data:text/javascript,${encodeURIComponent(source)}`)) as { parseDuration: (text: string) => number }
  const wrong = Object.entries(EXPECTED).filter(([text, wanted]) => {
    try {
      return parseDuration(text) !== wanted
    } catch (err) {
      return wanted !== null || !(err instanceof RangeError)
    }
  })
  return wrong.map(([text]) => JSON.stringify(text)).join(', ')
}

// holds: whether a file under `dir` has the key in it.
function holds(dir: string, key: string): string | undefined {
  return readdirSync(dir, { recursive: true, withFileTypes: true }).filter(f => f.isFile()).map(f => path.join(f.parentPath, f.name)).find(f => readFileSync(f).includes(key))
}

async function run(key: string): Promise<boolean> {
  const before = await used(key)
  mkdirSync(out, { recursive: true })
  return withOpenCode(async h => {
    const w = worldIn(path.join(h.dir, 'world'), { queue: [5], issues: { 5: { title: TITLE, body: BODY } }, milestone: RELEASE.ready, merges: true, config: { mode: 'act', gateCommands: ['npm run --silent gate'] } })
    for (const [name, text] of Object.entries(FILES)) {
      mkdirSync(path.dirname(path.join(w.main, name)), { recursive: true })
      writeFileSync(path.join(w.main, name), text)
    }
    w.git(w.main, 'rm', '-q', 'a.txt')
    w.git(w.main, 'add', '-A')
    w.git(w.main, 'commit', '-qm', 'Durations and lists')
    w.git(w.main, 'push', '-q', 'origin', 'HEAD:main')
    const start = w.git(w.main, 'rev-parse', 'HEAD')

    let server: Server | undefined
    let config = ''
    const serve = async () => {
      server = await h.serve({
        cwd: w.main,
        env: { ...w.env, OPENCODE_DISABLE_PROJECT_CONFIG: '1', FABRIEK_BUDGET_USD: String(maxUsd) },
        plugins: [{ package: PLUGIN, options: { main: w.main } }],
        config: { model: SPARE, providers: { openrouter: { settings: { apiKey: `{file:${path.resolve(keyFile as string)}}` } } } },
        ...(server === undefined ? {} : { again: server }),
      })
      config = path.join(server.home, '.config', 'opencode', 'factory-loop')
      mkdirSync(config, { recursive: true })
      writeFileSync(path.join(config, 'config.json'), JSON.stringify(w.config))
      await server.wake(w.main)
      return server
    }
    let s = await serve()
    say('the plugin is loaded')
    const sessions = (): Promise<Json[]> => s.api('GET', '/api/session?limit=100')
    const rules = () => linesOf(path.join(config, FACTORY, 'companion.jsonl'))
    const spent = async () => (await sessions()).reduce((sum, x) => sum + (x.cost ?? 0), 0)

    let kills = 0
    let said = 0
    let isOver = false
    let why = ''
    while (!isOver && why === '') {
      await sleep(2000)
      const entries = entriesOf(w)
      for (const e of entries.slice(said)) say(e.kind, e.key, e.status)
      said = entries.length
      const builder = isKill && kills === 0 ? (await sessions()).find(x => x.agent === 'builder') : undefined
      // it has read its brief by then, and is at work
      if (builder !== undefined && (await s.messages(builder.id)).filter(m => m.type === 'assistant').length > 2) {
        kills++
        say('the server is killed, with the builder at work')
        await s.stop('SIGKILL')
        s = await serve()
        say('and started again')
      }
      isOver = w.calls().some(c => c.program === 'treehouse' && c.args[0] === 'return')
      if (Date.now() - began > maxMs) why = `it took more than ${maxMs / 60_000} minutes`
      else if ((await spent()) > maxUsd) why = `it cost more than $${maxUsd}`
    }
    say(isOver ? 'the issue is closed and its slot given back' : `stopped: ${why}`)

    const all: { session: Json; messages: Json[] }[] = []
    for (const session of await sessions()) all.push({ session, messages: await s.messages(session.id) })
    const cost = await spent()
    await s.stop()
    writeFileSync(path.join(out, 'sessions.json'), JSON.stringify(all, null, 1))
    writeFileSync(path.join(out, 'world.json'), JSON.stringify({ calls: w.calls(), comments: w.comments(), prs: w.prs() }, null, 1))
    cpSync(config, path.join(out, 'factory-loop'), { recursive: true })
    cpSync(path.join(s.home, '.local', 'share', 'opencode', 'log'), path.join(out, 'log'), { recursive: true })
    const isMerged = w.merged().length > 0
    if (isMerged) writeFileSync(path.join(out, 'merged.diff'), w.git(w.origin, 'diff', start, 'main'))

    for (const { session, messages } of all) {
      const calls = messages.flatMap(m => (m.type === 'assistant' ? m.content : [])).filter((p: Json) => p.type === 'tool')
      say(`${session.agent}: ${session.outcome}, ${calls.length} calls, ${calls.filter((c: Json) => c.state.status === 'error').length} failed, $${(session.cost ?? 0).toFixed(4)} on ${session.model?.id}`)
    }
    // OpenRouter counts a call some seconds after it
    await sleep(10_000)
    const bill = (await used(key)) - before
    const steps = entriesOf(w).filter(e => e.kind === 'agent-step' && e.status !== 'running')
    const wrong = isMerged ? await behaves(w.git(w.origin, 'show', 'main:src/duration.js')) : 'nothing was merged'
    const leak = holds(out, key)
    const gates = rules().map(l => l.cause)
    const checks: [string, boolean, string][] = [
      ['the issue was merged and its slot given back', isOver && isMerged, why],
      ['the merged code does what the issue asks', wrong === '', wrong],
      ['the stop gate passed before the review', gates.includes('gate-pass'), `${gates.filter(c => c === 'gate-fail').length} times failed first`],
      ['every attempt of every step ended well', steps.length > 0 && steps.every(e => e.status === 'done'), steps.map(e => `${e.key} ${e.status}`).join(', ')],
      ["OpenCode's own count of the cost is OpenRouter's", Math.abs(bill - cost) < 0.01 + 0.05 * cost, `$${cost.toFixed(4)} and $${bill.toFixed(4)}`],
      ['the key is in nothing that the run left', leak === undefined, leak ?? ''],
      ...(isKill ? [['the server was killed once, and nothing was done twice', kills === 1 && new Set(all.map(x => x.session.title)).size === all.length, `${all.length} sessions`] as [string, boolean, string]] : []),
    ]
    for (const [what, isTrue, detail] of checks) console.log(`${isTrue ? 'YES' : 'NO '} ${what}${detail === '' ? '' : ` | ${detail}`}`)
    return checks.every(c => c[1])
  }, maxMs + 180_000)
}

if (keyFile === undefined || !(maxUsd > 0) || !(maxMs > 0)) {
  console.error('usage: node plugins/factory-loop-opencode/tests/real-run.ts --key-file=<path> [--kill] [--max-usd=2] [--minutes=45] [--out=/tmp/real-run]')
  process.exit(2)
}
const why = await missing()
if (why !== null) {
  console.error(why)
  process.exit(2)
}
process.exitCode = (await run(readFileSync(keyFile, 'utf8').trim())) ? 0 : 1
