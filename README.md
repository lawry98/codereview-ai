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
Browser ──POST /api/analyze──▶ Next.js route handler ──▶ Claude API
   ▲                              │  validate input            │
   │                              │  check rate limit          │
   └────── JSON review ◀──────────┴──── parse + validate ◀─────┘
```

1. The client sends `{ code, language }` to `/api/analyze`.
2. The route validates the input (non-empty, ≤ 10,000 characters, supported language) and checks the caller's daily limit.
3. A prompt (`src/prompts/codeReview.ts`) asks Claude for a strict JSON review.
4. The response is parsed, its shape is checked, and it is returned to the UI. Only successful reviews count toward the limit.

Your API key never reaches the browser: all Claude calls happen server-side.

## Getting Started

### Prerequisites

- Node.js 20.9 or later
- An [Anthropic API key](https://console.anthropic.com/settings/keys)

### Run locally

```bash
git clone https://github.com/lawry98/codereview-ai.git
cd codereview-ai
npm install
cp .env.example .env.local   # then add your ANTHROPIC_API_KEY
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

### Environment variables

| Variable             | Required | Default | Description                                  |
| -------------------- | -------- | ------- | -------------------------------------------- |
| `ANTHROPIC_API_KEY`  | Yes      | —       | Anthropic API key used by `/api/analyze`.    |
| `RATE_LIMIT_PER_DAY` | No       | `3`     | Reviews allowed per IP address per day.      |

The Claude model and token budget are set in [`src/lib/anthropic.ts`](src/lib/anthropic.ts).

### Scripts

| Command             | Description                      |
| ------------------- | -------------------------------- |
| `npm run dev`       | Start the development server     |
| `npm run build`     | Create a production build        |
| `npm start`         | Serve the production build       |
| `npm run lint`      | Run ESLint                       |
| `npm run typecheck` | Run the TypeScript compiler      |

## Deployment

The quickest path is **Vercel**: import the repo, add `ANTHROPIC_API_KEY`, and deploy. Every push to `master` then ships to production, and every pull request gets its own preview URL.

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Flawry98%2Fcodereview-ai&env=ANTHROPIC_API_KEY&envDescription=Anthropic%20API%20key%20used%20for%20code%20reviews&envLink=https%3A%2F%2Fconsole.anthropic.com%2Fsettings%2Fkeys)

A production `Dockerfile` is also included for Render, Railway, Fly.io, Google Cloud Run, or any container host:

```bash
docker build -t codereview-ai .
docker run -p 3000:3000 -e ANTHROPIC_API_KEY=sk-ant-... codereview-ai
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
  "categories": {
    "bugs": [
      {
        "severity": "warning",
        "line": 1,
        "issue": "…",
        "suggestion": "…",
        "fixedCode": "…"
      }
    ],
    "security": [],
    "performance": [],
    "bestPractices": [],
    "refactoring": []
  },
  "improvedCode": null,
  "rateLimit": { "remaining": 2, "limit": 3 }
}
```

**Errors:** `400` invalid input · `429` daily limit reached · `503` AI service busy · `500` upstream or parsing failure. Every error body has the shape `{ "error": string }`.

## Project Structure

```
src/
├── app/
│   ├── api/analyze/route.ts   # Review endpoint (validation, rate limit, Claude call)
│   ├── layout.tsx             # Root layout, metadata, navbar/footer
│   ├── page.tsx               # Main editor + results page
│   └── globals.css            # Theme tokens and editor styles
├── components/
│   ├── ui/                    # shadcn/ui primitives
│   ├── CodeEditor.tsx         # Syntax-highlighted editor
│   ├── AnalysisResults.tsx    # Score, categories, improved code
│   ├── CategoryCard.tsx       # Collapsible feedback category
│   └── …
├── lib/
│   ├── anthropic.ts           # Claude client and model config
│   ├── rate-limit.ts          # In-memory per-IP daily limiter
│   └── utils.ts               # UI helpers
├── prompts/codeReview.ts      # Review prompt template
└── types/index.ts             # Shared types and constants
```

## Roadmap

- [ ] User accounts (OAuth) with higher limits
- [ ] Saved review history
- [ ] Shareable review links
- [ ] Shared rate-limit store (e.g. Upstash Redis) for multi-instance deployments
- [ ] Streaming responses for faster first feedback

## License

[MIT](LICENSE)
