# Web app and HTTP API

The web app is the main surface of CodeReview AI: a Next.js app that reviews a bundled demo pull request, a GitHub pull
request or repository URL, or a pasted snippet, and shows each agent run while it happens. This guide covers using it,
the multi-agent mode, sandbox proofs and the HTTP API behind it; how the interface is built is in
[DESIGN_SYSTEM.md](DESIGN_SYSTEM.md). The CLI, the MCP server and the GitHub App run on
the same engine and have their own guides: [CLI.md](CLI.md), [MCP.md](MCP.md), [GITHUB_APP.md](GITHUB_APP.md). Hosting
is in [DEPLOYMENT.md](DEPLOYMENT.md).

> **Status.** In this build the web app has run only on the Mock provider (simulated results, labelled **Simulated**),
> and no deployment exists yet; see the [README status](../README.md#status).

- [Run locally](#run-locally)
- [Try the demo](#try-the-demo) (free-run credits, bring your own key, share links)
- [Reading a review](#reading-a-review)
- [Review a GitHub PR](#review-a-github-pr)
- [Paste code](#paste-code)
- [Multi-agent review and verification](#multi-agent-review-and-verification)
- [Sandbox proofs](#sandbox-proofs)
- [HTTP API](#http-api)
- [Tech stack](#tech-stack)
- [Project structure](#project-structure)

## Run locally

Prerequisites:

- Node.js 20.9 or later for the web app; Node.js 22.18 or later for `npm run build`, which also builds the CLI and MCP
  bins with tsup
- Optional: an [Anthropic API key](https://console.anthropic.com/settings/keys) or OpenAI API key for real reviews
  (without one, reviews are simulated)

```bash
git clone https://github.com/lawry98/codereview-ai.git
cd codereview-ai
npm install                   # or npm ci for the exact lockfile versions
cp .env.example .env.local   # optional: add ANTHROPIC_API_KEY or OPENAI_API_KEY
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). All environment variables are optional; with none set the app runs
in simulated (Mock) mode. The full list is in [DEPLOYMENT.md](DEPLOYMENT.md#environment-variables) and
[`.env.example`](../.env.example). A line under the start page's options says what the server runs: its model and
sandbox, or that results are simulated. It comes from `GET /api/health`; what that does not know yet is left out.

**Browser checks.** `npm run e2e` builds a copy of the app and runs its scenarios in Chromium, with the Mock provider and
a fake GitHub on this machine; `npm run e2e:serve` leaves that server up for a look by hand. Both need OpenSSL and a
global Playwright with Chromium, and refuse to start while the environment holds one of the app's credentials
(`env -u GITHUB_TOKEN npm run e2e`). They are not part of `npm test`, the build or CI. Options: `npm run e2e -- --help`.

## Try the demo

The start page lists **Example pull requests with planted bugs** below the form: six small bundled changes in
TypeScript, Python, Go, JavaScript, React and Java (their format is in [demo/README.md](../demo/README.md)). Selecting
one shows its diff beside the list and starts nothing. On a phone the example opens in its own row, with **Read the
diff**.

- **Watch the recorded review** replays the example's bundled recording step by step: no key and no credits. Recordings
  made with the deterministic Mock provider (all six bundled ones today) are labelled **Simulated** beside the button,
  during the replay and on the share page; they are never presented as real AI results. The bundled recordings are
  simulated Mock **multi-agent** runs: they show the four specialists, the merge and the verifier's verdicts, and no
  sandbox proofs. How recordings are made: [demo/README.md](../demo/README.md#recordings).
- **Run live** reviews the example's pull request now, exactly like a GitHub PR (`POST /api/review` with
  `{ "demo": "<slug>" }`). Without an AI key on the server the live run is simulated too. Turn on the **Multi-agent
  review** switch first to run it in [multi-agent mode](#multi-agent-review-and-verification).
- **Reveal planted bugs** shows the example's answer key and brackets the lines in the diff. A finished review of an
  example says how many of them it found, by the rule of the evals, and lists them under **Planted bugs**.

**Free-run credits.** Live runs on the server's AI key (examples, GitHub URLs and snippets alike) draw on one daily
budget: `RATE_LIMIT_PER_DAY` runs per visitor (default 3, tracked by a signed `cr_vid` cookie), three times that per IP
address (stored only as an HMAC hash) and `DEMO_DAILY_LIMIT` across all visitors (default 30). A credit is used when a
run starts and is not refunded; counters reset at UTC midnight. When a cap is reached the API answers `429` with
`code: "credits_exhausted"`. `GET /api/credits` reports what is left without using a credit, and replays never use one.
Capped free live runs per visitor, per IP and per day keep API costs predictable; visitors with their own key skip the
cap. With none left, **Review** and **Run live** open the form for a key instead of sending a request.

**Bring your own key.** **Use your own API key** takes an Anthropic or OpenAI key for your runs: they skip the free-run
cap. The key is kept in the page's memory only (never Web Storage, cookies or the URL), sent only with your
review requests, used for that request alone, and never stored, logged, written to run events or included in share
links (streams and stored runs are redacted of it). **Forget key**, a reload or closing the tab forgets it. Because no cap
limits these runs, at most 20 of them per IP address and UTC day get a share link; later ones run to the end but are not
saved.

**Share links.** Every streamed run that is not cancelled is saved (sanitized of keys and tokens) and gets a link,
`/r/<id>`, with a random 128-bit id (**Copy link**). When a review finishes and is saved, its address becomes that link
(for a recorded one, `/r/demo-<slug>`), so a reload keeps the result; Back still leads to the start page. The address
stays `/` for a review that failed or was stopped, or that another server instance could not find (Vercel without
Upstash). A run that could not be saved has no link, and **Run details** says "Not saved. This review is only in this
tab."

The share page opens on the finished review, readable without JavaScript; **Replay** plays it step by step, and
`?speed=` (0.5 to 8) starts the replay on load at that speed. An unknown or expired id answers `404` with a page that
says so (that page's text needs JavaScript, a limit of Next.js for pages rendered on request). Links expire after
`SHARE_TTL_DAYS` (default 30; at most 24 hours without Upstash), and bundled recordings are always at `/r/demo-<slug>`.
**Anyone with a link can view that run**, with the diff of a pull request: share pages are never indexed
(`X-Robots-Tag: noindex`), but treat a link as public. Snippet reviews (`/api/analyze`) are not saved.

What production needs for credits and share links (Upstash, `DEMO_SIGNING_SECRET`):
[DEPLOYMENT.md](DEPLOYMENT.md#demo-credits-byok-and-share-links).

## Reading a review

A running, finished or shared review has the same page. On the left are the title, what the review is doing now, the
summary, the counts per severity, the score and the findings, worst first. On the right is the source, where each
finding is a bracket around its lines with a note below them: a short title, the problem, the suggested fix, the sandbox
proof if there is one, and what the verifier said. Runs from before findings had titles, and findings a model gave none,
show the problem in its place. Selecting a finding in one place shows it in the other, and its id is in the address
(`#f4`), so a finding can be linked and Back works. Below 1024 pixels the two stand in one column, with a bar at the
bottom that walks the findings.

- **Demo examples and snippets** show the code. **Pull requests** show their diff under **Changes**, with the findings in
  it. A finding outside the diff stands at the top of its file, or below all files when its file did not change. Links
  open the file on GitHub at the reviewed commit.
- **Limits of a pull request's diff:** the first 300 files, the first 20,000 characters of each, and 256 KiB together, the
  smallest first; a file without its diff says why. Keys and tokens are replaced by `[REDACTED]` without moving a line, and
  a diff where that is not possible is left out. A saved run is at most 512 KiB, so it can hold fewer diffs, and a failed
  one holds none.
- **Repositories**, and pull requests that GitHub sends no diff for, show no code: findings are listed by file, and each
  location opens the lines on GitHub.
- **Filters:** the severity counts, **Category**, **File** and **Status** narrow the list and the notes. Merged and
  dropped findings are under **Left out**; provider, model, duration, tokens, cost, steps and counts are under **Run
  details**.
- **Cost** is worked out from the run's tokens and the list prices in `src/core/llm/pricing.ts`, so the bill can differ.
  It is left out when it is not fully known: simulated and failed runs, and models without a price there.
- **Activity** has every step, tool call and result of the run, by specialist in multi-agent runs. Opening a row shows
  the raw tool name, the whole input and the whole result.
- **Keyboard:** `j` and `k` move through the findings, `Enter` opens one, `Esc` goes back to the list, `c` copies the
  suggested code, `a` switches to Activity and `?` lists the shortcuts, with a switch to turn the single keys off.
- **Theme:** system, light or dark, from the button in the header. The theme, the width of the left side and the shortcut
  switch are the only things the app keeps in Web Storage.

## Review a GitHub PR

Paste a pull request or repository URL on the start page and press **Review**, or press **a pull request** or
**a repository** below the field to review this repository in one click. Findings, tool calls and results appear as they
happen, followed by the summary and score. A GitHub review opens on **Activity** and changes to the findings when the
first one arrives. **Stop** ends a run and keeps what it found so far; **New review** and the browser's Back go to the
start page while the run goes on, with **Back to ...** as the way to it. Another page of the app ends a run that is still
going, but the last review is there on return, from the tab's memory. For a snippet, switch to **Paste code**;
Ctrl+Enter starts the review from the editor.

- **Input:** `https://github.com/owner/repo/pull/123` (also `/files` and `/commits`), `https://github.com/owner/repo`,
  `https://github.com/owner/repo/tree/<branch>`, or the shorthands `owner/repo` and `owner/repo#123`. Only `github.com`
  URLs are accepted; anything else gets a `400` before the run starts. A repository URL is reviewed at its default
  branch (or the given branch), without a diff.
- **Tools:** the agent reads the diff (`get_pr_diff`, pull requests only), explores the code (`list_files`,
  `read_file`, `search_code`), records each issue with `report_finding` (validated, and the file must exist) and ends
  with `finish`. It only reads: nothing is written to GitHub.
- **Hard limits per run:** 20 model turns, 60 tool calls, 400,000 tokens, 240 seconds and 200,000 bytes per file. A run
  that hits one ends with the findings so far, and its `done` event's `stopReason` names the limit. A file-read budget
  of 200 distinct files per run (rereads are free) caps GitHub requests; reads past it come back to the agent as errors
  and the run carries on with the files it already has.
- **GitHub access:** public repositories only. Anyone can use this page and the server's `GITHUB_TOKEN` may read private
  code, so a private or internal repository gets the same answer as one that does not exist, whatever the token can read.
  Without a token the anonymous API allows 60 requests/hour per IP, with one 5,000. The token is only used on the server.
  For private repositories use the [CLI](CLI.md), the [local MCP server](MCP.md#local-stdio-codereview-mcp) or the
  [GitHub App](GITHUB_APP.md).

The same run is available from the command line: `POST /api/review` streams it as Server-Sent Events, one `RunEvent`
per frame (`id: <seq>`, `event: <type>`, `data: <json>`; schemas in `src/core/events.ts`), ending with `event: done` (or
`event: error` if the run fails):

```bash
curl -N -X POST http://localhost:3000/api/review -H 'content-type: application/json' -d '{"url":"https://github.com/lawry98/codereview-ai/pull/1"}'
```

Invalid input, an oversized body, exhausted free-run credits and configuration errors are answered with
`400`/`413`/`429`/`500` JSON (`{ "error": string }`) before anything streams. A run on the server's key uses one
free-run credit when it starts, from the same budget as snippet reviews; add
`"byok": { "provider": "anthropic", "apiKey": "..." }` to the body to run on your own key instead. The `X-Share-Id`
response header carries the run's share id. It is sent before the run starts, so it does not prove that the run was saved;
the [`saved` frame](#post-apireview) does. Hosting needs (5-minute requests, unbuffered streaming, `GITHUB_TOKEN`) are
in [DEPLOYMENT.md](DEPLOYMENT.md#github-pr-reviews-apireview).

> **No AI key? The run is simulated.** Without `ANTHROPIC_API_KEY` or `OPENAI_API_KEY`, the Mock provider's
> deterministic agent still fetches the real pull request from GitHub and calls the same tools (the diff or file list,
> up to 3 file reads, up to 5 findings, `finish`), but its findings come from simple pattern checks, not an AI. These
> runs are labelled **Simulated**: the `done` event has `"simulated": true` and the summary starts with "Simulated
> review".

## Paste code

**Paste code** mode reviews a snippet: paste code, pick a language and press **Review**.

- **Structured reviews:** each finding has a title, a category (bug, security, performance, best practice, refactoring), a
  severity (`critical`, `warning` or `info`) and a line, and stands under that line of your code.
- **Overall score:** a 1–10 quality rating with a one-line summary.
- **Suggested fixes:** code per finding, plus an **Improved version** of the whole snippet, shown as a diff against yours,
  when changes are significant.
- **Syntax-highlighted editor:** for 12 languages, with a live line and character count.
- **One-click copy:** for any finding, its suggested code or the improved version.

**Supported languages:** JavaScript, TypeScript, Python, Java, C++, Go, Rust, C#, PHP, Ruby, Swift, Kotlin

How a snippet review works:

1. The client sends `{ code, language }` to `/api/analyze`.
2. The route validates the input (non-empty, ≤ 10,000 characters, supported language) and uses one of the caller's
   free-run credits (unless the request brings its own key).
3. The framework-agnostic engine in `src/core/` (prompt in `src/core/review/prompt.ts`) asks the configured provider for
   a review through provider-native structured output.
4. The result is validated against a Zod schema (`src/core/review/schema.ts`, one repair retry on failure) and returned
   to the UI.

With no API key the app runs on a deterministic **Mock** provider; its results are marked `simulated: true` and
labelled "Simulated" in the UI. API keys never reach the browser: all provider calls happen server-side. Snippet reviews are not
saved and get no share link.

## Multi-agent review and verification

A pull request (or repository, or demo example) can also be reviewed by a small team of agents instead of one.
Multi-agent mode is **opt-in**; the default stays the single agent described above.

- **Specialists.** Four specialists run in parallel, each the same agent loop with the same read-only tools and a fixed
  focus: **Security** (`security`), **Correctness** (`bug`), **Performance** (`performance`) and **Maintainability**
  (`best_practice`, `refactoring`). They share one file-read budget and one findings cap. While they work, the
  page says what each of them is doing; **Activity** groups the steps by specialist, and each finding names the one that
  reported it.
- **Merge.** When all specialists have finished, one deterministic rule removes duplicates: findings are walked by
  severity (critical, warning, info), then id, and a finding is a duplicate of an already kept one when it is in the
  same file, its lines overlap the kept finding's lines widened by 1 line on each side, and the categories are
  compatible. Each duplicate gets a `verdict` event ("Duplicate of fN ..."), the state **Merged into fN** and a place
  under **Left out**.
- **Verifier.** Every merged finding is then re-checked by one structured model call (no tools) that sees the finding, a
  numbered excerpt of the cited lines with 20 lines of context on each side (at most 8,000 characters) and, for a pull
  request, the matching diff hunk, all fenced as untrusted data. It answers `kept` or `dropped` with a reason (shown as
  **Verified** and **Dropped by verifier**); dropped findings leave the result and are listed under **Left out** with the
  verifier's reason. The verifier fails open: if it gives no usable answer (time or tokens used up, invalid output, provider
  error), the finding is kept and marked **Not verified**. Every reported finding ends with exactly one verdict.
- **Sandbox proofs.** When the server has a sandbox, a few kept findings may then get a test run in it (see
  [Sandbox proofs](#sandbox-proofs)).
- **Same per-run limits.** A multi-agent run has the same hard limits as a single-agent run for tokens, wall time, file
  reads and findings (they are per run, not per agent); turns and tool calls are limited per agent loop. The
  specialists together get three quarters of the run's token limit and stop at a little over half of its wall time; the
  verifier and the prover share what is left. A run on the server's key uses one free-run credit in either mode.
- **The result.** The `done` event carries `"mode": "multi-agent"` and `sandbox` (`"off"`, `"docker"` or `"vercel"`);
  its summary counts what the specialists reported, what was merged and what the verifier kept and dropped, and the
  score is computed from the kept findings.

**How to turn it on.**

- **Start page:** the **Multi-agent review** switch (off by default, never saved, not shown for pasted code) applies to
  the next live run, from a URL or an example's **Run live**. Replays are unaffected.
- **API:** add `"mode": "multi-agent"` to the `POST /api/review` body (`"single-agent"` or no `mode` gives the single
  agent):

  ```bash
  curl -N -X POST http://localhost:3000/api/review -H 'content-type: application/json' -d '{"demo":"js-jwt-decode","mode":"multi-agent"}'
  ```

- **Evals:** `npm run eval -- --mode multi-agent` (see [evals/README.md](../evals/README.md#running-the-suite)).
- **Recordings:** `npm run record` records multi-agent runs by default (see
  [demo/README.md](../demo/README.md#recordings)).
- **CLI, MCP server and GitHub App:** `--mode multi-agent` ([CLI.md](CLI.md)), `mode` on the review tools
  ([MCP.md](MCP.md)) and `GITHUB_APP_REVIEW_MODE` ([GITHUB_APP.md](GITHUB_APP.md)).

**What is and is not known.** Multi-agent mode does more work per run by design (four focused reviews plus a check of
every finding), so expect it to take longer than a single-agent run. Whether it finds more real bugs, flags less correct
code or costs more per review has **not been measured**: no live eval has been run in either mode yet, so there are no
numbers, and whether to make it the default is decided only after live evals of both modes. In this build the
multi-agent path has run only on the Mock provider: Mock specialists run the Mock agent's pattern checks for their own
categories, the Mock verifier is a simple heuristic re-check, and such runs are labelled **Simulated** (their summary
starts with "Simulated multi-agent review").

## Sandbox proofs

In a multi-agent run on a server that has a sandbox, the reviewer can try to prove a finding by running a test.

- **Which findings.** At most 2 kept findings per run, `critical` or `warning`, in a JavaScript (`.js`, `.mjs`, `.cjs`),
  TypeScript (`.ts`, `.mts`, `.cts`) or Python (`.py`) file (not JSX/TSX).
- **Flow.** A prover model call sees the finding and the relevant files (fenced as untrusted data) and either declines
  or writes a new test file plus optional find/replace edits that fix the bug. The test runs in a fresh sandbox holding
  the finding's file, the pull request's changed files and the root manifests: `node --test` for JavaScript,
  `node --experimental-strip-types --test` for TypeScript, `python -m unittest -v` for Python. If the test fails, the
  edits are applied and the test runs again. The note of a tested finding shows the proof: the test, both outputs
  (truncated and redacted, shown as plain text) and a status: **Proven** (the test failed before the fix and passed after
  it), **Reproduced** (the fix could not be checked), **Fix failed**, **Not reproduced** or **Inconclusive** (killed,
  timed out or a sandbox error). A declined or skipped proof shows nothing, and a proof never fails the review.
- **Limits.** Tests may use only the standard library and the built-in test runners (nothing is installed, and there is
  no network). Each sandbox gets 1 CPU, 512 MB of memory, 128 processes, 30 seconds per command, 180 seconds in total,
  64 KiB of output and a workspace of at most 60 files and 1 MB (Vercel Sandbox cannot set the memory, process or disk
  limits; its VM's own limits apply). The prover and the verifier share the run's remaining token pool and deadline, so
  a proof can be skipped when either is nearly used up.
- **Isolation.** Pull request code and model-written tests run only inside the sandbox, never on the server: no network,
  no secrets and no host environment variables in the sandbox, no host mounts, a non-root user where the provider
  allows it, and fixed commands chosen by the app (an argument list, never a shell string written by the model).
  Details per provider are in [DEPLOYMENT.md](DEPLOYMENT.md#sandbox-proofs).
- **Where proofs run.** In the web app, only in multi-agent `/api/review` runs (the MCP server and the CLI can use a
  sandbox for multi-agent reviews too; the GitHub App never does). Evals and demo recordings never use a sandbox
  (`done.sandbox` is `"off"`), and the Mock prover always declines, so a simulated run never shows a proof or test
  output.

**Providers.** `SANDBOX_PROVIDER` picks the sandbox; when none is available the feature turns itself off and runs carry
on without proofs.

| `SANDBOX_PROVIDER` | Sandbox |
| --- | --- |
| `auto` (default, also when unset) | Docker when the app is not running on Vercel, the Docker daemon answers and both images (`node:22-alpine`, `python:3.12-alpine`) are present; otherwise off. On Vercel, `auto` means off. |
| `docker` | Self-hosted Docker through the `docker` CLI. The images must be pulled beforehand (`docker pull node:22-alpine` and `docker pull python:3.12-alpine`); the app never pulls them. |
| `vercel` | [Vercel Sandbox](https://vercel.com/docs/vercel-sandbox) (`@vercel/sandbox`). Opt-in only, because each sandbox is billed to your Vercel team. On Vercel it authenticates with the deployment's OIDC token; elsewhere it needs `VERCEL_TOKEN`, `VERCEL_ORG_ID` and `VERCEL_PROJECT_ID`. |
| `off` | No sandbox proofs. Any other value also turns them off, with a reason that names the variable. |

`GET /api/health` reports `"sandbox": { "available": true | false | null, "kind": "docker" | "vercel" | null }`
(`null` while the check is running). To check a machine:

```bash
npm run sandbox:check                 # which sandbox would be used here, and why not if none
npm run sandbox:check -- --smoke      # also run a fixed failing test, its fix and isolation probes per runtime
```

```
Usage: npm run sandbox:check [-- --smoke]

Prints whether sandbox proofs can run here (SANDBOX_PROVIDER: auto (default) | docker | vercel | off).
  --smoke   also start one sandbox per runtime (node, python) and run a fixed failing test, its fix and the
            isolation probes (non-root user, no outbound network, no host secrets in the env). Never run in CI.
            With SANDBOX_PROVIDER=vercel this creates two Vercel Sandboxes, billed to the Vercel team.
  --help    show this help.

Exit codes: 0 all checks passed (without --smoke: a sandbox is available), 1 a check failed or usage error,
2 no sandbox is available.
```

On a machine without a running Docker daemon it prints
`Sandbox: unavailable. Docker sandbox unavailable: Docker daemon not reachable.` and exits 2. `--smoke` needs no AI key
and calls no model.

> **Not yet verified on real infrastructure.** In this build no Docker daemon and no Vercel credentials were available:
> both adapters, the smoke checks and the proof flow are tested only against fake runners, a fake SDK and fake
> sandboxes, and no real sandbox has been started. Treat sandbox proofs as unverified until
> `npm run sandbox:check -- --smoke` passes on your Docker host or Vercel team.

## HTTP API

Every route runs on the server; keys never reach the browser. Error bodies have the shape `{ "error": string }`.

### `POST /api/analyze`

A snippet review (see [Paste code](#paste-code)).

**Request**

```json
{ "code": "def add(a, b): return a + b", "language": "python" }
```

**Response `200`**

```json
{
  "summary": "Short overview of code quality.",
  "overallScore": 8,
  "findings": [
    {
      "id": "f1",
      "category": "bug",
      "severity": "warning",
      "file": null,
      "line": 1,
      "endLine": null,
      "title": "…",
      "issue": "…",
      "suggestion": "…",
      "fixedCode": "…"
    }
  ],
  "improvedCode": null,
  "simulated": false,
  "provider": "anthropic",
  "model": "claude-opus-5-5",
  "usage": { "inputTokens": 1250, "outputTokens": 480 },
  "costUsd": 0.0123,
  "rateLimit": { "remaining": 2, "limit": 3 }
}
```

`category` is one of `bug`, `security`, `performance`, `best_practice`, `refactoring`. `simulated: true` means the Mock
provider produced the result. `title` (at most 80 characters) is missing when the model gave none, `costUsd` when the
cost is not known, and `rateLimit` with your own key.

**Errors:** `400` invalid input · `413` request body too large · `415` not JSON · `429` free-run credits used up
(`code: "credits_exhausted"`) · `503` AI service busy · `500` upstream or parsing failure. Every error body has the
shape `{ "error": string }`.

### `POST /api/review`

Request `{ "url": "https://github.com/owner/repo/pull/123" }` or `{ "demo": "<slug>" }`, optionally with `byok`, `mode`
and `extras`; the response is an SSE stream of run events. See [Review a GitHub PR](#review-a-github-pr).

- `mode`: `"single-agent"` (the default, also when absent or `null`) or `"multi-agent"` (exact spelling). Any other
  value is answered with `400` `{ "error": "Choose a review mode: single-agent or multi-agent." }` before anything
  streams, and uses no credit. Both modes use one free-run credit on the server's key (none with `byok`).
- Multi-agent streams add `agent` (the specialist's id) to each specialist's `step_started` events (their step ids start
  with `<specialist>/`), `verdict` events (`decision`, `stage`: `merge` or `verify`, `reason`) and, when the server has
  a sandbox, `sandbox_result` events (`phase`: `repro` or `fix`, exit code, output, test); their `done` event adds
  `mode` and `sandbox`. A single-agent stream has none of these. Schemas: `src/core/events.ts`.
- A `finding` has a `title` when the model gave one, and `done` has `costUsd` when the [cost](#reading-a-review) is known.
- `extras: true` adds two frames that are not run events and have no `id:` line. Any other value means without them.

  | Frame | When | `data` |
  | --- | --- | --- |
  | `source` | Public GitHub targets, once, before the first model step | `headSha`, `title` (null for a repository), `files` (path, status, line counts, `patch`, or in `omitted` why there is none) and `moreFiles` (the pull request has more files than are listed), redacted. Schema: `src/core/source/reviewed.ts` |
  | `saved` | After `done` or `error`, only when the run was saved | `id`, `expiresAt`, `durable` (`false` when another server instance would not find it) and `inHistory` (`false`) |

### `GET /api/runs/<id>`

A saved run (or `demo-<slug>` for a bundled recording) as JSON, for replays; `404` when unknown or expired. A finished review of a
public GitHub target has its commit and diff in `source`, in the form of the `source` frame, whether or not `extras` was
sent. The page `/r/<id>` shows and replays the same run.

### `GET /api/credits`

What is left of the visitor's free-run credits, without using one (see [Try the demo](#try-the-demo)).

### `GET /api/health`

Reports the active provider, model, store, whether output is simulated, the demo catalog (examples, recordings,
simulated recordings), the credit caps, whether the signing secret is `configured` or `ephemeral`, the share TTL,
whether multi-agent runs get a sandbox (`sandbox: { available, kind }`), whether the GitHub App is configured
(`githubApp: { configured }`) and how `/api/mcp` authenticates (`mcp: { auth }`: `token`, `credits` or
`misconfigured`). It never returns a secret value. Example response and every field:
[DEPLOYMENT.md](DEPLOYMENT.md#health-check).

### Other routes

`GET /api/demo/examples` (the start page's list from the bundled catalog, including the planted-bug list
**Reveal planted bugs** shows, but never file contents or diffs), `GET /api/demo/examples/<slug>` (the files of one
example, with their full text and patches, but never its answer key; `404` for an unknown slug),
`POST /api/github/webhook` (the GitHub App:
[GITHUB_APP.md](GITHUB_APP.md)) and `POST /api/mcp` (the remote MCP server:
[MCP.md](MCP.md#remote-httpsdeploymentapimcp)).

## Tech stack

| Layer      | Technology                                                        |
| ---------- | ----------------------------------------------------------------- |
| Framework  | [Next.js 16](https://nextjs.org/) (App Router), React 19          |
| Language   | TypeScript                                                        |
| Styling    | Tailwind CSS v4 on the project's own tokens, [Radix UI](https://www.radix-ui.com/) primitives ([DESIGN_SYSTEM.md](DESIGN_SYSTEM.md)) |
| AI         | [Anthropic Claude API](https://docs.anthropic.com/) (`@anthropic-ai/sdk`) |
| GitHub     | GitHub REST API (`@octokit/rest`)                                 |
| Sandbox    | Docker CLI (self-hosted) or [Vercel Sandbox](https://vercel.com/docs/vercel-sandbox) (`@vercel/sandbox`), both optional |
| Code       | `prism-react-renderer` (highlighting), `diff` (word changes), `react-simple-code-editor` (editor) |
| Deployment | Vercel (or any Docker host)                                       |

## Project structure

```
src/
├── app/
│   ├── api/analyze/route.ts   # Snippet review endpoint (validation, demo credits, BYOK, calls src/core)
│   ├── api/review/route.ts    # GitHub PR/repo review: streams the agent run over SSE
│   ├── api/demo/examples/     # The example list, and the files of one example (never its answer key)
│   ├── api/health/route.ts    # Health check (modes, demo catalog, credit caps, share TTL; no secrets)
│   ├── api/runs/[id]/route.ts # A saved or bundled run as JSON, for replays and share links
│   ├── api/github/webhook/route.ts # GitHub App webhook: verify, acknowledge, review after the response
│   ├── api/mcp/route.ts       # Remote MCP endpoint (Streamable HTTP, stateless)
│   ├── layout.tsx             # Root layout: metadata, fonts, theme, header, toasts
│   ├── page.tsx               # Start page; becomes the review workspace in place when a run starts
│   ├── r/[id]/page.tsx        # Share page: the workspace on a saved run, server-rendered, with replay
│   ├── evals/page.tsx         # Eval results, benchmark and methodology (static, from the published index)
│   └── globals.css            # Design tokens for both themes, base styles, shared utilities
├── components/
│   ├── ui/                    # Primitives (Radix UI): button, input, menu, tabs, dialog, disclosure, ...
│   ├── shell/                 # Header, theme menu, footer line, history guard
│   ├── review/                # Shared atoms: severity mark and label, finding state, code block, Simulated note
│   ├── launch/                # Start page: URL form, run options, example list and pane, snippet editor
│   ├── workspace/             # A review: sheet, readout, filters, findings list, tabs, selection, shortcuts
│   ├── source/                # The code with its findings: files, diff rows, notes, GitHub links and report, sandbox proof
│   ├── activity/              # Every step and tool call of a run, by specialist
│   ├── evals/, not-found/     # The evals page and the two not-found pages
│   └── ByokPanel.tsx, CreditsNotice.tsx, LanguageSelector.tsx, RunReplay.tsx (with Replayer.tsx), ThemeProvider.tsx
├── core/                      # Framework-agnostic review engine (no Next.js imports)
│   ├── agent/                 # Review agent: tools, loop with hard limits, reviewTarget(); multi-agent specialists, merge, verifier
│   ├── sandbox/               # Sandbox proofs: Docker and Vercel Sandbox adapters, detection, prover flow, sandbox:check
│   ├── github/                # GitHub URL parsing, Octokit client, GitHub code source; App webhook, tokens, review builder and poster
│   ├── llm/                   # LLMProvider interface + Anthropic, OpenAI, Mock adapters, price table
│   ├── review/                # Review schema, prompt, reviewCode()
│   ├── source/                # CodeSource interface, path guards, in-memory and local-directory sources, search, reviewed diff
│   ├── store/                 # Key-value store (memory, Upstash)
│   ├── demo/                  # Demo example format, builder and bundled catalog
│   ├── runs/                  # Run recordings, redaction, replay pacing, share links
│   ├── evals/                 # Eval suite: case loader, matching and scoring, budget guard, runner, results, published index
│   ├── credits.ts, byok.ts    # Demo credits (visitor/IP/global caps) and bring-your-own-key
│   ├── config.ts, events.ts, errors.ts
│   └── index.ts               # Public API
├── mcp/                       # MCP server (review_pr, review_repo, get_run) and the stdio bin
├── cli/                       # The codereview command line
├── hooks/                     # Small shared hooks: media query, elapsed time, copy
├── lib/                       # View model of a run (review-model.ts, run-timeline.ts), diff rows, GitHub links, text formats, SSE (sse.ts), useReviewRun
└── types/index.ts             # UI types and constants (derived from core)
```
