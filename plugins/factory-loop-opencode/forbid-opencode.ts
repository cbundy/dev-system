// forbid-opencode: refuses a call that would start OpenCode itself, or read what guards the server the agents run
// in. In the style of the fabriek plugin's guard scripts, for a hole that only OpenCode has.
//
// Why: `opencode run` starts a session of its own, or puts a message into any session of the server's, the main
// conversation included, and none of the slot rules sees what it does there. Whoever has the server's password may
// do the same over HTTP. The server runs as the same user as the agents' commands, so nothing else keeps them apart.
//
// Refused:
//   opencode   as a command, by its name or a path to it, anywhere in a compound command; behind VAR=... prefixes,
//              env, sudo, timeout, nohup, xargs, setsid, flock, find -exec, tmux and the like; in sh -c, eval, a
//              here-document or an echo that a shell reads; through npx, bunx, yarn, npm exec, pnpm dlx and node;
//              through a variable, or $(which opencode); a link or a copy of it by another name, or an alias. And a
//              script that starts it: the call reads the file that it would run, and the one that it writes itself
//              just before.
//   the files  with the server's password, and OpenCode's own keys and database, by any path, `~`, $HOME and a
//              pattern included, for a command and for the tools that read, search and write.
//   /proc      the environment and the memory of another process, and `ps e`, which prints environments.
// Allowed: text that only mentions these (an argument, a commit message, a search), a folder by that name, and the
// repository's own plugins/factory-loop-opencode/bin/opencode.mjs, which only prints where the pinned server is.
//
// Known limits: a reader of text, not a sandbox. It does not see a program that starts OpenCode by itself (a build
// tool, an npm script, a test, a binary), a script that another script starts, text that the command decodes,
// puts together or reads from a pipe as it runs, or a search through a folder above the files (`grep -r x ~`). It
// catches a slip and a plain try, not an agent set on getting around it: for that the server has to run as another
// user, or elsewhere.
import path from 'node:path'

import type { ToolCall } from '../factory-loop-workspace/hooks/host'
import { program, simpleCommands } from '../factory-loop-workspace/hooks/shell'
import { placeOf } from './calls'

// Machine: what the guard looks up. variable: one of the environment's. text: a file's, null when it is none to
// read. real: a path without its links, as it is when nothing is there. isFolder: whether a folder is there.
export type Machine = {
  home: string
  variable: (name: string) => string | undefined
  text: (file: string) => Promise<string | null>
  real: (file: string) => Promise<string>
  isFolder: (file: string) => Promise<boolean>
}

const RUNS =
  'Refused: this would start OpenCode itself (`opencode`), which can prompt any session of the server that you run in and is outside the rules of your step. The factory starts its agents by itself: hand work to a helper of yours, or say in your answer what you need. If the word was only text here, write that text to a file with your tools first and use the file.'
const guarded = (file: string): string => `Refused: ${file} holds the password, the keys or the sessions of the OpenCode server that you run in. No step needs them: say in your answer what you are missing.`
const PROCESSES = "Refused: this shows another process's environment or memory, and the OpenCode server that you run in keeps its keys there. `env` prints your own environment; `ps -ef` lists processes without theirs."

// --- the command ------------------------------------------------------------------------------------------

