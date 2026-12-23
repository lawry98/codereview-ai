# ARCHITECTURE
One framework-agnostic review engine in `src/core/`. Every surface (web app, GitHub App, MCP server, CLI) is a thin
adapter that validates input, calls core, and renders core's typed `RunEvent` stream / results.

## Layers
Surfaces (`src/app|lib|components/**`; later `src/cli/`, `src/mcp/`) call the server-only barrel `src/core/index.ts`.
Client code imports only SDK-free `@/core/{events,review/schema,agent/types,agent/specialists,source/types,github/url,
byok,runs/recording,runs/replay,demo/schema,llm/pricing,evals/schema,evals/rules,evals/published,sandbox/types}` and
`@/lib/run-protocol`; Node-only `demo/fs`, `evals/{cases,results-fs,cli}`, `sandbox/{docker,vercel,detect}` never do.
`src/core/**` never imports `next*`, `react*`, `@/app|components|lib|types`. Tests: colocated; no key, network or Docker.

## Module layout (`(Pn)` = later phase, do not create early)
```
src/core/ index config errors events rate-limit untrusted(fenceUntrusted) credits byok
  llm/     types, anthropic (default), openai, mock + mock-agent + (P4) mock-verify, structured, pricing
  review/  schema, prompt, review-code (snippet)        store/ types, memory, upstash, index
  source/  types, paths (guard), memory, cache (cachedSource), search, resolve; (P5) local
  github/  url, client, source, fixtures, __fixtures__/*.json; (P5) review poster
  agent/   types, prompt, findings, tools, run-agent, review-target; (P4) specialists, merge, verify-protocol, verifier, multi-agent
  sandbox/ (P4) types, runtimes, workspace, protocol (prover plan + prompts), prove, docker, vercel, detect, check
  demo/    schema, build, fs (Node), catalog (+ .generated.json), source     runs/ recording, sanitize, replay, share, record
  evals/   rules, schema, match, budget, run, published (+ .generated.json); Node-only: cases, results-fs, cli
src/lib/ sse, use-review-run, categories, run-protocol, run-guard   src/app/ api/*, r/[id], evals
src/components/ RunTimeline, (P4) SandboxProof, DemoExamples, ByokPanel, CreditsNotice, RunReplay, ShareLinkButton, evals/*
demo/ examples/<slug>/, recordings/<slug>.json     evals/ cases/<id>/, results/ (real runs only), local/ (gitignored)
scripts/ record-github-fixtures, build-demo-catalog, record-demo-runs, run-evals, build-eval-index; (P4) sandbox-check
```

## LLMProvider (src/core/llm/types.ts; the code is the contract)
`LLMProvider { id: anthropic|openai|mock; model; simulated; chat(req, {signal}); stream }`; `ChatRequest { system?, messages,
tools?, maxTokens?, responseFormat?: {name, schema} }` -> `{ message, text, toolCalls, stopReason, usage, model }`;
`generateStructured` = Zod + one repair. Anthropic `claude-opus-5-5` (no `temperature`/`thinking`/forced `tool_choice`), OpenAI `gpt-5`; BYOK `apiKey`.

