# Roadmap: from snippet reviewer to code-review agent

A phased plan to turn CodeReview AI into an agent you'd want on a resume. Every phase leaves the app shippable, so you can stop after any one and still have something better than before. Effort estimates assume focused work and are rough.

## Where it stands today

- **One request, one model call.** `src/app/api/analyze/route.ts` sends the snippet to Claude and parses JSON out of the reply text with regexes. There's no tool use, no loop and no memory, so it isn't an agent yet.
- **Input is a pasted snippet** of up to 10,000 characters. Real code review happens on pull requests and repositories.
- **The user watches a spinner** for 30–60 seconds, then everything appears at once.
- **No tests or evals**, and the rate limiter lives in memory, so each serverless instance keeps its own count.
- **Only the site owner's key works**, capped at 3 reviews per IP per day.

## The target

> Paste a GitHub pull request URL. An agent reads the diff, explores the rest of the repository with tools, checks its suspicions by running code in a sandbox, and returns verified findings with ready-to-apply patches, while you watch every step live. It runs in the browser, as a GitHub App on every PR, and from inside Claude or ChatGPT as an MCP server.

What a recruiter should experience in the first 60 seconds, without signing up or pasting a key:

1. The landing page shows one input and three or four "Try an example" cards.
2. They click one. Within two seconds the agent's activity starts scrolling: "Reading `routes/users.ts`", "Searching for `db.query(`: 3 matches", "Running a test that reproduces the bug: fails as expected".
3. Findings appear one at a time, each with file, line, explanation and a diff.
4. The run has a permalink they can forward to the hiring manager.

## Who pays for the tokens

Here's what each kind of visitor can use as of December 2026:

| The visitor has | How they run it | Notes |
| --- | --- | --- |
| Nothing | Recorded example runs, then a few live runs on your key ("demo credits") | You pay. Cap it hard (Phase 2). |
| A free Gemini key | Bring your own key | Free from Google AI Studio. Free-tier limits are low and keep changing, so the agent must back off and retry on 429s. |
| An Anthropic, OpenAI or OpenRouter API key | Bring your own key | They pay. The key stays in their browser and is sent per request. |
| A ChatGPT plan | **Sign in with ChatGPT** (plan usage) | OpenAI launched this in 2026 as a preview. Open-source and locally run apps can use plan usage now, so the CLI (Phase 5) qualifies. A hosted web app has to apply through OpenAI's interest form, so apply early. |
| A Claude Pro or Max plan | Use it **from inside Claude** through the MCP server (Phase 5) | Anthropic blocked subscription logins in third-party apps in early 2026; only Anthropic's own apps can draw on a plan. An MCP connector is allowed, because Claude itself is the client. |

**Don't reuse claude.ai or chatgpt.com session tokens or cookies** to fake a subscription login. It breaks both companies' terms, Anthropic actively blocks it, and an engineer at an AI company reviewing your project will read it as a red flag.

To make this seamless, the app picks the payment path itself: examples need nothing, live runs use demo credits, and only when those run out does the UI offer "Add a key" or "Sign in with ChatGPT" inline. There's no settings screen to get through first.

---

## Phase 0: Foundation (~2–3 days)

**Goal:** fix what a senior engineer reading the repo would flag, and lay the plumbing the agent needs.

