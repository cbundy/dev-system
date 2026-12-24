// The token fields of an event (host.ts TokenFields) when nothing is known of them.
import type { TokenFields } from './host'

export const NO_TOKENS: TokenFields = { input_tokens: null, output_tokens: null, cache_read_tokens: null, cache_creation_tokens: null, model: null, cost_usd: null }
