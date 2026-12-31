# CodeReview AI: an agentic code reviewer that is honest about what it knows

![Simulated replay of a bundled Mock recording: findings land in the diff while four specialists review it, then merge and verifier verdicts](demo.gif)

*Simulated: a replay of a bundled Mock recording; no AI model was called.*

## Problem

Most AI review demos paste a snippet into a chat model and print the answer. That skips what makes review hard: a pull
request depends on files the diff does not show, a confident model invents problems in correct code, and "it found the
bug" is an anecdote until it is scored against an answer key. I wanted a reviewer that explores a real repository with
tools, shows every step, checks its own findings and has a benchmark that says how often it is right, while staying
safe around untrusted code and free to try.

## What it is

CodeReview AI is one review engine behind four surfaces:

- a **web app**: watch the agent review a bundled example or a public GitHub pull request or repository, with each
  finding under the lines it is about, or paste a snippet; share links open and replay streamed runs. With a GitHub
  sign-in, people keep a history and private notes, and post chosen findings after
  seeing the exact text;
- a **CLI**, `codereview`, for a pull request, repository or local directory, with JSON output and a `--fail-on`
  exit code for CI ([docs/CLI.md](CLI.md));
- an **MCP server** with `review_pr`, `review_repo` and `get_run`, over stdio or Streamable HTTP
  ([docs/MCP.md](MCP.md));
- a **GitHub App** that posts one `COMMENT` review per pull request head commit
  ([docs/GITHUB_APP.md](GITHUB_APP.md)).

Status, plainly: nothing here has run on a real AI model yet. Without a key every surface uses a deterministic Mock
provider and labels its output Simulated. The App is not registered, sign-in and posting have met only a fake GitHub, no
MCP client has connected and nothing is on npm; the [README](../README.md) tracks what is verified.

## Architecture

Everything lives in a framework-agnostic engine in `src/core`; each surface is a thin adapter that validates input,
calls the engine and renders what it emits.

**Providers.** An `LLMProvider` interface has three implementations: Anthropic (the default when its key is
set), OpenAI and a deterministic Mock that needs no key and marks every result simulated.

**One event stream.** A run is a sequence of typed `RunEvent`s (step, tool call, tool result, finding, verdict,
sandbox result, then exactly one `done` or `error`), validated as they are emitted. The same stream feeds the live
review page over Server-Sent Events, the bundled recordings, share links, the eval harness and the `RunReport` that the
CLI, MCP server and App render.

**Read-only tools with hard limits.** The agent can only read and report: `get_pr_diff`, `list_files`, `read_file`,
`search_code`, `report_finding` and `finish`. Each run is capped at 20 model turns, 60 tool calls, 400,000 tokens, 240
seconds, 200 distinct file reads and 30 findings; hitting a cap ends the run with the findings so far.

**Multi-agent mode** (opt-in). Four specialists (security, correctness, performance, maintainability) run the same
loop in parallel. A deterministic merge drops duplicates (same file, overlapping lines, compatible category), then a
verifier re-checks each merged finding with one structured call and keeps or drops it with a reason.

**Sandbox proofs.** For at most two serious findings in JavaScript, TypeScript or Python, a prover may write a test that
must fail before its fix and pass after it. Tests run only in a sandbox: Docker with no network, a non-root user, a
read-only root and every capability dropped, or Vercel Sandbox with an empty environment. Only tested against fakes: no
real sandbox has been started.

**Untrusted input and secrets.** Code, diffs, PR text and findings reach a model only inside `fenceUntrusted` fences;
the agent reads only paths from the source's own file listing; webhooks are verified on the raw bytes before parsing. AI
keys come only from the environment or a bring-your-own-key request and are redacted from every stored or shared run. A
signed-in person's GitHub token is stored encrypted, and the text they post is disarmed first: no mentions, commands or
hidden characters. With no environment variables the app builds, tests and runs.

## Evaluation method

The benchmark has 40 cases (the 6 demo examples plus 34 eval cases) across 10 languages. 12 are clean decoys, code
that looks like a classic bug but is correct, so flagging them costs precision. The other 28 carry 41 planted bugs.
The unchanged agent reviews each case exactly like a pull request; case ids, summaries and answer keys never reach the
model, and a test checks every captured request for them.

A finding matches a planted bug when it names the same file, its lines overlap the bug's range widened by 3 lines on
each side, and its category is compatible. Pairs are one to one; other findings are false positives unless they fall in
a labelled neutral zone. The harness reports precision, recall and F1, false positives on the clean cases, cost per
review and median and p95 latency.

A budget guard wraps the provider: `EVAL_BUDGET_USD` (default 10) is a hard cap, a call that could
pass it is never made, and the run is written as partial. Only live, full-suite runs are written to `evals/results/`
and published on the `/evals` page; the published-results schema rejects simulated runs. Details:
[evals/README.md](../evals/README.md).

## Results

Pending. No live provider run has happened yet, so nothing has been measured and no figure is stated here.

Results will come from `npm run eval -- --live` (single-agent) and `npm run eval -- --live --mode multi-agent` with an
Anthropic or OpenAI key. Each writes `evals/results/<date>-<mode>-<provider>-<model>.json` and rebuilds the index behind
`/evals` and the README table. A run without `--live` uses the Mock and is never a result.

## Lessons

1. **Use the provider's structured output, not regex.** The default Anthropic model rejects forced tool choice, so
   the engine requests native JSON-schema output and validates it with Zod, with one repair turn.
2. **One event stream pays for itself.** Because the UI, replays, share links, evals and reports all consume
   `RunEvent`, three more surfaces meant writing adapters, not reviewers, and multi-agent mode only added optional
   fields: older recordings still parse.
3. **Bias guards have to be tests.** The first design for demo sources sent the example's slug, such as
   `ts-sql-injection`, as the PR label: the planted bug's name, inside the prompt. The fix was slug-free model-facing
   text plus a test that scans every captured request for case ids and answer-key text.
4. **Never let plumbing fabricate a result.** The Vercel SDK reports a missing exit code as 0, which would turn a lost
   command into a "Proven" fix; the wrapper now prints its own random exit marker and treats a missing one as a failed
   run. Likewise, the Mock prover always declines, the Mock was never tuned to the answer keys, and the fail-open
   verifier labels what it could not check "Not verified", not "Verified".
5. **Redaction has to survive truncation.** Event fields are capped, so a private key can be cut mid-block; the
   redactor also removes an unterminated PEM block, and an event that redaction makes invalid is dropped, never
   forwarded unredacted.
