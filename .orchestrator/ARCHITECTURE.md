# ARCHITECTURE
One framework-agnostic review engine in `src/core/`. Every surface (web app, GitHub App, MCP server, CLI) is a thin
adapter that validates input, calls core, and renders core's typed `RunEvent` stream / results.

## Layers
Surfaces (`src/app|lib|components/**`, (P5) `src/mcp/**`, `src/cli/**`) call the server-only barrel `src/core/index.ts`.
Client code imports only SDK-free `@/core/{events,review/schema,agent/types,agent/specialists,source/types,github/url,
byok,runs/recording,runs/replay,demo/schema,llm/pricing,evals/schema,evals/rules,evals/published,sandbox/types}` and
`@/lib/run-protocol`. Node-only `demo/fs`, `evals/{cases,results-fs,cli}`, (P5) `source/local` stay out of the barrel.
`src/core/**` never imports `next*`, `react*`, `@/app|components|lib|types` or the MCP SDK; (P5) `src/mcp/**` and
`src/cli/**` never import `next*`, `react*`, `@/app|components|lib` (lint). Tests: colocated; no key, network, Docker,
App credentials or spawned bins.

## Module layout
```
src/core/ index config errors events rate-limit untrusted(fenceUntrusted) credits byok base64url
  llm/     types, anthropic (default), openai, mock + mock-agent + mock-verify, structured, pricing
  review/  schema, prompt, review-code (snippet)        store/ types, memory, upstash, index
  source/  types, paths (guard), memory, cache (cachedSource), search, resolve; (P5) local (Node, CLI only)
  github/  url, client, source, fixtures, __fixtures__/; (P5) webhook, app-auth, review-comments, post-review, app-review
  agent/   types, prompt, findings, tools, run-agent, review-target (+ (P5) reviewSource), specialists, merge,
           verify-protocol, verifier, multi-agent; (P5) report (RunReport)
  sandbox/ types, runtimes, workspace, protocol, prove, docker, vercel, detect, check
  demo/    schema, build, fs (Node), catalog (+ .generated.json), source     runs/ recording, sanitize, replay, share, record
  evals/   rules, schema, match, budget, run, published (+ .generated.json); Node-only: cases, results-fs, cli
src/lib/ sse, use-review-run, categories, run-protocol, run-guard    src/app/ api/*, r/[id], evals
src/components/ RunTimeline, SandboxProof, DemoExamples, ByokPanel, CreditsNotice, RunReplay, ShareLinkButton, evals/*
(P5) src/app/api/github/webhook, src/app/api/mcp, src/mcp/{server,stdio,bin}, src/cli/{args,main,index}, dist/ (ignored)
demo/ examples/<slug>/, recordings/     evals/ cases/<id>/, results/ (real runs only), local/ (gitignored)
scripts/ record-github-fixtures, build-demo-catalog, record-demo-runs, run-evals, build-eval-index, sandbox-check,
  (P5) check-bins.mjs     root: (P5) app.yml (GitHub App manifest), tsup.config.ts
```

## LLMProvider (src/core/llm/types.ts; the code is the contract)
`LLMProvider { id: anthropic|openai|mock; model; simulated; chat(req, {signal}); stream }`; `ChatRequest { system?,
messages, tools?, maxTokens?, responseFormat?: {name, schema} }` -> `{ message, text, toolCalls, stopReason, usage,
model }`; `generateStructured` = Zod + one repair. Anthropic `claude-opus-5-5` (no `temperature`/`thinking`/forced
`tool_choice`), OpenAI `gpt-5`; BYOK `apiKey`.

