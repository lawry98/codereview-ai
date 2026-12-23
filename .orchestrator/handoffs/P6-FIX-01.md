# P6-FIX-01 handoff: fix the two UI bugs in the demo assets, then re-record

Status: DONE. The gate is green and the work is committed (SOLO mode).

## Root causes and fixes
1. **Gallery card buttons (bug 1).** The two actions sat in `grid sm:grid-cols-2`. That gives two `minmax(0,1fr)`
   columns keyed to the viewport, not to the card. In the 3-column gallery (`xl`, 1280 px and wider) a card is only 331 px
   wide, and at 768 px (2 columns) it is 352 px. So the "Watch recorded run" button was squeezed to 134 px (145 px at
   768) while its nowrap icon and label need 156 px. The content spilled 11 px past both edges (6 px at 768), across its own border and into
   the 12 px gap before "Run live". The button boxes never intersected, but the text ran into the other button.
   **Fix:** the row is now `flex flex-wrap gap-3` and each action column is `flex grow basis-48 flex-col gap-1.5`.
   A flex item never shrinks below its content-based minimum width. So the two actions sit side by side only when both
   buttons fit, and otherwise stack at full width, at any card width, font or zoom level, with no breakpoint to keep in
   step with the text. A short comment in the markup says why. (Decision P6-FIX-01-01.)
2. **React #418 on `/r/[id]` (bug 2).** `next dev` (it writes only `.next/dev`) printed React's diff. It pointed at the
   `<noscript>` hint in `RunReplay`:
   `+ " Turn on JavaScript to watch the agent's steps; …"` / `- " Turn on JavaScript to watch the agent&#x27;s steps; …"`.
   The server escapes `'` as `&#x27;`. A browser with JavaScript on parses `<noscript>` content as raw text. React
   hydrates `<noscript>` children as text, so it compared `agent's` with the literal `agent&#x27;s`. This is not a time zone,
   locale, `Date.now` or random-id problem: the dates on the page are already formatted in UTC on the server.
   **Fix:** the typographic apostrophe `’`, which React does not escape. The wording and the no-JS behaviour are unchanged.
   A comment says the `<noscript>` must hold plain text. I did not use `suppressHydrationWarning`: the text is static,
   and the mismatch was a real one. (Decision P6-FIX-01-02.)

## Files changed
- `src/components/DemoExamples.tsx`: the action row classes and a 2-line comment.
- `src/components/RunReplay.tsx`: the `<noscript>` apostrophe and a 2-line comment.
- `src/components/DemoExamples.test.tsx`: a new test. "puts the two actions in a wrapping row instead of fixed
  columns, so the buttons never overlap" pins a wrapping flex row, `grow` + `basis-*` columns, no `min-w-0` or
  overflow clipping, and nowrap buttons. jsdom has no layout, so it checks classes. It fails on the old grid markup
  (checked with `git stash`).
- `src/components/RunReplay.test.tsx`: a new test. "hydrates its server-rendered markup without a mismatch" takes
  the `renderToString` markup and runs `hydrateRoot` on it in jsdom. Vitest's jsdom runs with `runScripts: "dangerously"`, so like
  a browser it parses `<noscript>` as raw text. The test asserts that `onRecoverableError` and `console.error` are never
  called, that the replay starts and that the share field switches to the absolute URL. It also checks directly that the
  `<noscript>` markup holds no HTML entity. On the old text it fails both ways, through `onRecoverableError` and
  through the entity check (checked). (Decision P6-FIX-01-03.)
- Regenerated: `docs/demo.gif`, `docs/screenshot.png`, `docs/video/01-home.webm`, `docs/video/02-replay-multi-agent.webm`,
  `docs/video/03-evals.webm`.
- `.orchestrator/TASKS.md` (the orchestrator's P6-FIX-01 entry), `.orchestrator/DECISIONS.md` ([orchestrator-06] plus
  P6-FIX-01-01..03), and this handoff.
- Existing tests are unchanged. The suite went from 3242 to 3244 tests.

## Before / after evidence
I used a Playwright probe in my scratch area. It loads Playwright with `createRequire` (no `playwright install`),
starts `next start -H 127.0.0.1` with `AI_PROVIDER=mock` and an `env -i` environment, aborts every non-localhost
request, and runs Chromium with a dark color scheme. It checked all 6 cards at each width. For every card it took both
buttons' boxes, used a DOM Range to get each button's content box (icon + label), and checked: box overlap, content of
one button over the other button, `scrollWidth > clientWidth`, and buttons outside the card.

