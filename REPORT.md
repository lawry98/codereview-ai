# Final verification report

Branch `lc/intelligent-pascal-wubg9w`, verified from a clean install at `0b8b703` (the Phase 6 gate) on 2026-12-23.
All numbers below come from commands run during this check. Nothing here comes from a live AI provider: no key was
available, so every review result is **simulated** (Mock provider).

## Summary

The plan's seven phases (0-6) are implemented, gated and pushed. One framework-agnostic engine in `src/core/` drives
the web app, the GitHub App webhook, the MCP server (stdio and Streamable HTTP) and the CLI. It runs single-agent or
multi-agent reviews (four specialists, merge, verifier, optional sandbox proof) and emits one typed event stream.
That stream feeds the live timeline, recordings, share links, evals and reports. From a clean `npm ci` the full gate
is green: 107 test files, 3266 tests. Every surface was exercised on localhost with the Mock provider and fixtures.
Live spend is $0, nothing is deployed and eval results are pending, because the build had no AI key or `VERCEL_TOKEN`.

## Phases

| Phase | What was built | Gate / pushed sha |
| --- | --- | --- |
| 0 Foundation | Zod review schema with provider-native structured output and one repair retry (regex parsing deleted); `LLMProvider` with Anthropic (default `claude-opus-5-5`), OpenAI (Responses API) and Mock adapters; Vitest + Testing Library in CI; `KeyValueStore` (Upstash or in-memory); `/api/health`; deploy workflow gated on `VERCEL_TOKEN` | `c7ac14e` |
| 1 Agent | PR/repo URL input; Octokit source with recorded fixtures; path guard; prompt-injection fencing; agent loop with `get_pr_diff`, `list_files`, `read_file`, `search_code`, `report_finding`, `finish` and limits on steps, tokens, wall time, file size and file reads; SSE `/api/review`; live `RunTimeline` | `c00fb78` (gate round 1, added P1-FIX-01), `daa6579` (green) |
| 2 Demo | 6 in-repo examples with answer keys (TS, JS, Python, Go, Java, React); recordings with replay and `npm run record` (6 Mock recordings labelled simulated); demo credits (signed cookie + IP + global daily cap); BYOK (in memory per request, redacted); share links `/r/<id>` with TTL and secret stripping | `5448871` |
| 3 Evals | 40 cases (12 clean, 41 planted bugs, 10 languages); matching rule (same file, ±3 lines, compatible category); precision/recall/F1, cost per review from one price table, latency; `npm run eval` with `EVAL_BUDGET_USD` hard cap; `/evals` page showing "No results yet" | `ea4d7f8` |
| 4 Multi-agent | Security, correctness, performance and maintainability specialists in parallel; merge/dedupe; verifier with kept/dropped verdicts and reasons; `Sandbox` interface with Docker and Vercel Sandbox adapters that turns off cleanly when neither is available; failing-test-then-fix proof flow (JS/TS, Python); proof cards in the UI; side-by-side single/multi-agent layout on `/evals` | `4509819` |
| 5 Distribution | GitHub App webhook (signature check, `after()` background review, inline PR review poster, per-installation daily cap) plus `app.yml`; MCP server (`review_pr`, `review_repo`, `get_run`) over stdio and `/api/mcp`; CLI `codereview` with `--provider`, `--json`, `--fail-on`; tsup bins + `check-bins`; Next upgraded to 16.4.5 and production audit cleared | `62548c8`, `c81eebb` (P5-FIX-01), `ab50d18` (P5-FIX-02) |
| 6 Story | `docs/demo.gif` from a Playwright-replayed recording (simulated); silent footage in `docs/video/`; `docs/VIDEO_SCRIPT.md`; `docs/WRITEUP.md` (1,175 words by `wc -w`); `docs/RESUME_BULLETS.md` (5 bullets, placeholders for metrics); README front page with Mermaid architecture and a pending eval table; docs guard test | `0b8b703` |

Per-task commits are in `.orchestrator/STATE.md`.

## Final verification results

All servers ran on `127.0.0.1` with a clean environment (`env -i`): no AI keys, no `GITHUB_TOKEN`, no App or MCP
variables. Outbound HTTP(S) went through `NODE_USE_ENV_PROXY=1` to a local stub proxy that logs each target and
refuses it, so no request could leave the machine. Every process started for this check was stopped by PID.

### 1. Clean install and gate

