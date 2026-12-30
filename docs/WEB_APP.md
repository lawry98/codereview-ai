# Web app and HTTP API

The web app is the main surface of CodeReview AI: a Next.js app that reviews a bundled demo pull request, a GitHub pull
request or repository URL, or a pasted snippet, and shows each agent run while it happens. This guide covers using it,
accounts, the multi-agent mode, sandbox proofs and the HTTP API behind it; how the interface is built is in
[DESIGN_SYSTEM.md](DESIGN_SYSTEM.md). The CLI, the MCP server and the GitHub App run on the same engine and have their
own guides: [CLI.md](CLI.md), [MCP.md](MCP.md), [GITHUB_APP.md](GITHUB_APP.md). Hosting is in
[DEPLOYMENT.md](DEPLOYMENT.md).

> **Status.** In this build the web app has run only on the Mock provider (simulated results, labelled **Simulated**),
> and no deployment exists yet; see the [README status](../README.md#status). Accounts have only run against a fake
> GitHub.

- [Run locally](#run-locally)
- [Try the demo](#try-the-demo) (free-run credits, bring your own key, share links)
- [Reading a review](#reading-a-review)
- [Review a GitHub PR](#review-a-github-pr)
- [Paste code](#paste-code)
- [Accounts](#accounts) (history, pull requests, notes, posting, what is kept)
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

**Browser checks.** `npm run e2e` builds a copy of the app and runs its scenarios in Chromium, with the Mock provider
and a fake GitHub on this machine, without accounts and with them; `npm run e2e:serve` leaves that server up for a look
by hand. It prints a link per made-up person that signs you in: use it in a normal browser, because **Sign in** leads to
the real GitHub there. Both need OpenSSL and a global Playwright with Chromium, and refuse to start while the
environment holds one of the app's credentials (`env -u GITHUB_TOKEN npm run e2e`). They are not part of `npm test`, the
build or CI. Options: `npm run e2e -- --help`, `npm run e2e:serve -- --help`.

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
cap. The key is kept in the page's memory only (never Web Storage, cookies or the URL), sent only with your review
requests, used for that request alone, and never stored, logged, written to run events or included in share links
(streams and stored runs are redacted of it). **Forget key**, a reload, or going to another page of the app forgets it,
and it is never saved to an account. Because no cap limits these runs, at most 20 of them per IP address and UTC day get
a share link; later ones run to the end but are not saved.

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
(`X-Robots-Tag: noindex`), but treat a link as public. A link shows the same to everybody: never who started the review,
nor anything of [your notes](#notes-on-findings). It also keeps working when the repository is made private later, until
it expires or you delete the review from your account. Snippet reviews (`/api/analyze`) are not saved.

What production needs for credits and share links (Upstash, `DEMO_SIGNING_SECRET`):
[DEPLOYMENT.md](DEPLOYMENT.md#demo-credits-byok-and-share-links).

## Reading a review

A running, finished or shared review has the same page. On the left are the title, what the review is doing now, the
summary, the counts per severity, the score and the findings, worst first. On the right is the source, where each
finding is a bracket around its lines with a note below them: a short title, the problem, the suggested fix, the sandbox
proof if there is one, and what the verifier said. Runs from before findings had titles, and findings a model gave none,
show the problem in its place. Selecting a finding in one place shows it in the other, and its id is in the address
(`#f4`), so a finding can be linked and Back works. A pull request has its title under the number. The line between the
two sides moves with a drag or the arrow keys, and a press on it goes to the next of three widths. Below 1024 pixels (at
the usual text size) the two stand in one column, with a bar at the bottom that walks the findings.

- **Demo examples and snippets** show the code. **Pull requests** show their diff under **Changes**, with the findings in
  it. A finding outside the diff stands at the top of its file, or below all files when its file did not change. Links
  open the file on GitHub at the reviewed commit.
- **Limits of a pull request's diff:** the first 300 files, the first 20,000 characters of each, and 256 KiB together, the
  smallest first; a file without its diff says why. Keys and tokens are replaced by `[REDACTED]` without moving a line, and
  a diff where that is not possible is left out. A saved run is at most 512 KiB, so it can hold fewer diffs, and a failed
  one holds none.
- **Repositories**, and pull requests that GitHub sends no diff for, show no code: findings are listed by file, and each
  location opens the lines on GitHub.
- **Filters:** the severity counts, **Category**, **File** and **Status**, and on your own reviews **Progress**, narrow
  the list and the notes. Merged and dropped findings are under **Left out**; provider, model, duration, tokens, cost,
  steps and counts are under **Run details**.
- **Cost** is worked out from the run's tokens and the list prices in `src/core/llm/pricing.ts`, so the bill can differ.
  It is left out when it is not fully known: simulated and failed runs, models without a price there, and runs in which
  a call to the model gave no answer, because the provider may bill that one too.
- **Activity** has every step, tool call and result of the run, by specialist in multi-agent runs. Opening a row shows
  the raw tool name, the whole input and the whole result.
- **Keyboard:** `j` and `k` move through the findings, `Enter` opens one, `Esc` goes back to the list, `c` copies the
  suggested code, `a` switches to Activity and `?` lists the shortcuts, with a switch to turn the single keys off. On
  your own reviews `r` resolves the finding that has the focus, else the selected one, and `d` dismisses it; the same
  key opens it again.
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

## Accounts

An account keeps your reviews in a list, starts one from your pull requests, holds private notes on findings, and posts
findings to GitHub in your name. Nobody needs one to review public code, and it gives no more free runs. Accounts exist
only where the owner of the server has [set them up](GITHUB_APP.md#sign-in-for-the-web-app); elsewhere there is no
**Sign in** and nothing else on the page changes.

**Sign in** (in the header) opens a page that says what the app keeps about you. **Sign in with GitHub** there leads to
GitHub, which asks whether this app may act for you, and then back to the page you were on, with the finding that was
open. The app reads your user name and id and, when you open **Pull requests**, the repositories that both you and its
GitHub App can reach. Who may sign in is up to the [owner of the server](GITHUB_APP.md#who-can-sign-in); others get a
"404" page from GitHub. A sign-in lasts 30 days, in up to 20 browsers at once.

Signed in, **Reviews** and **Pull requests** stand beside the wordmark, and your name opens a menu with **Settings** and
**Sign out**. Where the header has no room for the two, as on a phone, they are in the menu. Signing out takes
everything private off every open tab of this browser, also when you press Back afterwards.

### Your reviews

**Reviews** lists what you started while signed in: pull requests, repositories and live runs of the examples, failed
ones included. Not in the list are pasted code, replays, reviews that you stopped or that could not be saved, those from
before you signed in, and those from the CLI, an MCP client or the GitHub App. A row opens the review, for as long as
its share link works (`SHARE_TTL_DAYS`, 30 days by default). After that the row stays with its counts, says **No longer
available** and leads nowhere: findings, code and your notes are gone.

![Simulated: the reviews of a made-up account, with figures, findings per week by severity, and the list](images/reviews.png)

*Simulated: a made-up account, made-up repositories and Mock reviews.*

The figures are for the last 5 weeks, 13 weeks (the choice at first) or 12 months, for all repositories or one. The
examples together count as one repository, **Examples**.

| Figure | What it counts |
| --- | --- |
| reviews | Finished ones, failed ones, and those that a limit ended early. The text says how many failed or **stopped early**, because those can have missed something. |
| findings | Those that were kept, but none of failed reviews. A problem that is found again in a later review counts again. |
| handled | The findings that you resolved or dismissed. |
| cost | At [list price](#reading-a-review), for the reviews whose cost is known; the text says how many those are. |

The chart shows the findings per week or month, one lane per severity, and a table below it has the same numbers. A
period is made of whole weeks from Monday, or whole months, in UTC, and includes the current one. **Simulated reviews**
are listed but not counted as soon as the period has a real one; when all are simulated they are counted, and the page
says so.

Search looks in titles and repository names. **Delete** on a row removes the review with its findings and your notes,
and its share link stops working for everybody. Back from a review leads to the same place in the list, with the same
period, repository and search; pull requests do the same. That is kept with the tab's history, not in the address.

### Pull requests

**Pull requests** lists the public repositories that the GitHub App is installed on and that you can reach, and the pull
requests of one of them. Private repositories cannot be reviewed on the website and are only counted; archived ones are
left out. **Change repositories on GitHub** leads to the App's settings there. When the server also uses the App for
[automatic reviews](GITHUB_APP.md#before-you-install-it), the page says so before you install it: separately from the
website, the App then reviews new and updated pull requests by itself in every repository it is given, private ones too,
and posts the result there as a review. The state (**Open**, **Closed**, **All**) is asked of GitHub, 50 at a time
and at most 1,000; **Drafts** and the search work on what is loaded.

**Review** starts at once, on the start page, and uses a free run like every other review; with none left, the start
page asks for your own key. The page says how many are left and has its own switch for a multi-agent review. Each pull
request says when you reviewed it last and with what result, or **New commits since the last review**. It says so when
that review was simulated or stopped early, and a real review counts before a newer simulated one. No address starts a
review, so no link can spend your free runs.

### Notes on findings

Each finding of a review of your own has **Your notes**: **Resolve**, **Dismiss** (either can be undone with **Reopen**)
and comments of up to 2,000 characters, 100 per review. A comment cannot be changed, only deleted, and **Undo** brings
it back while the finding is open. Notes change neither the counts nor the score of the review, and a new review of the
same pull request starts without them. The menu **Progress** filters by open, resolved and dismissed.

A review is yours when you were signed in as it started. One from before, or from somebody else, never gets notes; **Run
details** says so, and whoever signs in on such a review is offered to review it again.

Notes belong to your account and are not part of the review: nobody else sees them, at the share link or anywhere else
on the site, and nothing there says that there are any. They are stored as you typed them, apart from the [secrets of
the server](DEPLOYMENT.md#what-is-redacted), so whoever runs the server could read them. They end with the share link;
the list keeps the number of handled findings. When your sign-in ends by itself while you write, the page shows the
unsent text once more, so you can copy it. It is gone once you close that dialog or leave the page, and at once when you
sign out yourself.

When the connection is lost while a comment is saved, the page looks whether it arrived. If it cannot find out and you
correct the text before you save again, both versions can end up in the list: delete the one you do not want.

### Posting to the pull request

A finished review of a pull request in your account has **Post to pull request** below its findings.

1. **Choose** up to 30 findings. Those you have not handled yet are ticked.
2. **Preview** shows the exact text. A finding goes to its line when the pull request's diff has that line, else into
   the text of the review.
3. **Post** sends that text, as one review by you that only comments: it never approves and never requests changes. It
   holds no score, no summary and no link to this app's review.

![Simulated: the exact text of a finding before a made-up account posts it to a pull request, over the review it comes from](images/post-to-pull-request.png)

*Simulated: a made-up account, made-up repositories and Mock reviews, on a fake GitHub.*

- **Refused** are posts when the pull request has new commits, when its repository is not public any more or has a new
  name, when the GitHub App is not installed on it, and for findings that are on it already. The dialog says which one
  it is, that nothing was posted, and what helps. A preview is good for 15 minutes.
- **What is posted belongs to GitHub.** To change or delete a comment, open it there. The list says how many findings
  are posted, and they cannot be posted twice.
- **No answer from GitHub:** the findings are marked **Not confirmed by GitHub**, and nothing is sent a second time.
  Look at the pull request; a new preview after five minutes looks there itself and corrects the marks.
- **The text is made harmless,** because the author of the code had a say in it: hidden characters become visible, a
  link shows its address, nobody is mentioned, and no line begins with a command such as `/approve`. Bots with a syntax
  of their own can still react to it.

### Settings, and what is kept

**Settings** has the theme and the single-key shortcuts, which this browser keeps and which also work signed out. For
the account it has the default for the multi-agent switch, the connection to GitHub, and what is below.

| What | How long |
| --- | --- |
| The list of your reviews, with counts, score and cost | The last 300, for 12 months. The oldest goes first; its share link lives out its time. |
| A review itself: findings, code, share link, your notes | `SHARE_TTL_DAYS`, 30 days by default (one day without Upstash) |
| Your sign-in, with GitHub's token, encrypted | 30 days, or until you sign out |
| Your own API key and pasted code | Never |

- **Sign out everywhere** ends every sign-in of the account and removes this app's access on GitHub. When GitHub does
  not confirm the second part, the page says so and links to the place on GitHub where you can do it.
- **Delete history** deletes the list, the notes and the share links. **Delete account data** deletes the settings as
  well and signs you out everywhere. Neither can be undone. What you posted to GitHub stays there.
- **What both leave behind.** Links of reviews that had already left the list (the oldest, once there are more than 300)
  are no longer known to be yours: they hold no notes and no name, and end by themselves within `SHARE_TTL_DAYS`. After
  **Delete account data** the server also keeps, under your GitHub user id, a random value for 400 days, without which
  an old sign-in would work again, and counters of requests for up to two days. If you had just signed in again, a
  reference between the two sign-ins, without your id, stays for up to 15 minutes.
- **Signing out while a review runs:** a review belongs to the sign-in that started it. When you sign out first (in
  another tab, or everywhere), the review still finishes on screen, but it is deleted instead of saved: it has no link
  and is not in your list. Signing in again in the same browser does not count as signing out.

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

- **Start page:** the **Multi-agent review** switch (off at first, or as the settings of your [account](#accounts) say;
  not shown for pasted code) applies to the next live run, from a URL or an example's **Run live**. Replays are
  unaffected.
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
  | `saved` | After `done` or `error`, only when the run was saved | `id`, `expiresAt`, `durable` (`false` when another server instance would not find it) and `inHistory` (whether it is in the [reviews](#your-reviews) of the person who is signed in) |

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
(`githubApp: { configured }`), how `/api/mcp` authenticates (`mcp: { auth }`: `token`, `credits` or `misconfigured`) and
whether people can sign in (`accounts: { enabled }`). It never returns a secret value. Example response and every field:
[DEPLOYMENT.md](DEPLOYMENT.md#health-check).

### Account routes

For the app's own pages, not a public API. `/api/account/*` and sign-out need the session cookie, and every request
that changes something needs the `Origin` of the app. Bodies are JSON of at most 16 KiB. `<run>` is a share id in the
caller's own history, `<f>` a finding of it, `<c>` a comment. All types are in
[`src/lib/account-protocol.ts`](../src/lib/account-protocol.ts).

| Route | Body, or query | Answer |
| --- | --- | --- |
| `GET /api/auth/session` | | Always `200`: `{ "enabled": false }`, or the address where sign-in works and who is signed in |
| `POST /api/auth/github/start` | form field `returnTo` | `303` to GitHub |
| `GET /api/auth/github/callback` | `code`, `state` | `303` back to that page, or to `/sign-in?reason=denied`, `expired`, `busy` or `failed` |
| `POST /api/auth/sign-out` | `everywhere?: true` | `204`; with `everywhere` `{ githubRevoked }` |
| `GET`, `PATCH /api/account/settings` | `reviewMode` | The settings, and how much is kept |
| `GET`, `DELETE /api/account/history` | `confirm: "delete-history"` | `{ items }`, newest first; `204` |
| `DELETE /api/account/data` | `confirm: "delete-everything"` | `{ githubRevoked }` |
| `GET`, `DELETE /api/account/runs/<run>` | | `{ owned, triage, posting }`, or `{ "owned": false }` for any review that is not the caller's; `204` |
| `PUT .../runs/<run>/findings/<f>/status` | `status`: `open`, `resolved`, `dismissed` | The notes on the finding |
| `POST .../findings/<f>/comments`, `DELETE .../comments/<c>` | `text`, `id?` (made by the browser, so a repeated request adds nothing) | `201` with the comment; `204` |
| `GET /api/account/repositories` | | Connected public repositories, installations, how many private ones there are, and whether the App reviews by itself |
| `GET /api/account/pulls` | `owner`, `repo`, `state`, `page` | `{ pulls, nextPage }` |
| `POST .../runs/<run>/post/preview` | `findingIds`, `placement`: `inline`, `body` | The exact text, with `previewId` and `contentHash` |
| `POST .../runs/<run>/post` | `previewId`, `contentHash` | `201` `{ url, inlineCount, bodyCount }` |

Errors are `{ "error": string, "code": string }`. `404` `not_found` is the same whether something never existed, was
deleted, belongs to somebody else, or accounts are off. `401` means that the sign-in has ended (`signed_out`) or that
GitHub wants a new one (`github_reauth`); `429` comes with `Retry-After`. Answers are never cached. How the routes are
guarded and how to add one: [ARCHITECTURE.md](../.orchestrator/ARCHITECTURE.md#accounts).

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
| GitHub     | GitHub REST API (`@octokit/rest`); sign-in with the GitHub App    |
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
│   ├── api/auth/, api/account/ # Sign-in, and everything that belongs to an account; every route made by lib/account-guard.ts
│   ├── layout.tsx             # Root layout: metadata, fonts, theme, header, toasts
│   ├── page.tsx               # Start page; becomes the review workspace in place when a run starts
│   ├── r/[id]/page.tsx        # Share page: the workspace on a saved run, server-rendered, with replay
│   ├── evals/page.tsx         # Eval results, benchmark and methodology (static, from the published index)
│   ├── sign-in/, reviews/, pulls/, settings/ # Account pages: a frame from the server, the data from api/account
│   └── globals.css            # Design tokens for both themes, base styles, shared utilities
├── components/
│   ├── ui/                    # Primitives (Radix UI): button, input, menu, tabs, dialog, disclosure, ...
│   ├── shell/                 # Header, account and theme menu, footer line, history guard
│   ├── review/                # Shared atoms: severity mark and label, finding state, code block, Simulated note
│   ├── launch/                # Start page: URL form, run options, example list and pane, snippet editor
│   ├── workspace/             # A review: sheet, readout, filters, findings list, tabs, selection, shortcuts
│   ├── source/                # The code with its findings: files, diff rows, notes, GitHub links and report, sandbox proof
│   ├── activity/              # Every step and tool call of a run, by specialist
│   ├── account/               # Account pages, and the notes and the post dialog on a review
│   ├── evals/, not-found/     # The evals page and the two not-found pages
│   └── ByokPanel.tsx, CreditsNotice.tsx, LanguageSelector.tsx, RunReplay.tsx (with Replayer.tsx), ThemeProvider.tsx
├── core/                      # Framework-agnostic review engine (no Next.js imports)
│   ├── agent/                 # Review agent: tools, loop with hard limits, reviewTarget(); multi-agent specialists, merge, verifier
│   ├── sandbox/               # Sandbox proofs: Docker and Vercel Sandbox adapters, detection, prover flow, sandbox:check
│   ├── github/                # GitHub URL parsing, Octokit client, GitHub code source; App webhook, tokens, review builder and poster; repositories, pull requests and reviews of a signed-in person
│   ├── llm/                   # LLMProvider interface + Anthropic, OpenAI, Mock adapters, price table
│   ├── review/                # Review schema, prompt, reviewCode()
│   ├── source/                # CodeSource interface, path guards, in-memory and local-directory sources, search, reviewed diff
│   ├── store/                 # Key-value store (memory, Upstash)
│   ├── account/               # Accounts: sessions, tokens, history, notes, settings, posting, limits
│   ├── demo/                  # Demo example format, builder and bundled catalog
│   ├── runs/                  # Run recordings, redaction, replay pacing, share links
│   ├── evals/                 # Eval suite: case loader, matching and scoring, budget guard, runner, results, published index
│   ├── credits.ts, byok.ts    # Demo credits (visitor/IP/global caps) and bring-your-own-key
│   ├── config.ts, events.ts, errors.ts
│   └── index.ts               # Public API
├── mcp/                       # MCP server (review_pr, review_repo, get_run) and the stdio bin
├── cli/                       # The codereview command line
├── hooks/                     # Small shared hooks: media query, elapsed time, copy
├── lib/                       # View model of a run (review-model.ts, run-timeline.ts), diff rows, GitHub links, text formats, SSE (sse.ts), useReviewRun; guard, protocol and browser client of the account API
└── types/index.ts             # UI types and constants (derived from core)
```
