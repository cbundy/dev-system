# One set of checks both engines must pass

Step 5 of the OpenCode epic. Needs steps 2 and 3.

Define what an engine must do once, as tests that run against any adapter. That gives the OpenCode adapter a target,
and catches either engine drifting.

## What changes

- A stand-in engine written for the interface. The 14 plugin test files that use Claude Code's `mock` or `Engine`
  can move to it where that makes them simpler.
- The stand-in runs the loop from a plain Node program, not inside a harness. That keeps the standalone form from
  step 2 working, since neither real engine uses it.
- A shared suite, run against each adapter:
  - start, stop and message an agent, and notice when it finishes or fails
  - refuse a write outside the slot, and send a writer back when a gate fails
  - deny a prompt nobody can answer
  - accept a valid answer and reject a malformed one
  - keep storage across a restart, and report cost and tokens
  - state what it lacks, and skip only the checks for those parts
- The OpenCode side runs the real OpenCode with a scripted model, as the spike's probes do. It needs no key and no
  model service.

## Done when

- The suite passes on the Claude Code adapter, or names what can only be shown in a live session.
- The suite passes on the stand-in with the loop running as a plain Node program.
- It runs inside `npm test` with no new CI step, and says so when a tool it needs is missing.
