# CodeReview AI

[![CI](https://github.com/lawry98/codereview-ai/actions/workflows/ci.yml/badge.svg)](https://github.com/lawry98/codereview-ai/actions/workflows/ci.yml)
![Next.js](https://img.shields.io/badge/Next.js-16-black?logo=next.js)
![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white)
![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)

An agentic code reviewer: tool-using AI agents read a pull request, report findings you can watch arrive live, and a
verifier re-checks each one, all on one engine shared by a web app, a CLI, an MCP server and a GitHub App.

![Simulated replay of a bundled Mock recording: findings appear in a list and under the lines of code they are about while four specialists review a TypeScript pull request, then duplicates are merged and each finding is verified](docs/demo.gif)

*Simulated replay of a bundled recording (`demo-ts-sql-injection`, Mock provider, no AI model was called): four
specialists review the pull request in parallel, their findings land in the diff, then duplicates are merged and each
finding is verified. Regenerate it with `npm run demo:gif`; the silent footage it comes from is in
[`docs/video/`](docs/video/).*

## Status

- **Mock provider only so far.** Every run (web app, CLI, MCP server, GitHub App, evals, recordings) has used the
  deterministic Mock provider, on bundled examples or recorded and hand-written GitHub fixtures. No run with a real AI
  key has been made. Mock output is always labelled **Simulated**.
- **Bundled recordings are simulated**, and so are the GIF and footage above, which replay them.
- **Evals are pending**: no live run has been committed, so there are no measured numbers.
- **Deploys go through Vercel's Git integration** (every push to `master`), but no live run with a real AI key has
  been checked there yet. **The GitHub App is not registered**, no MCP client has
  connected yet, and **nothing is published** (npm, MCP Registry, GitHub Marketplace).
- **Accounts are tested only against fakes**: nobody has signed in through the real GitHub, and nothing has been posted
  there. They are off until you set them up; the [first tests](docs/GITHUB_APP.md#first-tests) are listed.
- **Sandbox proofs are tested only against fakes**: no Docker daemon or Vercel credentials were available.
- The live checks that remain, with exact steps, are listed in [`.orchestrator/FOLLOWUPS.md`](.orchestrator/FOLLOWUPS.md).

## What it does

- Reviews a GitHub pull request or repository, a bundled demo pull request, a local directory (CLI) or a pasted
  snippet, and returns findings in five categories (bugs, security, performance, best practices, refactoring), each
  with a short title, a severity, a file and line, a suggestion and a fix, plus a 1-10 score.
- A tool-using agent reads the diff, lists, reads and searches files, and reports findings; it only reads, under hard
  per-run limits (turns, tool calls, tokens, time, file reads).
- Streams every step, tool call and finding to the review page as it happens (Server-Sent Events); **Stop** keeps what
  was found.
- Lists findings by severity and shows each one where it is: under its lines in a pull request's diff or a snippet, by
  file with a link to the lines on GitHub for a repository.
- **Multi-agent mode (opt-in):** Security, Correctness, Performance and Maintainability specialists review in
  parallel, duplicates are merged, and a verifier keeps or drops each finding with a reason.
- **Sandbox proofs (when the server has a sandbox):** a model-written failing test and a fix run in Docker or Vercel
  Sandbox with no network and no secrets.
- **Demo examples:** six pull requests with planted bugs (TypeScript, Python, Go, JavaScript, React, Java), with answer
  keys and bundled recordings you can replay with no key and no credits.
- **Share links** (`/r/<id>`) open any saved run on its result and can replay it step by step. A finished review takes
  that address, so a reload keeps it.
- **Accounts (optional, sign-in with GitHub):** a history of your reviews with figures over time, reviews started from
  your pull requests, private notes and Resolve or Dismiss on findings, and chosen findings posted to the pull request
  in your name after a preview of the exact text.
- **Private repositories** are for the CLI, the local MCP server and the GitHub App. The website and the hosted MCP
  endpoint refuse them, because anyone can call those and the server's `GITHUB_TOKEN` may read private code.
- **Free-run credits and bring-your-own-key** keep a public demo's spend capped.
- **Four surfaces, one engine:** web app, `codereview` CLI, MCP server (stdio and remote) and a GitHub App that posts
  one review per pull request head commit.
- **A 40-case benchmark** (12 clean cases, 41 planted bugs, 10 languages) in either mode; results pending.

What an account adds, the history of reviews and the last look before something is posted:

![Simulated: the reviews of a made-up account, with figures, findings per week by severity, and the list](docs/images/reviews.png)

![Simulated: the exact text of a finding before a made-up account posts it to a pull request, over the review it comes from](docs/images/post-to-pull-request.png)

*Simulated: a made-up account, made-up repositories and Mock reviews, on a fake GitHub.*

## Architecture

```mermaid
flowchart TD
  subgraph surfaces["Surfaces (thin adapters)"]
    web["Web UI: POST /api/review, replays at /r/:id"]
    cli["CLI: codereview"]
    mcp["MCP server: stdio bin and POST /api/mcp"]
    ghapp["GitHub App: POST /api/github/webhook"]
  end
  llmIn["LLMProvider: Anthropic, OpenAI or Mock"]
  srcIn["CodeSource: GitHub, demo example or local directory"]
  subgraph engine["src/core engine"]
    entry["reviewTarget / reviewSource"]
    single["Single agent: one read-only tool loop"]
    multi["Multi-agent: 4 specialists in parallel"]
    merge["Merge: drop duplicates"]
    verifier["Verifier: keep or drop each finding"]
    proofs["Optional sandbox proofs: Docker or Vercel Sandbox"]
  end
  events[["Typed RunEvent stream"]]
  subgraph consumers["Consumers"]
    timeline["Review page (SSE)"]
    recordings["Recordings and replays"]
    share["Share links /r/:id"]
    evals["Evals and the /evals page"]
    report["RunReport: CLI output, MCP result, GitHub App review"]
  end
  store[("KeyValueStore: memory or Upstash (credits, share links, App claims, accounts)")]
  web --> entry
  cli --> entry
  mcp --> entry
  ghapp --> entry
  llmIn --> entry
  srcIn --> entry
  entry -->|"single-agent (default)"| single
  entry -->|"multi-agent"| multi
  multi --> merge
  merge --> verifier
  verifier -.->|"if a sandbox is available"| proofs
  single --> events
  verifier --> events
  proofs --> events
  events --> timeline
  events --> recordings
  events --> share
  events --> evals
  events --> report
  share --> store
```

- **One engine.** Every surface validates its input and calls `reviewTarget` or `reviewSource` in `src/core`; none drives the agents itself.
- **One event stream.** Every step emits typed `RunEvent`s (`src/core/events.ts`); the review page, recordings, share links, evals and `RunReport` all read it.
- **Untrusted input is fenced.** Code, diffs, file names and PR text reach a model only inside untrusted-data fences.
- **Agents are read-only;** PR code and model-written tests run only inside a sandbox.
- **Two things write to GitHub,** and only as comments, never an approval: the GitHub App, one review per pull request
  head commit, and a signed-in person who has seen the exact text and pressed **Post**.

## Evals

**Results: pending.** No live run has been committed yet, in either mode, so there are no measured numbers.

| Config | Precision | Recall | F1 | Clean cases with false positives | Cost per review | Latency p50 / p95 | Results file |
| ------ | --------- | ------ | -- | -------------------------------- | --------------- | ----------------- | ------------ |
| pending (single-agent) | pending | pending | pending | pending | pending | pending | none yet |
| pending (multi-agent) | pending | pending | pending | pending | pending | pending | none yet |

The suite has 40 cases (the 6 demo examples and 34 in `evals/cases/`): 12 are clean decoys that look buggy but are
correct, and 28 carry 41 planted bugs across 10 languages. The unchanged agent reviews each case with the product's run
limits; answer keys never reach the model. A finding matches a planted bug when it names the same file, lies within 3
lines of the bug's range and has a compatible category; results give precision, recall, F1, false positives on clean
cases, cost per review and latency. Numbers come only from a committed live run (`npm run eval -- --live`), shown here
and on the app's `/evals` page; `npm run eval` alone is a simulated Mock run, never published. Method, matching rule and
how to run it: [evals/README.md](evals/README.md#running-the-suite).

## Quick start

Node.js 20.9 or later runs the web app; `npm run build` (which also builds the CLI and MCP bins) needs 22.18 or later.

### Web app

```bash
git clone https://github.com/lawry98/codereview-ai.git && cd codereview-ai
npm ci
npm run dev                  # http://localhost:3000
```

Pick one of the example pull requests and press **Watch the recorded review**. Without a key everything is **Simulated**; put
`ANTHROPIC_API_KEY` or `OPENAI_API_KEY` in `.env.local` for real reviews. Guide and HTTP API: [docs/WEB_APP.md](docs/WEB_APP.md).

### CLI

```bash
npm run build                # next build, then the dist/cli.mjs and dist/mcp-stdio.mjs bins
node dist/cli.mjs --demo ts-sql-injection --provider mock
node dist/cli.mjs https://github.com/<owner>/<repo>/pull/<n> --fail-on warning
```

Exit codes: `0` ok, `1` `--fail-on` met, `2` usage or configuration error, `3` run failed, `130` interrupted. Flags,
JSON output, local directories and a GitHub Actions example: [docs/CLI.md](docs/CLI.md).

### MCP server

```bash
npm run build:bins
claude mcp add codereview-ai -e ANTHROPIC_API_KEY=<your key> -- node /absolute/path/to/codereview-ai/dist/mcp-stdio.mjs
claude mcp add --transport http codereview-ai https://<your-deployment>/api/mcp --header "Authorization: Bearer <token>"
```

Tools: `review_pr`, `review_repo`, `get_run`. The first command is local (stdio, your key; simulated without one), the
second the remote endpoint every deployment serves. Setup, auth and output: [docs/MCP.md](docs/MCP.md).

### GitHub App

Once installed, it reviews every new and updated pull request in the chosen repositories, private ones included, and
comments there by itself. Needs a public deployment. Register an App by hand with the values in [`app.yml`](app.yml)
(webhook `https://<your-deployment>/api/github/webhook`), set `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY` and
`GITHUB_APP_WEBHOOK_SECRET`, install it on a repository and open a pull request. It is not registered anywhere yet.
Guide, security model and troubleshooting: [docs/GITHUB_APP.md](docs/GITHUB_APP.md). The same App can let people [sign
in to the website](docs/GITHUB_APP.md#sign-in-for-the-web-app).

### Deploy your own

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Flawry98%2Fcodereview-ai&env=ANTHROPIC_API_KEY&envDescription=Anthropic%20API%20key%20used%20for%20code%20reviews&envLink=https%3A%2F%2Fconsole.anthropic.com%2Fsettings%2Fkeys)

Import the repo on Vercel (optionally with `ANTHROPIC_API_KEY`; without it the deploy runs in simulated mode), or run
the included `Dockerfile` on Render, Railway, Fly.io, Google Cloud Run or any container host
(`docker build -t codereview-ai . && docker run -p 3000:3000 codereview-ai`, plus `-e ANTHROPIC_API_KEY=...` for real
reviews). Step-by-step instructions, cost controls and a production checklist: [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## Configuration

Zero keys works: with no variables set, every surface runs on the Mock provider and labels its output **Simulated**.
The main variables (all optional):

| Variable | Effect |
| --- | --- |
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `AI_PROVIDER` | Real reviews; unset `AI_PROVIDER` picks the provider whose key is set, else Mock. |
| `GITHUB_TOKEN` | Read-only GitHub token: a higher rate limit, and private repositories in the CLI and the local MCP server. |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | Shared store for credits, share links and accounts (otherwise per-instance memory). |
| `DEMO_SIGNING_SECRET`, `RATE_LIMIT_PER_DAY`, `DEMO_DAILY_LIMIT` | Free-run credit cookie signing and caps. |
| `SANDBOX_PROVIDER` | `auto`, `docker`, `vercel` or `off` for sandbox proofs. |
| `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_APP_WEBHOOK_SECRET` | Turn on the GitHub App webhook. |
| `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `SESSION_SECRET` | Turn on accounts; in production with `PUBLIC_BASE_URL` and Upstash. |
| `MCP_AUTH_TOKEN` | Bearer token for `/api/mcp` (unset: open, one demo credit per review call). |

Every variable, with defaults: [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md#environment-variables) and
[`.env.example`](.env.example). Two more are read only by scripts: `EVAL_BUDGET_USD`, the spend cap of
`npm run eval -- --live` ([evals/README.md](evals/README.md#running-the-suite)), and `NODE_USE_ENV_PROXY=1`, needed
in front of live scripts behind an HTTPS proxy. `GET /api/health` reports the active modes and never a secret.

## Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Start the development server |
| `npm run build` | Production build: `next build`, then `npm run build:bins` |
| `npm run build:bins` | Build the `codereview` and `codereview-mcp` bins into `dist/` and smoke-check them |
| `npm start` | Serve the production build |
| `npm run lint` / `npm run typecheck` | ESLint / the TypeScript compiler |
| `npm test` / `npm run test:watch` | The Vitest suite, once or in watch mode |
| `npm run e2e` / `npm run e2e:serve` | The app in Chromium against a fake GitHub / that server alone, for a look by hand. Needs a preinstalled Playwright; not in CI ([docs/WEB_APP.md](docs/WEB_APP.md#run-locally)) |
| `npm run demo:catalog` | Rebuild the demo catalog from `demo/` ([demo/README.md](demo/README.md#adding-an-example)) |
| `npm run record` | Re-record the demo runs ([demo/README.md](demo/README.md#recordings)) |
| `npm run eval` / `npm run eval:index` | Run the eval suite (simulated unless `-- --live`) / rebuild the published index ([evals/README.md](evals/README.md#running-the-suite)) |
| `npm run sandbox:check` | Which sandbox proofs would use here; `-- --smoke` also runs a fixed test ([docs/WEB_APP.md](docs/WEB_APP.md#sandbox-proofs)) |
| `npm run fixtures:github` | Re-record the GitHub API fixtures the tests replay (needs `GITHUB_TOKEN`) |
| `npm run demo:gif` | Regenerate `docs/demo.gif`, `docs/video/`, `docs/images/` and `docs/screenshot.png` with bundled recordings and made-up accounts; needs a preinstalled Playwright, OpenSSL and ffmpeg, and no credentials in the environment; never run in CI ([demo/README.md](demo/README.md#recordings)) |

## Docs

| Doc | What is in it |
| --- | --- |
| [docs/WEB_APP.md](docs/WEB_APP.md) | Web app guide: demo, credits, BYOK, share links, PR reviews, accounts, multi-agent mode, sandbox proofs, HTTP API |
| [docs/DESIGN_SYSTEM.md](docs/DESIGN_SYSTEM.md) | The interface: colours, type, components, code surfaces, motion, accessibility rules |
| [docs/UI_PROPOSALS.md](docs/UI_PROPOSALS.md) | What is still open on the interface: recording the demos with a real model, choices for the owner, known gaps |
| [docs/CLI.md](docs/CLI.md) | The `codereview` command line |
| [docs/MCP.md](docs/MCP.md) | The MCP server, local and remote |
| [docs/GITHUB_APP.md](docs/GITHUB_APP.md) | Registering, configuring and running the GitHub App, and sign-in for the website |
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | Every environment variable, hosting options, sandboxes, production checklist |
| [evals/README.md](evals/README.md) | The benchmark: cases, matching, metrics, running it, results files |
| [demo/README.md](demo/README.md) | Demo example format, authoring rules, recordings |
| [docs/WRITEUP.md](docs/WRITEUP.md) | The project story: problem, architecture, evaluation method, lessons |
| [docs/VIDEO_SCRIPT.md](docs/VIDEO_SCRIPT.md) | Script and shot list for a demo video |
| [docs/RESUME_BULLETS.md](docs/RESUME_BULLETS.md) | Resume bullets, with placeholders for pending results |

## Project structure

```
src/core/     framework-agnostic engine: agent (tools, loop, multi-agent, merge, verifier, RunReport), llm, source,
              github (client, App), sandbox, review, store, runs (recordings, share links), account, demo, evals
src/app/      Next.js pages (/, /r/[id], /evals, and for accounts /sign-in, /reviews, /pulls, /settings) and API routes
              (analyze, review, runs, credits, demo, health, mcp, github, auth, account)
src/components/, src/lib/   UI: start screen, review workspace, source pane, activity, evals, accounts; SSE client, view
              model, hooks, guard of the account API
src/cli/, src/mcp/          the codereview CLI and the MCP server (bundled into dist/ by tsup)
demo/         examples/<slug>/ (planted bugs, answer keys) and recordings/
evals/        cases/<id>/, results/ (live runs only)
scripts/      catalog, recordings, evals, sandbox check, fixtures, demo GIF; e2e/ (browser checks)
docs/         guides, demo.gif, video/, images/, screenshot.png
```

Full file tree: [docs/WEB_APP.md](docs/WEB_APP.md#project-structure).

## Roadmap

- [x] Accounts: sign-in with GitHub, review history, notes, posting (built and tested against fakes; not yet run live)
- [ ] Higher limits for signed-in people
- [x] Shareable review links
- [x] Shared rate-limit store (Upstash Redis) for multi-instance deployments
- [x] Streaming agent runs (live over SSE)
- [x] Multi-agent review with a verifier (opt-in)
- [x] Sandbox proofs on Docker or Vercel Sandbox (built and tested against fakes; not yet verified on real infrastructure)
- [ ] Live evals of both review modes, then a decision on the default mode
- [ ] Live multi-agent demo recordings (the bundled ones are simulated)
- [ ] Sandbox images pinned by digest
- [x] GitHub App, MCP server and CLI (built and tested with the Mock provider and fixture data; not yet run live)
- [ ] Register the GitHub App and publish the CLI / MCP server (npm, MCP Registry, GitHub Marketplace)

## License

[MIT](LICENSE)