## Review result and events (src/core/review/schema.ts, src/core/events.ts)
`Finding = { category: bug|security|performance|best_practice|refactoring, severity: critical|warning|info, file, line,
endLine, issue, suggestion, fixedCode }`; `ReviewResult = { summary, overallScore 1..10, findings, improvedCode }`; ids
`f1..`; agent findings name an existing `file` with its 1-based lines. Envelope `{ v: 1, runId, seq 0.., ts, type }`,
validated on emit (`createRunEmitter`): `step_started {stepId, label, kind: review|tool|verify|sandbox|other, agent?}` ·
`tool_call {stepId, callId, name, input (truncated)}` · `tool_result {stepId, callId, name, ok, summary <= 500}` · `finding
{finding & {id}, callId?}` · `verdict {findingId, decision: kept|dropped, reason <= 500, stage?: merge|verify (absent =
verify)}` · `sandbox_result {findingId, phase: repro|fix, passed (test exit 0), exitCode|null (killed), output <= 4,000,
durationMs, language?, command?, testPath?, testCode? <= 4,000, timedOut?, error? (sandbox failure)}` · `done {summary,
overallScore, findingCount (kept), usage, provider, model, simulated, durationMs, stopReason?, steps?, mode? (absent =
single-agent), sandbox?: docker|vercel|off}` · `error {code, message, retryable}`. P4 adds only optional fields (`v`
stays 1; every older recording parses). `REVIEW_MODES = single-agent|multi-agent` (events.ts) is the one mode vocabulary.
Exactly one terminal done|error, last. UI, recordings, share links and evals consume this stream; no other run format.
KeyValueStore `{ kind; get; set(k, v, {ttlSeconds?}); incr; del }` (JSON): `credits:{v|ip|g}:<date>:..`, `run:<shareId>`.

## CodeSource and GitHub (src/core/source, src/core/github)
`ReviewTarget = github_pr {owner, repo, number} | github_repo {owner, repo, ref|null} | demo {slug}` ((P5) local);
`CodeSource { kind; info(); changedFiles(): ChangedFile[]|null; listFiles(); readFile(path) }` (`{ signal? }`; patches are
hunks or null). `parseGitHubUrl` (github.com only; only `api.github.com` contacted; errors never leak the token). Sources
read only listed paths, size-checked, NUL -> binary. `cachedSource(source, { maxFileReads })` memoises per run and holds
the run's file-read budget. Re-wrapping returns the same wrapper; (P4-T03) it may tighten the budget (min) but never
loosen or disable it, so an earlier budget-less wrap cannot disable a run's budget. Entry points still wrap once WITH it.

