// The tool that an agent of the factory records its answer with (words.ts STEP_ANSWER). The copy of the plugin
// in the agent's own folder writes it down, to the file that the loop reads when the agent ends: the loop may
// not be running yet. The checks are the answer script's own (../factory-loop/lib/record-answer.mjs).
import { Refused, recordAnswer } from '../factory-loop/lib/record-answer.mjs'
import type { Ctx as LoopCtx } from './loop'
import { configDir, withoutSecrets } from './shared'
import { STEP_ANSWER } from './words'
import { workerKey } from './workers'
import type { Worker } from './workers'

// Ctx: what this uses of OpenCode's plugin context.
export type Ctx = Pick<LoopCtx, 'location' | 'options' | 'storage' | 'tool'>

const text = { type: 'string' }
const list = { type: 'array', items: { type: 'object' } }
const part = { type: 'object' }

// FIELDS: every field that an answer may have, whatever the step. The contract says which ones a step's answer
// takes, and names each problem; a model fills in no field that a tool does not list.
const FIELDS = {
  kind: text, brief: text, question: text, context: text, options: list, recommendation: part, reasons: part, children: list, conditions: list, upstream: part,
  result: text, head: text, title: text, summary: text, findings: list,
  // a text, or for a designer's `done` an object
  evidence: {},
  verdict: text, bump: text,
  choice: text, reason: text, instructions: text,
}

async function answered(ctx: Ctx, sessionID: string, input: unknown): Promise<string> {
  const worker = (await ctx.storage.get(workerKey(ctx, sessionID))) as Worker | undefined
  if (worker?.answerFile === undefined) throw new Error('The factory loop waits for no answer of yours. End your turn.')
  if (worker.stoppedAt !== undefined) throw new Error('The factory loop has stopped this step, and takes no answer of yours. End your turn.')
  try {
    const { recorded, notes } = await recordAnswer({ to: worker.answerFile, raw: JSON.stringify(input), config: configDir(), env: withoutSecrets(process.env) })
    return [`Recorded ${recorded}. End your turn now: the factory loop reads it when your turn ends.`, ...notes].join('\n')
  } catch (err) {
    if (!(err instanceof Refused)) throw err
    throw new Error([`Your answer is not recorded, for ${err.problems.length === 1 ? 'this problem' : `these ${err.problems.length} problems`}:`, ...err.problems.map(p => `- ${p}`), `Correct your answer and call ${STEP_ANSWER} again.`].join('\n'))
  }
}

export const offerStepAnswer = (ctx: Ctx): Promise<unknown> =>
  ctx.tool.transform(tools =>
    tools.add({
      name: STEP_ANSWER,
      description: "Records your answer to the factory loop's prompt. Its input is the JSON object that your prompt asks for, with the fields shown there and no others.",
      input: { type: 'object', properties: FIELDS, additionalProperties: true },
      options: { codemode: false },
      execute: async (input, { sessionID }) => ({ content: await answered(ctx, sessionID, input) }),
    }),
  )
