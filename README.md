# CodeReview AI

[![CI](https://github.com/lawry98/codereview-ai/actions/workflows/ci.yml/badge.svg)](https://github.com/lawry98/codereview-ai/actions/workflows/ci.yml)
![Next.js](https://img.shields.io/badge/Next.js-16-black?logo=next.js)
![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white)
![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)

An AI-powered code reviewer. Try it on a bundled example pull request with planted bugs, give it a GitHub pull request or repository URL and a tool-using agent reviews the code while you watch, or paste a snippet and pick a language. Either way you get a structured review from Claude covering bugs, security vulnerabilities, performance, best practices, and refactoring opportunities, with an overall quality score and suggested fixes.

![CodeReview AI screenshot](docs/screenshot.png)

## Features

- **Demo examples:** six small pull requests with planted bugs (TypeScript, Python, Go, JavaScript, React, Java) to replay or review live, each with a revealable answer key (see [Try the demo](#try-the-demo)).
- **GitHub PR and repo reviews:** paste a pull request or repository URL and a tool-using agent reviews it while each step streams onto a live timeline (see [Review a GitHub PR](#review-a-github-pr)).
- **Structured reviews:** feedback is grouped into five categories (Bugs, Security, Performance, Best Practices, Refactoring), each item tagged `critical`, `warning`, or `info` with a line reference.
- **Overall score:** a 1–10 quality rating with a one-line summary.
- **Suggested fixes:** per-issue code snippets, plus a fully improved version of the code when changes are significant.
- **Syntax-highlighted editor:** for 12 languages, with a live line and character count.
- **One-click copy:** for any suggestion or the improved code.
- **Free-run credits and bring-your-own-key:** capped free live runs per visitor, per IP and per day keep API costs predictable; visitors with their own key skip the cap.
- **Share links:** every streamed run gets a link (`/r/<id>`) that replays it step by step.
- **Multi-agent review (opt-in):** four specialists (Security, Correctness, Performance, Maintainability) review a pull request in parallel, duplicates are merged and a verifier re-checks every finding before it is kept (see [Multi-agent review and verification](#multi-agent-review-and-verification)).
- **Sandbox proofs (when the server has a sandbox):** in a multi-agent run, a few serious findings in JavaScript, TypeScript or Python can get a model-written failing test and a fix, run in an isolated Docker container or Vercel Sandbox with no network and no secrets; off when no sandbox is available (see [Sandbox proofs](#sandbox-proofs)).
- **GitHub App, MCP server and CLI:** a GitHub App that posts one review per pull request head commit, an MCP server (local stdio or the deployment's `/api/mcp`) for AI clients, and a `codereview` command line, all on the same engine (so far exercised only in simulated mode; see [GitHub App, MCP server and CLI](#github-app-mcp-server-and-cli)).
- **Benchmark:** a 40-case eval suite (12 clean cases) scores the agent's findings for precision, recall, false positives on clean code and cost per review, in single-agent or multi-agent mode; results are published on `/evals` (pending: no live run yet, see [Evals](#evals)).

**Supported languages:** JavaScript, TypeScript, Python, Java, C++, Go, Rust, C#, PHP, Ruby, Swift, Kotlin

## Try the demo

The home page opens on **Try an example**: a gallery of the bundled demo pull requests (see [Demo examples](#demo-examples)), each a small change with planted bugs.

- **Watch recorded run** replays the example's bundled recording step by step: no key and no credits. Recordings made with the deterministic Mock provider (all six bundled ones today) are labelled **Simulated** on the card, the timeline and the share page; they are never presented as real AI results. The bundled recordings are simulated Mock **multi-agent** runs (a **Multi-agent** badge on the card): they show the four specialist lanes, merge and verifier verdicts, and no sandbox proofs.
- **Run live** reviews the example's pull request now, exactly like a GitHub PR (`POST /api/review` with `{ "demo": "<slug>" }`). Without an AI key on the server the live run is simulated too. Turn on the **Multi-agent review** switch first to run it in [multi-agent mode](#multi-agent-review-and-verification).
- **Reveal planted bugs** shows the example's answer key, to compare against what the reviewer found.

**Free-run credits.** Live runs on the server's AI key (examples, GitHub URLs and snippets alike) draw on one daily budget: `RATE_LIMIT_PER_DAY` runs per visitor (default 3, tracked by a signed `cr_vid` cookie), three times that per IP address (stored only as an HMAC hash) and `DEMO_DAILY_LIMIT` across all visitors (default 30). A credit is used when a run starts and is not refunded; counters reset at UTC midnight. When a cap is reached the API answers `429` with `code: "credits_exhausted"`. `GET /api/credits` reports what is left without using a credit, and replays never use one.

**Bring your own key.** **Use your own API key** takes an Anthropic or OpenAI key for your runs: they skip the free-run cap. The key is kept in the browser tab's memory only (never Web Storage, cookies or the URL), sent only with your review requests, used for that request alone, and never stored, logged, written to run events or included in share links (streams and stored runs are redacted of it). Forget it with **Forget key** or by closing the tab.

**Share links.** Every streamed run that is not cancelled is saved (sanitized of keys and tokens) and gets a link, `/r/<id>`, with a random 128-bit id. The share page shows the summary and replays the run at `?speed=` (0.5 to 8). Links expire after `SHARE_TTL_DAYS` (default 30; at most 24 hours without Upstash), and bundled recordings are always at `/r/demo-<slug>`. **Anyone with a link can view that run, including runs of private repositories**: share pages are never indexed (`X-Robots-Tag: noindex`), but treat a link as public. Snippet reviews (`/api/analyze`) are not saved.

## Review a GitHub PR

Switch to **GitHub PR or repo** mode. Paste a pull request or repository URL and press **Review**, or click the **Example PR** / **Example repo** chip to start a run on this repository in one click, then watch the review agent work: each step, tool call, tool result and finding streams onto a live timeline, followed by the summary and score. **Cancel** stops a run and keeps what it found so far. Snippet reviews are still there: switch to **Paste code**.

- **Input:** `https://github.com/owner/repo/pull/123` (also `/files` and `/commits`), `https://github.com/owner/repo`, `https://github.com/owner/repo/tree/<branch>`, or the shorthands `owner/repo` and `owner/repo#123`. Only `github.com` URLs are accepted; anything else gets a `400` before the run starts. A repository URL is reviewed at its default branch (or the given branch), without a diff.
- **Tools:** the agent reads the diff (`get_pr_diff`, pull requests only), explores the code (`list_files`, `read_file`, `search_code`), records each issue with `report_finding` (validated, and the file must exist) and ends with `finish`. It only reads: nothing is written to GitHub.
- **Hard limits per run:** 20 model turns, 60 tool calls, 400,000 tokens, 240 seconds and 200,000 bytes per file. A run that hits one ends with the findings so far, and its `done` event's `stopReason` names the limit. A file-read budget of 200 distinct files per run (rereads are free) caps GitHub requests; reads past it come back to the agent as errors and the run carries on with the files it already has.
- **GitHub access:** public repositories work without a token (anonymous API, 60 requests/hour per IP). Set `GITHUB_TOKEN` (read-only) for 5,000 requests/hour and private repositories. It is only used on the server.

The same run is available from the command line: `POST /api/review` streams it as Server-Sent Events, one `RunEvent` per frame (`id: <seq>`, `event: <type>`, `data: <json>`; schemas in `src/core/events.ts`), ending with `event: done` (or `event: error` if the run fails):

```bash
curl -N -X POST http://localhost:3000/api/review -H 'content-type: application/json' -d '{"url":"https://github.com/lawry98/codereview-ai/pull/1"}'
```

Invalid input, an oversized body, exhausted free-run credits and configuration errors are answered with `400`/`413`/`429`/`500` JSON (`{ "error": string }`) before anything streams. A run on the server's key uses one free-run credit when it starts, from the same budget as snippet reviews; add `"byok": { "provider": "anthropic", "apiKey": "..." }` to the body to run on your own key instead. The `X-Share-Id` response header carries the run's share id. Hosting needs (5-minute requests, unbuffered streaming, `GITHUB_TOKEN`) are in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md#github-pr-reviews-apireview).

> **No AI key? The run is simulated.** Without `ANTHROPIC_API_KEY` or `OPENAI_API_KEY`, the Mock provider's deterministic agent still fetches the real pull request from GitHub and calls the same tools (the diff or file list, up to 3 file reads, up to 5 findings, `finish`), but its findings come from simple pattern checks, not an AI. These runs are labelled **Simulated**: the `done` event has `"simulated": true` and the summary starts with "Simulated review".

## Multi-agent review and verification

A pull request (or repository, or demo example) can also be reviewed by a small team of agents instead of one. Multi-agent mode is **opt-in**; the default stays the single agent described above.

- **Specialists.** Four specialists run in parallel, each the same agent loop with the same read-only tools and a fixed focus: **Security** (`security`), **Correctness** (`bug`), **Performance** (`performance`) and **Maintainability** (`best_practice`, `refactoring`). They share one file-read budget and one findings cap. On the timeline each specialist gets its own lane, and each finding card names the specialist that reported it.
- **Merge.** When all specialists have finished, one deterministic rule removes duplicates: findings are walked by severity (critical, warning, info), then id, and a finding is a duplicate of an already kept one when it is in the same file, its lines overlap the kept finding's lines widened by 1 line on each side, and the categories are compatible. Each duplicate gets a `verdict` event ("Duplicate of fN ..."), a **Merged into fN** badge and a place under **Dropped findings**.
- **Verifier.** Every merged finding is then re-checked by one structured model call (no tools) that sees the finding, a numbered excerpt of the cited lines with 20 lines of context on each side (at most 8,000 characters) and, for a pull request, the matching diff hunk, all fenced as untrusted data. It answers `kept` or `dropped` with a reason (badges **Verified** and **Dropped by verifier**); dropped findings leave the result and are listed apart with the verifier's reason. The verifier fails open: if it gives no usable answer (time or tokens used up, invalid output, provider error), the finding is kept and marked **Not verified**. Every reported finding ends with exactly one verdict.
- **Sandbox proofs.** When the server has a sandbox, a few kept findings may then get a test run in it (see [Sandbox proofs](#sandbox-proofs)).
- **Same per-run limits.** A multi-agent run has the same hard limits as a single-agent run for tokens, wall time, file reads and findings (they are per run, not per agent); turns and tool calls are limited per agent loop. The specialists together get three quarters of the run's token limit and stop at a little over half of its wall time; the verifier and the prover share what is left. A run on the server's key uses one free-run credit in either mode.
- **The result.** The `done` event carries `"mode": "multi-agent"` and `sandbox` (`"off"`, `"docker"` or `"vercel"`); its summary counts what the specialists reported, what was merged and what the verifier kept and dropped, and the score is computed from the kept findings.

**How to turn it on.**

- **Home page:** the **Multi-agent review** switch (in **Try an example** and **GitHub PR or repo**; off by default, never saved) applies to the next live run, from a URL, an example chip or a gallery **Run live**. Replays are unaffected.
- **API:** add `"mode": "multi-agent"` to the `POST /api/review` body (`"single-agent"` or no `mode` gives the single agent):

  ```bash
  curl -N -X POST http://localhost:3000/api/review -H 'content-type: application/json' -d '{"demo":"js-jwt-decode","mode":"multi-agent"}'
  ```

- **Evals:** `npm run eval -- --mode multi-agent` (see [Evals](#evals)).
- **Recordings:** `npm run record` records multi-agent runs by default (see [Recordings](#recordings)).

**What is and is not known.** Multi-agent mode does more work per run by design (four focused reviews plus a check of every finding), so expect it to take longer than a single-agent run. Whether it finds more real bugs, flags less correct code or costs more per review has **not been measured**: no live eval has been run in either mode yet, so there are no numbers, and whether to make it the default is decided only after live evals of both modes. In this build the multi-agent path has run only on the Mock provider: Mock specialists run the Mock agent's pattern checks for their own categories, the Mock verifier is a simple heuristic re-check, and such runs are labelled **Simulated** (their summary starts with "Simulated multi-agent review").

## Sandbox proofs

In a multi-agent run on a server that has a sandbox, the reviewer can try to prove a finding by running a test.

- **Which findings.** At most 2 kept findings per run, `critical` or `warning`, in a JavaScript (`.js`, `.mjs`, `.cjs`), TypeScript (`.ts`, `.mts`, `.cts`) or Python (`.py`) file (not JSX/TSX).
- **Flow.** A prover model call sees the finding and the relevant files (fenced as untrusted data) and either declines or writes a new test file plus optional find/replace edits that fix the bug. The test runs in a fresh sandbox holding the finding's file, the pull request's changed files and the root manifests: `node --test` for JavaScript, `node --experimental-strip-types --test` for TypeScript, `python -m unittest -v` for Python. If the test fails, the edits are applied and the test runs again. The timeline shows a proof card per tested finding with the test, both outputs (truncated and redacted, shown as plain text) and a status: **Proven** (the test failed before the fix and passed after it), **Reproduced, fix not verified**, **Fix failed**, **Not reproduced** or **Inconclusive** (killed, timed out or a sandbox error). A declined or skipped proof shows no card, and a proof never fails the review.
- **Limits.** Tests may use only the standard library and the built-in test runners (nothing is installed, and there is no network). Each sandbox gets 1 CPU, 512 MB of memory, 128 processes, 30 seconds per command, 180 seconds in total, 64 KiB of output and a workspace of at most 60 files and 1 MB (Vercel Sandbox cannot set the memory, process or disk limits; its VM's own limits apply). The prover and the verifier share the run's remaining token pool and deadline, so a proof can be skipped when either is nearly used up.
- **Isolation.** Pull request code and model-written tests run only inside the sandbox, never on the server: no network, no secrets and no host environment variables in the sandbox, no host mounts, a non-root user where the provider allows it, and fixed commands chosen by the app (an argument list, never a shell string written by the model). Details per provider are in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md#sandbox-proofs).
- **Where proofs run.** Only in multi-agent `/api/review` runs. Evals and demo recordings never use a sandbox (`done.sandbox` is `"off"`), and the Mock prover always declines, so a simulated run never shows a proof card or test output.

**Providers.** `SANDBOX_PROVIDER` picks the sandbox; when none is available the feature turns itself off and runs carry on without proofs.

| `SANDBOX_PROVIDER` | Sandbox |
| --- | --- |
| `auto` (default, also when unset) | Docker when the app is not running on Vercel, the Docker daemon answers and both images (`node:22-alpine`, `python:3.12-alpine`) are present; otherwise off. On Vercel, `auto` means off. |
| `docker` | Self-hosted Docker through the `docker` CLI. The images must be pulled beforehand (`docker pull node:22-alpine` and `docker pull python:3.12-alpine`); the app never pulls them. |
| `vercel` | [Vercel Sandbox](https://vercel.com/docs/vercel-sandbox) (`@vercel/sandbox`). Opt-in only, because each sandbox is billed to your Vercel team. On Vercel it authenticates with the deployment's OIDC token; elsewhere it needs `VERCEL_TOKEN`, `VERCEL_ORG_ID` and `VERCEL_PROJECT_ID`. |
| `off` | No sandbox proofs. Any other value also turns them off, with a reason that names the variable. |

`GET /api/health` reports `"sandbox": { "available": true | false, "kind": "docker" | "vercel" | null }`. To check a machine:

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

On a machine without a running Docker daemon it prints `Sandbox: unavailable. Docker sandbox unavailable: Docker daemon not reachable.` and exits 2. `--smoke` needs no AI key and calls no model.

> **Not yet verified on real infrastructure.** In this build no Docker daemon and no Vercel credentials were available: both adapters, the smoke checks and the proof flow are tested only against fake runners, a fake SDK and fake sandboxes, and no real sandbox has been started. Treat sandbox proofs as unverified until `npm run sandbox:check -- --smoke` passes on your Docker host or Vercel team.

## GitHub App, MCP server and CLI

The same review engine is available outside the web app in three ways. **Status:** in this build all three have only been exercised with the Mock provider (simulated results) and recorded or hand-written GitHub fixture data. The App has not been registered on GitHub, no MCP client has connected yet, nothing is published on npm, and no run with a real AI key has been made; those steps are listed in `.orchestrator/FOLLOWUPS.md` (P5-F01 to P5-F06).

### GitHub App

Install it on your repositories and it posts **one `COMMENT` review per pull request head commit** (on `opened` and `synchronize`): findings on lines of the diff become inline comments, the rest go in the review body. It never approves or blocks a merge, never runs pull request code, and reviews in single-agent mode unless `GITHUB_APP_REVIEW_MODE=multi-agent`. Without an AI key its reviews are labelled **Simulated** (a banner in the body and `[Simulated]` on every comment). A per-installation daily cap (`GITHUB_APP_DAILY_LIMIT`, default 20) bounds spend.

Quick start: deploy this app, register a GitHub App by hand with the values in [`app.yml`](app.yml) (webhook `https://<your-deployment>/api/github/webhook`, permissions Contents read, Metadata read, Pull requests write, event Pull request), set `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY` and `GITHUB_APP_WEBHOOK_SECRET`, install the App on a repository and open a pull request. Full guide, security model and troubleshooting: **[docs/GITHUB_APP.md](docs/GITHUB_APP.md)**.

### MCP server

Three read-only tools for AI clients: `review_pr`, `review_repo` and `get_run`, each returning the structured run report (plus `shareId` / `shareUrl`).

- **Local (stdio):** build the bin from a clone (`npm ci && npm run build:bins`), then add it to your client, for example `claude mcp add codereview-ai -e ANTHROPIC_API_KEY=<your key> -- node /absolute/path/to/codereview-ai/dist/mcp-stdio.mjs`. Reviews run on your key; without one they are simulated.
- **Remote:** every deployment serves `https://<your-deployment>/api/mcp` (Streamable HTTP, stateless). Set `MCP_AUTH_TOKEN` (at least 32 characters) to require a Bearer token; without it the endpoint is open and each review call uses one demo credit.

Claude Desktop and Claude Code configuration, the remote endpoint, auth and output: **[docs/MCP.md](docs/MCP.md)**.

### CLI

```bash
npm ci && npm run build:bins
node dist/cli.mjs --demo js-jwt-decode                         # zero keys: simulated
node dist/cli.mjs https://github.com/<owner>/<repo>/pull/<n>    # a pull request
node dist/cli.mjs ./my-project --json --fail-on warning         # a local directory (whole tree)
```

stdout carries only the report (text, or one JSON document with `--json`); exit codes are `0` ok, `1` `--fail-on` met, `2` usage or configuration error, `3` run failed, `130` interrupted. A local review sends file contents to the chosen AI provider (common secret files are skipped; the Mock sends nothing anywhere). Flags, the JSON shape, local path rules and a GitHub Actions example: **[docs/CLI.md](docs/CLI.md)**.

## Tech Stack

| Layer      | Technology                                                        |
| ---------- | ----------------------------------------------------------------- |
| Framework  | [Next.js 16](https://nextjs.org/) (App Router), React 19          |
| Language   | TypeScript                                                        |
| Styling    | Tailwind CSS v4, [shadcn/ui](https://ui.shadcn.com/) (Radix UI)   |
| AI         | [Anthropic Claude API](https://docs.anthropic.com/) (`@anthropic-ai/sdk`) |
| GitHub     | GitHub REST API (`@octokit/rest`)                                 |
| Sandbox    | Docker CLI (self-hosted) or [Vercel Sandbox](https://vercel.com/docs/vercel-sandbox) (`@vercel/sandbox`), both optional |
| Editor     | `react-simple-code-editor` + `prism-react-renderer`               |
| Deployment | Vercel (or any Docker host)                                       |

## How It Works

```
Browser ──POST /api/analyze──▶ Next.js route ──▶ src/core review engine ──▶ LLM provider
   ▲                              │  validate input     │  structured output       (Anthropic / OpenAI / Mock)
   │                              │  use a credit       │  Zod validation + 1 repair retry
   └────── JSON review ◀──────────┴─────────────────────┘
```

1. The client sends `{ code, language }` to `/api/analyze`.
2. The route validates the input (non-empty, ≤ 10,000 characters, supported language) and uses one of the caller's free-run credits (unless the request brings its own key).
3. The framework-agnostic engine in `src/core/` (prompt in `src/core/review/prompt.ts`) asks the configured provider for a review through provider-native structured output.
4. The result is validated against a Zod schema (`src/core/review/schema.ts`, one repair retry on failure) and returned to the UI.

With no API key the app runs on a deterministic **Mock** provider; its results are marked `simulated: true` and badged "Simulated" in the UI. API keys never reach the browser: all provider calls happen server-side.

## Getting Started

### Prerequisites

- Node.js 20.9 or later for the web app; Node.js 22.18 or later for `npm run build`, which also builds the CLI and MCP bins with tsup
- Optional: an [Anthropic API key](https://console.anthropic.com/settings/keys) or OpenAI API key for real reviews (without one, reviews are simulated)

### Run locally

```bash
git clone https://github.com/lawry98/codereview-ai.git
cd codereview-ai
npm install
cp .env.example .env.local   # optional: add ANTHROPIC_API_KEY or OPENAI_API_KEY
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

### Environment variables

All variables are optional; with none set the app runs in simulated (Mock) mode.

| Variable                                             | Default        | Description                                                        |
| ---------------------------------------------------- | -------------- | ------------------------------------------------------------------ |
| `ANTHROPIC_API_KEY`                                  | —              | Enables the Anthropic provider (preferred when set).               |
| `OPENAI_API_KEY`                                     | —              | Enables the OpenAI provider.                                       |
| `AI_PROVIDER`                                        | auto           | Force `anthropic`, `openai` or `mock`.                             |
| `ANTHROPIC_MODEL` / `OPENAI_MODEL`                   | see `src/core/config.ts` | Override the model per provider.                         |
| `GITHUB_TOKEN`                                       | —              | GitHub API token for URL reviews (read-only; higher rate limit, private repos). Unset: anonymous, public repos only. |
| `RATE_LIMIT_PER_DAY`                                 | `3`            | Free live runs per visitor per UTC day on the server's key (examples, URL and snippet reviews combined); each IP gets 3x this. |
| `DEMO_DAILY_LIMIT`                                   | `30`           | Free live runs across all visitors per UTC day.                    |
| `DEMO_SIGNING_SECRET`                                | ephemeral      | HMAC key for the visitor cookie and IP hashes, at least 32 characters (`openssl rand -base64 48`). Unset: a random secret per server process, so cookies stop verifying after a restart. |
| `SHARE_TTL_DAYS`                                     | `30`           | Days a share link (`/r/<id>`) stays available (1-365).             |
| `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` | —             | Shared store for credits and share links; without them each instance keeps its own in memory (share links last at most 24 hours). |
| `EVAL_BUDGET_USD`                                    | `10`           | Hard spend cap in USD for `npm run eval -- --live` (read only by `npm run eval`, never by the app). Must be a number greater than 0; an invalid value exits 1. See [Evals](#evals). |
| `SANDBOX_PROVIDER`                                   | `auto`         | Sandbox for [sandbox proofs](#sandbox-proofs) in multi-agent runs: `auto` (Docker when available and not on Vercel), `docker`, `vercel` (billed to your Vercel team) or `off`. Any other value turns proofs off. |
| `VERCEL_TOKEN` / `VERCEL_ORG_ID` / `VERCEL_PROJECT_ID` | —            | Vercel Sandbox credentials, read only when `SANDBOX_PROVIDER=vercel` and the app is not running on Vercel (on Vercel the deployment's OIDC token is used). `VERCEL_TOKEN` is a secret and is redacted like the other keys. The same names are the deploy workflow's GitHub Actions secrets. |
| `GITHUB_APP_ID` / `GITHUB_APP_PRIVATE_KEY` / `GITHUB_APP_WEBHOOK_SECRET` | — | Turn on the [GitHub App](docs/GITHUB_APP.md) webhook when all three are set and valid (App ID, the App's RSA private key, multi-line or with `\n` escapes, and the webhook secret); otherwise `/api/github/webhook` answers `503`. The key and secret are redacted like the other keys. |
| `GITHUB_APP_REVIEW_MODE`                             | `single-agent` | Review mode of App reviews: `single-agent` or `multi-agent` (never with a sandbox). |
| `GITHUB_APP_DAILY_LIMIT`                             | `20`           | App review attempts per installation per UTC day. |
| `MCP_AUTH_TOKEN`                                     | —              | At least 32 characters: `/api/mcp` requires `Authorization: Bearer <token>` and uses no demo credits. Unset: open, one demo credit per review call. Shorter: `/api/mcp` answers `503`. See [docs/MCP.md](docs/MCP.md). |
| `PUBLIC_BASE_URL`                                    | request origin | Public base URL for the share links MCP tools return (`<base>/r/<id>`); http(s), no credentials, query or fragment. |

See [`.env.example`](.env.example) and [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for details. `GET /api/health` reports the active provider, model, store, whether output is simulated, the demo catalog (examples, recordings, simulated recordings), the credit caps, whether the signing secret is `configured` or `ephemeral`, the share TTL, whether multi-agent runs get a sandbox (`sandbox: { available, kind }`), whether the GitHub App is configured (`githubApp: { configured }`) and how `/api/mcp` authenticates (`mcp: { auth }`: `token`, `credits` or `misconfigured`). It never returns a secret value.

### Scripts

| Command             | Description                      |
| ------------------- | -------------------------------- |
| `npm run dev`       | Start the development server     |
| `npm run build`     | Create a production build (`next build`, then `npm run build:bins`) |
| `npm run build:bins` | Build the `codereview` and `codereview-mcp` bins into `dist/` and smoke-check them (see [docs/CLI.md](docs/CLI.md), [docs/MCP.md](docs/MCP.md)) |
| `npm start`         | Serve the production build       |
| `npm run lint`      | Run ESLint                       |
| `npm run typecheck` | Run the TypeScript compiler      |
| `npm test`          | Run the Vitest suite             |
| `npm run demo:catalog` | Rebuild the demo catalog from `demo/` (see [Demo examples](#demo-examples)) |
| `npm run record`    | Re-record the demo runs (see [Recordings](#recordings)) |
| `npm run eval`      | Run the eval suite: simulated (Mock) by default, `-- --live` for a real model (see [Evals](#evals)) |
| `npm run eval:index` | Rebuild the published eval index from `evals/results/` (see [Evals](#evals)) |
| `npm run sandbox:check` | Report which sandbox proofs would use here; `-- --smoke` also runs a fixed test in it (see [Sandbox proofs](#sandbox-proofs)) |

## Demo examples

Each example lives in `demo/examples/<slug>/`: `example.json` (gallery title and summary, languages, and the pull request title and description the reviewer sees), `answer-key.json` (the planted bugs: file, 1-based line range in the head version, category, severity, explanation and an exact evidence string), `base/` (the repository before the change), `head/` (only the files the pull request adds or modifies) and a generated `pr.diff`. Answer keys are used by the gallery and the evals only; they never reach a model, a run event or a recording.

`npm run demo:catalog` builds and checks every example, writes each `pr.diff` and regenerates `src/core/demo/catalog.generated.json`, the catalog bundled with the app (no filesystem access at runtime). A test fails when the committed catalog or a `pr.diff` is out of date.

To add an example: create the directory as above (3-6 small base files, no hints in code or PR text, no credential-shaped strings), run `npm run demo:catalog`, check that every answer-key range points at the planted lines in the generated `pr.diff`, then commit the example, its `pr.diff` and the catalog together. The full format and authoring rules are in [demo/README.md](demo/README.md).

## Recordings

`demo/recordings/<slug>.json` is the bundled recorded run of each example (id `demo-<slug>`, replayed by **Watch recorded run** and at `/r/demo-<slug>`).

- `npm run record` re-records every example with the Mock provider: no key, no network, no cost. These recordings have `"simulated": true` and are labelled **Simulated**. Add `-- --slug <slug>` (repeatable) to record only some examples.
- Recordings are **multi-agent** runs by default; `-- --mode single-agent` records the single agent instead. A recording never uses a sandbox (`done.sandbox` is `"off"`), so it never contains a proof.
- `npm run record -- --live` records with the configured provider (`ANTHROPIC_API_KEY` or `OPENAI_API_KEY`; it exits with an error if only the Mock is available). **It spends real tokens**, capped by a spend guard: `--max-tokens <n>` (default 600,000 tokens across all runs); examples left once the cap is reached are skipped. Behind an HTTPS proxy, prefix it with `NODE_USE_ENV_PROXY=1`.

Both regenerate the catalog afterwards. Every recording is sanitized of keys and tokens before it is written.

## Evals

A fixed benchmark measures how well the review agent finds planted bugs without flagging correct code, in single-agent or [multi-agent](#multi-agent-review-and-verification) mode. The `/evals` page shows the published results, the suite and the methodology.

**Results: pending.** No live run has been committed yet, in either mode, so there are no measured numbers. Numbers appear here and on `/evals` only from a live results file committed under `evals/results/`. `npm run eval` without `--live` is a simulated Mock run: it measures no AI model and is never published.

| Config | Precision | Recall | F1 | Clean cases with false positives | Cost per review | Latency p50 / p95 | Results file |
| ------ | --------- | ------ | -- | -------------------------------- | --------------- | ----------------- | ------------ |
| pending (single-agent) | pending | pending | pending | pending | pending | pending | none yet |
| pending (multi-agent) | pending | pending | pending | pending | pending | pending | none yet |

**What is measured.** The suite has 40 cases: the 6 [demo examples](#demo-examples), reused in place, and 34 cases in `evals/cases/<id>/` in the same format. 12 cases are clean (no planted bugs; each is a decoy that looks like a classic bug but is correct), so flagging correct code costs precision. The other 28 carry 41 planted bugs (bug 18, security 10, performance 8, best_practice 5) across 10 languages. Each case is reviewed by the unchanged agent exactly like a demo pull request, one case at a time with the product's run limits; answer keys, case ids and summaries never reach the model. Layout, authoring rules and the results format: [evals/README.md](evals/README.md).

**Matching rule.** A finding matches a planted bug when it names the same file, its lines (`line` to `endLine`) overlap the bug's line range widened by 3 lines on each side, and its category is compatible (equal, `bug` with `security`, `performance` or `best_practice`, or `best_practice` with `refactoring`). Bugs and findings are paired one to one (a maximum matching): matched bugs are true positives and unmatched bugs are misses. An unmatched finding is a false positive, unless it falls in one of the answer key's neutral zones (within 3 lines, with a category the zone lists), where it counts as neither. Severity is not part of matching; recall is also reported per severity.

**Metrics.** Precision, recall and F1, micro-averaged over the cases that ran (a review that fails counts its bugs as misses; cases skipped by the budget or Ctrl-C are excluded and the run is marked partial); false positives on the clean cases; cost per review (metered spend per review, priced from the one table in `src/core/llm/pricing.ts`); latency per review (p50 and p95); recall per category and per severity.

**How to run.**

```bash
npm run eval                                          # simulated: Mock provider, no key, no cost, written to evals/local/
npm run eval -- --case ts-sql-injection --case clean-ts-leave-weekdays   # only these cases (a subset, never published)
npm run eval -- --mode multi-agent                    # simulated, multi-agent: 4 specialists, merge, verifier (no sandbox)
ANTHROPIC_API_KEY=sk-ant-... EVAL_BUDGET_USD=10 npm run eval -- --live   # a real model: spends real tokens
npm run eval:index                                    # rebuild the published index from evals/results/
npm run eval -- --help                                # usage
```

- Without `--live` the deterministic Mock provider runs. Its output says `SIMULATED` on the first and the last line, is not a measurement of any AI model, goes only to the gitignored `evals/local/` and is never published.
- `--live` uses the configured provider (`ANTHROPIC_API_KEY` or `OPENAI_API_KEY`; `AI_PROVIDER`, `ANTHROPIC_MODEL` and `OPENAI_MODEL` apply) and **spends real tokens**. It refuses to start, before any model call, without a key or for a model that has no row in the price table. Behind an HTTPS proxy, prefix it with `NODE_USE_ENV_PROXY=1`.
- `--mode single-agent` (the default) reviews each case with one agent loop; `--mode multi-agent` uses the four specialists, the merge and the verifier, always without a sandbox. A run has one mode; an unknown, repeated or missing `--mode` value exits 1 before anything runs. Multi-agent summaries add a `verifier:` line (findings reported, merged as duplicates and dropped by the verifier, and the scores before the verifier), and the results file records the same under `totals.verification`.
- `EVAL_BUDGET_USD` (default 10) is a hard cap: a model call that could pass it is not made, the rest of the suite is skipped and the results are written as partial. An invalid value exits 1 before anything runs. The first Ctrl-C does the same (partial results); a second one quits at once without writing.
- Exit codes: `0` complete; `1` usage or configuration error (nothing is run), or the results file or the index could not be written; `2` stopped early by the budget or Ctrl-C (partial results written).

**Where results go.** Simulated runs and `--case` subsets go to `evals/local/` (gitignored). A live run of the full suite goes to `evals/results/<YYYY-MM-DD>-<mode>-<provider>-<model>.json` (`<mode>` is `single-agent` or `multi-agent`; `-2`, `-3`, ... for another run the same day; files are never overwritten), and the command then rebuilds `src/core/evals/published.generated.json`, the index the static `/evals` page reads (the newest complete result per configuration, or the newest partial one if none is complete; the mode is part of the configuration, so `/evals` shows single-agent and multi-agent results of the same model side by side). Live results files are committed together with the index; `npm run eval:index` rebuilds the index by hand, and a test fails when the committed index is stale. Until a live results file is committed, `/evals` shows "No results yet".

## Deployment

The quickest path is **Vercel**: import the repo, optionally add `ANTHROPIC_API_KEY` (without it the deploy runs in simulated mode), and deploy. Every push to `master` then ships to production, and every pull request gets its own preview URL.

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Flawry98%2Fcodereview-ai&env=ANTHROPIC_API_KEY&envDescription=Anthropic%20API%20key%20used%20for%20code%20reviews&envLink=https%3A%2F%2Fconsole.anthropic.com%2Fsettings%2Fkeys)

A production `Dockerfile` is also included for Render, Railway, Fly.io, Google Cloud Run, or any container host:

```bash
docker build -t codereview-ai .
docker run -p 3000:3000 -e ANTHROPIC_API_KEY=sk-ant-... codereview-ai   # omit the key for simulated mode
```

See **[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)** for step-by-step instructions, cost controls, and production notes.

## API

### `POST /api/analyze`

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
      "issue": "…",
      "suggestion": "…",
      "fixedCode": "…"
    }
  ],
  "improvedCode": null,
  "simulated": false,
  "provider": "anthropic",
  "model": "claude-opus-5-5",
  "rateLimit": { "remaining": 2, "limit": 3 }
}
```

`category` is one of `bug`, `security`, `performance`, `best_practice`, `refactoring`. `simulated: true` means the Mock provider produced the result.

**Errors:** `400` invalid input · `413` request body too large · `415` not JSON · `429` free-run credits used up (`code: "credits_exhausted"`) · `503` AI service busy · `500` upstream or parsing failure. Every error body has the shape `{ "error": string }`.

### `POST /api/review`

Request `{ "url": "https://github.com/owner/repo/pull/123" }` or `{ "demo": "<slug>" }`, optionally with `byok` and `mode`; the response is an SSE stream of run events. See [Review a GitHub PR](#review-a-github-pr).

- `mode`: `"single-agent"` (the default, also when absent or `null`) or `"multi-agent"` (exact spelling). Any other value is answered with `400` `{ "error": "Choose a review mode: single-agent or multi-agent." }` before anything streams, and uses no credit. Both modes use one free-run credit on the server's key (none with `byok`).
- Multi-agent streams add `agent` (the specialist's id) to each specialist's `step_started` events (their step ids start with `<specialist>/`), `verdict` events (`decision`, `stage`: `merge` or `verify`, `reason`) and, when the server has a sandbox, `sandbox_result` events (`phase`: `repro` or `fix`, exit code, output, test); their `done` event adds `mode` and `sandbox`. A single-agent stream has none of these. Schemas: `src/core/events.ts`.

### `GET /api/runs/<id>`

A saved run (or `demo-<slug>` for a bundled recording) as JSON, for replays; `404` when unknown or expired. The page `/r/<id>` shows and replays the same run.

## Project Structure

```
src/
├── app/
│   ├── api/analyze/route.ts   # Snippet review endpoint (validation, demo credits, BYOK, calls src/core)
│   ├── api/review/route.ts    # GitHub PR/repo review: streams the agent run over SSE
│   ├── api/health/route.ts    # Health check (modes, demo catalog, credit caps, share TTL; no secrets)
│   ├── api/runs/[id]/route.ts # A saved or bundled run as JSON, for replays and share links
│   ├── api/github/webhook/route.ts # GitHub App webhook: verify, acknowledge, review after the response
│   ├── api/mcp/route.ts       # Remote MCP endpoint (Streamable HTTP, stateless)
│   ├── layout.tsx             # Root layout, metadata, navbar/footer
│   ├── page.tsx               # Home page: Try an example (default), GitHub URL and Paste code modes
│   ├── r/[id]/page.tsx        # Share page: summary and replay of one run
│   ├── evals/page.tsx         # Eval results, benchmark and methodology (static, from the published index)
│   └── globals.css            # Theme tokens and editor styles
├── components/
│   ├── ui/                    # shadcn/ui primitives
│   ├── CodeEditor.tsx         # Syntax-highlighted editor
│   ├── AnalysisResults.tsx    # Score, categories, improved code
│   ├── CategoryCard.tsx       # Collapsible feedback category
│   ├── ReviewTargetForm.tsx   # GitHub URL input, validation, example chips
│   ├── RunTimeline.tsx        # Live timeline of an agent run's events (specialist lanes, verdicts in multi-agent runs)
│   ├── SandboxProof.tsx       # Sandbox proof card: test, outputs and proof status
│   └── …
├── core/                      # Framework-agnostic review engine (no Next.js imports)
│   ├── agent/                 # Review agent: tools, loop with hard limits, reviewTarget(); multi-agent specialists, merge, verifier
│   ├── sandbox/               # Sandbox proofs: Docker and Vercel Sandbox adapters, detection, prover flow, sandbox:check
│   ├── github/                # GitHub URL parsing, Octokit client, GitHub code source; App webhook, tokens, review builder and poster
│   ├── llm/                   # LLMProvider interface + Anthropic, OpenAI, Mock adapters, price table
│   ├── review/                # Review schema, prompt, reviewCode()
│   ├── source/                # CodeSource interface, path guards, in-memory and local-directory sources, search
│   ├── store/                 # Key-value store (memory, Upstash)
│   ├── demo/                  # Demo example format, builder and bundled catalog
│   ├── runs/                  # Run recordings, sanitizing, replay pacing, share links
│   ├── evals/                 # Eval suite: case loader, matching and scoring, budget guard, runner, results, published index
│   ├── credits.ts, byok.ts    # Demo credits (visitor/IP/global caps) and bring-your-own-key
│   ├── config.ts, events.ts, errors.ts
│   └── index.ts               # Public API
├── mcp/                       # MCP server (review_pr, review_repo, get_run) and the stdio bin
├── cli/                       # The codereview command line
├── lib/                       # UI helpers, SSE encoding/parsing (sse.ts), useReviewRun hook, category labels
└── types/index.ts             # UI types and constants (derived from core)
```

## Roadmap

- [ ] User accounts (OAuth) with higher limits
- [ ] Saved review history
- [x] Shareable review links
- [x] Shared rate-limit store (Upstash Redis) for multi-instance deployments
- [x] Streaming agent runs (live timeline over SSE)
- [x] Multi-agent review with a verifier (opt-in)
- [x] Sandbox proofs on Docker or Vercel Sandbox (built and tested against fakes; not yet verified on real infrastructure)
- [ ] Live evals of both review modes, then a decision on the default mode
- [ ] Live multi-agent demo recordings (the bundled ones are simulated)
- [ ] Sandbox images pinned by digest
- [x] GitHub App, MCP server and CLI (built and tested with the Mock provider and fixture data; not yet run live)
- [ ] Register the GitHub App and publish the CLI / MCP server (npm, MCP Registry, GitHub Marketplace)

## License

[MIT](LICENSE)
