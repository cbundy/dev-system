// The loop's Claude Code adapter: hostOf builds the Host the loop runs on (host.ts) from a hook's $.
// The files that still take the engine's own $, register.ts (the module hooks.json loads) among
// them, move behind it in #1406.
//
// `claude plugin validate` reads what the module does from this file's text, and refuses what it
// cannot list. So every call is spelled $.noun.event(...), `$` and its nouns are never a value or a
// spread and are passed only to a function declaration, and a variable's name and a state reference
// are literals here: hence the table of variables and one state reference per key.
import type { EngineInterface } from 'claude-code'

import type { PassSummary } from '../types'
import type { Host } from './host'

const lastPassRef = { plugin: 'factory-loop', key: 'lastPass' } as const

// every variable the loop reads
function variables($: EngineInterface): Record<string, () => Promise<string | undefined>> {
  return {
    CALLUM_FLOW_DESIGN_SESSION_PCT: () => $.env.get('CALLUM_FLOW_DESIGN_SESSION_PCT'),
    CALLUM_FLOW_IMPLEMENTER_OPUS_PCT: () => $.env.get('CALLUM_FLOW_IMPLEMENTER_OPUS_PCT'),
    DEV_CLAUDE_AUTH: () => $.env.get('DEV_CLAUDE_AUTH'),
    DEV_CLAUDE_BUDGET_RESET_DAY: () => $.env.get('DEV_CLAUDE_BUDGET_RESET_DAY'),
    DEV_CLAUDE_BUDGET_USD: () => $.env.get('DEV_CLAUDE_BUDGET_USD'),
    DEV_CODER_WORKSPACE: () => $.env.get('DEV_CODER_WORKSPACE'),
    DEV_FACTORY_DB_MIGRATE_STATUS: () => $.env.get('DEV_FACTORY_DB_MIGRATE_STATUS'),
    DEV_MACHINE_NAME: () => $.env.get('DEV_MACHINE_NAME'),
    DEV_ROLE: () => $.env.get('DEV_ROLE'),
    FABRIEK_DESIGN_SESSION_PCT: () => $.env.get('FABRIEK_DESIGN_SESSION_PCT'),
    FABRIEK_IMPLEMENTER_OPUS_PCT: () => $.env.get('FABRIEK_IMPLEMENTER_OPUS_PCT'),
    ORCHESTRATOR_WATCH_LOCK_DIR: () => $.env.get('ORCHESTRATOR_WATCH_LOCK_DIR'),
    PATH: () => $.env.get('PATH'),
    TMPDIR: () => $.env.get('TMPDIR'),
    XDG_RUNTIME_DIR: () => $.env.get('XDG_RUNTIME_DIR'),
  }
}

const unlisted = (what: string) => Promise.reject(new Error(`${what} is not listed in hooks/claude.ts`))

// configDir: CLAUDE_CONFIG_DIR, else ~/.claude. Every path the loop issues is built on it, and the
// answer script refuses a path that is not plain.
async function configDir($: EngineInterface): Promise<string> {
  const dir = (await $.env.get('CLAUDE_CONFIG_DIR')) || `${(await $.env.get('HOME')) || '~'}/.claude`
  return dir.replace(/\/{2,}/g, '/').replace(/(.)\/$/, '$1')
}

export function hostOf($: EngineInterface): Host {
  const env = variables($)
  return {
    clock: { now: () => $.clock.now(), after: (ms, fn) => $.clock.after(ms, fn), every: (ms, fn) => $.clock.every(ms, fn) },
    env: { get: name => env[name]?.() ?? unlisted(`the variable ${name}`) },
    process: { run: (argv, init) => $.process.run(argv, init) },
    fs: { read: path => $.fs.read(path), write: (path, text) => $.fs.write(path, text), list: path => $.fs.list(path), exists: path => $.fs.exists(path) },
    store: { get: key => $.store.get(key), set: (key, value) => $.store.set(key, value), delete: key => $.store.delete(key) },
    session: {
      id: () => $.session.id(),
      configDir: () => configDir($),
      usage: () => $.session.usage(),
      rename: async title => void (await $.command.run({ command: 'rename', args: title })),
      env: (id): Record<string, string> => (id === '' ? {} : { CLAUDE_SESSION_ID: id }),
      send: message => $.session.send(message),
    },
    state: {
      get: async key => (key === 'lastPass' ? (await $.state.get(lastPassRef)).value : unlisted(`the state ${key}`)),
      set: async (key, value) => {
        if (key !== 'lastPass') return unlisted(`the state ${key}`)
        await $.state.set(lastPassRef, value as PassSummary)
      },
    },
    prompt: { submit: prompt => $.prompt.submit(prompt) },
    agent: {
      list: () => $.agent.list(),
      spawn: ({ type, ...agent }) => $.agent.spawn({ subagentType: type, ...agent }),
      stop: async agentId => {
        const r = await $.tool.call({ tool: 'TaskStop', task_id: agentId })
        if (r.deny !== undefined) return { stopped: false, error: r.deny }
        if (r.isError === true) return { stopped: false, error: r.text ?? 'TaskStop reported an error' }
        return { stopped: true }
      },
    },
    tool: { register: async tool => void (await $.tool.register(tool)), nameOf: name => `mcp__factory-loop__${name}` },
    command: {
      // the loop's one command, each field written out, so the validator reads its command.run hook
      // as one that answers its own command
      register: async command => void (await $.command.register({ name: 'factory', description: command.description, argumentHint: command.argumentHint, immediate: command.immediate })),
    },
    plugin: { root: $.plugin.root },
  }
}
