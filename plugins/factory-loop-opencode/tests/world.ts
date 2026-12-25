// The machine that the whole loop runs on in a test: a repository with an origin and a pool of worktrees, all real
// git, and a stand-in for each program that would reach GitHub, the event store or the pool. Nothing leaves the
// folder it is made in, and every call is written down.
//
//   const world = worldIn(dir, { queue: [5], issues: { 5: { title: 'The work' } } })
//   ... serve({ cwd: world.main, env: world.env, ... })
//   world.calls()   // what the loop ran, oldest first
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export const REPO = 'acme/widgets'
export const DEVICE = 'box'

// Given: what the world is asked about. queue: the issues labelled ready; issues: every one there is, by number;
// prs: the pull requests that are there already; merges: whether one can be merged: without it GitHub does not say
// all that the loop waits for before it merges, so an issue goes as far as its approved pull request; milestone: what `fabriek-milestone show next` prints (RELEASE);
// factoryState: what `fabriek-factory-state` does; events: the rows of the event store, as its CSV; leases: who holds a
// worktree of the pool already; config: more of the factory's settings.
export type Given = {
  queue?: number[]
  issues?: Record<number, { title: string; body?: string; labels?: string[]; isClosed?: boolean }>
  prs?: { number: number; branch: string; head: string; title: string; body: string; isMerged?: boolean }[]
  merges?: boolean
  milestone?: string
  factoryState?: unknown
  events?: string
  leases?: { holder: string; at: string }[]
  config?: Record<string, unknown>
}

// RELEASE: a milestone with one issue done, about which the loop asks the main conversation once an hour, and one with
// none, which it does not ask about.
export const RELEASE = { ready: 'Next release (v1.0.0)\nExpected: patch\n#4 closed  Done\n', none: 'Next release (v1.0.0)\nExpected: patch\n' }

// Call: one command: the program, by its name alone, and its arguments; stdin when it had any.
export type Call = { program: string; args: string[]; stdin: string }

export type World = {
  main: string
  origin: string
  slots: string[]
  // the environment of a server that runs in it, and what goes in its config folder's factory-loop/config.json
  env: Record<string, string>
  config: Record<string, unknown>
  // changes what the programs answer from now on
  set: (given: Given) => void
  calls: () => Call[]
  comments: () => { issue: number; body: string }[]
  prs: () => { number: number; branch: string; title: string; body: string }[]
  // the numbers of the pull requests that the loop merged
  merged: () => number[]
  git: (dir: string, ...args: string[]) => string
}

