// What OpenRouter may do with the factory's calls, pinned here and sent with each one: which companies may
// serve it, how far the model may be compressed, the most it may cost, and that nobody keeps or trains on
// it. The names are OpenRouter's own (https://openrouter.ai/docs/guides/routing/provider-selection), which
// OpenCode's OpenRouter package copies from a model's settings into the request as they are.
//
// A call that no provider can serve within these fails; OpenRouter never relaxes them.

export const OPENROUTER = 'openrouter'

export type Routing = {
  only: readonly string[]
  quantizations: readonly string[]
  // dollars per million tokens
  max_price: { prompt: number; completion: number }
  zdr: true
  data_collection: 'deny'
}

// The companies that may see the code, by OpenRouter's slugs. Each served one of the two models below in
// full length, at or under its price ceiling, on 2026-12-24.
export const PROVIDERS: readonly string[] = ['baseten', 'coreweave', 'deepinfra', 'doubleword', 'inference-net', 'modal', 'parasail']

// 8 bits a number or more; a provider that does not say is out
const EIGHT_BIT = ['fp8', 'mxfp8', 'fp16', 'bf16', 'fp32'] as const

type Price = { input: number; output: number; cacheRead: number }
type Pin = { quantizations: readonly string[]; ceiling: Price }

// The ceiling is what the model's own maker charges on OpenRouter (2026-12-24), and the compression at most
// the maker's own: Moonshot serves Kimi K3.1 Pro in mxfp4.
const PINS: Readonly<Record<string, Pin>> = {
  'moonshotai/kimi-k3.1-pro': { quantizations: ['mxfp4', ...EIGHT_BIT], ceiling: { input: 2, output: 10, cacheRead: 0.2 } },
  'deepseek/deepseek-v4.1-flash-1214': { quantizations: EIGHT_BIT, ceiling: { input: 0.15, output: 0.6, cacheRead: 0.003 } },
}

// any other model a setting names: no dearer than the dearest above, and the stricter compression
const OTHER: Omit<Pin, 'ceiling'> & { ceiling: Omit<Price, 'cacheRead'> } = { quantizations: EIGHT_BIT, ceiling: { input: 2, output: 10 } }

// ceilingOf: a pinned model's highest price; null for a model without a pin of its own.
export const ceilingOf = (id: string): Price | null => PINS[id]?.ceiling ?? null

// routingOf: the `provider` object of a request for the model.
export function routingOf(id: string): Routing {
  const { quantizations, ceiling } = PINS[id] ?? OTHER
  return { only: PROVIDERS, quantizations, max_price: { prompt: ceiling.input, completion: ceiling.output }, zdr: true, data_collection: 'deny' }
}

// openRouterProvider: the `providers.openrouter` entry of OpenCode's config. Its settings hold for every
// OpenRouter model, OpenCode's side calls (a session's title) included. It names no model: OpenCode offers
// whatever its config names, also a model OpenRouter's list for this account lacks, and a wrong ID or a
// withdrawn model would then pass the check against that list (models.ts).
export const openRouterProvider = (settings: Readonly<Record<string, unknown>> = {}) => ({
  package: '@opencode/ai/providers/openrouter',
  settings: { ...settings, provider: routingOf('') },
})

// ModelEditor: what is used here of the editor OpenCode gives a plugin (`ctx.model.transform`; ModelEditor
// in @opencode/plugin 2.6.7).
export type ModelEditor = {
  get(providerID: string, modelID: string): unknown
  update(providerID: string, modelID: string, edit: (model: Edited) => void): void
}
type Edited = { settings?: Record<string, unknown>; cost: { input: number; output: number; cache: { read: number; write: number } }[] }

// pinModels: gives each pinned model that OpenCode offers its own settings, over the provider's. Hand it to
// `ctx.model.transform`.
//
// cost: OpenCode counts what OpenRouter says it charged; this price stands in for a call that comes back
// without that. OpenCode's built-in price is the cheapest provider's, which would count too little.
export function pinModels(models: ModelEditor): void {
  for (const [id, { ceiling }] of Object.entries(PINS)) {
    if (models.get(OPENROUTER, id) === undefined) continue
    models.update(OPENROUTER, id, model => {
      model.settings = { ...model.settings, provider: routingOf(id) }
      model.cost = [{ input: ceiling.input, output: ceiling.output, cache: { read: ceiling.cacheRead, write: 0 } }]
    })
  }
}
