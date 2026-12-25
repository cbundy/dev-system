// Records an agent's answer for the factory loop (v2 SPEC 13.7.3a): checked against the contract the loop shares
// (hooks/contract.mjs), a designer's read on GitHub too, and written to the one file that the loop issued for it.
// Every answer channel is this code: the answer script (bin/factory-answer) and OpenCode's answer tool
// (plugins/factory-loop-opencode/answer.ts). It needs plain node, or OpenCode's runtime, and no engine.
//
// It writes that one file and nothing else, and only where the loop issued it: a name ending in
// .answer.json, in <config dir>/factory-loop/<owner>__<repo>/answers/ (contract.mjs loopDirOf, which
// the loop builds its paths with too), beside the job file (.job.json) the loop wrote there before
// the spawn, which says what the answer must hold and for which repo. The write is atomic: a new
// temp file in the same directory, then a rename over the answer file.
//
// A design-v2 wait is also read on GitHub before it is written (hooks/v2/wait-check.mjs, #980):
// the sha a tag-contains names must be a commit of the job's repo, which must have a release, and
// the issue or PR must exist and a PR not be closed unmerged; a definite no refuses like any
// other problem. A read that decides nothing (gh missing, network, rate limit, timeout) records
// the answer and names the unchecked conditions in a note. The loop's own re-check stays shape-only.
// A design-v2 done answer's evidence is read the same way (hooks/v2/done-check.mjs): the PR must be
// merged and the commit on the default branch; the loop checks it again against origin.
// A design-v2 brief whose Rollout is merge is read against the issue (hooks/v2/rollout-check.mjs, #987),
// through fabriek-issue-read: an issue body with a `## Run it` heading refuses it, with the reason
// fabriek-rollout gives; a read that decides nothing records it and says so. The PR-open
// check (fabriek-rollout) stays the backstop.
// A design-v2 upstream request whose owner authority cites this issue or one of its comments is read the
// same way (hooks/v2/upstream-check.mjs): the quote must be in it, its author trusted, and a comment
// on this issue; a read that decides nothing records it and names the unchecked authority.
import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

import * as contract from '../hooks/contract.mjs'
import { settingPair, withFallback } from '../hooks/tool-name.mjs'
import * as done from '../hooks/v2/done-check.mjs'
import * as rollout from '../hooks/v2/rollout-check.mjs'
import * as upstream from '../hooks/v2/upstream-check.mjs'
import * as wait from '../hooks/v2/wait-check.mjs'

// Refused: the reasons the answer was not recorded.
export class Refused extends Error {
  constructor(problems) {
    super(problems.join('; '))
    this.problems = problems
  }
}

// realOf: a path's real path, or null when it leads nowhere.
async function realOf(p) {
  try {
    return await fs.realpath(p)
  } catch {
    return null
  }
}

async function lstatOf(p) {
  try {
    return await fs.lstat(p)
  } catch {
    return null
  }
}

// placeOf: where the answer goes, once the path is one the loop issued: the answers directory of
// a loop dir under the config dir's factory-loop directory, every part of it a real directory (no
// link that leads elsewhere), an answer file's name, and its job file beside it. Anything else is
// refused before a byte is written.
async function placeOf(to, config) {
  const where = 'give the answer file your prompt names'
  if (!path.isAbsolute(to)) throw new Refused([`${to} is not an absolute path: ${where}`])
  if (path.normalize(to) !== to) throw new Refused([`${to} is not a plain path (no ., .. or doubled /): ${where}`])
  const name = path.basename(to)
  if (!contract.ANSWER_NAME.test(name)) throw new Refused([`${name} is not an answer file, whose name ends in ${contract.ANSWER_SUFFIX}: ${where}`])
  const dir = path.dirname(to)
  const loopDir = path.dirname(dir)
  // the loop's folder layout, from the contract the loop builds its paths with (register.ts)
  const base = path.resolve(contract.loopBaseOf(config))
  const outside = `${to} is not in an answers directory of the factory loop (${base}/<owner>__<repo>/answers/): ${where}`
  if (path.basename(dir) !== 'answers' || !contract.LOOP_DIR_NAME.test(path.basename(loopDir))) throw new Refused([outside])
  const real = await realOf(base)
  if (real === null || (await realOf(path.dirname(loopDir))) !== real) throw new Refused([outside])
  for (const [p, want] of [
    [loopDir, path.join(real, path.basename(loopDir))],
    [dir, path.join(real, path.basename(loopDir), 'answers')],
  ]) {
    const st = await lstatOf(p)
    if (st === null || !st.isDirectory() || (await realOf(p)) !== want) throw new Refused([outside])
  }
  const jobPath = contract.jobPathOf(to)
  const jobSt = jobPath === null ? null : await lstatOf(jobPath)
  if (jobPath === null || jobSt === null || !jobSt.isFile()) throw new Refused([`the factory loop issued no answer file at ${to} (it has no job file beside it): ${where}`])
  const job = contract.parseJob(await fs.readFile(jobPath, 'utf8'))
  if (typeof job === 'string') throw new Refused([`${job}: ${jobPath}`])
  // and the loop dir is the one of the job's repo (its base is the config dir's, checked above)
  const own = path.resolve(contract.loopDirOf(config, job.repo))
  if (path.basename(loopDir) !== path.basename(own) || path.dirname(own) !== base) throw new Refused([`${to} is not in the answers directory of ${job.repo}, the repo its job file names (${own}/answers/): ${where}`])
  const st = await lstatOf(to)
  if (st !== null && !st.isFile()) throw new Refused([`${to} is there and is not a plain file, so it is left alone`])
  return { dir, name, job }
}

