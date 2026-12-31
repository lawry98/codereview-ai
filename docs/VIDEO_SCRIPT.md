# Video script: CodeReview AI in two minutes

A two-minute walkthrough that a person can record a voiceover for, mapped shot by shot to the silent footage that
`npm run demo:gif` produces. The script, the shot list and the production notes are here. The voiceover, the edit and
the "to record" shots are not done yet (see [Not done here](#not-done-here)).

- **Runtime:** 1:59 (eight segments, 119 seconds).
- **Narration:** 286 words, about 144 words per minute.
- **Source:** 1280x800 silent screen footage in [docs/video/](video/), plus [docs/screenshot.png](screenshot.png), one
  picture from `docs/images/`, one still of the README architecture diagram, and three shots still to be recorded.

## Purpose

Show in two minutes what the project is: an agent that reviews a pull request with read-only tools and shows every step,
the multi-agent mode (four specialists, then a merge, then a verifier), the other surfaces (CLI, MCP server, GitHub App)
and what signing in adds, how the benchmark will score it, and the architecture. The story follows
[WRITEUP.md](WRITEUP.md).

## Honesty rules (read before editing)

- **Everything shown is simulated.** Every clip is a replay of the bundled Mock recording `demo-ts-sql-injection` or a
  zero-key page (the home page `/` and `/evals`). It was recorded with `AI_PROVIDER=mock`, and no AI model was called.
  The voiceover says so in segments 2 and 3. The on-screen text says so in segments 2, 3 and 8. The picture in shot 5d
  is no replay: it shows a made-up account and made-up repositories with Mock reviews, on a fake GitHub, and its caption
  says so.
- **Keep the Simulated caption in frame.** The recorder put the caption "Simulated: Mock provider, no AI model was
  called" in the bottom-right corner of every frame. Do not crop it, scale it out of frame, or cover it with subtitles
  or lower thirds. Every shot that is not from the footage (terminal, Claude Code, GitHub App, README still, end card)
  gets a corner caption "Simulated: Mock provider" in the same place.
- **No metric in the narration.** Eval results are pending: no live run has happened, so nothing has been measured.
  The score and finding counts on screen come from a simulated run. They are not measurements, and the voiceover does
  not read them out.
- **No status claims.** Do not say or show that anything is deployed, registered, published, or has run on a real AI
  model. The GitHub App is not registered yet, and the voiceover says so. Nobody has signed in or posted through the
  real GitHub: show no real account in shot 5d.
- **Facts that are quoted** were checked against [published.generated.json](../src/core/evals/published.generated.json)
  when this script was written: 40 cases (6 demo examples plus 34 eval cases), 41 planted bugs, 12 clean cases,
  10 languages, and no published results. If they change, update segment 6.

## Source footage

| File | Length (ffprobe) | What it shows |
| --- | --- | --- |
| [video/01-home.webm](video/01-home.webm) | 10.56 s | The start page `/`. From 0.0 to 2.0 it holds: the form, the multi-agent switch and the list of example pull requests on the left, the diff of "Product search endpoint" on the right, with "Watch the recorded review" and "Simulated multi-agent recording, free." The form says "Without your own key, results here are simulated." At 2.0 another example is selected and its diff takes the right side. At 4.0 it is back. At 5.1 "Reveal planted bugs" opens the answer key with two bugs. From 7.1 it scrolls down; at 8.6 the planted SQL injection is in view, bracketed in the diff at lines 54 to 56, and it holds there. |
| [video/02-replay-multi-agent.webm](video/02-replay-multi-agent.webm) | 34.52 s | `/r/demo-ts-sql-injection`, restarted with "Replay" at 0.1; the first frame still shows the finished review. From 0.6 the picture is sharp: the title, "Demo recording", the "Simulated" sentence ("Recorded with the built-in Mock provider, not a real AI model.") and "Replaying a recording", with the diff beside them. At 1.5 all four specialists have started, one line each on the left. At 8.8 the first finding lands in the list and opens under line 37 of the file; more follow. At 12.8 the Activity tab: the steps, tool calls and reported findings of each specialist, with a slow scroll. At 20.1: the merge, with "Merged into f1/f5/f9" beside nine findings. At 22.6: the verifier, and back to the changes. At 23.6: done, with the summary, the counts, the score and three findings, each "Verified" (simulated check, Mock pattern heuristics). At 26.2 and 28.4 the second and the third finding, each under its line. At 31.5 "Left out" is open: nine duplicates, each with "Merged into fN" and "Reported by" its specialist. |
| [video/03-evals.webm](video/03-evals.webm) | 8.84 s | `/evals`. The contents and the size of the suite stay on the left. At 0.0: Results, "No results published yet". At 3.5: Benchmark, with the case counts and the two count lists. At 7.1: Methodology (matching rule, neutral zones, metric definitions). |
| [screenshot.png](screenshot.png) | still, 1280x800 | The start page with an example pull request and its diff. It has the same caption. |

Offsets are in seconds from each clip's first frame. They are the marks the recorder logged on its last run.

## Script

The timecodes are positions in the finished video. The word counts cover the narration only.

| # | In-out | Visual (source) | On-screen text | Narration | Words |
| --- | --- | --- | --- | --- | --- |
| 1 | 0:00-0:12 | The start page, held, with a slow push-in (shot 1, `01-home.webm`). | Title: **CodeReview AI**. Subtitle: "An agentic code reviewer that shows its work". | Most AI code review demos paste a snippet into a chat model and print the answer. Real review is harder: a pull request depends on files the diff never shows. | 30 |
| 2 | 0:12-0:25 | The examples: another one is selected, then the planted bugs of the first are revealed and bracketed in its diff (shot 2, `01-home.webm`). | Lower third: "Simulated: replays of bundled Mock recordings, no AI model was called". | CodeReview AI is an agent that explores a repository with read-only tools and shows every step. Every review here is simulated: the replays come from bundled Mock recordings, and no AI model was called. | 34 |
| 3 | 0:25-0:47 | The replay starts: four specialists at work on the left, findings landing in the list and under their lines on the right, then every step in Activity (shots 3a and 3b, `02-replay-multi-agent.webm`). | "Simulated Mock run, demo-ts-sql-injection, multi-agent". At 0:30: "4 specialists in parallel". | This simulated Mock run reviews a small TypeScript pull request with a planted SQL injection, in multi-agent mode. Four specialists, security, correctness, performance and maintainability, work in parallel. Each fetches the diff, reads the file and reports findings, which land under the lines they are about, with every tool call listed. | 51 |
| 4 | 0:47-1:01 | Merge verdicts, verifier verdicts, the summary, the findings one after the other in the code, then what was left out (shot 4, `02-replay-multi-agent.webm`). | At 0:47: "Merge: same file, overlapping lines, compatible category". At 0:50: "Verifier verdicts (simulated: Mock pattern heuristics)". | Then a deterministic merge folds duplicates, same file, overlapping lines, compatible category, and a verifier re-checks each surviving finding, keeping or dropping it with a reason. Findings left out stay visible, with who reported them. | 35 |
| 5 | 1:01-1:19 | Four short shots: the CLI in a terminal, the MCP server in Claude Code, a GitHub App review, and the text a signed-in person is about to post. The first three are still **to record** (shots 5a to 5c), and each has a fallback from the footage; the last is a picture (shot 5d). | 5a: "CLI, Mock provider (simulated)". 5b: "MCP server: get_run returns the bundled simulated run". 5c: "GitHub App, not registered yet". 5d: "Accounts: tested against a fake GitHub". | The same engine drives a CLI for CI, an MCP server for AI assistants, and a GitHub App that reviews each head commit, not registered yet. On the website, signed-in people keep a history and post chosen findings after seeing the exact text. | 43 |
| 6 | 1:19-1:35 | `/evals`: "No results published yet", then the benchmark counts, then the methodology (shot 6, `03-evals.webm`). | "Eval results: pending (no live run yet)". At 1:26: "40 cases, 10 languages, 41 planted bugs, 12 clean". | Results are pending: nothing is measured until a live run. The benchmark is ready: 40 cases in 10 languages, 41 planted bugs and 12 clean cases, scored against an answer key by file, lines and category. | 36 |
| 7 | 1:35-1:48 | The Mermaid architecture diagram from the README, as a still (shot 7, a README still to capture). | "One core engine, four surfaces". | Under the hood, each surface is a thin adapter over one core engine, with read-only tools, hard limits, and one typed event stream behind the review page, share links and evals. | 31 |
| 8 | 1:48-1:59 | End card over the dimmed start page (shot 8, `docs/screenshot.png`). | **github.com/lawry98/codereview-ai**. Under it: "Simulated Mock replays, eval results pending". | With no keys it runs on the Mock provider. Clone it and try the demos; live results will appear on the evals page. Link on screen. | 26 |
| | **1:59** | | | | **286** |

The segments add up to 12 + 13 + 22 + 14 + 18 + 16 + 13 + 11 = 119 seconds. If the read runs long, lengthen the holds
listed in the shot list. Do not speed up the replay.

## Shot list

"Hold" means a freeze frame of the given source frame. "Play" means the clip runs at 1x from the in mark to the out
mark. All footage is 1280x800 at 25 fps.

| Shot | In-out (video) | Source | Clip in → out (s) | Edit | In frame |
| --- | --- | --- | --- | --- | --- |
| 1 | 0:00.0-0:12.0 | [video/01-home.webm](video/01-home.webm) | 0.0 (freeze) | Hold 12.0 s with a slow push-in (scale 100 to 105). The page is static until 2.0 anyway. | The form, the multi-agent switch, the example list, the diff of the selected example, and the caption. |
| 2 | 0:12.0-0:25.0 | [video/01-home.webm](video/01-home.webm) | 0.0 → 10.56 | Play 10.56 s, then hold the last frame 2.44 s. It continues seamlessly from shot 1. | At 2.0 another example, at 4.0 back; from 5.1 the revealed answer key; from 8.6 the planted bug bracketed in the diff. |
| 3a | 0:25.0-0:27.7 | [video/02-replay-multi-agent.webm](video/02-replay-multi-agent.webm) | 0.6 (freeze) | Hold 2.7 s. | "Demo recording", the "Simulated" sentence and "Replaying a recording", with the diff beside them. |
| 3b | 0:27.7-0:47.0 | [video/02-replay-multi-agent.webm](video/02-replay-multi-agent.webm) | 0.6 → 19.9 | Play 19.3 s. Stop just before the first merge verdict. | The four specialists start (1.5); the first finding opens in the code (8.8, at about 0:36 in the video); Activity with the tool calls of each specialist (from 12.8). |
| 4 | 0:47.0-1:01.0 | [video/02-replay-multi-agent.webm](video/02-replay-multi-agent.webm) | 19.9 → 33.9 | Play 14.0 s. The clip runs 0.62 s longer; cut there. | The merge (20.1), the verifier and back to the changes (22.6), the result with the "Simulated" sentence and three "Verified" findings (23.6), the second and third finding in the code (26.2, 28.4), "Left out" (31.5). |
| 5a | 1:01.0-1:07.0 | **To record:** the CLI in a terminal ([commands](#5a-cli-in-a-terminal)) | (new) | 6.0 s. Type the command on camera and keep the `SIMULATED:` line in frame. | `node dist/cli.mjs --demo ts-sql-injection --provider mock` and its report. **Fallback:** hold [02-replay](video/02-replay-multi-agent.webm) at 24.0 for 6.0 s, dimmed, with the command and the line "SIMULATED: Mock provider, pattern heuristics only - not a real AI review." as on-screen text. At 24.0 the list shows the three findings the CLI prints (products.ts lines 37, 55 and 74, each "Verified"). |
| 5b | 1:07.0-1:11.0 | **To record:** the MCP server in Claude Code ([commands](#5b-mcp-server-in-claude-code)) | (new) | 4.0 s. Show the `get_run` call and its result. | `/mcp` listing `review_pr`, `review_repo` and `get_run`, then the `get_run` result with its `SIMULATED` line. **Fallback:** hold [02-replay](video/02-replay-multi-agent.webm) at 0.6 for 4.0 s, dimmed, with the on-screen text "MCP tools: review_pr, review_repo, get_run". That frame shows the title of the run that `get_run` with `demo-ts-sql-injection` returns. |
| 5c | 1:11.0-1:15.0 | **To record (after P5-F01):** a GitHub App review ([steps](#5c-github-app-review)) | (new) | 4.0 s. Scroll the review. | The App's COMMENT review with the "Simulated review" banner and `[Simulated]` inline comments. **Fallback:** [02-replay](video/02-replay-multi-agent.webm) 25.0 → 28.0: play 3.0 s, then hold 28.0 for 1.0 s, with the on-screen text "GitHub App: one COMMENT review per head commit, not registered yet". It shows the summary, then a finding under its line with "Kept." and "Reported by the security specialist." |
| 5d | 1:15.0-1:19.0 | [images/post-to-pull-request.png](images/post-to-pull-request.png), from `npm run demo:gif` | (still) | Hold 4.0 s. | "Check what will be posted" with the exact text, over the review it comes from. "Simulated review" stands at the top of the text and "[Simulated]" before the finding. Caption: "Simulated: made-up account and repositories, Mock provider". |
| 6 | 1:19.0-1:35.0 | [video/03-evals.webm](video/03-evals.webm) | 0.0 → 8.84 | Hold 0.0 for 3.0 s. Play 0.0 → 3.5. Hold 3.5 for 2.5 s. Play 3.5 → 8.84. Hold the last frame 1.66 s. Total 16.0 s. | "No results published yet" (0.0), the benchmark counts and lists (3.5), the methodology (7.1). |
| 7 | 1:35.0-1:48.0 | **README still to capture:** the Mermaid diagram in [README.md](../README.md), Architecture section | (still) | Hold 13.0 s with a slow pan down: the diagram runs top to bottom and is taller than the frame. Add the corner caption. | The four surfaces at the top, then the `src/core` engine (single agent, or four specialists, merge and verifier), then the typed `RunEvent` stream and what reads it (review page, recordings, share links, evals, `RunReport`). Capture it from the README rendered on GitHub (or any Markdown preview that renders Mermaid) at 1280x800, light theme. **Fallback:** hold [02-replay](video/02-replay-multi-agent.webm) at 3.5 for 13.0 s (the four specialists at work beside the diff), dimmed, with the flow as on-screen text: "web app, CLI, MCP, GitHub App → core engine → 4 specialists → merge → verifier → report". |
| 8 | 1:48.0-1:59.0 | [screenshot.png](screenshot.png) | (still) | Hold 11.0 s, dimmed to about half brightness. Fade to black over the last 1.0 s. | The start page, under the end card text. |

Every in and out mark lies within its clip's ffprobe length: 10.56, 34.52 and 8.84 seconds.

## Shots to record

These are the shots the footage lacks: Playwright recorded only the browser. Each one has a fallback in the shot list,
so the video can be finished without them. Recording them is part of follow-up P6-F01. Record at 1280x800 with a light
theme, like the footage, and a font size of at least 18 px. Add the corner caption "Simulated: Mock provider". Never show an API key, a
token, an email address or a private repository on screen. Clear the shell history and the prompt first if they hold
any of those.

### 5a CLI in a terminal

From a clone ([CLI.md](CLI.md) has the details):

```bash
npm ci                                                     # once, if node_modules is missing
npm run build                                              # next build, then dist/cli.mjs and dist/mcp-stdio.mjs
node dist/cli.mjs --demo ts-sql-injection --provider mock  # type this one on camera
```

`npm run build:bins` is faster if only the CLI and MCP bins are needed. `--demo` makes no GitHub request, and
`--provider mock` makes the run simulated even if a key is set in the shell. The output was checked when this script
was written. stderr shows "Using the Mock provider: results are simulated." and a few `> Step` progress lines. The
report starts with `Review: demo/ts-sql-injection`, `Status: done` and
`SIMULATED: Mock provider, pattern heuristics only - not a real AI review.`, then lists three critical security
findings in `src/routes/products.ts`. The exit code is 0.

### 5b MCP server in Claude Code

From the same clone, after the build above ([MCP.md](MCP.md) has the details):

```bash
claude mcp add codereview-ai -e AI_PROVIDER=mock -- node /absolute/path/to/codereview-ai/dist/mcp-stdio.mjs
claude mcp list                                            # codereview-ai should be listed and connected
```

`-e AI_PROVIDER=mock` keeps the server on the Mock provider even if the shell has an AI key. In a Claude Code session,
run `/mcp` to show the server and its three tools. Then ask: "Use the codereview-ai get_run tool with id
demo-ts-sql-injection and list the findings." `get_run` only reads the bundled recording: it makes no GitHub request
and calls no AI provider. Keep the tool result, with its `SIMULATED` line, in frame. The assistant's reply around the
tool result comes from Claude Code's own model, not from the reviewer, so keep the on-screen text clear on this point:
"get_run returns the bundled simulated run". Hide the account name and the email address in the Claude Code UI. The MCP
server has never been connected to Claude Code before (MCP.md, Status). If it fails, use the fallback and note the
failure in the follow-up.

### 5c GitHub App review

Only after P5-F01: the App is registered and installed as [GITHUB_APP.md](GITHUB_APP.md) describes, on a deployment
with the three `GITHUB_APP_*` settings and **no** AI key, so that the Mock provider reviews. Open a small pull request
in a throwaway test repository where the App is installed. The `ts-sql-injection` example's change is a good
candidate. Wait for the App's COMMENT review, then record the pull request page with the "**Simulated review**
(Mock provider: pattern heuristics, not an AI review)" banner and one `[Simulated]` inline comment. If the App was only
ever run with a real AI key by then, do not use that review here: use the fallback, because the narration and the
captions describe a simulated video.

## Production notes

- **Source format.** The footage is silent VP8 WebM at 1280x800 (16:10) and 25 fps. Edit on a 1280x800, 25 fps
  timeline. For a 16:9 platform, pillarbox it (scale it to 1728x1080 and centre it on a 1920x1080 canvas) rather than
  crop it, so that the caption stays in frame. If the editor cannot import VP8, convert a clip first, for example
  `ffmpeg -i docs/video/02-replay-multi-agent.webm -c:v libx264 -pix_fmt yuv420p -crf 18 -r 25 02-replay.mp4`.
- **Timing.** Use holds (freeze frames) to fit the voiceover, not speed changes, so that the replay plays as it was
  recorded. Keep the total between 1:45 and 2:00.
- **Voiceover.** Read the Narration column as written, at a calm pace (about 144 words per minute). Read the numbers
  in segment 6 in full ("forty cases"). Record at 48 kHz and normalise to about -16 LUFS integrated. Music is optional;
  if used, keep it well under the voice.
- **Subtitles.** Make an SRT file from the Narration column, one sentence per cue, at most two lines of about 42
  characters. Place the subtitles so that they never cover the bottom-right Simulated caption (keep them centred and
  narrow, or raise them). Upload the SRT file with the video and burn it in for platforms that autoplay muted.
- **Lower thirds and labels.** Use the On-screen text column. Keep each label on screen for at least 2 seconds, and
  never cover the caption.
- **Export.** H.264 MP4, High profile, yuv420p, CRF 18 to 20, 25 fps, `+faststart`, AAC 48 kHz stereo at
  160 kbit/s; 1280x800, or 1920x1080 pillarboxed. Optionally also export a VP9 WebM.
- **Short version.** [demo.gif](demo.gif) (800x500, 19.7 s) is the same replay at a fixed 1.75x speed with the same
  caption. Use it where a silent loop is enough, not in the edit.

## Re-recording the footage

```bash
npm run demo:gif -- --check   # checks the prerequisites only: preinstalled Playwright and its Chromium, OpenSSL, ffmpeg, ffprobe
npm run demo:gif              # builds a copy, then records docs/demo.gif, docs/video/, docs/images/ and docs/screenshot.png
```

The recorder is [scripts/record-demo-gif.mjs](../scripts/record-demo-gif.mjs). It builds a copy of the app
(`--work <dir> --skip-build` uses the last one again), starts it on a free localhost port with the Mock provider and
without a way to the network, and records with the preinstalled Playwright Chromium. It refuses to start while the
environment holds a credential of the app (`env -u GITHUB_TOKEN npm run demo:gif`). It stops the server it started, and
is never run by CI, the gate or the tests. `--out <dir>` writes elsewhere for a first look, and `--screens-only` takes
only the pictures. Its log lists each clip's length and the offsets of its marks. After a re-recording, compare these
with the Source footage table and the Clip in → out column above (or run
`ffprobe -v error -show_entries format=duration -of csv=p=0 docs/video/02-replay-multi-agent.webm`). Move any mark that
shifted. Small shifts are normal: two runs in a row differed by 0.1 s. If the three clips ever total more than
20,000,000 bytes, the recorder leaves `docs/video/` uncommitted (gitignored), but the clip names stay the same.

## Not done here

The voiceover, the edit, recording shots 5a to 5c and capturing the README still in shot 7, the subtitles, the export,
hosting the video and linking it from the README are all follow-up **P6-F01**. P6-T05 records it in
[FOLLOWUPS.md](../.orchestrator/FOLLOWUPS.md). After the first live eval run (P6-F02), segment 6 and the end card may
state results only once the README and the write-up publish them. Until then, "pending" is the only true statement.
