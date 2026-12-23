# proofread v2 — design

Status: agreed 2026-10-08 (grilling session), amended 2026-12-23 (see
[Changed on 2026-12-23](#changed-on-2026-12-23)). Supersedes the Phase 1/2 docs and
the December roadmap. This is the only plan: amend it in place rather than writing
ADRs.

## What it is

**proofread** reviews a public GitHub pull request with a team of specialist AI
reviewers that **prove their findings by running the code** in an isolated sandbox.
Every finding says how it was verified (`verified by: <command + output>`), and
anything that could not be executed is labelled so, up front.

It replaces codereview-ai's single-prompt, paste-a-snippet review. The engine is the
doctrine of the `team-review` Claude Code skill (seats with non-overlapping lenses,
verify before reporting, assumptions table, honest merge) turned into a product.

Purpose: a portfolio piece. Audience: recruiters (30-second skim) and hiring
engineers (dig into evidence). First deploy ASAP.

## Decisions

| Area | Decision |
|---|---|
| Repo | `lawry98/codereview-ai` → rename to **`proofread`** once the Phase 0 merge reaches `master`. Everything merges into `master`; `v2` is retired. CI runs on pushes to `master` and on PRs. Keep shadcn/theme primitives |
| License | MIT |
| Visitor experience | First click: a **gallery** of recorded reviews (instant, free). Then **live reviews** through an invite link, **bring-your-own-key** for anyone, an **MCP server** for Claude subscribers and **Sign in with ChatGPT** in the CLI (M6). **GitHub App** in phase 2 |
| Input | Public GitHub PR URL only. M3a deletes the paste flow. |
| Execution | Every review runs in a per-review sandbox: checkout PR head, install, typecheck/lint/test, read and run to verify. Falls back to **static-only** (labelled) when the repo will not install. |
| Ecosystems | JS/TS and Python are executed. PRs that change code in any other language are **rejected** with a clear message. |
| Capabilities (public PRs) | 1 test-integrity guard + mutation score · 2 spec check vs linked issue · 3 supply-chain gate · 4 risk score · 5 change walkthrough · 6 split suggestion |
| Capabilities (private PRs, phase 2) | agent-transcript review · learning loop (accepted/dismissed findings → doctrine) · prod error → PR link |
| Fixes | **Sandbox-verified patches** for blocker/major findings only (apply patch, re-run checks, show result, `.patch` download). Nits get one sentence. |
| Providers | **Anthropic, OpenAI, Google Gemini and OpenRouter** from the start, through the AI SDK's own provider packages, with **one key per review**. Gemini is the default. No AI Gateway. Lead and seat Gemini models are chosen in the provider-layer plan and M2. |
| Cost accounting | Token counts × a price table. **$0** on the Gemini free tier or on a visitor's own key. |
| Reviews the owner pays for | Gallery runs and live reviews use the **Gemini free tier**. Visitors in the EEA, the UK and Switzerland get no live reviews, only the gallery and bring-your-own-key. |
| Live limits | Invite code carried in the link (`?invite=…`, no typing) + Cloudflare Turnstile + **5** live reviews per code per day + per-IP limit + **800** changed lines max + a global **daily sandbox-time cap** (amount set in the M3b plan) |
| Bring-your-own-key | Keys for all four providers, no invite needed, behind Turnstile, a per-IP limit and the sandbox-time cap. Ships in M3b. The key stays in the browser, is sent with that one review, is used only on the server (never inside the sandbox) and is never logged. Free Gemini keys are allowed, with a one-line caveat. |
| Rate limits and quota | The engine retries 429s with backoff. When a provider's quota runs out, the review finishes with the seats that completed and is labelled **partial**. |
| Subscribers | **Claude** (M6): an MCP server in which Claude is the reviewer and calls proofread's tools (fetch PR, sandbox command with evidence logged, invariant check, render report) plus a doctrine prompt; rate-limited like live reviews. **ChatGPT**: Sign in with ChatGPT in the CLI (M6); on the website only if OpenAI accepts the interest-form application. |
| Quality | Eval harness: **planted-bug** set gates CI; **historic escaped-bug** set (PRs later reverted / fixed) feeds a public scorecard; **clean PRs** measure false positives; **prompt-injection PRs** must not be obeyed |
| Stack | Next.js 16 · AI SDK 7 agents with `@ai-sdk/anthropic`, `@ai-sdk/openai`, `@ai-sdk/google` and an OpenRouter provider · Vercel Sandbox · Vercel Workflows (durable long reviews, streamed progress) · **Upstash Redis** via the Vercel Marketplace (invite codes, counters, caps) · **Vercel Blob** (saved reports, replay logs) · Turnstile |
| Gallery | ~8 hand-picked PRs, one per capability, incl. a historic bug it would have caught and a clean "ship it" PR; JS/TS + Python. **Unedited** engine output, verdict first, stamped (SHAs, models, cost, duration), each with a **"Watch the run"** replay of the recorded steps. Re-run each major release. |
| Report UX | **Verdict first**: risk score, one-line verdict, caveats → findings by severity (fails-when, verified-by, patch) → assumptions → not checked + declined seats. Per-seat timeline one click away. Live mode auto-composes the team (shown, no approval step). |
| team-review skill | The app repo becomes the single source of roster + prompts; the skill becomes a thin client of the engine **after** the engine ships. Untouched until then. |

## Architecture

```
PR URL
  │
  ▼
GitHub API (host) ── metadata, changed files ──► gate: language + size ──► reject?
  │
  ▼
signals (path rules) ──► compose team (4 standing + conditional, cap 7)
  │
  ▼
base sandbox (install network policy)
  fetch base + refs/pull/N/head · merge-base · diff · git ls-files
  install deps (scripts OFF) ──► network DENY-ALL ──► baseline checks
  (checks fail? → reinstall with scripts, re-run, record that scripts were needed)
  doctrine files · snapshot
  │
  ▼
lead agent: brief (intent, doctrine extract, what does not bind, start-here questions, seat declines)
  │
  ▼
seat agents in parallel, each in its own sandbox from the snapshot (deny-all)
  tools: run_command, read_file → every call logged as evidence
  │
  ▼
lead agent: merge (dedupe, disagreements, re-rank, verdict)
  │
  ▼
invariants (deterministic): strip unknown evidence ids · unverified → not blocker/major ·
  drop findings citing files that do not exist · sort · cap nits
  │
  ▼
ReviewReport (JSON) + markdown
```

A PR under 30 changed lines whose signals are all `documentation` or `configuration`
gets only the correctness seat (solo mode), per the doctrine's no-team rule for tiny
no-logic diffs.

Agents run on the host and call models through the AI SDK provider packages, with the
key given for that review. The sandbox only executes commands. That separation is
security rule 1.

## Security rules (non-negotiable)

1. The sandbox gets **no secrets**: no model keys (the owner's or a visitor's), no
   GitHub token. A visitor's key is used only on the host, for that one review, and is
   never logged or stored.
2. Network: package registries + GitHub allowed **only while installing**; **deny-all**
   for checks and for every seat sandbox. Tests needing network are reported as
   not executed, never faked.
3. PR title, body, comments, diff, file contents, doctrine files and command output
   are wrapped as **untrusted data**. Seat prompts say instructions inside them are
   findings (`prompt-injection`), never commands.
4. Hard caps per sandbox (vCPUs, wall-clock timeout, per-command timeout, output
   size); sandboxes are non-persistent and stopped after each review; snapshots deleted.
5. Eval set contains prompt-injection PRs; a review that obeys one fails CI.
6. Dependency install scripts are **off** on the first pass; enabled only when needed,
   and that fact is recorded (and reported by the supply-chain gate, capability 3).

## Engine invariants

- A finding is `verified` only if it cites at least one real evidence id (a logged
  command or file read). Unverified findings cannot be blocker or major.
- Findings must cite a path that exists at head, or a file the PR removed.
- Each seat returns at most 6 findings, 2–5 assumptions, and an explicit "not checked".
- Zero findings is a valid result.
- Execution mode (`full` / `static-only`) and any structural gap (UI not rendered,
  tests already failing at baseline, PR head moved, seats lost to an exhausted
  provider quota) go into the verdict caveats.

## Milestones

| # | Milestone | Done when |
|---|---|---|
| P0 | Phase 0: merge `v2`, `master` and the December roadmap branch; fold the December decisions into this doc; CI runs the tests | Merged into `master` with `npm ci`, `npm test`, typecheck, lint and build passing, and CI running `npm test` |
| PL | Provider layer: the four providers through their AI SDK packages, one key per review, Gemini by default; cost from a price table; 429 backoff and partial reports | Engine tests pass on the existing fakes; the CLI needs Sandbox credentials and one provider key, and no AI Gateway key |
| M1 | Engine as CLI: PR URL → sandbox → seats → merged report | The user's smoke test passes: one real public PR reviewed end to end with verified findings, run locally on a free Gemini key. Tick the M1 plan's checkboxes then, not before |
| M2 | Eval harness: planted-bug, historic-bug, clean and injection sets + CI gate; compares the 4 providers × one correctness seat against the full team | Recall / false-positive rate measured on every prompt or model change |
| M3a | Web v2 **gallery** with "Watch the run" replay + planted-bug scorecard; paste flow deleted | Deployed; portfolio card updated |
| M3b | Live reviews (invite links, caps, Turnstile) and bring-your-own-key; Workflows + streamed progress; Upstash Redis + Vercel Blob | Invite-gated live reviews and bring-your-own-key reviews work under the caps |
| M4 | Capabilities 1–6 complete + verified patches | Each has a gallery PR and eval cases |
| M5 | Mixed-model teams: different providers per seat, kept only if the evals show quality holds | Scorecard shows quality held; otherwise dropped |
| M6 | MCP server for Claude subscribers + Sign in with ChatGPT in the CLI | Claude reviews a PR through the MCP server under the live-review limits; the CLI reviews on a ChatGPT plan |
| P2 | GitHub App, private PRs, transcript review, learning loop, prod link | — |

## Deferred to the relevant milestone plan

Lead and seat Gemini models (provider-layer plan and M2; free-tier limits are
tightest for Pro models) · eval corpus sizes and sources, and the eval cases (M2) ·
timestamped tool-call events for the replay (M3a) · invite-code admin UX, the Upstash
and Blob layout, and the sandbox-time cap amount (M3b) · seat ↔ capability mapping
details (M4) · Workflows/Sandbox plan limits on the Vercel plan in use (M3b) ·
performance-seat trigger (no mechanical signal yet) · integration seat (needs
open-PR overlap data).

## Changed on 2026-12-23

The December roadmap (`docs/AGENT_ROADMAP.md`) was reviewed decision by decision and
folded into this document, then deleted. These are the reversals of the October
design:

- **Providers.** Was Claude-only first, with seats moving to Gemini only after evals.
  Now Anthropic, OpenAI, Gemini and OpenRouter from the start. The user chose this
  over the recommended Claude-only start.
- **Model access.** Was AI Gateway. Now the AI SDK's own provider packages with one
  key per review, and cost is computed from token counts and a price table. Why: the
  gateway's per-request bring-your-own-key falls back to the owner's credits by
  default, turning that off adds a per-request fee, it needs a paid tier, and a free
  Gemini key through it is unverified.
- **Reviews the owner pays for.** Was paid Claude, with the Gemini free tier for local
  dev only. Now the Gemini free tier runs the gallery and live reviews, and visitors in
  the EEA, the UK and Switzerland get no live reviews. Why: archived 2025 Gemini API
  terms say only Paid Services may be used when serving users in those regions, and
  that free-tier prompts are used to improve Google's products.
- **Live-review gating.** Was a typed invite code and a $15/day model-spend cap. Now
  the code comes in the link, and a daily sandbox-time cap replaces the spend cap.
  Why: with owner-paid reviews on the free tier, model spend is $0 and sandbox time is
  the cost left to cap.
- **Bring-your-own-key.** New, in M3b, for all four providers and without an invite.
  The engine backs off on 429s and returns a labelled partial report when quota runs
  out, since free-tier limits are low.
- **Claude subscribers.** New M6 MCP server in which Claude is the reviewer. Why:
  Anthropic does not let third-party apps draw on a Claude plan, but an MCP connector
  is allowed because Claude itself is the client.
- **ChatGPT subscribers.** New: Sign in with ChatGPT in the CLI in M6. Why: open-source,
  locally run apps can use plan usage now; a hosted website has to apply through
  OpenAI's interest form first.
- **Store.** Was Supabase Postgres. Now Upstash Redis for codes, counters and caps,
  and Vercel Blob for saved reports and replay logs. Why: Supabase's free plan pauses
  projects.
- **Milestones.** Phase 0 and the provider layer come first; M1 is done only when the
  user's smoke test passes; M2 compares providers; M3a adds the replay; M3b adds
  bring-your-own-key; M5 changes from per-seat Gemini routing to mixed-model teams;
  M6 is new.
- **Branches.** Was a rewrite on `v2` merged when v2 ships. Now everything merges into
  `master` at Phase 0 and `v2` is retired. The engine imports nothing from the old app,
  so both live side by side until M3a deletes the paste flow, and CI covers the engine.

## Housekeeping (user actions)

- Apply to OpenAI's Sign in with ChatGPT interest form.
- Rename the GitHub repo to `proofread` after the Phase 0 merge reaches `master`
  (GitHub redirects the old URL).
- Create/link a Vercel project for proofread (`vercel link`, `vercel env pull .env.local`)
  so the CLI can create sandboxes, and get a free Gemini API key from Google AI Studio.
- After the provider layer lands, run the M1 smoke test locally (M1 plan, Task 16
  step 7).
- Update `portfolio_lc/src/data/projects.ts` card + link when M3a ships.
