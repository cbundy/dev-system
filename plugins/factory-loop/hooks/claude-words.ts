// What the loop's texts call the things that are Claude Code's own (host.ts EngineWords). Where no
// engine is at hand, as in a test, the loop writes with these.
import type { EngineWords } from './host'

export const CLAUDE_WORDS: EngineWords = {
  judge: 'factory-loop:judge',
  shell: 'Bash',
  subagents: 'Agent',
  sessions: 'a Remote Control session (`claude remote-control`, `claude --remote-control`)',
  // the engine's own text, pinned to it, so that no other refusal is held
  stopped: 'the session was stopped and nobody has sent input since',
  waiting: 'Run any sub-agent you start in the foreground and wait for it there: your turn ends only with your final answer, given as asked below.',
  foreground: 'command and sub-agent',
  background: 'run_in_background',
  otherScratch: ' and not in the session scratchpad',
  companion: 'the companion plugin factory-loop-workspace',
  answer: {
    by: 'script',
    at: ({ bin, file }) => `\`${bin} --to ${file}\``,
    // the JSON is at column 0, so the block runs as copied
    how: ({ bin, file }, json) => [
      "record your answer with the factory loop's answer script, once, its JSON on standard input, each line below from the start of its line and the closing JSON alone on the last:",
      `${bin} --to ${file} <<'JSON'`,
      json,
      'JSON',
    ],
    then: 'The script records your answer for the factory loop and changes nothing else. If it prints problems, correct the JSON and run it again; once it says your answer is recorded, end your turn.',
    brief: ({ bin, file }, draft) => [
      `When the brief is ready, write it to ${draft} with Bash (in your scratch folder) and record it with jq, which reads the file as one JSON string:`,
      `jq -n --rawfile brief ${draft} '{"kind": "brief", "brief": $brief}' | ${bin} --to ${file}`,
    ],
    longTexts: ', with jq --rawfile for each long text when that is easier',
  },
}
