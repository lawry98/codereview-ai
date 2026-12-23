# THE PLAN
| Phase | What you build | Rough effort (human estimate; use it only to gauge scope) |
|---|---|---|
| 0. Foundation | Validated model output instead of regex parsing, a layer that lets you switch AI providers, tests, a shared rate-limit store, a live URL | 2–3 days |
| 1. Make it an agent | Input is a GitHub PR or repo URL. The agent uses tools (read files, search code, report findings) and streams each step live to the screen | 1–2 weeks |
| 2. Recruiter-proof demo | Example PRs with hidden bugs, recorded runs, capped demo credits, bring-your-own-key, shareable links for each run | 1 week |
| 3. Evals | A 40-case benchmark with measured precision, recall and cost per review, shown on a public /evals page | 1 week |
| 4. Multi-agent and verification | Specialist reviewers working in parallel, a verifier that throws out false positives, and a sandbox where the agent proves a bug with a failing test, then shows its fix passing | 1–2 weeks |
| 5. Distribution | GitHub App that reviews every PR, MCP server for Claude and ChatGPT, a command-line version | 1–2 weeks |
| 6. Story | README with a GIF and the eval table, a 2-minute video, a short write-up, resume bullets | 2–3 days |

# PHASE NOTES (routes decided in advance: follow them)
## Everywhere
- One framework-agnostic review engine in `src/core/` (no Next.js imports). The web app, GitHub App, MCP server and CLI all call it. Never duplicate review logic.
- One typed event stream (Zod schemas in `src/core/events.ts`): step started, tool call, tool result summary, finding, verdict, sandbox result, done, error. The live UI, recordings, share links and evals all consume it.
- Everything works with zero secrets. A deterministic Mock provider and recorded runs keep tests, CI and the demo green without any key. Real services plug in through env vars.
- Code under review is untrusted input. Guard against prompt injection, path traversal and oversized files. Agents only read and report; the one thing that writes to GitHub is the GitHub App posting its review.
- Never fabricate results. Recordings, eval numbers, the README table and resume metrics come from real runs only. Without a live provider, label simulated output "simulated" and show metrics as "pending".

## Phase 0
- Structured output: define the review result as a Zod schema, get it through forced tool use or structured output from the provider, validate it, allow one repair retry, and delete the regex parsing.
- Provider layer: an `LLMProvider` interface covering messages, tool calling, streaming and token usage (Phase 1 needs all four). Adapters: Anthropic (the default; keep the model ID the code uses today), OpenAI and Mock. Pick one with `AI_PROVIDER`.
- Tests: Vitest, plus Testing Library for components. Add `npm test` and run it in `.github/workflows/ci.yml`.
- Rate-limit store: a `KeyValueStore` interface with an Upstash Redis adapter (`UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`) and an in-memory fallback when those are unset. Demo credits and share links reuse it later.
- Live URL: Vercel (see `docs/DEPLOYMENT.md`). Add `/api/health` and a GitHub Actions deploy workflow that runs only when a `VERCEL_TOKEN` secret exists. If `VERCEL_TOKEN` is set in this environment, deploy and record the URL in STATE.md; otherwise put the exact steps in FOLLOWUPS.md.

## Phase 1
- Input: a GitHub PR URL or repo URL, validated. Use Octokit with an optional `GITHUB_TOKEN`; public repos work without one.
- Agent loop in `src/core/agent/`. Tools: `get_pr_diff`, `list_files`, `read_file`, `search_code`, `report_finding` (Zod-validated) and `finish`. Hard limits on steps, tokens, wall time and file size.
- Stream events to the browser over SSE from a route handler. The UI shows a live timeline of steps and findings.
- Tests: mock GitHub with recorded fixtures and drive the agent loop with scripted Mock-provider responses.

## Phase 2
- Example PRs: in-repo fixtures under `demo/examples/<slug>/`, each with the base files, the diff and an answer key of the planted bugs (Phase 3 reuses the keys). At least 5, across several languages and bug types. Don't create GitHub repos.
- Recorded runs: save a run's event stream as JSON and replay it at a realistic pace with no key. Add `npm run record`. Record real runs if a live provider is available; otherwise ship mock recordings labelled "simulated".
- Demo credits: a per-visitor cap (IP plus signed cookie) and a global daily cap, kept in the shared store.
- Bring-your-own-key: the key is sent with each request and used only in memory for that request. It is never logged, stored or written into a shared run. BYOK requests skip demo credits.
- Share links: each run is stored under an unguessable ID at `/r/<id>`, with a TTL and with secrets stripped.

