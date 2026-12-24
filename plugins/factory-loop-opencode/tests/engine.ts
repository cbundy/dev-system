// Which engine checks run on OpenCode, and the run itself. tests/engine-checks-opencode.test.js at the
// repository's root calls both, under `npm test`.
//
// The adapter comes in two parts, a module each, and each switches its cases on by being there. From then
// on every case runs that waiting.json does not name, and the run fails while waiting.json still names
// one: an adapter whose checks do not all run never passes for one that does.
//
// By hand, whatever waiting.json says, all of a part's cases or the ones named, on the part's own module
// or another:
//
//   node plugins/factory-loop-opencode/tests/engine.ts loop|rules [--adapter=<module>] [case...]
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { loopCases } from '../../factory-loop/tests/engine/loop-cases.ts'
import { split } from '../../factory-loop/tests/engine/suite.ts'
import type { Case, NotRun, Rig } from '../../factory-loop/tests/engine/suite.ts'
import { rulesCases } from '../../factory-loop-workspace/tests/engine/rules-cases.ts'
import { withOpenCode } from './harness.ts'
import type { Harness } from './harness.ts'
import { loopRig, rulesRig } from './rig.ts'

const PLUGIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')

export type Part = 'loop' | 'rules'
type AnyCase = { id: string; what: string; run: (h: Harness, adapter: string) => Promise<void> }

const on = <R extends Rig>(cases: readonly Case<R>[], rig: (h: Harness, adapter: string) => Promise<R>): AnyCase[] => cases.map(c => ({ id: c.id, what: c.what, run: async (h, adapter) => c.run(await rig(h, adapter)) }))

// file: the part's module, in the plugin's folder. sign: what only that part's code has a use for, by
// which one that lives in another file is found
export const PARTS: Record<Part, { title: string; file: string; issue: number; sign: RegExp; cases: AnyCase[] }> = {
  loop: { title: 'the loop', file: 'loop.ts', issue: 1410, sign: /\bLoopEvents\b|factory-loop\/hooks\/register\b/, cases: on(loopCases, loopRig) },
  rules: { title: 'the slot rules', file: 'rules.ts', issue: 1411, sign: /\bCompanionEvents\b|factory-loop-workspace\/hooks\/register\b/, cases: on(rulesCases, rulesRig) },
}

// Plan: the cases to run, those that are not with the reason, and what is wrong with that.
export type Plan = { run: AnyCase[]; named: [string, string][]; wrong: string | null }

// plan: plugin, the plugin's source files by their path in its folder; waiting, a part of waiting.json.
export function plan(part: Part, plugin: Record<string, string>, waiting: string[]): Plan {
  const { title, file, issue, sign, cases } = PARTS[part]
  const why = plugin[file] === undefined ? `the OpenCode adapter for ${title} is not there yet (#${issue})` : 'waiting.json still names them'
  const notRun: NotRun = Object.fromEntries((plugin[file] === undefined ? cases.map(c => c.id) : waiting).map(id => [id, why]))
  // an unknown name in waiting.json is an error either way
  split(cases, Object.fromEntries(waiting.map(id => [id, why])))
  const { run, named } = split(cases, notRun)
  const elsewhere = Object.keys(plugin).find(f => sign.test(plugin[f] ?? ''))
  if (plugin[file] === undefined && elsewhere !== undefined) return { run, named, wrong: `${elsewhere} looks like the adapter for ${title}, and its checks do not run: they look for it in ${file} (plugins/factory-loop-opencode/README.md)` }
  if (plugin[file] !== undefined && waiting.length > 0) return { run, named, wrong: `the adapter for ${title} is there, and ${waiting.length} of its checks do not run: take them out of tests/waiting.json once they pass: ${waiting.join(', ')}` }
  return { run, named, wrong: null }
}

// source: the plugin's own code, without its tests.
export function source(dir = PLUGIN): Record<string, string> {
  const files = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter(f => /\.(ts|js|mjs)$/.test(f) && !/^(tests|node_modules)\//.test(f))
  return Object.fromEntries(files.map(f => [f, readFileSync(path.join(dir, f), 'utf8')]))
}

export const waitingFor = (part: Part): string[] => (JSON.parse(readFileSync(path.join(PLUGIN, 'tests', 'waiting.json'), 'utf8')) as Record<Part, string[]>)[part]

// runCase: one case, on a server of its own. adapter: the module under test.
export async function runCase(part: Part, id: string, adapter = path.join(PLUGIN, PARTS[part].file)): Promise<void> {
  const c = PARTS[part].cases.find(x => x.id === id)
  if (c === undefined) throw new Error(`no such engine check: ${id}`)
  if (!existsSync(adapter)) throw new Error(`there is no adapter at ${adapter}`)
  await withOpenCode(h => c.run(h, adapter))
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [part = 'loop', ...rest] = process.argv.slice(2)
  const ids = rest.filter(a => !a.startsWith('--'))
  const module = rest.find(a => a.startsWith('--adapter='))?.slice('--adapter='.length)
  const left = ids.length > 0 ? ids : PARTS[part as Part].cases.map(c => c.id)
  const inTurn = async () => {
    for (let id = left.shift(); id !== undefined; id = left.shift()) {
      await runCase(part as Part, id, module === undefined ? undefined : path.resolve(module)).then(
        () => console.log(`ok   ${id}`),
        (err: Error) => ((process.exitCode = 1), console.log(`FAIL ${id}: ${err.message}`)),
      )
    }
  }
  await Promise.all([inTurn(), inTurn(), inTurn()])
}
