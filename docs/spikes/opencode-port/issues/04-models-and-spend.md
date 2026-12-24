# Take models, prices and spend from the engine

Step 4 of the OpenCode epic. Needs steps 2 and 3.

The loop knows four model names (`haiku`, `sonnet`, `opus`, `fable`), prices them from a table in the code, and counts
tokens by reading Claude's transcripts. None of that works for a model on OpenRouter.

## What changes

- Each role's model is a setting, checked against the engine's own list. Claude Code keeps its four names. OpenCode
  takes full model IDs.
- The size order that caps the intake model becomes each engine's own ranking.
- Tokens and cost come through the interface. Claude Code keeps reading transcripts. OpenCode reports both per session.
- The dollar budget (API-key mode, `spend.ts`) works for either engine, under a name that isn't Claude's. The old
  `DEV_CLAUDE_*` names keep working.
- Events record which engine ran, as a new optional field, and the schema text no longer assumes a Claude alias or
  Anthropic's prices.
- OpenRouter settings are pinned: allowed providers, compression level, price ceiling, no data retention.

Also check `v2/prices.ts`. It prices every Opus 5 model at $5 in and $25 out per million tokens. OpenRouter listed
Opus 5.6 at $4 and $20 on 2026-12-24.

## Done when

- An existing `.claude/factory-loop.json` loads with no new problem and picks the same models as before.
- A test config for OpenCode sets a model per role, and a wrong ID is reported.
- `npm run build:events` output is committed, and the schema checks pass.

## Rollout

Closes on merge. Reaches the live factory with the next release, so merge it on its own.
