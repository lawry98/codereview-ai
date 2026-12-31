# ARCHITECTURE
One framework-agnostic review engine in `src/core/`. Every surface (web app, GitHub App, MCP server, CLI) is a thin
adapter that validates input, calls core, and renders core's typed `RunEvent` stream / results.

## Layers
Surfaces (`src/app|lib|components/**`, (P5) `src/mcp/**`, `src/cli/**`) call the server-only barrel `src/core/index.ts`.
Client code imports only SDK-free `@/core/{events,review/schema,review/title,agent/types,agent/specialists,source/types,
source/reviewed,github/url,byok,runs/recording,runs/replay,demo/schema,llm/pricing,evals/schema,evals/rules,
evals/published,sandbox/types,account/limits,patterns,runs/share-id,review/category-labels}` and
`@/lib/{run-protocol,account-protocol}` (from those with zod, `/evals`, `/r` and the account pages take types only;
`src/app/client-code.test.ts`). Test helpers never reach product code (`src/test/product-code.test.ts`).
Node-only `demo/fs`, `evals/{cases,results-fs,cli}`, (P5) `source/local` stay out of the barrel.
`src/core/**` never imports `next*`, `react*`, `@/app|components|lib|types` or the MCP SDK; (P5) `src/mcp/**` and
`src/cli/**` never import `next*`, `react*`, `@/app|components|lib` (lint). Tests: colocated; no key, network, Docker,
App credentials or spawned bins.

## Module layout
```
src/core/ index config errors events rate-limit untrusted(fenceUntrusted) credits byok base64url
  llm/     types, anthropic (default), openai, mock + mock-agent + mock-verify, structured, pricing
  review/  schema, title, prompt, review-code (snippet) store/ types, memory, upstash, index
  source/  types, paths (guard), memory, cache (cachedSource), search, resolve, reviewed; (P5) local (Node, CLI only)
  github/  url, client, source, visibility (what counts as public), fixtures, __fixtures__/; (P5) webhook, app-auth,
           review-comments, post-review, app-review
  agent/   types, prompt, findings, tools, run-agent, review-target (+ (P5) reviewSource), specialists, merge,
           verify-protocol, verifier, multi-agent; (P5) report (RunReport)
  sandbox/ types, runtimes, workspace, protocol, prove, docker, vercel, detect, check
  demo/    schema, build, fs (Node), catalog (+ .generated.json), source
  runs/    recording, sanitize, redact, redact-patch, replay, share, share-id, record
  account/ limits, keys, types, commit, crypto, oauth, sign-in, sessions, user-token, rate-limit, history, triage,
           settings, delete-data, posting; public names in security-api, data-api, posting-api
           (github/: connected, user-review, account-api)
  evals/   rules, schema, match, budget, run, published (+ .generated.json); Node-only: cases, results-fs, cli
src/lib/ sse, use-review-run, review-model, workspace-source, source-rows, source-links, history-place, run-protocol,
  run-guard, account-{guard,protocol,client,page.server}, site-facts.server, session-client, dashboard, ...
src/app/ api/*, r/[id], evals, sign-in, reviews, pulls, settings    src/components/ see docs/DESIGN_SYSTEM.md
(P5) src/app/api/github/webhook, src/app/api/mcp, src/mcp/{server,stdio,bin}, src/cli/{args,main,index}, dist/ (ignored)
demo/ examples/<slug>/, recordings/     evals/ cases/<id>/, results/ (real runs only), local/ (gitignored)
scripts/ record-github-fixtures, build-demo-catalog, record-demo-runs, run-evals, build-eval-index, sandbox-check,
  (P5) check-bins.mjs, (P6) record-demo-gif.mjs, e2e/ (browser, fake GitHub, Mock; never CI)
root: (P5) app.yml, tsup.config.ts   docs/ (P6) demo.gif, video/
```

## LLMProvider (src/core/llm/types.ts; the code is the contract)
`LLMProvider { id: anthropic|openai|mock; model; simulated; chat(req, {signal}); stream }`; `ChatRequest { system?,
messages, tools?, maxTokens?, responseFormat?: {name, schema} }` -> `{ message, text, toolCalls, stopReason, usage,
model }`; `generateStructured` = Zod + one repair. Anthropic `claude-opus-5-5` (no `temperature`/`thinking`/forced
`tool_choice`), OpenAI `gpt-5`; BYOK `apiKey`.

