// The models Claude Code runs the loop's agents on, by the four names its agent tool takes
// (host.ts EngineModels). A settings file with no engine to ask, as in a test or the replay, is
// checked against these.
import type { EngineModels } from './host'

// from smallest to largest. fable ranks largest, since no smaller size is known for it, which is the
// conservative reading.
export const CLAUDE_MODEL_SIZES: readonly string[] = ['haiku', 'sonnet', 'opus', 'fable']

const NAMES: readonly string[] = ['sonnet', 'opus', 'haiku', 'fable']

export const CLAUDE_MODELS: EngineModels = {
  defaults: { designerModel: null, builderModel: null, fixerModel: null, reviewerModel: 'opus', triageModel: 'opus', intakeModel: 'haiku' },
  wrong: model => (NAMES.includes(model) ? null : `${NAMES.slice(0, -1).join(', ')} or ${NAMES.at(-1)}`),
  isLarger: (a, b) => CLAUDE_MODEL_SIZES.indexOf(a) > CLAUDE_MODEL_SIZES.indexOf(b),
  // any one word: the agent tool knows more names than the four, a dated model's among them
  fromLabel: text => (/^[A-Za-z0-9._-]+$/.test(text) ? text : null),
  unchecked: null,
}
