# Epic: run the factory on OpenCode with open-weight models

The factory runs only on Claude Code today. This epic adds OpenCode as a second engine, so a factory can run on
open-weight models through OpenRouter. Both engines share the loop's code, and each running factory uses one.

## Decided (owner, 2026-12-24)

- Build both engines side by side. The Claude Code factory keeps working throughout.
- No benchmark stage. Kimi-class models are good enough for the price to build for now.
- Leave room for a third engine, such as Pi: the loop must be able to run outside a harness, and each engine states
  what it lacks.

## Steps

1. Prove the OpenCode parts nobody has tried yet.
2. Put the loop behind its own engine interface.
3. Put the companion's rules behind the same interface.
4. Take models, prices and spend from the engine.
5. One set of checks both engines must pass.
6. OpenCode adapter: run the loop.
7. OpenCode adapter: the slot rules.
8. Agent definitions for both engines from one source.
9. Run a workspace on OpenCode.
10. First runs: observe, a throwaway repo, then a real issue.

1 to 3 can go in parallel. 4, 5 and 8 need 2 and 3. 6 and 7 need 1, 4, 5 and 8. 9 needs 6 and 7. 10 needs 9.

## Done when

An OpenCode factory takes a real issue from `ready` to merged with no Claude Code process running, and the Claude
Code factory behaves as it did before.

## Not in scope

- A public release: licence, and removing the reliance on Coder.
- Moving dev-system's own factory to OpenCode.
- Anything built for Pi itself. That waits until an OpenCode factory has merged a real issue.

Findings, evidence and the handover are in `docs/spikes/opencode-port/`.

This work is done on the manual path by an interactive session, not by the factory loop. Do not label these issues
`ready`.