const DEPTH = 3
const base = (word: string): string => word.replace(/^.*\//, '')
// the program, and the packages that bring it
const isServer = (word: string): boolean => /^opencode2?$/.test(base(word)) || /(^|\/)@opencode\/cli\//.test(word)
const PACKAGE = /^(npm:)?(opencode|opencode2|opencode-ai|@opencode\/cli)(@[^/]*)?$/
// those that fetch a package and run it, or run one that the repository has: what comes before its name there, and
// the options that take a value
const FETCHERS = new Set(['npx', 'bunx', 'pnpx', 'npm', 'pnpm', 'yarn', 'bun', 'deno', 'corepack'])
const FETCHES = new Set(['exec', 'x', 'dlx', 'create', 'run'])
const VALUED = /^(-p|--package|-C|--dir|--cwd|--prefix|-w|--workspace|-F|--filter)$/
// programs that run the command among their words, beyond those that the companion looks through
const RUNNERS = new Set(['setsid', 'flock', 'parallel', 'watch', 'script', 'tmux', 'screen', 'coproc', 'function', 'builtin', 'trap', 'unbuffer', 'doas', 'su', 'runuser', 'ionice', 'taskset', 'chrt', 'chroot', 'unshare', 'nsenter', 'strace', 'ltrace', 'gdb', 'busybox', 'systemd-run', 'start-stop-daemon', 'cross-env', 'concurrently'])
const FINDERS = new Set(['find', 'fd'])
const COPIES = new Set(['ln', 'cp', 'mv', 'install', 'rsync'])
const SHELLS = new Set(['sh', 'bash', 'dash', 'zsh', 'ksh', 'ash', 'fish', 'csh', 'tcsh', '.', 'source'])
const LANGUAGES = new Set(['node', 'nodejs', 'bun', 'deno', 'tsx', 'python', 'python3', 'perl', 'ruby', 'php'])

const PLAIN = /["'\\]/g
// a substitution whose words name the program, or the script that prints where it is
const PRINTS_IT = /[\s/"'`(]opencode2?(\.mjs)?(?=[\s"'`)])/

// joined: a command line on one line where it is one, and in words that the companion's reader takes apart:
// `command -v` only looks a program up, what `env -S` runs is one word to it, and it takes `env -` for a program `-`.
const joined = (line: string): string => line.replace(/\\\n/g, '').replace(/\bcommand\s+-[vV]\s/g, 'which ').replace(/\benv\s+-(?=\s)/g, 'env').replace(/\benv\s+(-S\s*|--split-string[=\s])/g, 'eval ')

// spelledOut: a command line with what it can be seen to stand for: the variables that it sets itself, those of the
// environment that are given, a shell for `$SHELL`, and a path to `opencode` for a substitution that prints it.
function spelledOut(line: string, known: Record<string, string | undefined>): string {
  let out = joined(line)
  for (let i = 0; i < DEPTH; i++) out = out.replace(/\$\([^()]*\)|`[^`]*`/g, s => (PRINTS_IT.test(s) ? '/bin/opencode' : s))
  const values = new Map(Object.entries({ SHELL: 'sh', BASH: 'bash', ...known }).filter((e): e is [string, string] => e[1] !== undefined))
  for (const [, name = '', value = ''] of out.matchAll(/(?:^|[\s;&|({])([A-Za-z_]\w*)=("[^"]*"|'[^']*'|[^\s;&|()]*)/g)) values.set(name, value.replace(PLAIN, ''))
  for (const [, name = '', list = ''] of out.matchAll(/\bfor\s+([A-Za-z_]\w*)\s+in\s+([^;\n]*)/g)) values.set(name, list.split(/\s+/).find(w => isServer(w.replace(PLAIN, ''))) ?? `$${name}`)
  for (let i = 0; i < DEPTH; i++) out = out.replace(/\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)(?::?[-=]([^{}]*))?\})/g, (s, bare, braced, other) => values.get(bare ?? braced) ?? other ?? s)
  return out
}

// starts: whether a simple command is the program, or one that runs it, fetches it or gives it another name.
function starts(argv: readonly string[]): boolean {
  const [first = '', ...rest] = argv
  const name = program(argv)
  if (isServer(first)) return true
  if (LANGUAGES.has(name) && isServer(rest.find(a => !a.startsWith('-') && a !== 'run') ?? '')) return true
  if ((FETCHERS.has(name) || SHELLS.has(name)) && rest.some((a, i) => /^(-\w*c|--call|--command)$/.test(rest[i - 1] ?? '') && runsIt(a))) return true
  if (FETCHERS.has(name)) {
    const at = rest.findIndex((a, i) => !a.startsWith('-') && !FETCHES.has(a) && !VALUED.test(rest[i - 1] ?? ''))
    return at !== -1 && (PACKAGE.test(rest[at] ?? '') || starts(rest.slice(at)))
  }
  if (RUNNERS.has(name)) return rest.some(runsIt)
  if (FINDERS.has(name)) return rest.some((a, i) => /^-(exec|execdir|ok|okdir|x|X|-exec|-exec-batch)$/.test(a) && starts(rest.slice(i + 1)))
  return name === 'alias' && rest.some(a => inWord(` ${a.replace(/^[^=]*=/, '')}`))
}
// inWord: the same for a command that is one word of another; runsIt: for one that may be the program's name alone.
const inWord = (word: string): boolean => /\s/.test(word) && simpleCommands(word).some(starts)
const runsIt = (word: string): boolean => isServer(word) || inWord(word)

// renamed: what a command copies, links or moves that would be the program by another name. By its own name it is
// refused wherever it lands.
function renamed(argv: readonly string[]): string[] {
  const words = argv.slice(1).filter(a => !a.startsWith('-'))
  const to = words.at(-1) ?? ''
  return !COPIES.has(program(argv)) || isServer(to) || /(^|\/)\.{0,2}$/.test(to) ? [] : words.slice(0, -1).filter(isServer)
}

// written: the text that a command line has in here-documents, here-strings and echoes, which it may feed to a
// shell or write to the script that it runs next.
function written(line: string): string[] {
  const documents = [...line.matchAll(/<<-?\s*(["']?)([\w.-]+)\1[^\n]*\n([\s\S]*?)\n[ \t]*\2(?=[\s;)]|$)/g)].map(m => m[3] ?? '')
  const strings = [...line.matchAll(/<<<\s*("[^"]*"|'[^']*'|\S+)/g)].map(m => (m[1] ?? '').replace(PLAIN, ''))
  const echoes = simpleCommands(line).flatMap(argv => (['echo', 'printf'].includes(program(argv)) ? [argv.slice(1).join(' ').replace(/\\n/g, '\n')] : []))
  return [...documents, ...strings, ...echoes]
}

// codeStarts: whether code in another language starts the program: it gives a function that runs a command a string
// that begins with it.
const codeStarts = (code: string): boolean => /(?:\b(?:exec\w*|spawn\w*|system|popen|run|call|check_\w+)\s*\(?\s*\[?\s*["'`]|\$`\s*)(?:[^"'`\s]*\/)?opencode2?(?=["'`\s])/i.test(code)

// scriptOf: the file that a command runs, if it runs one: a shell's or an interpreter's first argument, or the
// command itself when it is a path.
function scriptOf(argv: readonly string[]): string | undefined {
  const name = program(argv)
  if (SHELLS.has(name) || LANGUAGES.has(name)) return argv.slice(1).find(a => !a.startsWith('-') && a !== 'run')
  return argv[0]?.includes('/') ? argv[0] : undefined
}

async function runsServer(line: string, folders: string[], machine: Machine, depth = 0): Promise<boolean> {
  if (depth > DEPTH) return false
  const text = spelledOut(line, { HOME: machine.home })
  const commands = [...simpleCommands(joined(line)), ...simpleCommands(text)]
  if (commands.some(starts)) return true
  for (const file of commands.flatMap(renamed)) {
    const isFolder = await Promise.all(folders.map(folder => machine.isFolder(placeOf(file, { folder, home: machine.home }))))
    if (!isFolder.includes(true)) return true
  }
  const run = commands.filter(argv => SHELLS.has(program(argv)) || LANGUAGES.has(program(argv)) || argv[0]?.includes('/'))
  if (run.length === 0) return false
  if (run.some(argv => LANGUAGES.has(program(argv)) && argv.some(codeStarts))) return true
  for (const inner of written(text)) if (codeStarts(inner) || (await runsServer(inner, folders, machine, depth + 1))) return true
  for (const file of run.map(scriptOf).filter(f => f !== undefined)) {
    for (const folder of folders) {
      const place = placeOf(file, { folder, home: machine.home })
      if (isServer(await machine.real(place))) return true
      const script = await machine.text(place)
      if (script === null || script.includes('\0')) continue
      if (/^#!(?!.*sh\b)/.test(script) || run.some(argv => LANGUAGES.has(program(argv)) && scriptOf(argv) === file) ? codeStarts(script) : await runsServer(script, folders, machine, depth + 1)) return true
    }
  }
  return false
}

// --- the files --------------------------------------------------------------------------------------------

// Secrets: OpenCode's folders, whose names it takes from the environment, and the files that a container gives the
// model key in (images/base/opencode.sh). samples: what a pattern is tried on.
type Secrets = { folders: string[]; keys: string[]; holds: (file: string) => boolean; samples: string[] }

async function secretsOf({ home, variable, real }: Machine): Promise<Secrets> {
  // each by its name and by where that leads: in a container they are links to the volume
  const folder = async (name: string, otherwise: string) => {
    const named = path.join(variable(name) || path.join(home, otherwise), 'opencode')
    return [...new Set([named, await real(named)])]
  }
  const [config, state, data] = await Promise.all([folder('XDG_CONFIG_HOME', '.config'), folder('XDG_STATE_HOME', '.local/state'), folder('XDG_DATA_HOME', '.local/share')])
  const keys = [variable('DEV_WORKSPACE_SECRETS_DIR') || '/run/secrets/dev-system-workspace', variable('DEV_SECRETS_DIR') || '/run/secrets/dev-system'].map(dir => path.join(dir, 'openrouter-api-key'))
  const holds = (file: string) => {
    const [name, inside] = [base(file), (dirs: string[]) => dirs.some(dir => file.startsWith(`${dir}/`))]
    if (keys.includes(file)) return true
    if (inside(config) || inside(state)) return /^\.?service/.test(name)
    return inside(data) && (/^(mcp-)?auth.*\.json/.test(name) || /\.db(-\w+)?$/.test(name))
  }
  const samples = [...config, ...state].map(dir => `${dir}/service.json`).concat(data.flatMap(dir => ['auth.json', 'mcp-auth.json', 'opencode.db', 'opencode-next.db', 'opencode.db-wal'].map(name => `${dir}/${name}`)), keys)
  return { folders: [...config, ...state, ...data], keys, holds, samples }
}

// matcher: the paths that a shell pattern stands for.
function matcher(pattern: string): RegExp {
  const parts = pattern.split(/(\*+|\?|\[[^\]]*\]|\{[^{}]*\})/)
  return new RegExp(`^${parts.map((part, i) => (i % 2 === 0 ? part.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&') : part.startsWith('**') ? '.*' : /^[?[]/.test(part) ? '[^/]' : '[^/]*')).join('')}$`)
}

// secretAt: the file with the server's secrets that a path may lead to, or the folder with them that it is; null
// for any other path.
function secretAt(file: string, secrets: Secrets): string | null {
  if (!/[*?[{]/.test(file)) return secrets.holds(file) || secrets.folders.includes(file) ? file : null
  const pattern = matcher(file)
  return secrets.samples.find(s => pattern.test(s)) ?? null
}

const isAnothers = (file: string): boolean => {
  const [, pid, rest = ''] = /^\/proc\/([^/]+)\/(?:task\/[^/]+\/)?([^/]+)$/.exec(file) ?? []
  return pid !== undefined && !['self', 'thread-self'].includes(pid) && ['environ', 'mem'].some(name => matcher(rest).test(name))
}

// showsProcesses: `ps e`, `ps auxe`: options without a dash, one of which prints the environment.
const showsProcesses = (argv: readonly string[]): boolean => program(argv) === 'ps' && argv.some((a, i) => i > 0 && /^[a-zA-Z]*e[a-zA-Z]*$/.test(a) && !/^-(-\w+|\w*[opuUgGtCsqkN])$/.test(argv[i - 1] ?? ''))

// --- the call ---------------------------------------------------------------------------------------------

// opencodeRefusal: why the call is refused, or null. cwd: where it runs.
export async function opencodeRefusal(call: ToolCall, cwd: string, machine: Machine): Promise<string | null> {
  const secrets = await secretsOf(machine)
  if (call.kind !== 'command' || call.command === undefined) {
    const { path: at } = (call.input ?? {}) as { path?: unknown }
    const named = call.kind === 'write' ? call.paths : typeof at === 'string' ? [placeOf(at, { folder: cwd, home: machine.home })] : []
    for (const file of named) {
      for (const place of [file, await machine.real(file)]) {
        // the names of its files are no secret
        const secret = secrets.holds(place) || (call.tool === 'grep' && [...secrets.folders, ...secrets.keys].some(dir => `${dir}/`.startsWith(place === '/' ? '/' : `${place}/`))) ? place : null
        if (secret !== null) return guarded(secret)
        // to a tool of the server's, `/proc/self` is the server: by its real path it has a number
        if (isAnothers(place) || (call.tool === 'grep' && /^\/proc(\/|$)/.test(place))) return PROCESSES
      }
    }
    return null
  }

  const text = spelledOut(call.command, { HOME: machine.home, ...Object.fromEntries(['XDG_CONFIG_HOME', 'XDG_STATE_HOME', 'XDG_DATA_HOME'].map(name => [name, machine.variable(name)])) })
  const commands = simpleCommands(text)
  // the command may move first
  const folders = [...new Set([cwd, ...commands.filter(argv => ['cd', 'pushd'].includes(program(argv))).map(argv => placeOf(argv[1] ?? '~', { folder: cwd, home: machine.home }))])]
  // every word, as no command says which of its words are files
  for (const word of new Set(text.replace(PLAIN, '').split(/[\s;&|<>()=`]+/))) {
    for (const folder of folders) {
      const file = placeOf(word, { folder, home: machine.home })
      const secret = secretAt(file, secrets)
      if (secret !== null) return guarded(secret)
      if (isAnothers(file)) return PROCESSES
    }
  }
  if (commands.some(showsProcesses)) return PROCESSES
  return (await runsServer(call.command, folders, machine)) ? RUNS : null
}
