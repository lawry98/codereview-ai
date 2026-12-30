# Resume bullets

Lines for a resume or a project entry about CodeReview AI. Pick three or four, adjust the verb to your role, and keep
every bracketed placeholder until a measured number replaces it; if a slot cannot be filled, drop the clause rather
than estimate. Every other fact here is true of the repository today. Nothing claims a measured result, a deployment or
real users, and everything the Mock provider produced is simulated. The long-form story is in [WRITEUP.md](WRITEUP.md).

**Filling the placeholders.** The metric slots stay as written until a live, full-suite eval results file is committed
under `evals/results/` (`npm run eval -- --live`; see [evals/README.md](../evals/README.md)). Then copy the values from
that file: `totals.precision` and `totals.recall` are fractions, so convert them before quoting them as percentages,
and `totals.costPerReviewUsd` is the metered spend per review. Name the model and the mode from `config.model` and
`config.mode` next to every number. Never take a number from a simulated (Mock) run; those are never written to
`evals/results/`. This refresh is follow-up P6-F02 in `.orchestrator/FOLLOWUPS.md`.

- Built an agentic AI code reviewer in TypeScript: a Next.js web app and 3 distribution surfaces (CLI, MCP server,
  GitHub App) on one engine whose typed event stream drives live reviews, replays, share links and evals.
- Designed a multi-agent review pipeline: 4 specialist agents in parallel with read-only tools and hard run limits, a
  deterministic merge and a verifier that re-checks every finding before it is kept.
- Created a 40-case eval benchmark in 10 languages (41 planted bugs, 12 clean decoys, bias-guard tests, a spend cap):
  [precision: pending live eval], [recall: pending live eval], [cost per review: pending live eval].
- Added accounts to the web app: GitHub sign-in (OAuth with PKCE), encrypted tokens, a review history with figures over
  time, private notes, and posting to a pull request exactly the text the person has seen; so far tested only against a
  fake GitHub.
- Implemented sandboxed bug proofs in Docker (no network, no secrets) or Vercel Sandbox: a model-written test must
  fail before the fix and pass after it; so far verified only against fake sandboxes.
- Enforced zero-secret CI: a deterministic Mock provider whose output is labelled Simulated everywhere, secret redaction
  on every stored run, and more than 5,500 automated tests that need no API key.