## Review result and events (src/core/review/schema.ts, src/core/events.ts)
`Finding = { category: bug|security|performance|best_practice|refactoring, severity: critical|warning|info, file, line,
endLine, issue, suggestion, fixedCode }`; `ReviewResult = { summary, overallScore 1..10, findings, improvedCode }`; ids
`f1..`; agent findings name an existing `file` with its 1-based lines. Envelope `{ v: 1, runId, seq 0.., ts, type }`,
validated on emit (`createRunEmitter`): `step_started {stepId, label, kind: review|tool|verify|sandbox|other, agent?}` ·
`tool_call {stepId, callId, name, input (truncated)}` · `tool_result {stepId, callId, name, ok, summary <= 500}` · `finding
{finding & {id}, callId?}` · `verdict {findingId, decision: kept|dropped, reason <= 500, stage?: merge|verify (absent =
verify)}` · `sandbox_result {findingId, phase: repro|fix, passed, exitCode|null, output <= 4,000, durationMs, language?,
command?, testPath?, testCode?, timedOut?, error?}` · `done {summary, overallScore, findingCount (kept), usage, provider,
model, simulated, durationMs, stopReason?, steps?, mode? (absent = single-agent), sandbox?: docker|vercel|off}` · `error
{code, message, retryable}`. Additive optional fields only (`v` stays 1; older recordings parse). `REVIEW_MODES =
single-agent|multi-agent`. Exactly one terminal done|error, last. UI, recordings, share links, evals and (P5)
`RunReport` consume this stream; no other run format. KeyValueStore `{ kind; get; set(k, v, {ttlSeconds?}); incr; del }`
(JSON): `credits:*`, `run:<shareId>`, (P5) `ghapp:*`.

## CodeSource and GitHub (src/core/source, src/core/github)
`ReviewTarget = github_pr {owner, repo, number} | github_repo {owner, repo, ref|null} | demo {slug}` (never local);
`CodeSource { kind: github_pr|github_repo|memory|demo|(P5) local; info(); changedFiles(): ChangedFile[]|null; listFiles();
readFile(path) }` (`{ signal? }`; patches are hunks or null). `parseGitHubUrl` (github.com only; only `api.github.com`
contacted; errors never leak the token). Sources read only listed paths, size-checked, NUL -> binary. `cachedSource(
source, { maxFileReads })` memoises per run and holds its file-read budget (re-wrap: same wrapper, may only tighten).

## Agent (src/core/agent)
`reviewTarget(input {url}|{demo}, { provider, mode? = single-agent, sandbox?, emit?, signal?, runId?, limits?, config?,
fetch? })` = parse -> `createSourceForTarget` -> (P5) `reviewSource(source, { label, provider, mode?, sandbox?, emit?,
signal?, runId?, limits? })` -> `runAgentReview` | `runMultiAgentReview` (each owns exactly one done|error; setup errors =
one `error` event; errors rethrown). `runAgentLoop` emits no done/error. Tools: `get_pr_diff`, `list_files`,
`read_file`, `search_code`, `report_finding`, `finish` (strict Zod, fenced output). Limits (capped 2x): 20 steps, 60
calls, 400k tokens, 240 s, 200 KB, 200 reads, 30 findings; limit stop -> `done`. Mock: diff|list -> read x<=3 -> report
heuristics -> finish ("Simulated review ..."); with a Focus it reports the focus categories plus any critical finding.

## Multi-agent and verification (P4; src/core/agent)
- Specialists: security {security}, correctness {bug}, performance {performance}, maintainability {best_practice,
  refactoring}; one `runAgentLoop` each, in parallel on one emitter (`<id>/` steps, `agent`, scoped collector); first
  non-abort error aborts the rest. Per run: tokens, wall time, file reads, findings (`splitRunLimits`: specialists 75%
  of tokens / n, 55% of wall time; verifier/prover the rest).
- Merge (pure): severity desc, id asc; same file, ranges within +-1, compatible category -> `verdict {dropped, stage:
  merge}`. Verifier: one `generateStructured` per merged finding (fenced finding + excerpt +-20 lines + hunk) -> `verdict
  {stage: verify}`; fail-open "Not verified: ..."; aborts and `budget_exceeded` rethrow. One verdict per finding.
- Defaults (P4-plan-01): API, evals and (P5) App/MCP/CLI single-agent (opt-in `mode`); demo recordings multi-agent.
  Mock verifier = heuristic re-check; Mock prover declines: no fake test or sandbox output anywhere.