| Step | Result |
| --- | --- |
| `rm -rf dist .next && npm ci` | exit 0, 879 packages added (npm reported 5 vulnerabilities, all dev-only, see section 4) |
| `npm run lint` | ✓ exit 0 |
| `npm run typecheck` | ✓ exit 0 |
| `npm test` | ✓ 107 test files, 3266 tests passed (19.2 s) |
| `npm run build` | ✓ `next build` (Next.js 16.4.5, 12 routes), tsup bins `dist/cli.mjs` 554.92 KB and `dist/mcp-stdio.mjs` 555.74 KB, `check-bins: all checks passed` |

### 2. Web app (`next start`, Mock, no App/MCP env)

| Request | Result |
| --- | --- |
| `GET /` | 200, 26,109 bytes, title "CodeReview AI - AI-Powered Code Analysis", "Simulated" label present |
| `GET /api/health` | 200 `{"status":"ok","provider":"mock","model":"mock-1","simulated":true,"store":"memory","commit":null,"demo":{"examples":6,"recordings":6,"simulatedRecordings":6},"credits":{"perVisitor":3,"perIp":9,"globalDaily":30,"signingSecret":"ephemeral"},"shareTtlDays":30,"sandbox":{"available":false,"kind":null},"githubApp":{"configured":false},"mcp":{"auth":"credits"}}`: no secret values (`signingSecret` is a mode label) |
| `GET /evals` | 200, "No results yet" |
| `POST /api/review {"demo":"js-jwt-decode"}` | 200 `text/event-stream`, 19 events (5 step_started, 6 tool_call, 6 tool_result, 1 finding) ending in `event: done` (provider mock, `simulated: true`, stopReason finished); `x-share-id` set, `x-demo-credits-remaining: 2` of 3, HttpOnly SameSite=Lax visitor cookie |
| `GET /r/<that share id>` | 200, "Simulated", `X-Robots-Tag: noindex, nofollow` (replay of the stored run); `/api/runs/<id>` 200; unknown id 404 |
| `GET /r/demo-ts-sql-injection?speed=2` | 200, "Simulated" (bundled recording) |
| `POST /api/review {"demo":"ts-sql-injection","mode":"multi-agent"}` | 200, `done` with `mode: "multi-agent"`, `sandbox: "off"`, simulated, 3 findings; "4 specialists reported 12 findings; 9 merged as duplicates; the verifier kept 3 and dropped 0" (12 verdict events: 9 dropped at the merge stage, 3 kept) |
| `POST /api/mcp` initialize / tools/list | 200 / 200; serverInfo `codereview-ai 1.0.0`; three tools: `get_run`, `review_pr`, `review_repo` |
| `POST /api/mcp` tools/call `get_run {"id":"demo-ts-sql-injection"}` | 200, report "Status: done", "SIMULATED: Mock provider…", Mode multi-agent, 3 findings; `get_run` on the replayed share id also answered (simulated) |
| `POST /api/github/webhook` unsigned | 503 `{"error":"The GitHub App is not configured."}`; log names only the missing variables; `GET` 405 |

Restarted with throwaway GitHub App settings generated in memory by the test script (RSA 2048 key via `node:crypto`,
random 32-byte webhook secret, App id `123456`; never written to disk or the repo), with deliveries shaped like the
repo's PR fixture (`src/core/github/webhook.test.ts`):

| Delivery | Result |
| --- | --- |
| unsigned `ping` / wrong signature | 401 `{"error":"Invalid signature."}` |
| signed `ping` | 200 `{"ok":true}` |
| signed `pull_request` `closed` | 202 `{"status":"ignored","reason":"action"}` |
| signed `pull_request` `opened` | 202 `{"status":"accepted"}` |

The background review (`after()`) then tried exactly one outbound connection, `CONNECT api.github.com:443`. The local
stub refused it, so nothing reached GitHub and **nothing was posted anywhere**. The server logged the fixed line
`GitHub App review failed (installation 12345, octo-org/hello-world#7): source_unavailable`. Every log line was fixed
text with a validated delivery id. A scan of the server log found no webhook secret, private-key line or PEM header.
The full App flow (token exchange, review, posting) has only been tested with mocks (P5-F01).

### 3. CLI, MCP stdio, sandbox check, eval