// PROGRAM: every stand-in, told apart by the name it is called by. A command it has no answer for succeeds and
// says nothing.
const PROGRAM = String.raw`
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const HERE = __dirname
const [called, ...args] = process.argv.slice(2)
const program = called.replace(/^callum-flow-/, 'fabriek-')
const given = JSON.parse(fs.readFileSync(path.join(HERE, 'given.json'), 'utf8'))
const lines = name => (fs.existsSync(path.join(HERE, name)) ? fs.readFileSync(path.join(HERE, name), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : [])
const add = (name, value) => fs.appendFileSync(path.join(HERE, name), JSON.stringify(value) + '\n')
const say = value => process.stdout.write(typeof value === 'string' ? value : JSON.stringify(value))
const opt = name => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined)
const REPO = ${JSON.stringify(REPO)}

if (program === 'git') {
  if (args.join(' ') === 'remote get-url origin') return say('https://github.com/' + REPO + '.git\n')
  const r = spawnSync(${JSON.stringify(gitPath())}, args, { stdio: 'inherit' })
  process.exit(r.status ?? 1)
}
let stdin = ''
try {
  // the real one reads none, and whoever runs it may leave it open
  if (program !== 'fabriek-issue-read') stdin = fs.readFileSync(0, 'utf8')
} catch {
  // it was given none
}
add('calls.jsonl', { program, args, stdin })

const url = (kind, n) => 'https://github.com/' + REPO + '/' + kind + '/' + n
const labelsOf = n => {
  const on = new Set(given.issues[n]?.labels ?? [])
  if (given.queue.includes(n)) on.add('ready')
  for (const e of lines('labels.jsonl')) {
    if (e.issue !== n) continue
    e.add.forEach(l => on.add(l))
    e.remove.forEach(l => on.delete(l))
  }
  return [...on]
}
const merged = () => lines('merged.jsonl')
const isClosed = n => given.issues[n].isClosed || lines('prs.jsonl').some(p => p.body.includes('Closes #' + n) && merged().some(m => m.number === p.number))
const issue = n => ({ number: n, title: given.issues[n].title, state: isClosed(n) ? 'closed' : 'open', user: { login: 'owner' }, body: given.issues[n].body ?? '', labels: labelsOf(n).map(name => ({ name })), issue_dependencies_summary: { blocked_by: 0 }, sub_issues_summary: { total: 0 }, created_at: '2026-10-01T00:00:00Z' })
const commentsOf = n => lines('comments.jsonl').flatMap((c, i) => (c.issue === n ? [{ id: i + 1, body: c.body, user: { login: 'owner' }, author_association: 'OWNER', created_at: c.at, html_url: url('issues', n) + '#issuecomment-' + (i + 1) }] : []))
const inOrigin = (...a) => {
  const r = spawnSync(${JSON.stringify(gitPath())}, ['-C', given.origin, ...a], { encoding: 'utf8' })
  if (r.status !== 0) throw new Error('git ' + a.join(' ') + ': ' + r.stderr)
  return r.stdout.trim()
}
const headOf = branch => (spawnSync(${JSON.stringify(gitPath())}, ['ls-remote', given.origin, 'refs/heads/' + branch], { encoding: 'utf8' }).stdout.split('\t')[0] || null)
const pull = p => ({ ...(given.merges ? { labels: [] } : {}), number: p.number, state: p.isMerged ? 'closed' : 'open', merged: p.isMerged === true, body: p.body, title: p.title, user: { login: 'owner' }, author_association: 'OWNER', head: { ref: p.branch, sha: p.head ?? headOf(p.branch), repo: { full_name: REPO } }, base: { ref: 'main' }, mergeable: true, mergeable_state: 'clean', closed_at: p.isMerged ? (p.at ?? '2026-10-10T00:00:00Z') : null, merged_at: p.isMerged ? (p.at ?? '2026-10-10T00:00:00Z') : null })
const prs = () => [...given.prs, ...lines('prs.jsonl')].map(p => ({ ...p, ...merged().find(m => m.number === p.number) }))

switch (program) {
  case 'fabriek-factory-state':
    say(given.factoryState ?? { at: new Date().toISOString(), repos: [{ repo: REPO, issues: [], recent: [] }] })
    break
  case 'dev-query':
    say(stdin.includes('workers_status') ? 'device,age_s,coder_workspace\n' : given.events || 'ts,state,issue,run_id,branch,pr,head,note,actor,device\n')
    break
  case 'queue-watch.sh':
    say('queue known=' + (opt('--known') ?? 'none') + ' now=' + (given.queue.filter(n => labelsOf(n).includes('ready')).join(',') || 'none') + '\n')
    break
  case 'fabriek-issue-read': {
    const n = Number(args.findLast(a => /^\d+$/.test(a)))
    if (args.includes('--list')) say({ issues: given.queue.filter(q => labelsOf(q).includes('ready')).map(issue), stripped: 0 })
    else if (args.includes('--issues')) {
      const all = opt('--issues').split(',').map(Number)
      say({ issues: all.filter(i => given.issues[i]).map(issue), refused: [], missing: all.filter(i => !given.issues[i]), stripped: 0 })
    } else if (args.includes('--pr')) {
      const p = prs().find(x => x.number === n)
      if (args.includes('--comments')) say({ comments: [], stripped: 0 })
      else if (p === undefined) process.exitCode = 1
      else say({ pr: pull(p), stripped: 0 })
    } else if (args.includes('--comment')) {
      const id = Number(/\d+$/.exec(opt('--comment'))?.[0])
      const comment = Object.keys(given.issues).flatMap(i => commentsOf(Number(i))).find(c => c.id === id)
      if (comment) say({ comment, stripped: 0 })
      else process.exitCode = 1
    } else if (args.includes('--comments')) say({ ...(given.issues[n] ? { issue: issue(n) } : {}), comments: commentsOf(n), stripped: 0 })
    else if (given.issues[n]) say({ issue: issue(n), stripped: 0 })
    else process.exitCode = 1
    break
  }
  case 'fabriek-merge': {
    // as GitHub squashes one
    const p = given.merges ? prs().find(x => x.number === Number(args[0]) && !x.isMerged) : undefined
    if (p === undefined) {
      process.stdout.write('GUARD state FAIL it cannot be merged class=read\n')
      process.exitCode = 1
      break
    }
    const head = headOf(p.branch)
    const tree = inOrigin('merge-tree', '--write-tree', 'main', p.branch).split('\n')[0]
    inOrigin('update-ref', 'refs/heads/main', inOrigin('-c', 'user.name=owner', '-c', 'user.email=owner@example.com', 'commit-tree', tree, '-p', 'main', '-m', p.title + ' (#' + p.number + ')'))
    add('merged.jsonl', { number: p.number, isMerged: true, head, at: new Date().toISOString() })
    say('merged #' + p.number + '\n')
    break
  }
  case 'fabriek-milestone':
    say(given.milestone ?? '')
    break
  case 'fabriek-rollout':
    say('ROLLOUT merge source=default\n')
    break
  case 'fabriek-patch-id':
    say(args.find(a => /^[0-9a-f]{40}$/.test(a)) + '\n')
    break
  case 'gh': {
    const what = args.slice(0, 2).join(' ')
    if (what === 'issue comment') {
      add('comments.jsonl', { issue: Number(args[2]), body: stdin, at: new Date().toISOString() })
      say(url('issues', args[2]) + '#issuecomment-' + lines('comments.jsonl').length + '\n')
    } else if (what === 'issue edit') add('labels.jsonl', { issue: Number(args[2]), add: (opt('--add-label') ?? '').split(',').filter(Boolean), remove: (opt('--remove-label') ?? '').split(',').filter(Boolean) })
    else if (what === 'pr create') {
      const number = 900 + prs().length
      add('prs.jsonl', { number, branch: opt('--head'), title: opt('--title'), body: stdin })
      say(url('pull', number) + '\n')
    } else if (what === 'pr list') say(prs().filter(p => !p.isMerged && (opt('--head') === undefined || p.branch === opt('--head'))).map(p => ({ number: p.number, state: 'OPEN', headRefName: p.branch, headRefOid: p.head ?? headOf(p.branch), createdAt: '2026-10-10T00:00:00Z', isCrossRepository: false })))
    else if (what === 'pr checks') say([{ name: 'test', state: 'SUCCESS', bucket: 'pass', startedAt: '2026-10-10T00:00:00Z', completedAt: '2026-10-10T00:01:00Z', link: '' }])
    else if (/\/actions\/runs\?/.test(args[1])) say({ total_count: 0, workflow_runs: [] })
    else if (what === 'release view') {
      process.stderr.write('release not found\n')
      process.exitCode = 1
    } else if (what === 'issue list') say([])
    break
  }
  case 'treehouse': {
    // the pool: a slot is leased while its own file is there
    const file = p => path.join(HERE, 'lease-' + given.slots.indexOf(p) + '.json')
    const held = p => (fs.existsSync(file(p)) ? JSON.parse(fs.readFileSync(file(p), 'utf8')) : null)
    const row = p => ({ name: path.basename(path.dirname(p)), path: p, branch: '', processes: [], status: held(p) ? 'leased' : 'available', lease_id: '', lease_holder: '', leased_at: null, ...held(p) })
    if (args[0] === 'status') say(given.slots.map(row))
    else if (args[0] === 'get') {
      const p = given.slots.find(s => held(s) === null)
      fs.writeFileSync(file(p), JSON.stringify({ lease_id: 'lease-' + given.slots.indexOf(p), lease_holder: opt('--lease-holder'), leased_at: new Date().toISOString() }))
      say(row(p))
    } else if (args[0] === 'return') fs.rmSync(file(args[1]), { force: true })
    break
  }
}
`

