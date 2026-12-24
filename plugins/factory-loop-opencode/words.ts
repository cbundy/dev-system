// What the loop's texts call the things that are OpenCode's own (../factory-loop/hooks/host.ts EngineWords),
// and the names of the tools and skills that the factory adds to it.
import type { EngineWords } from '../factory-loop/hooks/host'

// toolName: what the model calls the loop's own tool `name` (Host.tool.nameOf): `answer` for a wake, `control`.
export const toolName = (name: string): string => `factory_${name}`

// STEP_ANSWER: the tool a designer, builder, reviewer, fixer or triage records its answer with. The agents may
// call it by this name (agents/), and their prompts tell them to.
export const STEP_ANSWER = toolName('step_answer')

// skillName: what the model calls the loop's skill `name`. A plugin's skills carry no name of the plugin's
// there, and a skill of the owner's or the repository's silently takes the place of one of the same name.
export const skillName = (name: string): string => `factory-${name}`

export const OPENCODE_WORDS: EngineWords = {
  judge: skillName('judge'),
  shell: 'shell',
  subagents: 'subagent',
  sessions: 'OpenCode itself (`opencode`)',
  // OpenCode refuses nothing after a stop: the adapter does, with this (conversation.ts)
  stopped: 'the main conversation was stopped, and nobody has typed there since',
  // a sub-agent always runs in the background there, and its report starts the agent again
  waiting: 'Any sub-agent you start runs in the background, and its report comes to you as a message: wait for every report before you give your final answer, as asked below.',
  foreground: 'command',
  background: '`background: true`',
  // its own instructions name one, for every agent
  otherScratch: ' and not in the one that OpenCode names',
  companion: 'the companion (the slot rules)',
  loadCompanion: "OpenCode's own log says why it did not load: fix that, then restart the OpenCode server.",
  answer: {
    by: 'tool',
    at: () => `the tool \`${STEP_ANSWER}\``,
    how: (_place, json) => [`record your answer with the factory loop's answer tool, \`${STEP_ANSWER}\`, once, its input a JSON object like this one:`, json],
    then: 'The tool records your answer for the factory loop and changes nothing else. If it answers with problems, correct the JSON and call it again; once it says your answer is recorded, end your turn.',
    brief: () => [`When the brief is ready, record it with the factory loop's answer tool, \`${STEP_ANSWER}\`, the whole brief as one string in its input:`, '{"kind": "brief", "brief": "<the brief>"}'],
    longTexts: '',
  },
}
