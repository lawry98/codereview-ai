# proofread

[![CI](https://github.com/lawry98/codereview-ai/actions/workflows/ci.yml/badge.svg)](https://github.com/lawry98/codereview-ai/actions/workflows/ci.yml)
![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white)
![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)

proofread reviews a public GitHub pull request with a team of specialist AI reviewers that **prove their findings by running the code** in an isolated sandbox. Every finding says how it was verified (`verified by: <command + output>`), and anything that could not be executed is labelled as such up front.

The design, decisions and milestones are in **[docs/v2-design.md](docs/v2-design.md)**.

## Status

| Piece | State |
| --- | --- |
| Review engine and CLI (M1) | Built and unit-tested in [`src/engine/`](src/engine). It has not yet reviewed a real PR end to end. |
| Provider layer | Next. Anthropic, OpenAI, Google Gemini and OpenRouter through the AI SDK's own provider packages, one key per review, with Gemini as the default. It replaces AI Gateway. |
| M1 smoke test | After the provider layer: one real public PR reviewed end to end on a free Gemini key. |
| Web app | Still the paste-a-snippet reviewer described [below](#current-live-demo-being-replaced). M3a replaces it with a gallery of recorded reviews. |

## How a review works

1. Fetch the PR from the GitHub API and reject what proofread can't execute: languages other than JS/TS and Python, or more than 800 changed lines.
2. Compose a team of up to 7 seats from the changed paths.
3. In a [Vercel Sandbox](https://vercel.com/docs/vercel-sandbox), check out the PR, install dependencies with install scripts off, lock the network to deny-all, run the baseline checks and snapshot the result.
4. A lead agent writes a brief. Each seat then runs in its own sandbox restored from the snapshot, and every command it runs and file it reads is logged as evidence.
5. The lead merges the seat reports, and deterministic invariants enforce the rules: a finding without real evidence can't be a blocker or major, and a finding citing a file that doesn't exist is dropped.
6. The result is a verdict-first report in markdown and JSON.

Agents run on the host. The sandbox only executes commands and never receives a model key or a GitHub token.

## Run the CLI

Requires Node 24 (pinned in [`mise.toml`](mise.toml)) and a Vercel project for sandbox credentials.

```bash
npm install
vercel link && vercel env pull .env.local   # sandbox credentials (VERCEL_OIDC_TOKEN)
npm run review -- https://github.com/<owner>/<repo>/pull/<n>
```

Until the provider layer lands, the CLI still calls models through AI Gateway and also needs `AI_GATEWAY_API_KEY` in `.env.local`. After it lands, a free Gemini key is enough. Set `GITHUB_TOKEN` to avoid GitHub's unauthenticated rate limit.

Reports land in `.proofread/reviews/` as markdown and JSON.

| Command | What it does |
| --- | --- |
| `npm run review -- <pr-url>` | Review a PR (`--out <dir>`, `--max-lines <n>`) |
| `npm test` | Run the engine's unit tests (Vitest, no network) |
| `npm run typecheck` | Run the TypeScript compiler |
| `npm run lint` | Run ESLint |
| `npm run build` | Build the web app |

## Current live demo (being replaced)

The web app in `src/app` is the original codereview-ai: paste a snippet, pick a language, and get a single-prompt review from Claude, with categorized issues, a 1–10 score and suggested fixes ([screenshot](docs/screenshot.png)). It runs as before:

```bash
cp .env.example .env.local   # then add your ANTHROPIC_API_KEY
npm run dev
```

[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) covers deploying it to Vercel or a Docker host. Milestone M3a deletes the paste flow and replaces the site with a gallery of recorded proofread reviews.

## License

[MIT](LICENSE)