## Sandbox (P4; src/core/sandbox)
`SandboxProvider { kind: docker|vercel; create({ runtime: node|python, limits, signal }) }` -> `Sandbox { writeFiles;
run(argv, {timeoutMs, signal}); dispose }` (guarded paths, argv only; 1 cpu, 512 MB, 128 pids, 30 s/command, 180 s).
Docker: `--network none`, non-root, read-only, `--cap-drop ALL`, no host env or mounts; Vercel: `@vercel/sandbox`, `env:
{}`. `resolveSandbox(config)` (never throws; `SANDBOX_PROVIDER` off|docker|vercel|auto) is injected for multi-agent runs
by `/api/review`, (P5) MCP and CLI (never the App webhook, evals or recordings). Proofs (<= 2 kept critical/warning,
JS/TS/Python): repro test must fail -> apply edits -> fix must pass -> two `sandbox_result`s; output redacted.

## Demo, recordings, credits, BYOK, share links (P2), evals (P3), web wiring
- `demo/examples/<slug>/` (six; answer keys never reach a model, event or recording). `RunRecording { v: 1, id, target,
  label, provider, model, simulated, events <= 2000, ... }` (<= 512 KiB), `redactSecrets` on every stored/shared run;
  `/api/review` saves `run:<id>` for `/r/<id>`; `getRun` resolves a share id or `demo-<slug>`. Credits: one per
  server-key run (visitor 3, IP 9, global 30/UTC day); BYOK = that request only, never logged, stored or shared.
- Evals: 40 cases (12 clean), match same file +-3 lines + compatible category; P/R/F1, cost, latency; budget-wrapped
  provider; only `--live` full runs publish to `evals/results/` and `/evals` ("No results yet" until then).
- Web: `POST /api/review` `{url}|{demo}` + `byok?` + `mode?` (<= 8 KiB; 400/413/415/429/500 JSON, then SSE; Node, 300 s);
  home: examples | URL | snippet, BYOK, credits, share, multi-agent toggle; `RunTimeline` lanes, verdicts, proofs.

## Distribution (P5; every surface = `reviewTarget`/`reviewSource` + `buildRunReport`, never the agents)
- `RunReport` (`agent/report.ts`, Zod v1) = `buildRunReport(events, { label, runBy })`: status done|error, provider,
  model, simulated, mode, summary, score, kept findings (minus `dropped` verdicts), droppedCount, usage, durationMs,
  stopReason, sandbox, error. Feeds CLI `--json`, MCP output, `get_run`, the App review; `formatRunReportText` (plain,
  SIMULATED line); `failsThreshold(report, none|info|warning|critical)`.
- Local source (`source/local.ts`, Node, CLI only): realpath root dir; sorted `lstat` walk (symlinks and special files
  skipped, never followed; `.git`, `node_modules`, `.next`, `dist`, `build`, `out`, `coverage`, venvs, caches ignored),
  <= 5,000 files, depth <= 32; reads only listed paths, re-checked at read (realpath = joined path, `O_NOFOLLOW`), size
  and binary checks; `changedFiles` null (whole tree, no git subprocess); label = dir basename; ref `working-tree`.
- App webhook `POST /api/github/webhook` (Node, 300 s): unconfigured -> 503; body <= 1 MiB; `X-Hub-Signature-256` via
  `subtle.verify` on the raw bytes BEFORE parsing (401); `ping` 200; `pull_request` opened|synchronize -> 202 +
  `after(handleAppReview)`; else 202 ignored. `handleAppReview` (never throws; logs codes): claim
  `ghapp:pr:<inst>:<o>/<r>#<n>:<sha>` (7 d, released on failure) -> cap `ghapp:quota:<inst>:<day>` -> installation token
  (RS256 App JWT via `node:crypto`, scoped to the repo + contents:read, pull_requests:write, metadata:read; cached) ->
  `cachedSource(createSourceForTarget)` -> `reviewSource` (`GITHUB_APP_REVIEW_MODE`, no sandbox) -> report ->
  `buildPullRequestReview` -> redact -> `postPullRequestReview`. Not saved as a share link.