// writeAtomically: the body to a new temp file beside the target, flushed, then renamed over it,
// so the loop reads the whole answer or none. The temp file starts with a dot, so it never has
// an answer file's name; one left by a failure is removed.
async function writeAtomically(dir, name, body) {
  const tmp = path.join(dir, `.${name}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`)
  let handle = null
  try {
    handle = await fs.open(tmp, 'wx', 0o644)
    await handle.writeFile(body, 'utf8')
    await handle.sync()
    await handle.close()
    handle = null
    await fs.rename(tmp, path.join(dir, name))
  } catch (err) {
    if (handle !== null) await handle.close().catch(() => undefined)
    await fs.unlink(tmp).catch(() => undefined)
    throw new Refused([`the answer file could not be written: ${err instanceof Error ? err.message : String(err)}`])
  }
}

// commandRunner: runs `<command> <argv>` without a shell, each call limited to the read timeout and
// given `env`; a finished call (any exit code) gives its result, a call that
// could not run or timed out rejects.
function commandRunner(command, timeout, env) {
  return argv =>
    new Promise((resolve, reject) => {
      execFile(command, argv, { timeout, encoding: 'utf8', maxBuffer: 1 << 20, env }, (err, stdout, stderr) => {
        if (err === null) resolve({ code: 0, stdout, stderr })
        else if (typeof err.code === 'number' && !err.killed) resolve({ code: err.code, stdout, stderr })
        else reject(new Error(err.killed ? `${command} timed out after ${timeout / 1000} s` : err.code === 'ENOENT' ? `${command} is not installed` : err.message))
      })
    })
}

// reader: the runner a check module reads with: `gh`, or the named command (execFile with an argv, no
// shell, each read limited to the module's timeout). settings maps a setting's name (REPO) to its value;
// the command gets it as FABRIEK_<X> and CALLUM_FLOW_<X>, since an older image's commands read only the
// second. A fabriek-* command falls back to its callum-flow-* name on an image that predates the rename (#1359).
function reader(check, env, command = 'gh', settings = {}) {
  const override = Number(env.FACTORY_ANSWER_GH_TIMEOUT_MS)
  const timeout = Number.isInteger(override) && override > 0 ? override : check.READ_TIMEOUT_MS
  const all = Object.assign({ ...env }, ...Object.entries(settings).map(([name, value]) => settingPair(name, value)))
  const run = withFallback(async ([program, ...rest]) => {
    const r = await commandRunner(program, timeout, all)(rest)
    return { exitCode: r.code, stdout: r.stdout, stderr: r.stderr }
  })
  return async argv => {
    const r = await run([command, ...argv])
    return { code: r.exitCode, stdout: r.stdout, stderr: r.stderr }
  }
}

// GITHUB: what is read on GitHub for each kind of a design-v2 answer: read asks, and note says what a read that
// decided nothing leaves unchecked, for the loop checks it again itself.
const GITHUB = {
  wait: {
    read: (job, input, env) => wait.checkWait(input.conditions, job.repo, reader(wait, env)),
    note: (_job, _input, unchecked) => `on GitHub: ${unchecked}. The loop checks every condition itself.`,
  },
  done: {
    read: (job, { evidence }, env) =>
      done.checkDone({ pr: evidence.pr ?? null, commit: typeof evidence.commit === 'string' ? evidence.commit.trim().toLowerCase() : null }, job.repo, reader(done, env)),
    note: (_job, _input, unchecked) => `on GitHub: ${unchecked}. The loop checks the evidence again itself.`,
  },
  brief: {
    read: (job, input, env) => rollout.checkRollout(input.brief, job.issue, reader(rollout, env, 'fabriek-issue-read', { REPO: job.repo })),
    note: (job, _input, unchecked) => `the Rollout against issue #${job.issue}: ${unchecked}. The PR-open check runs callum-flow-rollout again.`,
  },
  upstream: {
    read: (job, input, env) => upstream.checkUpstreamAuthority(requestOf(job, input), job, reader(upstream, env, 'fabriek-issue-read', { REPO: job.repo })),
    note: (job, input, unchecked) => `the owner authority of the upstream request against ${requestOf(job, input).authority.source}: ${unchecked}.`,
  },
}

const requestOf = (job, input) => contract.checkAnswer(job, input).outcome.upstream

// recordAnswer: raw is the answer as JSON text, to the file the loop issued for it, config the engine's
// settings folder. What comes back is what was recorded, in words, and what could not be checked. It rejects
// with Refused when the answer, the path or the write is not good.
export async function recordAnswer({ to, raw, config, env = process.env }) {
  const { dir, name, job } = await placeOf(to, config)
  let input
  try {
    input = JSON.parse(raw)
  } catch (err) {
    throw new Refused([`the answer is not JSON: ${err instanceof Error ? err.message : String(err)}`])
  }
  const body = contract.answerText(job, input)
  if (!body.ok) throw new Refused(body.problems)
  const notes = []
  const github = job.contract === 'design-v2' && Object.hasOwn(GITHUB, input.kind) ? GITHUB[input.kind] : undefined
  if (github !== undefined) {
    const { problems, unchecked } = await github.read(job, input, env)
    if (problems.length > 0) throw new Refused(problems)
    if (unchecked.length > 0) notes.push(`recorded without checking ${github.note(job, input, unchecked.join('; '))}`)
  }
  await writeAtomically(dir, name, body.outcome)
  return { recorded: `your ${job.contract} answer (${contract.answerSummary(job.contract, input)})`, notes }
}
