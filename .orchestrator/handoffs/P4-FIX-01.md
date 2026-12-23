# P4-FIX-01 - Redact secrets that were cut by truncation

## Status
DONE. Uncommitted, as instructed (parallel mode alongside P4-T19). Changes are only in the three files below.

## Files changed
- `src/core/runs/sanitize.ts`: the trailing partial-secret pass (`redactCutSecrets`), new exported constants
  `MIN_CUT_SECRET_LENGTH` (12), `MIN_CUT_PREFIX_LENGTH` (8) and `TRUNCATION_MARKER` ("\u2026"), and caps re-applied
  after redaction to every capped event field (`fitCap` + `EVENT_TEXT_CAPS`).
- `src/core/runs/sanitize.test.ts`: new tests appended (two new `describe` blocks). No existing test was changed.
- `src/app/api/review/route.test.ts`: one new route-level case (`it.each` over 3 cut points) in the BYOK describe, plus
  its helper `keyCutProvider` and an import of `MAX_TOOL_INPUT_STRING_CHARS`. No existing test was changed.

The new constants are not re-exported from `src/core/index.ts`, because that file was outside this task's file list.
Nothing outside core needs them.

## Where core cuts event text (what the rule matches)
- `truncateText` (events.ts) cuts to `max - 1` characters and appends U+2026 "…". Used for verdict reasons (500),
  sandbox output and test code (4,000), prover finding texts and the sandbox smoke output.
- The agent tools' `clip` (tools.ts) also appends "…". `summariseToolInput` cuts every tool_call input string at 200
  (or 80 or 32) characters. When even that does not fit, it emits a cut string of the compact JSON instead. A cut
  string can then sit in the middle of that preview, followed by `…"`, not only at its end.
- The sandbox adapters cut raw output at a byte cap with no marker. A cut then ends the string.
- `PATCH_TRUNCATED_MARKER` (github/source.ts) cuts at line breaks and patches never reach events, so it is not matched.

## Exact rule implemented
`createRedactor` (behind `redactText`, `redactSecrets`, `createRedactingSink` and `sanitizeRecording`) now runs, on
every string it already walks:
1. **Cut-start pass (new, runs first).** It applies to exact secrets (trimmed, deduplicated) of length >= 12. A *cut*
   is the end of the string or any "…". At each cut, it looks for the longest prefix of any such secret that ends right
   at the cut, is >= 8 characters (up to the whole secret) and does not reach back past the previous cut. That prefix
   becomes `[REDACTED]`, and the marker stays. Overlaps of 1-7 characters, secrets of 8-11 characters, and secret
   prefixes that no cut follows are left as they are. The pass runs before the exact pass, so a shorter secret inside
   a cut prefix cannot split it into pieces that neither pass recognises.
2. The exact full-secret pass is unchanged (trimmed, >= 8, longest first, split/join).
3. `SECRET_PATTERNS` are unchanged.

**Caps after redaction.** A `[REDACTED]` (10 characters) is longer than an 8- or 9-character cut prefix. The text was
cut exactly to its cap, so without a fix the event would fail validation: dropped by the sink, or `sanitizeRecording`
throws and the run is not saved. `redactEvent` therefore re-applies the cap of every capped event field:
tool_result.summary (as before), verdict.reason, and sandbox_result output/testCode/command/testPath/error. It uses
`fitCap`, which `sanitizeRecording` also uses for the label (as before):
- a text that ends with `[REDACTED]` or `[REDACTED]…` drops the extra 1-2 characters just before it, so the marker
  stays whole;
- anything else is cut at the end with `truncateText`, as before.

The rule is deterministic, with no regexes built from secrets. Each cut does at most one scan per eligible secret,
over at most the secret's length.

## Tests added
- `redactText with secrets cut by truncation`: the marker and thresholds match core's `truncateText`. Three secrets
  are cut at 8/9/10/12/16/22/len-1/len characters, with "…" (via `truncateText`) and without a marker (raw slice). This
  covers a server secret, a visitor key that matches no pattern, and an Anthropic-shaped key below the pattern's
  16-character threshold. Also covered:
  - overlaps of 1/4/7 characters are left as they are;
  - an 11-character secret gets no cut redaction, and a 12-character one does at 8 characters but not at 7;
  - a secret prefix with no cut after it is left as it is;
  - several cuts inside a cut JSON preview, with every marker kept;
  - the longest cut prefix wins, even when a shorter secret sits inside it;
  - full secrets and patterns elsewhere are still redacted, trimmed secrets work, and the output is stable;
  - `redactSecrets` applies the rule to nested strings and leaves keys as they are.
