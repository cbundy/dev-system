// The models the factory's roles run on under OpenCode (host.ts EngineModels): each role's default, the
// check of a setting against the list OpenCode itself gives, and the order that caps the intake model.
//
// A setting takes a full model ID: OpenRouter's own (moonshotai/kimi-k3.1-pro), or
// <provider>/<model> for a model that another provider in OpenCode's config serves.
import type { EngineModels } from '../factory-loop/hooks/host'
import { OPENROUTER, ceilingOf } from './openrouter'

const THINKER = 'moonshotai/kimi-k3.1-pro'
const WORKER = 'deepseek/deepseek-v4.1-flash-1214'

// ListedModel: what is read here of a model in OpenCode's list (`GET /api/model`; Model.Info in
// @opencode/schema 2.6.7). cost: dollars per million tokens; [] when OpenCode knows no price.
export type ListedModel = {
  providerID: string
  id: string
  enabled: boolean
  cost: readonly { input: number; output: number; tier?: unknown }[]
}

// ModelRef: a model as OpenCode's calls name it.
export type ModelRef = { providerID: string; id: string }

// OpenCodeModels: refOf: the model to start an agent on, from a setting's text.
export type OpenCodeModels = EngineModels & { refOf: (model: string) => ModelRef }

const SHAPE = /^[a-z0-9~][\w.~-]*(\/[\w.~:-]+)+$/i

// nameOf: a model by the name a setting and the events give it.
export const nameOf = (m: ModelRef): string => (m.providerID === OPENROUTER ? m.id : `${m.providerID}/${m.id}`)

// readings: what a setting's text can mean, OpenRouter's model before another provider's: that way
// the pinned settings hold (openrouter.ts) when both know the name.
function readings(model: string): ModelRef[] {
  const slash = model.indexOf('/')
  const split = { providerID: model.slice(0, slash), id: model.slice(slash + 1) }
  return split.providerID === OPENROUTER ? [split] : [{ providerID: OPENROUTER, id: model }, split]
}

// openCodeModels: the models as OpenCode lists them now. listed null, or empty: there is no list to check
// against, because no server runs yet or it did not answer (`why`), so a setting's shape alone is checked,
// and `unchecked` says so.
//
// A server that has just started lists every model it knows, and drops those OpenRouter does not offer
// this account once OpenRouter has answered. So read the list again after that, not once at the start.
export function openCodeModels(listed: readonly ListedModel[] | null, why = 'no OpenCode server has given it'): OpenCodeModels {
  const list = listed === null || listed.length === 0 ? null : listed
  const find = (model: string) => readings(model).flatMap(r => list?.filter(m => m.enabled && m.providerID === r.providerID && m.id === r.id) ?? [])[0]
  const wrong = (model: string): string | null => {
    if (!SHAPE.test(model)) return `a full model ID (like ${THINKER})`
    if (list === null || find(model) !== undefined) return null
    const maker = `${model.split('/')[0]}/`
    const near = list.filter(m => m.enabled && nameOf(m).startsWith(maker)).map(nameOf).sort()
    return `a model OpenCode offers (${near.length === 0 ? `none of its ${list.length} starts with ${maker}` : `it offers ${near.slice(0, 3).join(', ')}${near.length > 3 ? ` and ${near.length - 3} more of ${maker}` : ''}`})`
  }
  // The ranking is by price, since the cap is there so that a stamp never costs more than a triage:
  // the most a call may cost where that is pinned, else the listed price. No price known: largest.
  const price = (model: string): [number, number] => {
    const ref = readings(model)[0] as ModelRef
    const pinned = ref.providerID === OPENROUTER ? ceilingOf(ref.id) : null
    const cost = pinned ?? find(model)?.cost.find(c => c.tier === undefined)
    return cost === undefined || cost === null ? [Infinity, Infinity] : [cost.output, cost.input]
  }
  return {
    defaults: { designerModel: THINKER, reviewerModel: THINKER, triageModel: THINKER, builderModel: WORKER, fixerModel: WORKER, intakeModel: WORKER },
    wrong,
    isLarger: (a, b) => {
      const [outA, inA] = price(a)
      const [outB, inB] = price(b)
      return outA > outB || (outA === outB && inA > inB)
    },
    // a label Claude Code's models were meant with (model:opus) names none here, and the setting stands
    fromLabel: text => (wrong(text) === null ? text : null),
    unchecked: list === null ? `OpenCode's own list could not be read (${why}), so no model is checked against it` : null,
    refOf: model => {
      const at = find(model)
      return at === undefined ? (readings(model)[0] as ModelRef) : { providerID: at.providerID, id: at.id }
    },
  }
}
