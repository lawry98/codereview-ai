# UI proposals: what is still open

This file began as a list of ideas from the interface redesign. They are built: titles on findings, the diff of a pull
request with exact links, a lasting address, the cost of a run and what the server runs, and for people who sign in a
history with figures, their pull requests, private notes, posting to GitHub and a settings page. How they work is in
[WEB_APP.md](WEB_APP.md). What follows is not done, and the interface does not hint at it.

## Record the demo examples with a real model

The six bundled recordings come from the Mock provider, which only matches patterns. They miss most of the planted bugs,
are older than the short titles of findings, and so undersell the reviewer. It needs no interface work, only somebody
with a key:

- An Anthropic or OpenAI key in the shell (`.env.local` is not read), and a spending limit of about 15 US dollars set at
  the provider.
- Between 6 and 12 minutes, at most about 24. One example first, then all six:

  ```bash
  read -rs ANTHROPIC_API_KEY && export ANTHROPIC_API_KEY
  npm run record -- --live --slug ts-sql-injection
  npm run record -- --live --max-tokens 2400000
  ```

- **Cost, estimated and never measured:** all six together likely about 7 US dollars with the default Anthropic model at
  its list price, possibly between 1.40 and 12, and about half with Sonnet or the default OpenAI model (whose price in
  `src/core/llm/pricing.ts` is not verified). How much the model thinks is the least certain part. The script prints an
  estimate of its own before the first call and only replaces a recording when its run finished.
- Before that, look at `VERIFIER_MAX_OUTPUT_TOKENS` in [`verify-protocol.ts`](../src/core/agent/verify-protocol.ts). A
  model that always thinks may use up the 1,024 tokens before it answers; the finding then ends as "Not verified".
- Afterwards read each finding against the answer key, keep the wrong ones, run `npm run demo:gif`, and correct the
  texts that call the recordings simulated: [README](../README.md), [WEB_APP.md](WEB_APP.md), [WRITEUP.md](WRITEUP.md),
  [VIDEO_SCRIPT.md](VIDEO_SCRIPT.md) and [demo/README.md](../demo/README.md#recordings), where the flags are explained.
  Six recordings are no measurement: the eval results stay pending.

## Choices for the owner

| Today | The other way | What it takes |
| --- | --- | --- |
| The list of reviews lasts 12 months, a review itself 30 days | Keep reviews longer | `SHARE_TTL_DAYS`, up to 365. It keeps every share link longer, too, and takes more room in the store. Keeping only a person's own reviews longer needs code |
| With a private GitHub App only its owner, or the members of its organization, can sign in, but every visitor sees **Sign in** | Let everybody in | A public App, best a second one without a webhook ([Who can sign in](GITHUB_APP.md#who-can-sign-in)) |
| Each installation of the App has a daily limit, all of them together have none | A total limit | A second counter beside `GITHUB_APP_DAILY_LIMIT`. Needed before an App with a webhook goes public |
| Signing in gives no more free runs | A budget per account | A counter per account, and a decision about its size |
| The website refuses private repositories | Review them with the person's own GitHub token | Reading code with that token, no share link for the result, and a rule for how long such a review is kept |
| When the 301st review pushes the oldest off the list, that one's link lives on until it expires | End the link with the entry | A small change in `src/core/account/history.ts` |

## Known gaps

- **Reviews of a whole repository show no code**, only the findings with links to their lines. The agent reads files in
  pieces, and showing them would need an own budget and redaction for what it read.
- **A comment on a finding cannot be edited**, only deleted and written anew.
- **Large text and wide spacing together:** with twice the text size and the letter spacing of WCAG 1.4.12 at once, the
  name of the app is higher than the header between 375 and 768 pixels. Each alone fits.
- **Twice the text size at 320 pixels:** the start page and **Pull requests** scroll sideways by up to 13 pixels.
- **Where scroll bars take room, the line between the two sides lies over the right half of the left side's bar.** Pulling
  down there does nothing, and a press changes the width. The left half scrolls as usual.

## Not tried

Everything about accounts has run only against a fake GitHub and a fake store, and the interface only in Chromium.
Nobody has yet signed in or posted on the real GitHub ([First tests](GITHUB_APP.md#first-tests)), listened to it with a
real screen reader, or opened it in Safari.
