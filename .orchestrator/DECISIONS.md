# DECISION RULE
When anything is ambiguous, contradictory or stuck, take the first option that applies:
1. What the plan explicitly says.
2. What the existing code and conventions in the repo already do.
3. The officially recommended or industry-standard approach for the stack.
4. The simplest option that meets the acceptance criteria.
5. The most reversible option.
Log it in DECISIONS.md and continue. If something needs what only a human can provide (an API key, a paid account, DNS, credentials), build against an interface or env var with a mock or stub, make the gate pass without it, record it in FOLLOWUPS.md, and continue.

# Log
[STARTUP] docs/PLAN.md does not exist on this branch, on any remote branch, or anywhere in git history (`git log --all -- docs/PLAN.md` is empty). Candidates found: README "Roadmap" (5 unphased bullets: OAuth accounts, saved history, share links, Upstash Redis rate limits, streaming); origin/lc/lucid-ride-srw795 docs/superpowers/plans/2026-12-23-provider-layer.md (9 tasks, marked "awaiting approval", targets the separate v2 engine codebase, not this branch). → options: (a) invent a 6-phase plan from the README roadmap; (b) execute the unapproved v2 provider-layer plan on this branch; (c) stop, record the block, and resume once the plan exists. → chosen (c). Rules 1–4 don't apply: there is no plan and no acceptance criteria. (a) would mean making product and infrastructure decisions the user never made (auth provider, database, Redis), and (b) would bypass the user's own approval step and need a different codebase. Rule 5 (most reversible) favours not building speculative features.
