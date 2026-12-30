# Command-line interface (`codereview`)

`codereview` reviews a GitHub pull request, a GitHub repository or a local directory and prints the report. It runs
the same review engine as the web app (single-agent by default, multi-agent on request) and only reads: it never
posts anything to GitHub.

> **Status.** In this build the CLI has only been run with the Mock provider (simulated results), on bundled demo
> examples, local test directories and recorded GitHub fixtures. No run with a real AI key has been made yet
> ([FOLLOWUPS](../.orchestrator/FOLLOWUPS.md) P5-F02), and the package is not published on npm yet (P5-F03), so you run
> it from a clone.

## Install from a clone

```bash
git clone https://github.com/lawry98/codereview-ai.git
cd codereview-ai
npm ci
npm run build:bins                     # builds dist/cli.mjs and dist/mcp-stdio.mjs, then smoke-checks both
node dist/cli.mjs --demo js-jwt-decode # zero keys: Mock provider, labelled simulated
```

- Building needs **Node.js 22.18 or later** (tsup 9). The bins target Node.js 22. `npm run build` (the full build) also
  builds the bins after `next build`.
- `npm link` (or `npm install -g .`) puts `codereview` and `codereview-mcp` on your `PATH`. The bins load their
  dependencies from the clone's `node_modules`, so keep the clone.
- Without building: `npx tsx src/cli/index.ts <arguments>` from the repository root.

## Usage

The output of `node dist/cli.mjs --help`:

```text
Usage: codereview <pr-url | repo-url | path> [options]
       codereview --demo <slug> [options]

Reviews a GitHub pull request, a GitHub repository or a local directory with the codereview-ai agents and
prints the report. Without an AI key the Mock provider runs: its results are simulated and labelled as such.

Targets:
  https://github.com/<owner>/<repo>/pull/<n>       a pull request (its changed files)
  https://github.com/<owner>/<repo>[/tree/<ref>]   a repository (the whole tree)
  <path>                                           a local directory (the whole tree; symbolic links, .git,
                                                   dependency and build folders and secret files are skipped)
  --demo <slug>                                    a bundled demo example (no network)
  Put a path that starts with "-" after "--".

Options:
  --provider <anthropic|openai|mock>      AI provider (default: AI_PROVIDER, else the provider whose key is
                                          set, else mock)
  --mode <single-agent|multi-agent>       review mode (default: single-agent)
  --json                                  print the report as one JSON document on stdout (progress and
                                          notices go to stderr)
  --fail-on <none|info|warning|critical>  exit 1 when a finding is at least this severe (default: none)
  -h, --help                              show this help
  -v, --version                           print the version

Environment:
  ANTHROPIC_API_KEY, OPENAI_API_KEY       provider keys (never printed)
  AI_PROVIDER, ANTHROPIC_MODEL, OPENAI_MODEL
  GITHUB_TOKEN                            GitHub token (private repositories, higher rate limit)
  SANDBOX_PROVIDER                        sandbox for multi-agent proofs: auto, docker, vercel or off

Exit codes:
  0    the review finished and no finding met --fail-on
  1    a finding met the --fail-on threshold
  2    usage, input or configuration error (nothing was reviewed)
  3    the review run failed
  130  interrupted (Ctrl-C)
```

Examples:

```bash
codereview https://github.com/lawry98/codereview-ai/pull/1
codereview https://github.com/lawry98/codereview-ai --mode multi-agent
codereview ./my-project --json > report.json
codereview --demo ts-sql-injection --fail-on warning
```

### Targets

- **Pull request URL**: the agent reads the diff and the changed files through the GitHub API.
- **Repository URL**: the whole tree at the default branch, or at the branch or commit after `/tree/`.
- **GitHub targets need the full `https://github.com/...` URL.** Anything that does not start with `http://` or
  `https://` is a local path, so `owner/repo` is looked up as a directory (the "not found" message says to use the full
  URL). Only `github.com` URLs are accepted.
