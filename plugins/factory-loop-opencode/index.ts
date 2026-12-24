// The factory loop as a plugin of an OpenCode server, for one main checkout and its worktrees. OpenCode sets up
// a copy of it in every folder it opens: each defines the factory's agents, skills and tools there, and the main
// checkout's own copy runs the loop (loop.ts). README.md says how to start the server.
import { spawnSync } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import type { LoopEvents } from '../factory-loop/hooks/host'
import { REMOVED_TOOLS, defineAgents, defineSkills } from './agents'
import type { Ctx as AgentCtx } from './agents'
import { offerStepAnswer } from './answer'
import { attach as attachLoop } from './loop'
import type { Ctx as LoopCtx } from './loop'
import { MAIN_MODEL } from './models'
import { OPENROUTER, openRouterProvider, pinModels } from './openrouter'
import type { ModelEditor } from './openrouter'

type ProviderEditor = {
  get: (provider: string) => unknown
  update: (provider: string, edit: (provider: { settings?: Record<string, unknown> }) => void) => void
  remove: (provider: string) => void
}

// Context: what this uses of OpenCode's plugin context (Plugin.Context in @opencode/plugin 2.6.7). options.main:
// the main checkout, by the path it is opened by; mainModel: the main conversation's model; the rest are the
// loop's (its README).
type Context = AgentCtx & LoopCtx & {
  provider: { transform: (edit: (providers: ProviderEditor) => void) => Promise<unknown> }
  model: { transform: (edit: (models: ModelEditor) => void) => Promise<unknown> }
}

const HERE = path.dirname(fileURLToPath(import.meta.url))
const LOOP = path.join(HERE, '..', 'factory-loop', 'hooks')
const RULES = path.join(HERE, 'rules.ts')
const COMPANION = path.join(HERE, '..', 'factory-loop-workspace', 'hooks')

// repositoryOf: the repository that a folder is a checkout of, which its worktrees share; null: of none.
function repositoryOf(folder: string): string | null {
  const { status, stdout } = spawnSync('git', ['-C', folder, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8' })
  return status === 0 ? realpathSync(stdout.trim()) : null
}

// mainOf: the main checkout. The factory never guesses it: a server may open any folder.
function mainOf(option: unknown): { main: string; repository: string } {
  if (typeof option !== 'string' || !path.isAbsolute(option)) throw new Error('factory-loop: set the option `main` to the absolute path of the main checkout')
  const main = path.resolve(option)
  const repository = repositoryOf(main)
  if (repository === null) throw new Error(`factory-loop: the option \`main\` is ${main}, which is no git checkout`)
  return { main, repository }
}

// loopEvents: the loop, anew at each start of it. It keeps its state in its modules, and one that has been
// stopped, for OpenCode sets a copy up again without loading it again, must not go on with the old one's.
function loopEvents(): LoopEvents {
  const { cache, resolve } = createRequire(import.meta.url)
  let options: Parameters<LoopEvents['loaded']>[0] = {}
  let current: LoopEvents | undefined
  const loop = (): LoopEvents => {
    if (current === undefined) throw new Error('the factory loop has not started')
    return current
  }
  return {
    loaded: given => void (options = given),
    sessionStarted: async ($, e) => {
      for (const file of Object.keys(cache)) if (file.startsWith(LOOP + path.sep)) delete cache[file]
      current = ((await import(resolve(path.join(LOOP, 'register.ts')))) as { loop: LoopEvents }).loop
      current.loaded(options)
      await current.sessionStarted($, e)
    },
    sessionActive: $ => loop().sessionActive($),
    sessionEnding: ($, e) => loop().sessionEnding($, e),
    turnStarted: ($, e) => loop().turnStarted($, e),
    turnEnded: ($, e) => loop().turnEnded($, e),
    commandRun: ($, args) => loop().commandRun($, args),
    toolCalled: ($, e) => loop().toolCalled($, e),
  }
}

// attachRules: the slot rules, once they are here (#1411). Without them no agent starts: the loop holds every
// step until it hears from them (../factory-loop/hooks/v2/workspace.ts). Until rules.ts is here, a file that
// names their module is taken for it by the engine checks (tests/engine.ts), so its path is put together.
async function attachRules(ctx: Context): Promise<() => void | Promise<void>> {
  if (!existsSync(RULES)) return () => {}
  const { attach } = (await import(RULES)) as { attach: (ctx: Context, events: unknown) => Promise<void | (() => void | Promise<void>)> }
  const { companionOf } = (await import(path.join(COMPANION, 'register.ts'))) as { companionOf: (engine: string) => unknown }
  return (await attach(ctx, companionOf('OpenCode'))) ?? (() => {})
}

export default {
  id: 'factory-loop',
  setup: async (given: Context) => {
    // else a branch's own .opencode/ could run code in this server, with every key it has
    if (process.env.OPENCODE_DISABLE_PROJECT_CONFIG !== '1') throw new Error('factory-loop: start the server with OPENCODE_DISABLE_PROJECT_CONFIG=1')
    const { main, repository } = mainOf(given.options.main)
    if (repositoryOf(given.location.directory) !== repository) return
    const ctx = Object.create(given, { options: { enumerable: true, value: Object.freeze({ mainModel: MAIN_MODEL, ...given.options, main }) } }) as Context

    await defineAgents(ctx)
    await defineSkills(ctx)
    await ctx.tool.transform(tools => REMOVED_TOOLS.forEach(name => tools.remove(name)))
    await ctx.provider.transform(providers => {
      // OpenCode's own free models, whose makers may keep what they are sent
      providers.remove('opencode')
      if (providers.get(OPENROUTER) !== undefined) providers.update(OPENROUTER, provider => Object.assign(provider, openRouterProvider(provider.settings)))
    })
    await ctx.model.transform(pinModels)
    await offerStepAnswer(ctx)
    const detachRules = await attachRules(ctx)
    const detachLoop = await attachLoop(ctx, loopEvents())
    return async () => {
      await detachLoop()
      await detachRules()
    }
  },
}
