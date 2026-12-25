// The fabriek plugin's guard scripts as the OpenCode adapter runs them, for the scripts' own tests. Loaded before
// such a test (tests/forbid-*.test.js at the repository's root), it stands in for the script: the Claude Code hook
// input that the test gives it becomes a call in OpenCode's words, the adapter judges that (calls.ts, guards.ts),
// and the test gets the answer that a Claude Code hook would give.
// tests/factory-loop-opencode-rules.test.js runs them so:
//
//   HOOK_SCRIPT=<script name> HOOK_LOG=<file> node --import as-claude.mjs <test file>
//
// The log gets one line for each call: `refused` or `goes ahead`.
import childProcess from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { register } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { MessageChannel, Worker, isMainThread, receiveMessageOnPort, workerData } from 'node:worker_threads'

const PLUGIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const FABRIEK = path.join(PLUGIN, '..', 'fabriek')

// the tools of OpenCode's that do what these do
const AS = {
  Bash: i => ['shell', { command: i.command }],
  Write: i => ['write', { path: i.file_path, content: i.content }],
  NotebookEdit: i => ['write', { path: i.notebook_path, content: i.new_source }],
  Edit: i => ['edit', { path: i.file_path, oldString: i.old_string, newString: i.new_string }],
  MultiEdit: i => ['edit', { path: i.file_path }],
  WebFetch: i => ['webfetch', { url: i.url, format: 'text' }],
}

if (isMainThread) {
  // the tests wait for the script without giving way, and the adapter does not: so it runs beside them
  const { port1, port2 } = new MessageChannel()
  const done = new Int32Array(new SharedArrayBuffer(4))
  new Worker(new URL(import.meta.url), { workerData: { port: port2, done }, transferList: [port2] }).unref()
  const { spawnSync } = childProcess
  childProcess.spawnSync = (file, args, options) => {
    if (file !== process.env.HOOK_SCRIPT) return spawnSync(file, args, options)
    Atomics.store(done, 0, 0)
    port1.postMessage({ input: options.input, env: { ...(options.env ?? process.env) } })
    Atomics.wait(done, 0, 0, 60_000)
    const { stdout, error } = receiveMessageOnPort(port1)?.message ?? { error: 'the adapter did not answer' }
    appendFileSync(process.env.HOOK_LOG, `${error !== undefined ? error : stdout === '' ? 'goes ahead' : 'refused'}\n`)
    return error === undefined ? { status: 0, signal: null, stdout, stderr: '' } : { status: 1, signal: null, stdout: '', stderr: error }
  }
} else {
  register(
    'data:text/javascript,' +
      encodeURIComponent(`export async function resolve(specifier, context, next) {
  try { return await next(specifier, context) } catch (err) {
    if (/^\\.\\.?\\//.test(specifier) && !/\\.[cm]?[jt]s$/.test(specifier)) return next(specifier + ".ts", context)
    throw err
  }
}`),
  )
  const [{ hookInputs, readCall }, { guardsOf, scriptRefusal }, { shared }] = await Promise.all(['calls.ts', 'guards.ts', 'shared.ts'].map(file => import(path.join(PLUGIN, file))))
  const guards = guardsOf(FABRIEK).filter(g => g.command.includes(`/${process.env.HOOK_SCRIPT}`))

  const judge = async ({ input, env }) => {
    for (const name of Object.keys(process.env)) if (!(name in env)) delete process.env[name]
    Object.assign(process.env, env)
    const said = JSON.parse(input)
    const [tool, given] = AS[said.tool_name]?.(said.tool_input) ?? [String(said.tool_name).toLowerCase(), said.tool_input]
    const cwd = said.cwd ?? process.cwd()
    const read = readCall(tool, given, said.agent_id, { folder: cwd, home: env.HOME ?? '/' })
    const { host, close } = shared({ location: { directory: cwd }, options: { main: cwd }, storage: {} }, FABRIEK)
    const agent = said.agent_id === undefined ? undefined : { id: said.agent_id, type: said.agent_type }
    const refusal = await scriptRefusal(host.process.run, FABRIEK, guards, hookInputs(read, said.session_id, agent), env.CLAUDE_PROJECT_DIR ?? cwd)
    close()
    return refusal === null ? '' : JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: refusal } })
  }

  const { port, done } = workerData
  port.on('message', async message => {
    port.postMessage(await judge(message).then(stdout => ({ stdout }), err => ({ error: String(err.stack) })))
    Atomics.store(done, 0, 1)
    Atomics.notify(done, 0)
  })
}