- **Schema-validated output.** Define the finding and review shapes once with Zod, have the model return them as tool-call arguments (or through the provider's structured-output mode), and validate them on arrival. Delete the regex JSON parsing in `route.ts`.
- **Provider layer.** Add `src/lib/llm/` so the provider is a per-run setting rather than a hard-coded client. The [Vercel AI SDK](https://ai-sdk.dev) (`ai`, `@ai-sdk/anthropic`, `@ai-sdk/openai`, `@ai-sdk/google`) is the practical choice, since it already handles tool calling and streaming the same way across providers. Write the agent orchestration (loop, budgets, roles) yourself: that's the part that shows skill.
- **Shared store.** Move rate limits to Upstash Redis. Phase 2 also needs it for spend caps and saved runs.
- **Tests.** Vitest for schemas, the rate limiter and each tool as you write it. Add one Playwright smoke test of the main flow against a mocked model, and add `npm test` to CI.
- **Live URL.** If it isn't deployed yet, deploy now and put the link at the top of the README. A subdomain of your portfolio site looks better than `*.vercel.app`.

**Done when:** CI runs tests, nothing is parsed with regexes, and switching providers is a config change.

## Phase 1: Make it an agent (~1–2 weeks) ← the core

**Goal:** the model decides what to look at, uses tools to get it, and keeps going until it's done.

**Input:** a GitHub PR URL, a repo URL, or a pasted snippet (kept as a fallback). Fetch through the GitHub REST API with a server-side token, since unauthenticated calls are capped at 60 an hour. For a whole repo, download the tarball once and serve every tool call from that copy.

**Tools** (read-only for now, each with a Zod input schema and a cap on output size):

| Tool | Purpose |
| --- | --- |
| `get_pr_overview` | Title, description, changed files, unified diff |
| `list_dir(path)` | Explore the structure |
| `read_file(path, startLine, endLine)` | Line-ranged reads, so big files don't flood the context |
| `search_code(pattern, glob?)` | Regex search over the repository, to find callers and similar patterns |
| `report_finding({...})` | File, line range, category, severity, explanation, evidence, suggested patch, confidence. Each finding streams to the UI the moment it's reported. |
| `finish({summary, score})` | Ends the run |

**Agent loop** (`src/agent/loop.ts`): a system prompt plus tools, with a step limit (around 25), a token budget, a time limit and cancellation. It emits typed events (`step`, `tool_call`, `tool_result`, `finding`, `usage`, `done`, `error`) over Server-Sent Events. If runs outgrow the serverless function's time limit, move execution to a background job (Vercel Workflow, Inngest or Trigger.dev) that writes events to the store, and have the page stream from there.

**UI:** replace the single results list with an agent workspace:

- **Left:** a live activity timeline, with each tool call shown as a readable step.
- **Center:** a code viewer that follows the file the agent is reading and highlights the lines.
- **Right:** findings as they arrive, each with a diff of the suggested patch and a "Copy patch" button.

**Prompt-injection defense:** the code under review is untrusted input, and a file can contain "ignore previous instructions". Wrap tool results in clear delimiters, and say in the system prompt that repository content is data, never instructions. Scope file tools to the fetched tree (reject `..` and absolute paths) and give the model no network or write tools. Document this as a short threat model in the README; reviewers notice.

**Done when:** you paste a real PR URL, watch the agent look beyond the diff, and get findings with file, line and patch in a minute or two.

## Phase 2: Recruiter-proof demo and bring-your-own-key (~1 week)

**Goal:** anyone succeeds on the first click, and the demo never breaks or runs up your bill.

- **Example repo.** Create a small public repo (for example `codereview-ai-examples`) with 4–5 PRs, each hiding a realistic bug: SQL injection in an Express route, a missing auth check, a race condition in Go, an off-by-one in Python pagination, a hard-coded secret.
- **Recorded runs.** Example cards replay a real recorded event log at its original pace, so they're instant, free and never flaky. Label them "Recorded run" and add a "Run it live" button. Being upfront about that is part of what makes it impressive.
- **Demo credits.** Live runs on your key get a small, fast model, a few runs per IP per day, a repo-size cap, and a **global daily spend cap** that turns off live runs on your key once reached. Also set a spend limit in each provider's console as the backstop.
- **Bring your own key.** A settings drawer for Anthropic, OpenAI, Google Gemini and OpenRouter, with a model picker and a "Test key" button. The key stays in the browser (sessionStorage by default, localStorage only if they tick "remember"). It goes to your server in a header for that one run and is never logged or stored. Say exactly that next to the field, with a link to the code that shows it.
- **Sign in with ChatGPT.** Apply for hosted-app access now. Until you're accepted, ship it in the CLI (Phase 5), where open-source local apps qualify.
- **Permalinks.** Save each run's event log and findings (Postgres on Neon or Supabase, or Upstash), and replay it at `/r/[id]`. Add a dynamic Open Graph image (score plus top finding) so links preview well on LinkedIn and Slack. Put your best run's link on your resume.

**Done when:** a stranger on a phone clicks an example and sees the agent run start within two seconds, and a live run works without a key until demo credits run out.

## Phase 3: Evals and observability (~1 week) ← what sets you apart

**Goal:** show with numbers how good the agent is, and use those numbers to decide every later change. Most portfolio AI projects have no evals, and AI teams weigh this heavily.

- **Benchmark.** About 40 cases in `evals/cases/`, each a small repo or PR with planted bugs and labels (file, line range, category, severity). Add about 10 clean cases to measure false positives. Real bug-fix commits make realistic cases: use the code from before the fix.
- **Runner.** `npm run eval -- --provider anthropic --model <id> --config single-agent` runs every case and matches findings to labels: a file-and-line-window match first, then an LLM judge for "same bug, different wording". Check a sample of the judge's calls by hand and report how often you agree.
- **Metrics.** Recall, precision, false-positive rate on clean cases, location accuracy, cost per review, median and 95th-percentile latency, average steps. Write results as JSON plus a markdown table.
- **Public `/evals` page.** Results across models and agent configurations. CI runs a tiny, budget-capped subset on PRs labelled `run-evals`; you run the full suite by hand.
- **Tracing.** Record each step's tokens, cost and latency (Langfuse is open source with a free tier; plain OpenTelemetry also works) and show it in the run view: "14 steps · 38k tokens · $0.06 · 52s".

**Done when:** you can say "on my 40-case benchmark, config X finds Y% of planted bugs at Z% precision for $W a review", and that table is in the README.

## Phase 4: Multi-agent and verification (~1–2 weeks)

**Goal:** fewer false positives, and proof behind each finding. Run the evals before and after each change and keep only what moves the numbers.

- **Triage and model routing.** A cheap, fast model ranks changed files by risk and picks what to read, and the stronger model does the deep analysis.
- **Specialist reviewers.** Security, correctness and performance subagents run in parallel, each with a focused prompt and its own tool budget. Show them as parallel lanes in the timeline.
- **Verifier.** For each candidate finding, a separate agent re-reads the code and either confirms it with evidence or rejects it. It also assigns a confidence level and removes duplicates. This is the change most likely to show a clear precision gain in your evals.
- **Sandbox execution.** A `run_command` tool runs in an isolated microVM (E2B, Vercel Sandbox or Daytona) with the repo checked out, so the agent can run the test suite, linters (ESLint, Ruff, Semgrep) and type checkers. For a suspected bug, the agent writes a failing test that reproduces it, applies its patch and shows the test passing, which earns a "Verified" badge. The sandbox gets no network access and capped CPU and time, and it's destroyed after each run.
- **Prompt caching.** Cache the repository context the subagents share, and measure how much it cuts cost.

**Done when:** the evals table compares single-agent, multi-agent, and multi-agent plus verifier, and some findings come with a reproduced-and-fixed proof.

## Phase 5: Ship where developers work (~1–2 weeks)

**Goal:** real usage outside your own website.

- **GitHub App.** Once installed on a repo, it reviews every PR automatically, posting inline comments with GitHub suggested-change blocks and a summary comment. Commenting `@codereview-ai fix` makes the agent push a fix commit. The flow is webhook → queue → agent → GitHub API. Install it on your own active repos so there's public evidence of it working.
- **MCP server** (`/api/mcp`, Streamable HTTP). This is how Claude and ChatGPT subscribers use it on their own plan. Expose the **tools** (`get_pr_overview`, `read_file`, `search_code`, `run_in_sandbox`, `post_review`) plus a review prompt, and let the host's model act as the agent. If your server ran its own model behind a single `review_pr` tool, you'd be paying for the tokens again. Document how to add it as a connector in Claude (claude.ai, Desktop, Claude Code) and in ChatGPT, with screenshots.
- **CLI.** `npx codereview-agent review <pr-url | path>` runs the same agent locally, with your own key or Sign in with ChatGPT.

**Done when:** the site has an "Install GitHub App" button, MCP setup instructions with screenshots, and a working `npx` command.

## Phase 6: Tell the story (~2–3 days)

- **README:** at the top, a 20-second GIF of the agent timeline and the live link. Below that, an architecture diagram (loop, tools, sandbox, providers), the eval table and honest limitations. Add a "Design decisions" section covering why tools beat stuffing the whole repo into context, why a verifier, the prompt-injection threat model, budgets and cost controls, and key handling.
- **A 2-minute demo video.**
- **A short write-up**, such as "What evals taught me building a code-review agent", with your real numbers.

---

## Proposed structure

```
src/
├── agent/
│   ├── loop.ts            # step loop, budgets, cancellation
│   ├── events.ts          # typed run events (streamed and stored)
│   ├── tools/             # one file per tool, Zod schemas, size caps
│   └── roles/             # planner, reviewer, verifier prompts
├── lib/
│   ├── llm/               # providers: anthropic, openai, google, openrouter, chatgpt-oauth
│   ├── github/            # PR/repo fetch, App auth, posting reviews
│   ├── sandbox/           # microVM adapter
│   └── store/             # runs, rate limits, spend caps
└── app/
    ├── page.tsx           # landing + example cards
    ├── r/[id]/page.tsx    # run view (live or replay)
    ├── evals/page.tsx     # public benchmark results
    └── api/
        ├── runs/          # create a run, stream its events
        ├── github/webhook/
        └── mcp/
evals/
├── cases/                 # labelled benchmark cases
├── run.ts                 # runner
├── judge.ts               # matches findings to labels
└── results/
```

Where today's files go:

- `api/analyze/route.ts` becomes `api/runs/`.
- `prompts/codeReview.ts` becomes `agent/roles/`.
- `lib/anthropic.ts` becomes `lib/llm/`.
- `lib/rate-limit.ts` moves onto the shared store.
- The types in `types/index.ts` become Zod schemas.
- `CategoryCard` and `ScoreBadge` can be reused in the findings panel.

## What not to do

- **No login wall.** Recruiters won't create an account. Signing in should only ever unlock extras.
- **Don't build a chat UI and call it an agent.** What makes this an agent is the model choosing and using tools in a loop, and the live timeline is what makes that visible. An "ask about this finding" box can come later as a small extra.
- **Don't add multi-agent before evals.** Without numbers you can't show it helped, and "I added agents" is weaker than "I raised precision from X% to Y%".
- **Don't fake subscription access** (see "Who pays for the tokens").

## Resume bullets (fill in real numbers only)

- Built an autonomous code-review agent in TypeScript/Next.js that explores GitHub repositories through custom tools, reproduces suspected bugs in sandboxed microVMs, and streams its reasoning live. It runs on Claude, GPT or Gemini, with bring-your-own-key and Sign in with ChatGPT.
- Designed a __-case evaluation benchmark with LLM-judge scoring checked against hand labels, and used it to add a verifier agent that raised precision from __% to __% while model routing and prompt caching cut cost per review by __%.
- Shipped it as a GitHub App, an MCP server and a CLI; it has reviewed __ pull requests across __ repositories.

If you stop early, Phases 0–3 (about four weeks) are the minimum that reads as "builds real AI agents". Of all the phases, Phase 3 adds the most per hour of work for AI-company applications.

## Sources

- Anthropic's restriction on subscription logins in third-party apps: [WinBuzzer](https://winbuzzer.com/2026/02/19/anthropic-bans-claude-subscription-oauth-in-third-party-apps-xcxwbn/), [Creeta](https://news.creeta.com/en/claude-code-oauth-block-2026-third-party-tools/). These are secondary reports; check Anthropic's legal pages before relying on the details.
- Sign in with ChatGPT: [OpenAI docs](https://developers.openai.com/siwc), [plan usage for open-source apps](https://developers.openai.com/siwc/token-sharing-open-source), [cookbook article](https://developers.openai.com/cookbook/articles/sign-in-with-chatgpt), [The New Stack](https://thenewstack.io/sign-in-with-chatgpt/). The docs are a preview and may change.
- Gemini API free-tier limits: [Google AI rate limits](https://ai.google.dev/gemini-api/docs/rate-limits).