Button boxes are `left,top,width,height` in px, for the first card:

| viewport | before: watch / live | before: result | after: watch / live | after: result |
|---|---|---|---|---|
| 320 | 41,1422,238,36 / 41,1498,238,36 | ok (stacked) | same | ok (stacked) |
| 640 | 49,922,265,36 / 326,922,265,36 | ok | same | ok (side by side) |
| 768 | 49,944,145,36 / 206,944,145,36 | **6/6 cards overflow, 6 px spill** | 49,944,302,36 / 49,1020,302,36 | ok (stacked) |
| 900 | 49,902,178,36 / 239,902,178,36 | ok, but flush | 49,902,368,36 / 49,978,368,36 | ok (stacked) |
| 1024 | 57,862,205,36 / 274,862,205,36 | ok | same | ok (side by side) |
| 1279 | 153,862,221,36 / 386,862,221,36 | ok | same | ok (side by side) |
| 1280 | 153,924,134,36 / 299,924,134,36 | **6/6 cards overflow, 11 px spill** | 153,924,281,36 / 153,1000,281,36 | ok (stacked) |
| 1366 | 196,924,134,36 / 342,924,134,36 | **6/6 overflow, 11 px** | 196,924,281,36 / 196,1000,281,36 | ok (stacked) |
| 1440 | 233,924,134,36 / 379,924,134,36 | **6/6 overflow, 11 px** | 233,924,281,36 / 233,1000,281,36 | ok (stacked) |

Widths probed: 320, 375, 414, 640, 700, 767, 768, 900, 1024, 1100, 1279, 1280, 1366 and 1440. Before the fix: 24
overflowing buttons, 0 intersecting boxes. After: 0 overflowing and 0 overlapping, both in `next dev` and in the
built app, and the document never scrolls sideways.

Console on `/r/demo-ts-sql-injection` in the built app, after waiting 3 s:
- Before: `pageerror: Minified React error #418; … args[]=text&args[]=`. Seen in the UTC and America/Los_Angeles time zones.
- After: 0 errors and 0 warnings in both time zones. `/` and `/evals` also give 0 errors and 0 warnings.
- The recorder no longer prints its hydration warning.

## New assets (`npm run demo:gif`, full run including its own `next build`, exit 0)
| asset | bytes | details (ffprobe) |
|---|---|---|
| docs/demo.gif | 6,519,285 (< 8,000,000) | gif, 800x500, 10 fps, 187 frames, 18.7 s; cut from clip 02 at 1.75x, from 0.0 s. The 960px rung came out at 8,859,409 bytes, so the recorder moved to the 800px rung, as in T01 |
| docs/screenshot.png | 173,902 | 1280x800 PNG, home gallery with the stacked buttons |
| docs/video/01-home.webm | 1,016,149 | vp8, 1280x800, 25 fps, 9.04 s, silent |
| docs/video/02-replay-multi-agent.webm | 3,394,759 | vp8, 1280x800, 25 fps, 32.72 s, silent |
| docs/video/03-evals.webm | 821,452 | vp8, 1280x800, 25 fps, 8.36 s, silent |
| footage total | 5,232,360 (<= 20,000,000) | committed |

Frames I looked at:
- The screenshot, and clip 01 at 0.5, 4.5 and 8.0 s: every card shows "Watch recorded run" at full width, then the
  "Simulated recording" and "Multi-agent" badges, then "Run live". Nothing overlaps.
- The GIF at 0.5 s: header with the "Demo recording" and "Simulated" badges and the Mock note. At 9 s: the lanes. At
  13 s: merge and verifier verdicts. At 18.5 s: dropped findings.
- Clip 02 at 26 s: summary with the Simulated note, multi-agent counts and the Verified badges. Clip 03 at 7 s:
  methodology.
- The caption `Simulated · Mock provider · no AI model was called` is in every frame.

## Clip list, durations and marks (for P6-T03; offsets in seconds from each clip's first frame)
Every frame of every clip and of the GIF shows the injected caption at the bottom right. Recording starts once the
page and caption are on screen. The app's own "Simulated" badges are in the gallery cards, the replay header and the
results.

1. `01-home.webm`, 9.0 s: home page `/`.
   - 0.0: hero, the "Try an example" tab, credits panel, multi-agent toggle, and the gallery heading at the bottom.
   - 1.5: slow scroll starts.
   - 4.0: gallery in view. The "Example pull requests with planted bugs" heading passes under the navbar, and the first
     row of three cards is fully visible. Each card shows "Watch recorded run", then the "Simulated recording" and
     "Multi-agent" badges, then "Run live", stacked.
   - 7.5: scrolled to the end: the second row of cards and the footer. Holds to 9.0.