const PROGRAMS = ['git', 'gh', 'treehouse', 'dev-query', 'dev-restart-self', 'fabriek-claim', 'fabriek-designer-route', 'fabriek-evaluate', 'fabriek-event', 'fabriek-factory-state', 'fabriek-implementer-route', 'fabriek-issue-read', 'fabriek-merge', 'fabriek-milestone', 'fabriek-patch-id', 'fabriek-released', 'fabriek-rollout', 'fabriek-sweep']
const TOOLS = ['queue-watch.sh', 'usage-check.sh', 'check-pr-linkage.sh']

function gitPath(): string {
  return spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim()
}

// worldIn: in the folder `dir`, which it makes. slots: how many worktrees the pool has.
export function worldIn(dir: string, given: Given = {}, slots = 2): World {
  const bin = path.join(dir, 'bin')
  mkdirSync(bin, { recursive: true })
  const git = (at: string, ...args: string[]) => {
    const r = spawnSync('git', ['-C', at, '-c', 'user.name=test', '-c', 'user.email=test@example.com', ...args], { encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
    return r.stdout.trim()
  }
  const origin = path.join(dir, 'origin.git')
  const main = path.join(dir, 'main')
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin)
  git(dir, 'clone', '-q', origin, main)
  writeFileSync(path.join(main, 'a.txt'), 'one\n')
  git(main, 'add', '-A')
  git(main, 'commit', '-q', '-m', 'first')
  git(main, 'push', '-q', 'origin', 'HEAD:main')
  git(main, 'remote', 'set-head', 'origin', 'main')
  const pool = Array.from({ length: slots }, (_, i) => {
    const at = path.join(dir, 'pool', String(i + 1), 'widgets')
    mkdirSync(path.dirname(at), { recursive: true })
    git(main, 'worktree', 'add', '-q', '--detach', at, 'origin/main')
    return at
  })

  const now: Given = {}
  const set = (more: Given) => {
    Object.assign(now, more)
    // moved into place: a program may be reading it
    writeFileSync(path.join(bin, 'given.new'), JSON.stringify({ queue: [], issues: {}, prs: [], ...now, slots: pool, origin }))
    renameSync(path.join(bin, 'given.new'), path.join(bin, 'given.json'))
  }
  set(given)
  given.leases?.forEach((l, i) => writeFileSync(path.join(bin, `lease-${i}.json`), JSON.stringify({ lease_id: `lease-${i}`, lease_holder: l.holder, leased_at: l.at })))
  writeFileSync(path.join(bin, 'program.js'), `(() => {${PROGRAM}})()`)
  // the agents' texts call the factory's programs by their old names, which the image has too
  const old = PROGRAMS.filter(p => p.startsWith('fabriek-')).map(p => p.replace('fabriek-', 'callum-flow-'))
  for (const name of [...PROGRAMS, ...old, ...TOOLS]) {
    writeFileSync(path.join(bin, name), `#!/bin/sh\nexec "${process.execPath}" "${path.join(bin, 'program.js')}" ${name} "$@"\n`)
    chmodSync(path.join(bin, name), 0o755)
  }
  const read = (name: string) => (existsSync(path.join(bin, name)) ? readFileSync(path.join(bin, name), 'utf8').split('\n').filter(l => l !== '').map(l => JSON.parse(l)) : [])
  return {
    main,
    origin,
    slots: pool,
    env: {
      PATH: `${bin}:${process.env.PATH ?? ''}`,
      CALLUM_EVENTS_DIR: path.join(dir, 'events'),
      DEV_MACHINE_NAME: DEVICE,
      DEV_ROLE: 'orchestrator',
      DEV_FACTORY_DB_MIGRATE_STATUS: path.join(dir, 'no-migration.json'),
      ORCHESTRATOR_WATCH_LOCK_DIR: path.join(dir, 'no-watcher'),
      FABRIEK_BUDGET_USD: '100',
      FABRIEK_BUDGET_RESET_DAY: '1',
      GIT_AUTHOR_NAME: 'agent',
      GIT_AUTHOR_EMAIL: 'agent@example.com',
      GIT_COMMITTER_NAME: 'agent',
      GIT_COMMITTER_EMAIL: 'agent@example.com',
    },
    config: { repo: REPO, checkout: main, eventsSource: 'old', toolsDir: bin, ...given.config },
    set,
    calls: () => read('calls.jsonl'),
    comments: () => read('comments.jsonl'),
    prs: () => read('prs.jsonl'),
    merged: () => read('merged.jsonl').map(m => m.number),
    git,
  }
}
