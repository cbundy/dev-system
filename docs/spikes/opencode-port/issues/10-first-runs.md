# First runs: observe, a throwaway repo, then a real issue

Step 10 of the OpenCode epic. Needs step 9.

## Steps

1. **Observe.** The OpenCode loop plans beside the live factory for a day and changes nothing. Explain every
   difference between the two plans.
2. **A throwaway repo.** It takes three small issues from `ready` to merged, one at a time (`/factory serial on`), with
   `regime` set to `testbed` and a low budget. One issue should fail its gates at first and one should need a review
   fix.
3. **A real issue.** The owner picks a repo that no other factory is working on, and one small issue.

Two factories never act on the same repo.

## Done when

- Step 3's issue is merged with no Claude Code process running.
- The cost, time and number of retries for each issue are recorded here, from factory data.
- What was learned is in the lasting docs: the spec, `docs/architecture.md` and the onboarding guide.

The owner supplies the throwaway repo and picks the real issue.