## Review result and events (src/core/review/schema.ts, src/core/events.ts)
`Finding = { category: bug|security|performance|best_practice|refactoring, severity: critical|warning|info, file, line,
endLine, title? <= 80, issue, suggestion, fixedCode }` (models get `ModelFindingSchema`, title required but never a reason
to reject; `toFinding` cleans it; merge, verifier and evals ignore it); `ReviewResult = { summary, overallScore 1..10,
findings, improvedCode }`; ids `f1..`; agent findings name an existing `file` with its 1-based lines. Envelope
`{ v: 1, runId, seq 0.., ts, type }`, validated on emit (`createRunEmitter`): `step_started {stepId, label, kind: review|tool|verify|sandbox|other, agent?}` ·
`tool_call {stepId, callId, name, input (truncated)}` · `tool_result {stepId, callId, name, ok, summary <= 500}` · `finding
{finding & {id}, callId?}` · `verdict {findingId, decision: kept|dropped, reason <= 500, stage?: merge|verify (absent =
verify)}` · `sandbox_result {findingId, phase: repro|fix, passed, exitCode|null, output <= 4,000, durationMs, language?,
command?, testPath?, testCode?, timedOut?, error?}` · `done {summary, overallScore, findingCount (kept), usage, provider,
model, simulated, durationMs, stopReason?, steps?, mode? (absent = single-agent), sandbox?: docker|vercel|off, costUsd?
(`runCostUsd`: list price at the time, absent when not fully known)}` · `error
{code, message, retryable}`. Additive optional fields only (`v` stays 1; older recordings parse). `REVIEW_MODES =
single-agent|multi-agent`. Exactly one terminal done|error, last. UI, recordings, share links, evals and (P5)
`RunReport` consume this stream; no other run format. KeyValueStore `{ kind; get; set(k, v, {ttlSeconds?}); incr; del }`
(JSON): `credits:*`, `run:<shareId>`, `rl:byok-save:*`, (P5) `ghapp:*`. `AccountStore` adds `setIfAbsent`, `take` and hashes
(`hashGet`, `hashGetAll`, `hashSet`, `hashDelete`), each one atomic command; no scripts, no transactions.

## CodeSource and GitHub (src/core/source, src/core/github)
`ReviewTarget = github_pr {owner, repo, number} | github_repo {owner, repo, ref|null} | demo {slug}` (never local);
`CodeSource { kind: github_pr|github_repo|memory|demo|(P5) local; info(); changedFiles(): ChangedFile[]|null; listFiles();
readFile(path) }` (`{ signal? }`; patches are hunks or null). `parseGitHubUrl` (github.com only; only `api.github.com`
contacted; errors never leak the token). Sources read only listed paths, size-checked, NUL -> binary. `cachedSource(
source, { maxFileReads })` memoises per run and holds its file-read budget (re-wrap: same wrapper, may only tighten).
- `publicOnly` (`/api/review`, `/api/mcp`): the first GitHub answer must prove the repository public, else the error of a
  404 and nothing more is read. Off for CLI, stdio MCP, App, evals.
