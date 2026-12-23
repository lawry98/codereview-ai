# CodeReview AI

[![CI](https://github.com/lawry98/codereview-ai/actions/workflows/ci.yml/badge.svg)](https://github.com/lawry98/codereview-ai/actions/workflows/ci.yml)
![Next.js](https://img.shields.io/badge/Next.js-16-black?logo=next.js)
![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white)
![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)

An AI-powered code reviewer. Give it a GitHub pull request or repository URL and a tool-using agent reviews the code while you watch, or paste a snippet and pick a language. Either way you get a structured review from Claude covering bugs, security vulnerabilities, performance, best practices, and refactoring opportunities, with an overall quality score and suggested fixes.

![CodeReview AI screenshot](docs/screenshot.png)

## Features

- **GitHub PR and repo reviews:** paste a pull request or repository URL and a tool-using agent reviews it while each step streams onto a live timeline (see [Review a GitHub PR](#review-a-github-pr)).
- **Structured reviews:** feedback is grouped into five categories (Bugs, Security, Performance, Best Practices, Refactoring), each item tagged `critical`, `warning`, or `info` with a line reference.
- **Overall score:** a 1–10 quality rating with a one-line summary.
- **Suggested fixes:** per-issue code snippets, plus a fully improved version of the code when changes are significant.
- **Syntax-highlighted editor:** for 12 languages, with a live line and character count.
- **One-click copy:** for any suggestion or the improved code.
- **Built-in rate limiting:** per-IP daily limit to keep API costs predictable.

**Supported languages:** JavaScript, TypeScript, Python, Java, C++, Go, Rust, C#, PHP, Ruby, Swift, Kotlin

## Review a GitHub PR

The home page opens in **GitHub PR or repo** mode. Paste a pull request or repository URL and press **Review**, or click the **Example PR** / **Example repo** chip to start a run on this repository in one click, then watch the review agent work: each step, tool call, tool result and finding streams onto a live timeline, followed by the summary and score. **Cancel** stops a run and keeps what it found so far. Snippet reviews are still there: switch to **Paste code**.

- **Input:** `https://github.com/owner/repo/pull/123` (also `/files` and `/commits`), `https://github.com/owner/repo`, `https://github.com/owner/repo/tree/<branch>`, or the shorthands `owner/repo` and `owner/repo#123`. Only `github.com` URLs are accepted; anything else gets a `400` before the run starts. A repository URL is reviewed at its default branch (or the given branch), without a diff.
- **Tools:** the agent reads the diff (`get_pr_diff`, pull requests only), explores the code (`list_files`, `read_file`, `search_code`), records each issue with `report_finding` (validated, and the file must exist) and ends with `finish`. It only reads: nothing is written to GitHub.
- **Hard limits per run:** 20 model turns, 60 tool calls, 400,000 tokens, 240 seconds and 200,000 bytes per file. A run that hits one ends with the findings so far, and its `done` event's `stopReason` names the limit. A file-read budget of 200 distinct files per run (rereads are free) caps GitHub requests; reads past it come back to the agent as errors and the run carries on with the files it already has.
- **GitHub access:** public repositories work without a token (anonymous API, 60 requests/hour per IP). Set `GITHUB_TOKEN` (read-only) for 5,000 requests/hour and private repositories. It is only used on the server.

The same run is available from the command line: `POST /api/review` streams it as Server-Sent Events, one `RunEvent` per frame (`id: <seq>`, `event: <type>`, `data: <json>`; schemas in `src/core/events.ts`), ending with `event: done` (or `event: error` if the run fails):

```bash
curl -N -X POST http://localhost:3000/api/review -H 'content-type: application/json' -d '{"url":"https://github.com/lawry98/codereview-ai/pull/1"}'
```

Invalid input, an oversized body, the daily limit and configuration errors are answered with `400`/`413`/`429`/`500` JSON (`{ "error": string }`) before anything streams. A run that ends with `done` counts toward the same daily limit as snippet reviews. Hosting needs (5-minute requests, unbuffered streaming, `GITHUB_TOKEN`) are in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md#github-pr-reviews-apireview).

> **No AI key? The run is simulated.** Without `ANTHROPIC_API_KEY` or `OPENAI_API_KEY`, the Mock provider's deterministic agent still fetches the real pull request from GitHub and calls the same tools (the diff or file list, up to 3 file reads, up to 5 findings, `finish`), but its findings come from simple pattern checks, not an AI. These runs are labelled **Simulated**: the `done` event has `"simulated": true` and the summary starts with "Simulated review".

## Tech Stack

| Layer      | Technology                                                        |
| ---------- | ----------------------------------------------------------------- |
| Framework  | [Next.js 16](https://nextjs.org/) (App Router), React 19          |
| Language   | TypeScript                                                        |
| Styling    | Tailwind CSS v4, [shadcn/ui](https://ui.shadcn.com/) (Radix UI)   |
| AI         | [Anthropic Claude API](https://docs.anthropic.com/) (`@anthropic-ai/sdk`) |
| GitHub     | GitHub REST API (`@octokit/rest`)                                 |
| Editor     | `react-simple-code-editor` + `prism-react-renderer`               |
| Deployment | Vercel (or any Docker host)                                       |

## How It Works

```
Browser ──POST /api/analyze──▶ Next.js route ──▶ src/core review engine ──▶ LLM provider
   ▲                              │  validate input     │  structured output       (Anthropic / OpenAI / Mock)
   │                              │  check rate limit   │  Zod validation + 1 repair retry
   └────── JSON review ◀──────────┴─────────────────────┘
```

1. The client sends `{ code, language }` to `/api/analyze`.
2. The route validates the input (non-empty, ≤ 10,000 characters, supported language) and checks the caller's daily limit.
3. The framework-agnostic engine in `src/core/` (prompt in `src/core/review/prompt.ts`) asks the configured provider for a review through provider-native structured output.
4. The result is validated against a Zod schema (`src/core/review/schema.ts`, one repair retry on failure) and returned to the UI. Only successful reviews count toward the limit.

With no API key the app runs on a deterministic **Mock** provider; its results are marked `simulated: true` and badged "Simulated" in the UI. API keys never reach the browser: all provider calls happen server-side.

## Getting Started

### Prerequisites

- Node.js 20.9 or later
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
| `RATE_LIMIT_PER_DAY`                                 | `3`            | Reviews allowed per IP address per day (snippet and URL reviews combined). |
| `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` | —             | Shared rate-limit store; without them each instance counts in memory. |

See [`.env.example`](.env.example) and [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for details. `GET /api/health` reports the active provider, model, store and whether output is simulated.

### Scripts

| Command             | Description                      |
| ------------------- | -------------------------------- |
| `npm run dev`       | Start the development server     |
| `npm run build`     | Create a production build        |
| `npm start`         | Serve the production build       |
| `npm run lint`      | Run ESLint                       |
| `npm run typecheck` | Run the TypeScript compiler      |
| `npm test`          | Run the Vitest suite             |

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

**Errors:** `400` invalid input · `413` request body too large · `429` daily limit reached · `503` AI service busy · `500` upstream or parsing failure. Every error body has the shape `{ "error": string }`.

### `POST /api/review`

Request `{ "url": "https://github.com/owner/repo/pull/123" }`; the response is an SSE stream of run events. See [Review a GitHub PR](#review-a-github-pr).

## Project Structure

```
src/
├── app/
│   ├── api/analyze/route.ts   # Review endpoint (validation, rate limit, calls src/core)
│   ├── api/review/route.ts    # GitHub PR/repo review: streams the agent run over SSE
│   ├── api/health/route.ts    # Health check (provider, model, store, simulated)
│   ├── layout.tsx             # Root layout, metadata, navbar/footer
│   ├── page.tsx               # Home page: GitHub URL mode (default) and Paste code mode
│   └── globals.css            # Theme tokens and editor styles
├── components/
│   ├── ui/                    # shadcn/ui primitives
│   ├── CodeEditor.tsx         # Syntax-highlighted editor
│   ├── AnalysisResults.tsx    # Score, categories, improved code
│   ├── CategoryCard.tsx       # Collapsible feedback category
│   ├── ReviewTargetForm.tsx   # GitHub URL input, validation, example chips
│   ├── RunTimeline.tsx        # Live timeline of an agent run's events
│   └── …
├── core/                      # Framework-agnostic review engine (no Next.js imports)
│   ├── agent/                 # Review agent: tools, loop with hard limits, reviewTarget()
│   ├── github/                # GitHub URL parsing, Octokit client, GitHub code source
│   ├── llm/                   # LLMProvider interface + Anthropic, OpenAI, Mock adapters
│   ├── review/                # Review schema, prompt, reviewCode()
│   ├── source/                # CodeSource interface, path guards, in-memory source, search
│   ├── store/                 # Key-value store (memory, Upstash)
│   ├── rate-limit.ts          # Store-backed per-IP daily limiter
│   ├── config.ts, events.ts, errors.ts
│   └── index.ts               # Public API
├── lib/                       # UI helpers, SSE encoding/parsing (sse.ts), useReviewRun hook, category labels
└── types/index.ts             # UI types and constants (derived from core)
```

## Roadmap

- [ ] User accounts (OAuth) with higher limits
- [ ] Saved review history
- [ ] Shareable review links
- [x] Shared rate-limit store (Upstash Redis) for multi-instance deployments
- [x] Streaming agent runs (live timeline over SSE)

## License

[MIT](LICENSE)