- `secrets cut by core truncation, through the sink and the sanitizer`: a stamped run whose events were cut by core's
  own helpers (`summariseToolInput` for a finish input and a JSON preview, `truncateText` at the tool_result,
  verdict, sandbox output and test-code caps, and a raw-cut error message). It runs at 8/9/10/15/22/len-1 characters.
  The sink forwards every event, all valid, with no 8-character key prefix, and the verdict, output, testCode and
  finish input end with `[REDACTED]…`. `sanitizeRecording` keeps every event, with no prefix, and gives the same events
  as the sink. A further case re-caps a field by cutting its end when no trailing `[REDACTED]` can make room.
- Route (`route.test.ts`): `never streams or saves the start of a key that core cut after %i characters` at 8, 13 and
  37. A BYOK run's `finish` summary places the key at core's 200-character tool-input cap. The SSE text, the stored run
  and the console never contain `BYOK_KEY.slice(0, 8)`. The cut finish summary ends with `[REDACTED]…`, the uncut
  `done` summary carries the whole-key redaction, and the stored run's events equal the streamed ones.
- To check the tests prove something, I temporarily disabled the new pass: 59 sanitize cases and all 3 route cases
  failed (the route stream contained `visitor_`). I then restored the file.

## Gate results (shared tree, with the in-progress P4-T19 files present)
- `npm run lint`: pass (exit 0)
- `npm run typecheck`: pass (exit 0)
- `npx vitest run src/core/runs/sanitize.test.ts src/app/api/review/route.test.ts`: 150 passed
- `npm test`: 92 files, 2,763 tests passed (exit 0)
- `npm run build`: pass (exit 0)
- Not run, as instructed: prettier, npm install. No live API calls ($0).

## Decisions
- [P4-FIX-01-a] **What counts as a cut.** Options: end of string only (the task text), end + "…", or end + any "…" in
  the string. Chosen: the end of the string and every U+2026. `summariseToolInput`'s fallback JSON preview puts cut
  strings (`…"`) in the middle of one string value, so a rule for the end only would miss them. Over-redacting an
  8+-character secret prefix that happens to come before an ellipsis is acceptable under the sanitize module's design
  ("over-redaction is accepted"). (Rules 2 and 4.)
- [P4-FIX-01-b] **Order.** Options: cut-start pass before or after the exact pass. Chosen: before. If the exact pass
  ran first, a shorter secret inside a longer secret's cut prefix would split it, and the pieces before the shorter
  secret (possibly 8+ characters) would survive. The existing "longest secret first" test still passes. (Rule 4.)
- [P4-FIX-01-c] **Growth past a cap.** Options: (1) leave it, so events cut to an 8- or 9-character prefix are dropped
  from the BYOK stream and `sanitizeRecording` throws (no share link); (2) have `redactText` eat the characters before
  a short prefix; (3) re-cap the capped fields in `redactEvent`. Chosen: (3), with `fitCap`, which keeps a trailing
  `[REDACTED]…` whole. (2) changed existing results: the "longest secret first" test's `w=` would vanish. (3) extends
  the module's existing tool_result/label re-cap to every capped event field, as `RunEventSchema` defines them. One
  small, visible change: a tool_result summary or label pushed over its cap by a trailing `[REDACTED]` now loses
  characters before the marker instead of ending in `[REDACT…`. The existing cap tests are unchanged and pass.
  (Rules 2 and 5.)
- [P4-FIX-01-d] **Thresholds.** The task's 12 (secret) and 8 (prefix) are exported as `MIN_CUT_SECRET_LENGTH` and
  `MIN_CUT_PREFIX_LENGTH`. The prefix minimum equals `MIN_SECRET_LENGTH`, but the two are kept separate so they can
  change independently. (Rule 1.)

## Known limits (not handled, contrived)
- Leading partials (the end of a secret just after a cut at the start of a string) are not matched. Core only cuts
  the ends of event texts. Search-window "…" prefixes go to the model, not to events.
- Two different secrets whose characters overlap in the text (one's last characters are the other's first ones)
  could leave part of the first one. That needs two configured secrets sharing characters, adjacent in output.

## Followups
None.