- `ReviewedSource { headSha, title, files (patch | omitted reason), moreFiles }` (`source/reviewed.ts`): commit and diff of
  a proven public target, given to `onSource` once before the first model call. Never part of run events, which also
  reach surfaces with private code. Unredacted until `redactReviewedSource`.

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
  label, provider, model, simulated, events <= 2000, source?, ... }` (<= 512 KiB: `fitRecording` drops patches before
  findings, failed runs keep no `source`), `sanitizeRecording` on every stored/shared run;
  `/api/review` saves `run:<id>` for `/r/<id>`; `getRun` resolves a share id or `demo-<slug>`. Credits: one per
  server-key run (visitor 3, IP 9, global 30/UTC day); BYOK = that request only, never logged, stored or shared, and at
  most 20 saved runs per IP and UTC day.
- Redaction (`runs/redact.ts`, `redact-patch.ts` keeps lines in place): configured secrets whole only and from 20
  characters on, else the output would confirm a guess; `cutSecrets` (also cut starts) only for the requester's own key.
- Evals: 40 cases (12 clean), match same file +-3 lines + compatible category; P/R/F1, cost, latency; budget-wrapped
  provider; only `--live` full runs publish to `evals/results/` and `/evals` ("No results yet" until then).
- Web: `POST /api/review` `{url}|{demo}` + `byok?` + `mode?` + `extras?` (<= 8 KiB; 400/413/415/429/500 JSON, then SSE;
  Node, 300 s). `extras: true` adds the frames `source` and `saved` (`lib/run-protocol.ts`; no `id:`, not run events);
  `saved`, not `X-Share-Id`, proves the save. The page then takes `/r/<id>` with `history.replaceState`
  (`lib/history-place.ts`). Home: examples | URL | snippet, BYOK, credits, share, multi-agent toggle.

## Accounts
Sign-in with the GitHub App, for the website only; setup in docs/GITHUB_APP.md, use and routes in docs/WEB_APP.md. Off
(`accountsEnabled`) unless everything it needs is there; then its pages and routes are a 404. MCP, CLI, webhook,
`/api/runs` and `/r` never read an `acct:` key. Pages are thin (`openAccountPage`): the server passes `signedIn` and
facts about the deployment, nothing about the person. Private data comes from `/api/account/*`, so none of it is in
HTML, RSC payloads or the router's cache.

**Sign-in.** `POST /api/auth/github/start` puts `state`, PKCE verifier and `returnTo` into a sealed cookie (10 minutes,
nothing in the store) -> GitHub -> callback checks cookie and state before it asks GitHub or writes anything -> token,
`GET /user` -> a **new** session id -> 303 to `safeReturnTo`. Cookie `__Host-cr_session` = random id + HMAC; the store has
the record under the hash of the id. Valid = MAC, record, time, and the record's epoch is the account's. A new epoch ends
all sessions with one write. The GitHub token belongs to the session, sealed with AES-256-GCM (keys: HKDF of
`SESSION_SECRET`). `withUserClient` refreshes it, one request at a time (lock), and repeats only reads.

**Store keys** (`account/keys.ts`; builders throw on a bad part). `<acct>` = GitHub's numeric user id, `<run>` = share id.

| Key | Value | Lifetime |
|---|---|---|
| `sess:<hash>`; `:token`; `:refresh-lock` | session; sealed GitHub tokens; nonce | 30 d fixed; the same; 20 s |
| `sess:<hash>:replaced` | hash of the session that took its place when the same person signed in again, so a running review stays theirs (`isSignInAlive`) | 15 min |
| `acct:<acct>:epoch` | random text, absent = `initial`; stays after a deletion, or old sessions would be valid again | 400 d |
| `acct:<acct>:sessions` | hash, session hash -> `{ at }`, <= 20; only to find them for deleting | 30 d |
| `acct:<acct>:runs` | hash, `<run>` -> `HistoryEntry`, <= 300 and <= 365 days old; **being here is what "own review" means** | 365 d |
| `acct:<acct>:tally` | hash, `<run>` -> `{ resolved, dismissed }`; outlives the notes | 365 d |
| `acct:<acct>:triage:<run>` | hash: `s:<f>` status, `c:<f>:<comment>` comment, `p:<f>` posting mark | the run's + 1 d |
| `acct:<acct>:settings`; `:preview:<run>`; `:post-lock:<run>` | settings; the review's one preview, as it will be posted; nonce | 400 d; 15 min; 60 s |
| `rl:<bucket>:<acct or address hash>:<window>` | counter (`account/rate-limit.ts`) | 2 windows |

**Rules for writers.** A request that was allowed a moment ago can write while another one deletes. So whoever writes
account data uses `commitWrite({ write, stillAllowed, undo })`: write, look again, take back. Whoever deletes ends the
sessions first (new epoch), then removes notes, share link and entry. What stays: the epoch, the counters, `:replaced`,
and the links of runs that had left the history before. The store client's errors quote whole commands, comments
included: log `error.name` only.

**Posting.** Preview: own finished run, not posted before, public, same name, same head, App installed -> payload stored with
its hash. Post: `take` the preview -> lock -> checks again -> marks `unconfirmed` -> **one** POST, never repeated, no redirects
-> marks `posted`, or cleared when GitHub created nothing. No answer: look for the hidden marker in a review by the same
account id, else the marks stay. The 45 s deadline ends before the 60 s lock.

**Threats, in short.**

| Threat | What stops it | Where |
|---|---|---|
| Another account's data | Every key has the session's account id; foreign, unknown and deleted give one `not_found` | guard, `history.ts` |
| CSRF, clickjacking | `Origin` must be ours on every change, JSON bodies, SameSite=Lax; `frame-ancestors 'none'` | guard, `next.config.ts` |
| Signing a victim in as somebody else, open redirect, fixation | State in a `__Host-` cookie of the same browser, PKCE; the parsed address is judged; new id each time | `sign-in.ts`, guard |
| A copy of the store | Session ids only as hashes, tokens sealed and bound to their session. Comments and history are readable | `crypto.ts`, `sessions.ts` |
| Private data at a share link, or after Back | Runs are stored without the account; account parts leave the page with the session, `pageshow` asks again | `session-client.ts` |
| Private code through a token | Only repositories that GitHub calls public in the same answer; of others only the number | `connected.ts` |
| A pull request that makes its reader's account mention, command or link | Text is disarmed, the exact text is shown and only that is posted | `user-review.ts`, `posting.ts` |
| Posting twice | `take`, lock, marks before the request, search by account id | `posting.ts` |
| Writes after a deletion | `commitWrite` | `commit.ts` |
| A filled store | Sign-in writes only a counter, forged cookies cost no read, caps on every list | `limits.ts` |
| A link that starts a review | None can: a start from a list goes through module memory | `launch/pending-start.ts` |

**Adding an account route.** Every handler under `src/app/api/{account,auth}` is made by `src/lib/account-guard.ts`; a test
(`account-routes.test.ts`) finds the files on disk and fails for one that is not.
1. Endpoint, body types and any new error code go to `src/lib/account-protocol.ts`.
2. The route exports `dynamic = 'force-dynamic'` and what `accountRoute` returns, by destructuring:
   ```ts
   export const { PUT } = accountRoute(
     'PUT',
     { bucket: 'write', params: { id: 'run', finding: 'finding' }, body: { status: z.enum([...]) } },
     async ({ ctx, run, params, body }) => accountJson<FindingTriage>(await ...),
   );
   ```
   The guard checks, in this order: accounts on (404), `Origin` (403), session (401), limit of the `bucket` (429), form of
   each `[folder]` and whose review it is (404), body (400; unknown fields refused). `run` is then the caller's own
   `HistoryEntry`: never look for ownership in the route.
3. Answer with `accountJson`, `accountDone` or `accountError`. What is thrown becomes `unavailable`.
4. Store access goes into `src/core/account/`, writes through `commitWrite`. Requests to GitHub go through `withUserClient`
   (bucket `github`), and pages call the route with `accountRequest`.
5. Test what the route does with `installAccounts()` (`src/test/account-fixtures.ts`): real sign-in, fake GitHub and Upstash.

## Distribution (P5; every surface = `reviewTarget`/`reviewSource` + `buildRunReport`, never the agents)
- `RunReport` (`agent/report.ts`, Zod v1) = `buildRunReport(events, { label, runBy })`: status, provider, model,
  simulated, mode, summary, score, kept findings, droppedCount, usage, costUsd, durationMs, stopReason, sandbox, error -> CLI
  `--json`, MCP, `get_run`, App review; `formatRunReportText` (SIMULATED line); `failsThreshold(report, severity)`.
- Local source (`source/local.ts`, Node, CLI only): sorted `lstat` walk of the realpath root, symlinks never followed,
  VCS/deps/build/cache dirs ignored, <= 5,000 files; listed paths re-checked at read (`O_NOFOLLOW`); `changedFiles` null.
- App webhook `POST /api/github/webhook` (Node, 300 s): unconfigured 503; body <= 1 MiB; `X-Hub-Signature-256` verified
  on the raw bytes BEFORE parsing (401); `ping` 200; `pull_request` opened|synchronize -> 202 + `after(handleAppReview)`;
  else 202 ignored. `handleAppReview` (never throws; logs codes): claim `ghapp:pr:<inst>:<o>/<r>#<n>:<sha>` (7 d,
  released on failure) -> cap `ghapp:quota:<inst>:<day>` -> installation token (RS256 JWT, repo-scoped, 3 permissions)
  -> `cachedSource` -> `reviewSource` (no sandbox) -> report -> `buildPullRequestReview` -> redact -> post. No share link.
- Review: always `COMMENT`; inline only on RIGHT-side hunk lines (`start_line` in one hunk), rest in the body; Simulated
  banner/prefix for Mock; marker `<!-- codereview-ai:review commit=<sha> -->`; text sanitised; 60,000-char caps, <= 30
  inline. Poster skips a head whose Bot review has the marker, POSTs, on 422 retries once folded into the body.
- MCP (`src/mcp/server.ts`): `review_pr|review_repo {url, mode?}`, `get_run {id}`; `structuredContent` = RunReport +
  `runId|null` + `shareUrl|null`; progress per step; client abort -> run signal. stdio (`bin.ts` -> `stdio.ts`, console ->
  stderr, no credits) and stateless Streamable HTTP `POST /api/mcp` (body <= 64 KiB; GET/DELETE 405): `MCP_AUTH_TOKEN`
  -> Bearer; unset -> one demo credit per review call; short token -> 503. No BYOK over MCP.
- CLI `codereview <pr-url|repo-url|path> | --demo <slug>` (`--provider --mode --json --fail-on`): exit 0 / 1 threshold
  / 2 usage-input-config / 3 run error; stdout = report only; stderr = progress + Mock notice. Bins: tsup ESM `dist/cli.mjs`,
  `dist/mcp-stdio.mjs` (no Next/React); `npm run build` = `next build && build:bins` (+ `check-bins.mjs`); `private`.

## Story assets (P6; docs + one script; no engine or UI change)
- `scripts/record-demo-gif.mjs` = `npm run demo:gif` (never CI/gate/tests/build): build (unless `--skip-build`) ->
  detached `next start` on a free port, secrets stripped, `AI_PROVIDER=mock` (process group killed by PID) -> Playwright
  via `createRequire` (global install, not a dependency, never `playwright install`) records `/`, `/r/demo-ts-sql-injection`
  (lanes + verdicts), `/evals` at 1280x800 with an injected "Simulated" caption -> ffmpeg palette `docs/demo.gif`
  (< 8,000,000 B), `docs/video/*.webm` (committed if <= 20 MB total), `docs/screenshot.png`.
- Docs: README front page (GIF, status, Mermaid, pending eval table, 4 quick starts); detail in `docs/WEB_APP.md`,
  `evals/README.md`, `demo/README.md`; `docs/{VIDEO_SCRIPT,WRITEUP,RESUME_BULLETS}.md`; guard `src/repo-docs.test.ts`.

## Security baseline
- Code, diffs, file names, PR text and findings re-sent to verifier/prover reach models only in `fenceUntrusted`
  fences. `normaliseSourcePath` rejects absolute, `..`, backslash, control chars, > 1,000 chars. Caps: snippet 10,000;
  file `maxFileBytes`; tool result; patch 20,000; sandbox test 20,000, edits 5 x 10,000, output 4,000.
- Agents only read and report. Two things write to GitHub: the App (one COMMENT review per head, installation token) and a
  signed-in person who saw the exact text and pressed Post (their own token). PR code
  and model-written tests run ONLY in a sandbox. Keys only from env or the request's BYOK body; never logged, emitted,
  stored, posted or printed. Webhooks verified before parsing. Share ids 128-bit; cookies HMAC-signed. Accounts: see above.

## Env vars (all optional; zero-secret mode works)
| var | effect |
|---|---|
| `AI_PROVIDER`; `ANTHROPIC_API_KEY`/`_MODEL`, `OPENAI_API_KEY`/`_MODEL` | unset: the provider with a key, else mock |
| `UPSTASH_REDIS_REST_URL` + `_TOKEN` | both -> Upstash, else per-instance memory |
| `RATE_LIMIT_PER_DAY`, `DEMO_DAILY_LIMIT`, `DEMO_SIGNING_SECRET`, `SHARE_TTL_DAYS` | 3/visitor, 30/day, HMAC >= 32, 30 d |
| `GITHUB_TOKEN` | Octokit auth (5,000 req/h; private repos in CLI and stdio MCP only); unset -> anonymous 60 req/h |
| `EVAL_BUDGET_USD`; `SANDBOX_PROVIDER` | eval spend cap (default 10); auto / docker / vercel / off (invalid -> off) |
| `VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID` | deploy; Vercel Sandbox auth off Vercel (OIDC on Vercel) |
| (P5) `GITHUB_APP_ID`/`_PRIVATE_KEY`/`_WEBHOOK_SECRET`; `_REVIEW_MODE`; `_DAILY_LIMIT` | all 3 -> webhook else 503; single-agent; 20/day |
| (P5) `MCP_AUTH_TOKEN`; `PUBLIC_BASE_URL` | >= 32 chars: Bearer required (short -> 503); share-link base for MCP, and the one host for sign-in |
| `GITHUB_APP_CLIENT_ID`/`_CLIENT_SECRET`, `SESSION_SECRET` (>= 32); `GITHUB_APP_SLUG` | all 3 (production: + https `PUBLIC_BASE_URL` + Upstash) -> accounts, else off with one log line; "Install" link |