## Phase 3
- 40 cases in `evals/cases/`, including clean cases with no bugs (to measure false positives). Each case has an input and labelled findings (file, line range, category). Reuse the Phase 2 examples.
- Document the matching rule: same file, line within ±3, compatible category. Report precision, recall, F1, cost per review (from one price table) and latency.
- `npm run eval` writes `evals/results/<date>-<config>.json` and enforces a hard spend cap, `EVAL_BUDGET_USD` (default 10). `/evals` shows the latest results file and the methodology.
- With a live provider, run the benchmark and commit the results. Without one, test the harness on the Mock provider only, don't publish those numbers, and show "No results yet" on /evals.

## Phase 4
- Specialist reviewers (security, correctness, performance, maintainability) run in parallel with the Phase 1 tools. Merge and dedupe their findings.
- A verifier pass re-checks each finding against the code and drops what it can't support. It emits "kept" or "dropped" with a reason for each.
- A `Sandbox` interface with two adapters: Docker for local and self-hosted use (no network, non-root, CPU, memory and time limits) and Vercel Sandbox for production, since the app deploys on Vercel. If neither is available, the feature turns itself off cleanly. The flow: write a test that reproduces the bug, run it and confirm it fails, apply the fix, run it again and confirm it passes, then show both outputs in the UI. Support JS/TS and Python first.
- PR code runs only inside the sandbox, with no secrets in its environment.
- With a live provider, re-run the evals and show single-agent and multi-agent results side by side on /evals.

## Phase 5
- GitHub App: a webhook at `/api/github/webhook` that verifies signatures. On `pull_request` opened or synchronize, it responds quickly, runs the review in the background with Next's `after()`, then posts a PR review with inline comments. Ship an `app.yml` manifest and a setup guide. Registering and installing the app is a FOLLOWUP.
- MCP server (`@modelcontextprotocol/sdk`) with tools `review_pr`, `review_repo` and `get_run`. Provide a stdio transport for Claude Desktop and Claude Code, and a Streamable HTTP endpoint at `/api/mcp` for remote clients such as ChatGPT. Document both setups.
- CLI: `codereview <pr-url | repo-url | path>` with `--provider`, `--json` and `--fail-on <severity>` for use in CI.
- Use the simplest packaging that works: one package, with the bins built by tsup. Move to npm workspaces only if that gets in the way. Publishing to npm, MCP registries or the GitHub Marketplace is a FOLLOWUP.

## Phase 6
- README: the demo GIF, what the tool does, a Mermaid architecture diagram, the eval table from the latest real results (or "pending"), and quick starts for the web app, CLI, MCP server and GitHub App.
- GIF: Playwright drives the app while it replays a recorded run; convert the video with ffmpeg into `docs/demo.gif`, under 8 MB.
- Video: `docs/VIDEO_SCRIPT.md` (a 2-minute script and shot list) plus silent Playwright screen footage. Voiceover and editing are a FOLLOWUP.
- `docs/WRITEUP.md`: 800–1,200 words covering the problem, architecture, eval method, results and lessons.
- `docs/RESUME_BULLETS.md`: 3–5 bullets. Use metrics only from real eval results; otherwise use placeholders.

# PROJECT DEFAULTS (this repo)
- Stack: Next.js 16 (App Router), React 19, TypeScript, Tailwind 4, shadcn/ui, Node 22. The current Anthropic client is in `src/lib/anthropic.ts`, the regex-parsed prompt in `src/prompts/codeReview.ts`, and the in-memory rate limiter in `src/lib/rate-limit.ts`.
- GATE = `npm run lint && npm run typecheck && npm test && npm run build` (`npm test` from when Phase 0 adds it). Run `npm ci` first if `node_modules` is missing.
- `LIVE_BUDGET_USD` = 50 for the whole build (recordings and evals).
- Optional env vars that unlock live features: `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GITHUB_TOKEN`, `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`, `VERCEL_TOKEN`. Without them, the work goes ahead with fallbacks and FOLLOWUPS.
- Docker and ffmpeg may be installed, and a Docker daemon may not be running. Check before relying on them. If Docker can't run, test the Docker sandbox adapter with mocks and add a FOLLOWUP.
- Branch: whatever branch is checked out (lc/intelligent-pascal-wubg9w).
- Git: commit after every verified task; push with `git push -u origin HEAD` at the end of each phase (retry network errors up to 4 times with backoff). Never force-push, rewrite history, push to or merge into main/master, or open a PR.