- Review: always `COMMENT`; inline only on RIGHT-side hunk lines of changed files (`start_line` within one hunk), rest
  in the body; Simulated banner/prefix for Mock; marker `<!-- codereview-ai:review commit=<sha> -->`; PR/model text
  sanitised (@-mentions broken, `<` escaped); `fixedCode` as a plain fence; 60,000-char caps, <= 30 inline. Poster: skip
  if a Bot review has the marker for `commit_id` (= `info().ref`), POST, on 422 retry once folded into the body.
- MCP (`src/mcp/server.ts`, `@modelcontextprotocol/sdk`): `review_pr {url, mode?}`, `review_repo {url, mode?}` (each
  rejects the other URL kind), `get_run {id}`; zod input; `structuredContent` = RunReport + `runId|null` + `shareUrl|null`
  (`saveRun` when a store exists); text + untrusted-output note; progress per step; client abort -> run signal. stdio
  (`bin.ts` -> `stdio.ts`; console -> stderr; env store; no credits) and stateless Streamable HTTP `POST /api/mcp`
  (`WebStandardStreamableHTTPServerTransport`, GET/DELETE 405, body <= 64 KiB): `MCP_AUTH_TOKEN` -> Bearer, no credits;
  unset -> one demo credit per review call (`guardRunAccess`); short token -> 503. No BYOK over MCP.
- CLI `codereview <pr-url|repo-url|path> | --demo <slug>`: `--provider`, `--mode`, `--json`, `--fail-on`; exit 0 ok / 1
  threshold / 2 usage-input-config / 3 run error; stdout = report only, stderr = progress + Mock notice; all redacted.
- Packaging: tsup ESM `dist/cli.mjs` (`codereview`), `dist/mcp-stdio.mjs` (`codereview-mcp`), deps external, no Next/React;
  `npm run build` = `next build && npm run build:bins` (tsup + `check-bins.mjs` smoke). `private: true` (publish later).

## Security baseline
- Code, diffs, file names, PR text and findings re-sent to verifier/prover reach models only in `fenceUntrusted`
  fences. `normaliseSourcePath` rejects absolute, `..`, backslash, control chars, > 1,000 chars. Caps: snippet 10,000;
  file `maxFileBytes`; tool result; patch 20,000; sandbox test 20,000, edits 5 x 10,000, output 4,000.
- Agents only read and report; only the App writes to GitHub (one COMMENT review per head, installation token). PR code
  and model-written tests run ONLY in a sandbox. Keys only from env or the request's BYOK body; never logged, emitted,
  stored, posted or printed. Webhooks verified before parsing. Share ids 128-bit; cookies HMAC-signed.

## Env vars (all optional; zero-secret mode works)
| var | effect |
|---|---|
| `AI_PROVIDER`; `ANTHROPIC_API_KEY`/`_MODEL`, `OPENAI_API_KEY`/`_MODEL` | unset: the provider with a key, else mock |
| `UPSTASH_REDIS_REST_URL` + `_TOKEN` | both -> Upstash, else per-instance memory |
| `RATE_LIMIT_PER_DAY`, `DEMO_DAILY_LIMIT`, `DEMO_SIGNING_SECRET`, `SHARE_TTL_DAYS` | 3/visitor, 30/day, HMAC >= 32, 30 d |
| `GITHUB_TOKEN` | Octokit auth (private repos, 5,000 req/h); unset -> anonymous 60 req/h |
| `EVAL_BUDGET_USD`; `SANDBOX_PROVIDER` | eval spend cap (default 10); auto / docker / vercel / off (invalid -> off) |
| `VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID` | deploy; Vercel Sandbox auth off Vercel (OIDC on Vercel) |
| (P5) `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_APP_WEBHOOK_SECRET` | all three valid -> webhook on, else 503 |
| (P5) `GITHUB_APP_REVIEW_MODE`, `GITHUB_APP_DAILY_LIMIT` | single-agent default; 20 reviews/installation/UTC day |
| (P5) `MCP_AUTH_TOKEN`; `PUBLIC_BASE_URL` | >= 32 chars: Bearer required (short -> 503); share-link base for MCP |
