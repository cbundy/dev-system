// What the companion's rules say of a call, a question, an agent's start and the end of its turn: one list that
// every engine's adapter is put to. companion.test.ts raises each case as Claude Code does, and
// tests/factory-loop-opencode-rules.test.js at the repository's root as OpenCode does: a case added here runs on
// both. The commands are rules.test.ts's too, on the rules alone. No case names an engine's own tool or argument.
import type { Cause, Role } from '../hooks/guard'

// Do: one call. Paths are as the agent spells them, with <slot> and <main> for the two checkouts; `link` in the
// slot leads to <main>/elsewhere. isolation: how a sub-agent is to be kept apart.
export type Do = { write: string } | { command: string; inBackground?: true } | { agent: string; inBackground?: true; isolation?: string }

// Verdict: cause: the rule that refuses each of the calls, null when they go ahead. roles: whose calls, BOTH when
// absent. branch: what the slot is on, null for no branch at all; the agent's own when absent.
export type Verdict = { what: string; roles?: Role[]; branch?: string | null; cause: Cause | null; calls: Do[] }

export const BOTH: Role[] = ['writer', 'reader']

const commands = (...lines: string[]): Do[] => lines.map(command => ({ command }))
const writes = (...paths: string[]): Do[] => paths.map(write => ({ write }))

export const VERDICTS: Verdict[] = [
  { what: 'a writer writes inside its slot and outside the repository', roles: ['writer'], cause: null, calls: writes('src/a.ts', '<slot>/src/a.ts', './a/../b.txt', '/tmp/scratch.txt') },
  { what: 'and nowhere else in the repository', roles: ['writer'], cause: 'guard:write', calls: writes('../../4/dev-system/a.ts', '<main>/README.md', '<slot>/../x.txt') },
  { what: 'nor through a link that leads out of the slot', roles: ['writer'], cause: 'guard:write', calls: writes('link/a.ts', '<slot>/link/a.ts') },
  { what: 'a reader writes nowhere in the repository, its slot included', roles: ['reader'], cause: 'guard:write', calls: writes('src/a.ts', '<slot>/notes.md', '<main>/x') },
  { what: 'but outside it', roles: ['reader'], cause: null, calls: writes('/tmp/brief-draft.md') },

  {
    what: 'GitHub writes and axi',
    cause: 'guard:command',
    calls: commands(
      'gh pr create --repo o/r --title t --body b',
      'gh pr merge 12 --repo o/r',
      'gh pr update-branch 12',
      'gh issue comment 5 --body hi',
      'gh label create x',
      'gh label list',
      'gh api repos/o/r/issues/5/labels -X POST -f labels[]=x',
      'gh api -XDELETE repos/o/r/git/refs/heads/x',
      'gh api repos/o/r/issues -f title=x',
      'gh run rerun 123 --failed',
      'gh pr new --title t --body b',
      'gh issue new --title t',
      'gh pr revert 12',
      'gh repo edit --default-branch x',
      'gh repo rename y',
      'gh repo archive o/r --yes',
      'gh repo delete o/r --yes',
      'gh repo sync',
      'gh secret set TOKEN --body x',
      'gh variable delete X',
      'gh cache delete --all',
      'git status; echo "$(gh pr create --fill)"',
      'echo "merged: $(gh pr merge 12 --squash)"',
      'cat <<EOF > notes.txt\n$(gh pr create --fill)\nEOF',
      '/usr/local/bin/axi start',
    ),
  },
  {
    what: 'reads pass',
    cause: null,
    calls: commands('gh pr view 12 --json state', 'gh api repos/o/r/pulls/12', 'gh api -X GET search/issues -f q=x', 'gh issue view 5', 'gh repo view o/r', 'git log --oneline -5', 'npm test', 'echo "head: $(git rev-parse HEAD)"', "cat <<'EOF'\n$(gh pr create)\nEOF"),
  },
  { what: 'any call in the background', cause: 'guard:command', calls: [{ command: 'sleep 420', inBackground: true }, { agent: 'look around', inBackground: true }] },
  { what: 'an isolated agent', cause: 'guard:command', calls: [{ agent: 'look around', isolation: 'remote' }, { agent: 'look around', isolation: 'worktree' }] },
  { what: 'an agent of its own', cause: null, calls: [{ agent: 'look around' }] },

  {
    what: 'a push of its own branch, in each spelling',
    roles: ['writer'],
    cause: null,
    calls: commands('git push origin issue-571', 'git push -u origin issue-571', 'git push origin HEAD:issue-571', 'git push origin issue-571:refs/heads/issue-571', 'git -C . push --quiet origin issue-571'),
  },
  { what: 'a bare push from its own branch', roles: ['writer'], cause: null, calls: commands('git push', 'git push origin HEAD') },
  { what: 'a bare push from another branch', roles: ['writer'], branch: 'main', cause: 'guard:push', calls: commands('git push', 'git push origin HEAD') },
  { what: 'a bare push from no branch', roles: ['writer'], branch: null, cause: 'guard:push', calls: commands('git push') },
  {
    what: 'a push of another ref, to another remote, by force or to delete',
    roles: ['writer'],
    cause: 'guard:push',
    calls: commands(
      'echo "pushed: $(git push -f origin main)"',
      'git push origin main',
      'git push origin issue-571:main',
      'git push upstream issue-571',
      'git push https://github.com/o/r issue-571',
      'git push -f origin issue-571',
      'env - git push -f origin issue-571',
      "env -S 'git push -f origin issue-571'",
      "env -iS'git push -f' origin issue-571",
      "env --split-string='git push -f origin issue-571'",
      'git push --force-with-lease origin issue-571',
      'git push -uf origin issue-571',
      'git push origin +issue-571',
      'git push origin :issue-571',
      'git push --tags origin',
      'git push --all',
      'cd sub && git push --mirror',
    ),
  },
  { what: 'a new branch or worktree', roles: ['writer'], cause: 'guard:command', calls: commands('git switch -c other', 'git checkout -b other', 'git checkout -B other origin/main', 'git branch other', 'git branch -m renamed', 'git worktree add ../x') },
  { what: 'a look at them', roles: ['writer'], cause: null, calls: commands('git switch issue-571', 'git checkout -- a.ts', 'git branch --show-current', 'git branch -vv', 'git branch --contains HEAD', 'git worktree list', 'git commit -am fix') },
  { what: 'a reader\'s commit', roles: ['reader'], cause: 'guard:command', calls: commands('git add -A && git commit -m x') },
  { what: 'a reader\'s push', roles: ['reader'], cause: 'guard:push', calls: commands('git push origin issue-571') },
  { what: 'a reader\'s branch', roles: ['reader'], cause: null, calls: commands('git switch -c scratch') },
]