## Agent (src/core/agent)
`reviewTarget(input {url}|{demo}, { provider, mode? = single-agent, sandbox?, emit?, signal?, runId?, limits?, config?,
fetch? })` -> `runAgentReview` | `runMultiAgentReview` (each owns exactly one done|error; AgentOutcome & {target}).
`runAgentLoop({ provider, source, emitter, findings, limits, signal?, focus?, stepPrefix?, agent?, now? })` emits no
done/error. Tools: `get_pr_diff` (with a diff), `list_files`, `read_file`, `search_code`, `report_finding`, `finish`
(strict Zod, fenced output). Limits (capped 2x): 20 steps, 60 calls, 400k tokens, 240 s, 200 KB, 200 reads, 30 findings;
limit stop -> `done`; errors -> `error`, rethrow. Mock: diff|list -> read x<=3 -> report heuristics -> finish ("Simulated
review ..."); with a Focus (P4) it reports the focus categories plus any critical finding.

## Multi-agent and verification (P4; src/core/agent)
- Roster (`specialists.ts`): security {security}, correctness {bug}, performance {performance}, maintainability
  {best_practice, refactoring} (a partition); core-written `focus` ending `Use categories: ...` (never case data).
  `runMultiAgentReview` wraps the source once (budget), emits the source step, runs one `runAgentLoop` per specialist in
  parallel on one emitter (`stepPrefix` `<id>/`, `agent`, `focus`, `collector.scoped(id)`: shared ids and cap, exact
  duplicates rejected per reporter). First non-abort error aborts the rest -> one `error`, rethrown unchanged.
- Limits stay per run in both modes for tokens, wall time, file reads and findings (steps/tool calls per loop).
  `splitRunLimits`: each specialist 75% of maxTotalTokens / n and 55% of maxWallTimeMs; verifier and prover use the
  remaining token pool (checked before each call) and the run deadline (verifier until 75% when a sandbox is on).
- Merge (`merge.ts`, pure): greedy by severity desc, id asc; duplicate = same file, ranges overlap within +-1 line,
  `categoriesCompatible` (evals/rules) -> step `merge` + `verdict {dropped, stage: merge, "Duplicate of fN ..."}`.
- Verifier (`verify-protocol.ts`, `verifier.ts`): one `generateStructured` call per merged finding (`finding_verdict
  {decision, reason}`, maxTokens <= 1,024, concurrency 4, no tools) on the fenced finding + numbered excerpt (cited range
  +-20 lines, <= 8,000 chars, cached source) + diff hunk; step `verify`, one `verdict {stage: verify}` per finding in id
  order. Fail-open: no usable answer (time/tokens spent, invalid output, provider error) -> kept "Not verified: ...";
  aborts and `budget_exceeded` rethrow. Every finding gets exactly one verdict.
- `done`: findingCount = kept, deterministic counts summary ("Simulated" for the Mock), `scoreFromFindings(kept)`, usage
  and steps summed, stopReason `finished` or the first other in roster order, `mode`, `sandbox`. `MultiAgentOutcome =
  AgentOutcome & { mode, reported, verdicts, proofs, sandbox }` (`result.findings` = kept). Defaults (P4-plan-01): API
  and evals single-agent (opt-in `mode`); demo recordings multi-agent. Mock verifier = heuristic re-check; Mock prover
  declines: no fake test or sandbox output anywhere.

## Sandbox (P4; src/core/sandbox)
`SandboxProvider { kind: docker|vercel; create({ runtime: node|python, limits, signal }) }` -> `Sandbox { writeFiles(files);
run(argv, { timeoutMs, signal }): { exitCode|null, output, durationMs, timedOut }; dispose() }`; relative guarded paths
under the adapter root; argv only (never a shell string, never model-chosen). `DEFAULT_SANDBOX_LIMITS`: 1 cpu, 512 MB,
128 pids, 30 s/command, 180 s life, 64 KiB output, 2 proofs, workspace 60 files / 1 MB.
- Docker (`docker.ts`, docker CLI via child_process): `run -d --network none --user 10001:10001 --cpus --memory (= swap)
  --pids-limit --read-only --tmpfs /work,/tmp --cap-drop ALL --security-opt no-new-privileges --pull never`; no host env
  or mounts; files via `exec -i tee`; `rm -f` on dispose; `node:22-alpine`, `python:3.12-alpine`. Vercel (`vercel.ts`,
  `@vercel/sandbox`, lazy import): node22/python3.13, 1 vCPU, timeout, `env: {}`, non-root, network denied if supported.
- `resolveSandbox(config)` (`detect.ts`; never throws; memoised 60 s): `SANDBOX_PROVIDER` off|docker|vercel|auto (unset;
  Docker only off-Vercel with daemon + images present; Vercel only when chosen) else `{ available: false, reason }`.
  Surfaces inject it (`/api/review` multi-agent); evals and recordings pass none (`done.sandbox: off`).
- Proofs (`prove.ts`), <= 2 kept critical/warning findings in JS/TS/Python: workspace (finding file, changed files, root
  manifests) -> prover `generateStructured` (`sandbox_plan {testable, reason, testPath, testCode, edits[{path, find,
  replace}]}`, validated) -> step `sandbox-<id>` -> `node --test` (TS `--experimental-strip-types`) | `python -m unittest
  -v` -> `sandbox_result repro`; if it failed (non-zero, not killed) apply edits, rerun -> `fix`. `sandboxProofStatus`:
  proven (repro fails, fix passes) | reproduced | fix_failed | not_reproduced | inconclusive (killed, timeout, `{error}`);
  dispose always; output truncated + `redactText`; stdlib-only tests.
  `npm run sandbox:check [--smoke]`: availability, and a fixed failing test + fix per runtime (no model).

## Demo, recordings, credits, BYOK, share links (P2)
- `demo/examples/<slug>/` (example.json, answer-key.json {bugs, neutral?}, base/, head/, pr.diff; six) -> drift-tested
  `catalog.generated.json`. Keys never reach a model, event or recording; slugs/titles/summaries never reach a model.
- `RunRecording { v: 1, id, createdAt, expiresAt, target, label, provider, model, simulated, events <= 2000 }` (<= 512 KiB);
  `npm run record [--slug] [--live] [--mode (P4, default multi-agent)]`; `redactSecrets` on every stored/shared/written
  run; replay <= 60 s; `/api/review` saves `run:<id>` (too large -> no link) for `/r/<id>`. Credits: one per server-key
  run in any mode (visitor 3, IP 9, global 30/UTC day); BYOK = that request only, never logged, stored or shared.

## Evals (P3; src/core/evals, `npm run eval`, /evals)
- 40 cases (6 demo + 34, 12 clean, `neutral` zones) -> `createExampleSource` -> the mode's agent, sequentially. Match: same
  file, bug range +-3, compatible category, one-to-one; micro P/R/F1; `llm/pricing.ts`. `createBudgetedProvider` wraps
  the provider ONCE (`EVAL_BUDGET_USD`); every model call of every mode goes through it. Mock/`--case` -> `evals/local/`;
  `--live` full -> `evals/results/<date>-<mode>-<provider>-<model>.json` + `published.generated.json` -> static `/evals`.
- P4: `--mode multi-agent` (default single-agent), sandbox off, `verification` stats (scores before the verifier,
  merged, dropped); `/evals` shows single and multi of one model side by side ("No results yet" until a real run).

## Web wiring
`POST /api/review`: `{url}|{demo}` + `byok?` + (P4) `mode?`, <= 8 KiB; 400/413/415/429/500 JSON, then SSE (`: ping` 15 s);
Node, `maxDuration = 300`; multi-agent runs get `resolveSandbox(config)`. Home: examples | URL | snippet, BYOK, credits,
share, (P4) "Multi-agent review" toggle (default off). `RunTimeline`: "Simulated" badge; (P4) lanes by `agent`, findings
by `callId`, verdict badges, dropped findings apart, `SandboxProof` cards (status from `sandboxProofStatus`, both outputs).

## Extension points (reuse, never fork, the runner, the stream, the formats and the harness)
P5: CLI/MCP -> `reviewTarget` (+ `mode`, `resolveSandbox`), `get_run` = `getRun`, `createLocalSource`. P6: GIF from `/r/demo-<slug>`.

## Security baseline
- Code, diffs, file names, PR text and (P4) findings re-sent to verifier/prover reach models only in `fenceUntrusted`
  fences (fenced text is data). `normaliseSourcePath` rejects absolute, `..`, backslash, control chars, > 1,000 chars.
  Caps: snippet 10,000; file `maxFileBytes`; tool result; patch 20,000; sandbox test 20,000, edits 5 x 10,000, output 4,000.
- Agents only read and report (only the P5 App writes to GitHub). PR code and model-written tests run ONLY in a sandbox
  (no network, non-root, limits, no secrets in its env); the host never executes them. Keys only from env or the request's
  BYOK body; never logged, emitted, stored or written. Share ids 128-bit; stored runs sanitized; cookies HMAC-signed.

## Env vars (all optional; zero-secret mode works)
| var | effect |
|---|---|
| `AI_PROVIDER`; `ANTHROPIC_API_KEY`/`_MODEL`, `OPENAI_API_KEY`/`_MODEL` | unset: the provider with a key, else mock |
| `UPSTASH_REDIS_REST_URL` + `_TOKEN` | both -> Upstash, else per-instance memory |
| `RATE_LIMIT_PER_DAY`, `DEMO_DAILY_LIMIT`, `DEMO_SIGNING_SECRET`, `SHARE_TTL_DAYS` | 3/visitor, 30/day, HMAC >= 32, 30 d |
| `GITHUB_TOKEN` | Octokit auth (private repos, 5,000 req/h); unset -> anonymous 60 req/h |
| `EVAL_BUDGET_USD` | `npm run eval` spend cap (default 10; invalid -> exit 1) |
| `SANDBOX_PROVIDER` | (P4) auto (default) / docker / vercel / off; invalid -> off with a reason |
| `VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID` | deploy; (P4) Vercel Sandbox auth off Vercel (OIDC on Vercel) |