| Command | Result |
| --- | --- |
| `node dist/cli.mjs --version` | `1.0.0`, exit 0 |
| `… --demo js-jwt-decode --provider mock` | exit 0; text report "SIMULATED: Mock provider…", 1 finding (info); stderr notes the Mock provider |
| `… --json` | exit 0; exactly one JSON document, `status: "done"`, `simulated: true`, 1 finding |
| `node dist/cli.mjs demo/examples/js-jwt-decode --provider mock` | exit 0 (local path review, simulated) |
| `… --fail-on info` | exit 1 ("a finding met --fail-on info. The findings are simulated") |
| `node dist/cli.mjs --bogus` | exit 2 ("Unknown option.") |
| `node dist/mcp-stdio.mjs` initialize + tools/list on stdin | 2 stdout lines, both JSON-RPC 2.0; tools `review_pr`, `review_repo`, `get_run`; banner and Mock notice on stderr only; exit 0 on stdin close |
| `npm run sandbox:check` | exit 2: "Sandbox: unavailable. Docker sandbox unavailable: Docker daemon not reachable." |
| `npm run eval` | exit 0; 40 cases run, 0 skipped, 0 errors, total spend $0.000000 of $10.00; labelled SIMULATED; wrote only the gitignored `evals/local/…json`, then deleted; `git status` clean apart from the orchestrator files |

The stub proxy recorded no outbound attempt during the CLI, MCP stdio and eval runs. The Mock eval numbers are not a
measurement of any model, so they are not reported here or published anywhere.

### 4. Repository checks

- `npm audit --omit=dev`: **0 vulnerabilities**. Full audit: 5 (3 moderate, 2 high), all under the dev-only `shadcn`
  CLI (nested `zod <4.6.6`, `minimatch` via `ts-morph`). The only fix offered is a breaking shadcn upgrade, still open
  under P5-F10.
- `docs/demo.gif`: 6,519,285 bytes (6.22 MB, under the 8 MB budget); `docs/video/` 5.0 MB.
- README: the Evals section renders a table with `pending` in every cell for both modes, plus "Results: pending".
- Secret scan (`git grep -nE "sk-ant-|sk-proj-|ghp_|github_pat_|BEGIN (RSA |EC )?PRIVATE KEY"`): no real credentials.
  The matches are elided docs placeholders (`sk-ant-...`, `github_pat_...` in docs/DEPLOYMENT.md, evals/README.md
  and `.orchestrator/*`), PEM header names in prose and in the key parser, the redaction regexes in
  `src/core/runs/sanitize.ts`, the BYOK placeholder `sk-ant-…` in `ByokPanel.tsx`, and labelled fake test values in
  `*.test.ts(x)` ("…-test-…", "never_leak", a base64 "garbage-key-material" PEM). Real RSA/EC keys in tests are
  generated at runtime with `generateKeyPairSync`. `.env.example` has empty values only, and no `.env`, `.pem` or
  `.key` file is tracked.

## Live spend: $0

No `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` was available to the build (STATE: `live_provider: no`), so no live call was
made in any phase or in this check. The $50 live budget is unused.

## What is simulated

- All 6 bundled recordings in `demo/recordings/` (multi-agent mode) are Mock runs, labelled "Simulated" in the
  UI, the share pages and the GIF.
- Mock evals: the harness is tested end to end on the Mock provider, but its output goes only to gitignored
  `evals/local/` and is never published. `src/core/evals/published.generated.json` has `results: []`.
- The sandbox is off: no Docker daemon and no Vercel credentials. Both adapters are tested with mocks or fakes only.
- The GitHub App, MCP server and CLI have only run on the Mock provider with fixtures. The App has never been
  registered or received a real delivery.
- The OpenAI and Anthropic adapters and BYOK are tested only with mocked SDKs.

## Deployed URL