- **Local path**: a directory, reviewed as a whole tree; see [Local directories](#local-directories).
- **`--demo <slug>`**: a bundled demo pull request, with no GitHub requests: `go-path-traversal`, `java-n-plus-one`,
  `js-jwt-decode`, `py-pagination-off-by-one`, `react-stale-interval`, `ts-sql-injection`. An unknown slug lists them.

### Options and environment

- `--provider` replaces `AI_PROVIDER` for this run. Keys come only from the environment (`ANTHROPIC_API_KEY`,
  `OPENAI_API_KEY`) and are never printed; `--provider anthropic` without `ANTHROPIC_API_KEY` exits 2 with a message
  that names the variable.
- `--mode multi-agent` runs the four specialists, the merge and the verifier
  ([WEB_APP.md](WEB_APP.md#multi-agent-review-and-verification)). It uses a sandbox for proofs only when
  `SANDBOX_PROVIDER` finds one on this machine ([WEB_APP.md](WEB_APP.md#sandbox-proofs)); otherwise it runs without
  proofs.
- `GITHUB_TOKEN` (read-only) is used for GitHub targets: the private repositories it can read, which the website refuses,
  and 5,000 requests/hour instead of the anonymous 60. It is not needed for local paths or `--demo`.
- The CLI reads its process environment only; it does not load `.env` or `.env.local` files.
- CLI runs are not saved: they get no share link and are not in the reviews of an [account](WEB_APP.md#accounts) on the
  website.
- Every run has the product's hard limits: 20 model turns, 60 tool calls, 400,000 tokens, 240 seconds, 200,000 bytes
  per file and 200 distinct file reads. A run that hits one ends with the findings so far and names the limit in
  `stopReason`.

## Output

stdout carries only the report; everything else goes to stderr.

- **Text (default).** stderr shows the Mock notice (when the Mock runs) and one progress line per step (`> <step>`, or
  `> [<agent>] <step>` in multi-agent mode). stdout gets the report: label and status, a `SIMULATED: ...` line for Mock
  runs, provider, model and mode, the summary, the score out of 10, the cost at list price when it is known, and the
  findings from critical to info as `- [severity] category file:line title` with the issue and the suggestion indented
  below (`No findings.` when there are none). A finding without a title has the issue in its place.
- **`--json`.** stdout is exactly one JSON document followed by a newline: the run report described below. No
  progress lines are printed; the Mock notice and error lines still go to stderr.
- Everything printed (stdout and stderr) is redacted of the configured keys and tokens and of key-shaped strings
  ([rules](DEPLOYMENT.md#what-is-redacted)). In the text report and the progress lines, model and file-name text is
  flattened to one line with control and bidirectional-override characters removed.

What a simulated run looks like (`codereview --demo ts-sql-injection --provider mock --fail-on warning`, exit code 1;
one finding of three shown):

```text
Review: demo/ts-sql-injection
Status: done
SIMULATED: Mock provider, pattern heuristics only - not a real AI review.
Provider: mock | Model: mock-1 | Mode: single-agent
Summary: Simulated review (Mock provider, pattern heuristics only; not a real AI review): read 1 file; 3 potential issues reported (3 critical, 0 warning, 0 info).
Score: 1/10

Findings (3):
- [critical] security src/routes/products.ts:37 SQL is built from strings, which allows injection
    Issue: SQL query appears to be built with string concatenation or interpolation, which allows SQL injection.
    Suggestion: Use parameterized queries or prepared statements and pass user values as bound parameters.
```

and on stderr: `codereview: a finding met --fail-on warning. The findings are simulated (Mock provider).`

### JSON report (`--json`)

The run report (`RunReport`, version 1, defined in `src/core/agent/report.ts`) is the same shape the MCP tools return
(they add `shareId` and `shareUrl`; see [MCP.md](MCP.md)).

| Field | Type | Meaning |
| --- | --- | --- |
| `v` | `1` | Report format version. |
| `runId` | string | The run's id (new for every run). |
| `label` | string | What was reviewed: `owner/repo#12`, `owner/repo`, `demo/<slug>` or the directory's base name. |
| `status` | `"done"` \| `"error"` | `error` only when the run failed (exit code 3). |
| `provider`, `model` | string or null | The provider (`anthropic`, `openai`, `mock`) and model that ran. |
| `simulated` | boolean | `true` for the Mock provider: pattern heuristics, not an AI review. |
| `mode` | `"single-agent"` \| `"multi-agent"` | The review mode. |
| `summary`, `overallScore` | string, 1-10, or null | The summary and score (null for an error run). |
| `findings` | array | Kept findings: `id`, `category` (`bug`, `security`, `performance`, `best_practice`, `refactoring`), `severity` (`critical`, `warning`, `info`), `file`, `line`, `endLine`, `title` (at most 80 characters; no key when the model gave none), `issue`, `suggestion`, `fixedCode`. Findings the multi-agent verifier dropped are left out. |
| `droppedCount` | integer | How many findings the verifier dropped (0 in single-agent mode). |
| `usage` | object or null | Token usage: `inputTokens`, `outputTokens`, optional `cacheReadTokens` / `cacheWriteTokens`. The Mock provider's figures are not billed usage. |
| `costUsd` | number or null | What `usage` costs in US dollars at the list prices in `src/core/llm/pricing.ts`. Null when that is not fully known: simulated runs, failed runs and models without a price. |
| `durationMs` | number or null | Run wall time. |
| `stopReason` | string or null | `finished`, `step_limit`, `tool_call_limit`, `token_limit`, `time_limit` or `no_tool_call`. |
| `sandbox` | string or null | Multi-agent runs: `docker`, `vercel` or `off`. |
| `error` | object or null | Error runs: `{ code, message, retryable }` with a fixed message (never a key or a provider's raw text). |

```bash
codereview https://github.com/<owner>/<repo>/pull/<n> --json | jq -r '.findings[] | "\(.severity) \(.file):\(.line) \(.title // .issue)"'
```

## Exit codes

| Code | Meaning | stdout |
| --- | --- | --- |
| `0` | The review finished and no finding met `--fail-on` (always 0 with the default `--fail-on none`). | The report. |
| `1` | A kept finding is at least as severe as `--fail-on`. Simulated (Mock) findings count too, and stderr says they are simulated. | The report. |
| `2` | Usage, input or configuration error: unknown option, bad value, invalid GitHub URL or demo slug, missing or non-directory path, provider without its key. Nothing was reviewed. | Empty (message on stderr). |
| `3` | The review run failed (for example a GitHub rate limit or an AI provider error), or an unexpected failure. | The error report (`status: "error"`), plus `codereview: the review run failed (<code>).` on stderr. |
| `130` | Interrupted with Ctrl-C (a second Ctrl-C quits at once). | Empty. |

## Local directories

A path target reviews the directory as it is on disk:

- **The whole tree, no diff.** No git command runs and git history is ignored: every listed file can be read,
  committed or not. The report label is the directory's base name; error messages never print the path.
- **Skipped and never followed:** symbolic links (to files or directories) and special files (FIFOs, sockets, devices).
- **Skipped directories, at any depth:** `.git` (any letter case), `node_modules`, `.next`, `dist`, `build`, `out`,
  `coverage`, `.venv`, `venv`, `__pycache__`, `.turbo`, `.cache`.
- **Skipped secret files** (files only, any letter case, any depth):
  - `.env` and `.env.*`;
  - `.npmrc`, `.pypirc`, `.netrc`, `.git-credentials`;
  - the default OpenSSH private-key names `id_rsa`, `id_dsa`, `id_ecdsa`, `id_ed25519`, `id_ecdsa_sk`, `id_ed25519_sk`
    (public keys such as `id_rsa.pub` are listed);
  - names ending in `.pem`, `.key`, `.p12` or `.pfx`.

  Templates are kept: a name ending in `.example`, `.sample` or `.template` is listed (`.env.example`,
  `.npmrc.sample`, `server.key.template`).
- **Caps:** the walk lists at most 5,000 files (the first in sorted path order), enters at most 32 directory levels
  and examines at most 100,000 entries. A file larger than 200,000 bytes, binary, or not valid UTF-8 is not read. The
  agent reads at most 200 distinct files per run.

**What leaves your machine.** With Anthropic or OpenAI, the file list and the contents of the files the agent reads are
sent to that provider under your key. With the Mock provider nothing is sent anywhere (a local or `--demo` review then
makes no network request at all).

**Known gaps** (see FOLLOWUPS P5-F08):

- `.gitignore` is not honoured: ignored files are listed and can be read unless a rule above skips them.
- Private keys under other names (`id_rsa.bak`, `*.p8`, `key.txt`, ...) are not detected; detection is by file name
  only, not by content.
- A directory named `.env` (for example a virtual environment) is walked; only files named `.env` are skipped.

Review a clean checkout, or move secrets out of the tree first, when you use a real provider.

## CI: GitHub Actions

A workflow that reviews each pull request and fails the job when a finding is `warning` or worse. The package is not on
npm yet, so the job builds the CLI from a clone. **This workflow has not been run in this build**; treat it as a
starting point.

```yaml
name: AI code review
on:
  pull_request:

permissions:
  contents: read
  pull-requests: read

jobs:
  review:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - name: Build the codereview CLI
        run: |
          git clone --depth 1 https://github.com/lawry98/codereview-ai.git "$RUNNER_TEMP/codereview-ai"
          cd "$RUNNER_TEMP/codereview-ai" && npm ci && npm run build:bins
      - name: Review the pull request
        env:
          ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
          GITHUB_TOKEN: ${{ github.token }}
          PR_URL: ${{ github.event.pull_request.html_url }}
        run: |
          if [ -z "$ANTHROPIC_API_KEY" ]; then
            echo "ANTHROPIC_API_KEY is not available (fork pull request?): skipping the review."
            exit 0
          fi
          node "$RUNNER_TEMP/codereview-ai/dist/cli.mjs" "$PR_URL" --fail-on warning
```

- The key comes from the repository secret `ANTHROPIC_API_KEY` (or use `OPENAI_API_KEY`); it is never printed, and
  everything the CLI prints is redacted of it.
- The guard skips the step when the secret is not available, as on pull requests from forks. Without it the Mock
  provider would run, and its simulated findings can also fail `--fail-on`.
- `GITHUB_TOKEN` lets the CLI read the pull request through the API (needed for private repositories, and for the
  higher rate limit).
- To review the checked-out tree instead of the pull request, add `- uses: actions/checkout@v4` and pass `.` as the
  target: that reviews the whole tree, not only the change.
- Each run spends tokens on your key, within the per-run limits above. The CLI does not comment on the pull request;
  for review comments on GitHub use the [GitHub App](GITHUB_APP.md).

## Zero keys: the Mock provider

Without `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` (or with `--provider mock`) the deterministic Mock provider runs. It
drives the real agent tools (for GitHub targets it really fetches the pull request or repository from GitHub), but its
findings come from simple pattern checks, not an AI. Its output is labelled everywhere: the notice on stderr, the
`SIMULATED: ...` line and the "Simulated review" summary in the text report, `"simulated": true` in the JSON, and the
`--fail-on` message. Never present it as a real review.