2. `02-replay-multi-agent.webm`, 32.7 s: `/r/demo-ts-sql-injection`, no `?speed=`. The replay is restarted on camera
   with "Replay again" at 0.0.
   - 0.0: header with the "Demo recording" and "Simulated" badges, "Produced by the deterministic Mock provider, not a
     real AI model.", and Final result score 1/10, 3 findings. The timeline shows "Starting…".
   - 1.8: all four specialist lanes have started (the fourth is below the fold).
   - 3.0: the camera glides down. All four lanes (Security, Correctness, Performance, Maintainability) are in view, and
     the camera then stays pinned to the newest step.
   - About 8 to 18: report_finding calls with "critical / Security" finding cards in the lanes.
   - 19.9: first merge verdict. "Merging specialist findings" shows nine "Merged into f1/f5/f9" badges.
   - 22.4: first verifier verdict. "Verifying 3 findings" shows three "Verified" badges.
   - 23.4: done: "Review finished: score 1/10, 3 findings".
   - 25.3: summary in view: the finished row, the "Simulated / Mock reviewer…" note, and Overall Score with
     "Multi-agent, Reported 12, Merged 9, Dropped 0, Kept 3". Below it, the Security card with the "Reported by
     Security" and "Verified" badges.
   - 29.3: "Dropped findings (9)" is open and in view, with rows showing "Merged into fN" and "Reported by
     <specialist>". Holds to 32.7.
3. `03-evals.webm`, 8.4 s: `/evals`.
   - 0.0: title, intro, and Results "No results yet / No real benchmark run has been published".
   - 3.5: Benchmark: 40 cases, 41 planted bugs, 12 clean, 10 languages, plus the two count tables.
   - 6.5: Methodology: matching rule, neutral zones, metrics. Holds to 8.4.

GIF timeline (clip 02 offset / 1.75):

| moment | time in GIF |
|---|---|
| four lanes in view | about 1.7 s |
| first merge verdict | about 11.4 s |
| verifier | about 12.8 s |
| done | about 13.4 s |
| summary | about 14.5 s |
| dropped findings | about 16.7 s |
| end | 18.7 s |

Compared with T01: clip 03 is 8.4 s instead of 8.3 s, the "dropped findings open" mark is 29.3 s instead of 29.2 s, and
the home clip shows the stacked buttons. Everything else is the same. The replay's share field shows
`http://localhost:<random port>/r/demo-ts-sql-…`, and the port changes on every run.

## Gate (on the final source, before re-recording)
- `npm run lint` ✓
- `npm run typecheck` ✓
- `npm test` ✓: 106 files, 3244 tests
- `npm run build` ✓: next build, tsup, and check-bins all ok
- The recorder rebuilt `.next` with the same source afterwards and exited 0.
- Processes: I stopped every server I started by its process group: `next start` twice, and `next dev` once. The
  recorder stopped its own server. Each Playwright browser was closed in a `finally`. After the run no `next-server` or
  Chromium process was left, nothing was left in `/tmp/codereview-demo-*`, and I removed `.next/dev` (created by `next dev`).
- Live API spend: $0. The only network traffic was to localhost.

## Gotchas
- A `<noscript>` rendered by React must not contain `' " & < >`: React escapes them, and browsers with JavaScript on read
  `<noscript>` raw. The new RunReplay test guards the existing one.
- Production React only says `#418 args[]=text`. To get the exact diff, run `next dev`, which writes to `.next/dev`
  and leaves the production build alone in Next 16.

## Decisions
- [P6-FIX-01-01] Layout fix: a wrapping flex row with content-sized minimum widths (`flex flex-wrap`, `grow basis-48`).
  I chose it over a container query or another breakpoint because it wraps exactly when the buttons do not fit,
  whatever the card width, font or zoom.
- [P6-FIX-01-02] Hydration fix: the typographic apostrophe in the `<noscript>` text, plus a comment. I rejected
  `suppressHydrationWarning`, removing the hint, and moving it to the server component, which would still be hydrated.
- [P6-FIX-01-03] Tests: a jsdom `hydrateRoot` test, which reproduces the browser's raw-text `<noscript>` parsing, plus an
  entity check. The layout test is class-based because jsdom has no layout. The pixel check is the Playwright probe
  recorded above.