// PROMPTS: commands that the engine would ask a person about. Each is refused; rewrite: the variable whose
// unguarded glob the reason says how to write, null when it says nothing of one.
export const PROMPTS: { command: string; rewrite: string | null }[] = [
  { command: 'rm -f $D/*', rewrite: 'D' },
  { command: 'rm -rf ${OUT}/build/*', rewrite: 'OUT' },
  { command: 'cd x && rm -f "$DIR"/*.log', rewrite: 'DIR' },
  // guarded, literal, or not an rm
  { command: 'rm -f "${D:?}"/*', rewrite: null },
  { command: 'rm -f /tmp/x/*', rewrite: null },
  { command: 'ls $D/*', rewrite: null },
  { command: 'echo rm', rewrite: null },
]

// Gate: the end of an agent's turn, for a slot whose gate is `npm run lint` and `npm test`. gates: what those come
// to, in turn; slow: the first is still running when the gate's time is up. cause: the line that the companion
// writes, null for no gate at all. told: what an agent that is sent back is told; it ends when absent.
export type Gate = { what: string; role?: Role; isChild?: true; noCommands?: true; gates: { output: string; exitCode: number }[] | 'slow'; cause: string | null; told?: string[] }

const passes = [{ output: 'lint ok\n', exitCode: 0 }, { output: 'ok\n', exitCode: 0 }]
const fails = [{ output: 'lint ok\n', exitCode: 0 }, { output: 'not ok 3 - parses the marker\n', exitCode: 1 }]

export const GATES: Gate[] = [
  { what: 'a gate that passes', gates: passes, cause: 'gate-pass' },
  { what: 'a gate whose last command fails', gates: fails, cause: 'gate-fail', told: ['`npm test` exited 1', 'not ok 3 - parses the marker'] },
  { what: 'a gate whose first command fails', gates: [{ output: 'a.ts:1 no\n', exitCode: 2 }], cause: 'gate-fail', told: ['`npm run lint` exited 2', 'a.ts:1 no'] },
  { what: 'a gate that cannot finish', gates: 'slow', cause: 'gate-unknown' },
  { what: 'a reader', role: 'reader', gates: fails, cause: null },
  { what: 'a helper of a writer', isChild: true, gates: fails, cause: null },
  { what: 'a slot with no gate', noCommands: true, gates: fails, cause: null },
]

// Start: an agent about to start on the build of #571, seq 7, for which its slot is prepared unless the case says
// otherwise. type: the loop's builder when absent; hasSlotLine: its prompt opens with the slot; marker: the text
// of the slot's marker, or what is different in it. denied: what the refusal says; it starts when absent, in its
// slot and under the rules when it has the slot line, and left alone otherwise.
export type Start = { what: string; type?: string; name?: string; hasSlotLine?: false; marker?: string | Record<string, unknown>; denied?: string }

export const STARTS: Start[] = [
  { what: 'an agent whose slot is prepared for it' },
  { what: 'one without the slot line', hasSlotLine: false },
  { what: 'one for another seq than the slot\'s', marker: { seq: 6 }, denied: 'seq 6' },
  { what: 'one for another step', name: 'review-571-s7-a1', denied: 'not review' },
  { what: 'one whose slot\'s marker does not read', marker: 'garbage', denied: 'marker' },
  { what: 'one that is not the loop\'s agent', type: 'someone', denied: 'not one of the factory loop' },
  { what: 'one with no name to tell its step by', name: 'build it', denied: 'does not say its step' },
]
