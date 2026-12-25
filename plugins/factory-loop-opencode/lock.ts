// One loop for a main checkout, whatever loads the plugin twice: OpenCode has a copy of it for every folder it
// opens, sets a copy up again when its settings change, and may itself run twice on one machine. The copy that
// runs the loop holds a lock of the kernel's (flock(1), as the act lock does, ../factory-loop/hooks/rails.ts):
// no other can have it meanwhile, and a server that is killed lets go of it at once. A container knows by this process
// whether the loop runs (images/base/opencode.sh, opencode_has_lock).
import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { withoutSecrets } from './shared'

const AGAIN_MS = 1_000

// holdLock: waits for the lock on `file`, then runs `held`. The lock is a child process's, whose input ends with
// this process. Should the child go first, `lost` runs, and the wait begins again. The answer gives the lock up,
// and resolves once another can have it.
export function holdLock(file: string, on: { held: () => void; lost: () => void; waits: (why: string) => void }): () => Promise<void> {
  let isOver = false
  let isHeld = false
  let child: ChildProcess | undefined
  let again: NodeJS.Timeout | undefined
  let gone = Promise.resolve()

  const start = () => {
    const own = spawn('flock', ['--nonblock', '--no-fork', file, 'sh', '-c', 'echo held && exec cat >/dev/null'], { stdio: ['pipe', 'pipe', 'pipe'], env: withoutSecrets(process.env) })
    child = own
    let said = ''
    own.stdin.on('error', () => undefined)
    own.stderr.on('data', chunk => (said += String(chunk)))
    own.stdout.once('data', () => {
      if (isOver) return
      isHeld = true
      on.held()
    })
    gone = new Promise(resolve => {
      let isDone = false
      const ended = (why: string) => {
        if (isDone) return
        isDone = true
        resolve()
        if (isHeld) on.lost()
        else if (!isOver) on.waits(why)
        isHeld = false
        if (!isOver) again = setTimeout(start, AGAIN_MS)
      }
      own.once('error', err => ended(`flock did not start: ${err.message}`))
      own.once('exit', () => ended(said.trim() || 'another copy of the plugin runs the loop of this checkout'))
    })
  }
  start()
  return async () => {
    isOver = true
    isHeld = false
    clearTimeout(again)
    child?.kill('SIGKILL')
    await gone
  }
}