None at the time of this report (no `VERCEL_TOKEN` was available). Since then the Vercel Git integration has been
connected: it deploys every push to `master` (first deploy: the merge of PR #3), and `.github/workflows/deploy.yml`
was removed. Remaining steps are in P0-F01.

## Eval headline

Pending. No live benchmark has run, so there is no precision, recall, F1 or cost figure (P3-F01 single-agent,
P4-F03 multi-agent). README, `/evals`, WRITEUP and resume bullets all say pending, and `src/repo-docs.test.ts`
enforces it.

## Open FOLLOWUPS (`.orchestrator/FOLLOWUPS.md` has the exact steps)

- **Phase 0**: P0-F01 Vercel deploy (no token, no live URL). P0-F02 Upstash shared store (memory fallback per
  instance). P0-F03 live smoke test of the Anthropic and OpenAI adapters.
- **Phase 1**: P1-F01 live agent smoke test (tool calling verified on Mock only). P1-F02 `GITHUB_TOKEN` on the Vercel
  project.
- **Phase 2**: P2-F01 live demo recordings (superseded by P4-F04). P2-F02 production demo settings (`DEMO_SIGNING_SECRET`,
  Upstash; today credits and share links are per instance and the cookie secret is ephemeral). P2-F03 live BYOK smoke test.
- **Phase 3**: P3-F01 live benchmark run and commit of the results file.
- **Phase 4**: P4-F01 Docker sandbox on a real daemon. P4-F02 Vercel Sandbox for real. P4-F03 live multi-agent smoke,
  evals and choice of default mode. P4-F04 live multi-agent demo recordings. P4-F05 pin sandbox images by digest.
- **Phase 5**: P5-F01 register and install the GitHub App, then a live PR run. P5-F02 live CLI, MCP and App checks with
  a real key. P5-F03 publish the CLI and MCP bins on npm. P5-F04 MCP Registry listing. P5-F05 GitHub Marketplace
  listing. P5-F06 remote MCP with Claude and ChatGPT connectors. P5-F07 optional features (App share links, App sandbox
  proofs, CLI git-diff mode). P5-F08 local source improvements (`.gitignore`, content-based key detection). P5-F09
  hardening candidates (dedupe past 300 reviews, PEM body redaction, relative-import lint guard, engines `>=22.18`,
  CLI niceties). P5-F10 dependency advisories (production cleared; 5 dev-only shadcn findings open).
- **Phase 6**: P6-F01 demo video production (voiceover, editing, to-record shots). P6-F02 refresh README, WRITEUP,
  resume bullets and the GIF after live runs.

## Known limitations and security notes

- Code under review is untrusted. File contents and tool output are fenced (`src/core/untrusted.ts`), paths go through
  the guard, and file size and read counts are capped. Agents only read and report. The App posting its review is the
  only GitHub write.
- PR code runs only inside a sandbox (no network, non-root, CPU/memory/time limits, no secrets). The sandbox is
  untested on real infrastructure (P4-F01/F02), and image tags are not pinned (P4-F05).
- Webhook: raw-byte HMAC check before parsing, a body cap (413), fixed response and log texts, a per-installation daily
  cap, `public: false` in `app.yml`, single-agent by default and no sandbox in webhook runs. App runs are not shared as
  links, because installed repos can be private.
- BYOK keys stay in memory for the request only. Streams and stored runs are redacted, and share links strip secrets.
  PEM redaction covers the whole value, not partial body lines (P5-F09).
- A CLI local-path review sends the file list and the files the agent reads to the AI provider. Secret files are
  skipped by name only (P5-F08).
- Without Upstash and `DEMO_SIGNING_SECRET`, credits and share links are per instance. Share links last at most 24 h
  on the memory store, and the cookie secret is ephemeral (P2-F02).
- Building needs Node ≥ 22.18 (tsup 9), but `package.json` engines still says `>=20.9.0` (P5-F09).
- `next start` prints a warning that it "does not work with output: standalone". It served every route correctly in
  this check, and the Dockerfile uses the standalone server.
- A stray `/server.pid` from an earlier phase sits outside the repo (deletion was blocked by the environment). It is
  harmless but should be removed by hand.

## How to resume

1. **Live keys**: set `ANTHROPIC_API_KEY` (or `OPENAI_API_KEY`), run the smoke tests (P0-F03, P1-F01, P2-F03), then
   `EVAL_BUDGET_USD=10 npm run eval -- --live` in both modes and commit the results (P3-F01, P4-F03). Then
   re-record the demos with `npm run record -- --live` (P4-F04) and refresh the story (P6-F02).
2. **Deploy**: Vercel's Git integration already deploys `master`; follow P0-F01 to find and verify the URL, add
   Upstash and `DEMO_SIGNING_SECRET` (P0-F02, P2-F02), then record `deployed_url`.
3. **GitHub App**: register it from `app.yml` per `docs/GITHUB_APP.md`, set `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY`
   and `GITHUB_APP_WEBHOOK_SECRET` on the deployment, install it on a test repo and open a PR (P5-F01).
4. **Sandbox**: start a Docker daemon and run `npm run sandbox:check -- --smoke` (P4-F01), or configure Vercel
   Sandbox (P4-F02).
5. Re-run the gate: `npm ci && npm run lint && npm run typecheck && npm test && npm run build`.
