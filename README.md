# CodeReview AI

[![CI](https://github.com/lawry98/codereview-ai/actions/workflows/ci.yml/badge.svg)](https://github.com/lawry98/codereview-ai/actions/workflows/ci.yml)
![Next.js](https://img.shields.io/badge/Next.js-16-black?logo=next.js)
![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white)
![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)

An AI-powered code reviewer. Paste a snippet, pick a language, and get a structured review from Claude, covering bugs, security vulnerabilities, performance, best practices, and refactoring opportunities, with an overall quality score and suggested fixes.

![CodeReview AI screenshot](docs/screenshot.png)

## Features

- **Structured reviews:** feedback is grouped into five categories (Bugs, Security, Performance, Best Practices, Refactoring), each item tagged `critical`, `warning`, or `info` with a line reference.
- **Overall score:** a 1–10 quality rating with a one-line summary.
- **Suggested fixes:** per-issue code snippets, plus a fully improved version of the code when changes are significant.
- **Syntax-highlighted editor:** for 12 languages, with a live line and character count.
- **One-click copy:** for any suggestion or the improved code.
- **Built-in rate limiting:** per-IP daily limit to keep API costs predictable.

**Supported languages:** JavaScript, TypeScript, Python, Java, C++, Go, Rust, C#, PHP, Ruby, Swift, Kotlin

## Tech Stack

| Layer      | Technology                                                        |
| ---------- | ----------------------------------------------------------------- |
| Framework  | [Next.js 16](https://nextjs.org/) (App Router), React 19          |
| Language   | TypeScript                                                        |
| Styling    | Tailwind CSS v4, [shadcn/ui](https://ui.shadcn.com/) (Radix UI)   |
| AI         | [Anthropic Claude API](https://docs.anthropic.com/) (`@anthropic-ai/sdk`) |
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
| `RATE_LIMIT_PER_DAY`                                 | `3`            | Reviews allowed per IP address per day.                            |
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

## Project Structure

```
src/
├── app/
│   ├── api/analyze/route.ts   # Review endpoint (validation, rate limit, calls src/core)
│   ├── api/health/route.ts    # Health check (provider, model, store, simulated)
│   ├── layout.tsx             # Root layout, metadata, navbar/footer
│   ├── page.tsx               # Main editor + results page
│   └── globals.css            # Theme tokens and editor styles
├── components/
│   ├── ui/                    # shadcn/ui primitives
│   ├── CodeEditor.tsx         # Syntax-highlighted editor
│   ├── AnalysisResults.tsx    # Score, categories, improved code
│   ├── CategoryCard.tsx       # Collapsible feedback category
│   └── …
├── core/                      # Framework-agnostic review engine (no Next.js imports)
│   ├── llm/                   # LLMProvider interface + Anthropic, OpenAI, Mock adapters
│   ├── review/                # Review schema, prompt, reviewCode()
│   ├── store/                 # Key-value store (memory, Upstash)
│   ├── rate-limit.ts          # Store-backed per-IP daily limiter
│   ├── config.ts, events.ts, errors.ts
│   └── index.ts               # Public API
├── lib/utils.ts               # UI helpers
└── types/index.ts             # UI types and constants (derived from core)
```

## Roadmap

- [ ] User accounts (OAuth) with higher limits
- [ ] Saved review history
- [ ] Shareable review links
- [x] Shared rate-limit store (Upstash Redis) for multi-instance deployments
- [ ] Streaming responses for faster first feedback

## License

[MIT](LICENSE)
