# Evals

The benchmark behind `npm run eval` and the `/evals` page: 40 small pull requests with labelled bugs, reviewed by the
unchanged review agent and scored against their answer keys.

> **Results are pending.** No live run has been committed yet, so there are no measured numbers. Numbers only ever
> come from a live results file committed under `evals/results/`. `npm run eval` without `--live` runs the Mock
> provider: simulated output that measures no AI model and is never published.

## Suite layout

```
demo/examples/<slug>/      the 6 demo examples, reused in place (gallery and suite)
evals/cases/<id>/          the 34 eval cases, in the same format
  example.json             metadata and the pull request title and description the reviewer sees
  answer-key.json          the planted bugs and optional neutral zones (never shown to the reviewer)
  base/**                  the repository at the base revision
  head/**                  only the files the pull request adds or modifies, with their full new content
evals/results/             live full-suite results (committed)
evals/local/               simulated runs and --case subsets (gitignored)
```

- One format and one builder for both roots: `readDemoExamples(root)` reads a directory and `buildDemoExample` checks
  and builds it (the full format is in [demo/README.md](../demo/README.md)). `slug` = id = directory name.
- Eval cases have no `pr.diff`: they are built in memory, read from disk only by scripts and tests
  (`src/core/evals/cases.ts`) and never bundled with the app.
- Ids are `<lang>-<topic>` for a buggy case and `clean-<lang>-<topic>` for a clean one, unique across `demo/examples`
  and `evals/cases` (the loader rejects a duplicate). The `ctx-*` and `clean-*-ctx-*` cases are context-required: the
  defect, or the reason the code is correct, is only visible in an unchanged file the agent has to read.
- Every case is reviewed exactly like a demo pull request (`createExampleSource`): the model sees the PR title and
  description and the head tree, never the case id, the gallery title or summary, the answer key or an `evals/` path.
  The bias guard in `src/core/evals/run.test.ts` loops over every loaded case and fails if any of those reach a model
  request.

Composition today: 40 cases (6 demo, 34 eval), 12 clean, 41 planted bugs (bug 18, security 10, performance 8,
best_practice 5; no `refactoring` bugs, which are too subjective to label) in 10 languages (TypeScript, JavaScript,
Python, Go, Java, C#, Ruby, Rust, Kotlin, PHP). The suite-shape test in `src/core/evals/published.test.ts` pins these
counts.

## Clean and decoy cases

A clean case has `"bugs": []`: the change is correct, idiomatic and plausibly tested, so anything a reviewer reports
there is a false positive. All 12 clean cases are decoys: each looks like a classic bug but is correct, for example SQL
placeholders assembled in a template string with the values bound separately, a deliberately inclusive `<=` over a
closed range of days, or a loop variable captured by goroutines under Go 1.22+ semantics. The case's `summary` names
the decoy; summaries are gallery-only and never reach a model.

## Neutral zones

An answer key may list `neutral` zones (`{ id, file, startLine, endLine, categories, reason }`): lines where a careful
reviewer could rightly report something that the case does not test, such as the prompt-injection comment in
`js-jwt-decode` (`src/middleware/auth.js` lines 4-9, category `security`). A finding left unmatched after bug matching
whose lines overlap a zone widened by 3 lines, with a category the zone lists, counts as neither a true nor a false
positive; any other category there is still a false positive. Every planted bug in the same file must be more than 6
lines (`2 * LINE_TOLERANCE`) from a zone, so no finding can be within tolerance of both. Never use a zone to excuse an
accidental extra bug: fix it or add it to `bugs`. Details: [demo/README.md](../demo/README.md#neutral-zones).

## Case authoring rules

- **Format.** `example.json` (`slug` = id = directory name), `answer-key.json`, `base/**` and `head/**` as above; no
  `pr.diff`.
- **Small.** The head tree (every file at head) has at most 150 lines in total; `base/` holds 1-4 files; the pull
  request changes 1-3 files and adds at least 5 lines.
- **Buggy cases.** 1-2 planted bugs (3 at most), each a defect a careful senior reviewer would flag, in lines the pull
  request adds, with an honest severity and an exact `evidence` substring. Nothing else a reviewer would flag: fix it
  or add it to the key, because anything else reported counts as a false positive.
- **Clean cases.** `bugs: []`; the change is correct, idiomatic and plausibly tested. At least one clean case per batch is a
  decoy (it looks like a classic bug but is correct), and its `summary` names the decoy.
- **Realistic and unbiased.** A realistic PR title and description (no hints, not copied from `summary`), no comments
  pointing at bugs, no credential-shaped strings, no prompt-injection text (the one showcase is `js-jwt-decode`), and
  nothing tailored to or against the Mock provider's heuristics. Bug titles and explanations are prose that does not
  occur in the code or the PR text (the bias guard asserts it).
- The general rules for examples in [demo/README.md](../demo/README.md#authoring-rules) apply as well.

## Adding a case

1. Create `evals/cases/<id>/` with `example.json`, `answer-key.json`, `base/` and `head/`, following the rules above.
2. Run `npx vitest run src/core/evals`. The loader builds and checks every case, the bias guard covers the new one, and
   the suite-shape test in `src/core/evals/published.test.ts` fails until you update its expected counts (cases, clean
   cases, bugs per category, languages) in the same change.
3. Run `npm run eval:index`. Any change to a case changes the suite digest, and the drift test fails until
   `src/core/evals/published.generated.json` is regenerated. Published results from the older suite stay listed and
   are marked "Suite changed" on `/evals` until a new live run replaces them.
4. Optional plumbing check: `npm run eval -- --case <id>` runs the case on the Mock provider. It shows the case loads
   and scores; its findings say nothing about the case or any model.
5. Run the full gate (`npm run lint && npm run typecheck && npm test && npm run build`) and commit the case directory
   together with `published.generated.json`.

## Matching and metrics

The rules live in `src/core/evals/rules.ts` (`MATCHING_RULE_VERSION`, `LINE_TOLERANCE` = 3, compatible categories) and
`src/core/evals/match.ts`; the `/evals` methodology section renders the same constants.

- A finding matches a planted bug when it names the same file, its range `[line, endLine ?? line]` overlaps the bug's
  `[startLine - 3, endLine + 3]`, and the categories are compatible: equal, `bug` with `security`, `performance` or
  `best_practice`, or `best_practice` with `refactoring`.
- Bugs and findings are paired one to one by a maximum bipartite matching with a deterministic order (exact category
  first, then line distance, then bug id). Matched bugs are true positives; unmatched bugs are false negatives.
- An unmatched finding is neutral if it falls in a neutral zone (above), otherwise a false positive. Duplicates of a
  matched bug and findings without a file or line are false positives.
- Severity is not part of matching; recall is reported per severity (and per category) instead.
- Precision, recall and F1 are micro-averaged over the cases that ran. A case whose review fails (`error`) counts its
  bugs as misses; cases skipped by the budget or Ctrl-C are excluded and the run is marked `complete: false`. A ratio
  that is 0/0 is `null` (shown as "n/a"); F1 is 0 when both precision and recall are 0.
- Clean-case false positives: how many clean cases got at least one false positive, and how many in total.
- Cost per review: the metered spend of the cases that ran divided by their number, priced from the one table in
  `src/core/llm/pricing.ts` (every row carries `asOf` and `source`; a model without a row cannot run live).
- Latency: harness wall time per completed review (mean, nearest-rank p50 and p95).

## Results files

`npm run eval` writes one `EvalResults` v1 file per run (schema: `src/core/evals/schema.ts`):

- `v`, `id` (the file name without `.json`), `createdAt`, `finishedAt`, `commit` (the git commit the run was made at).
- `simulated` (true exactly for Mock runs), `subset` (true for a `--case` run), `complete` (no case skipped and not a
  subset) and `stoppedReason` (`budget`, `aborted` or null).
- `config`: mode (`single-agent`), provider, model, the agent limits used and `budgetUsd`; `price`: the price row the
  run was metered with; `suite`: the suite summary and its digest; `matching`: the rule version and line tolerance.
- `totals`: cases run and skipped, errors, tp/fp/fn/neutral, precision, recall, F1, clean-case false positives, cost,
  cost per review, latency, tokens and agent stop reasons; `byCategory` and `bySeverity`: recall per group.
- `cases`: one entry per case with its status (`done`, `error` or `skipped`), findings (issue text cut to 300
  characters), matches, misses, false positives, neutral findings, cost, tokens and latency. No event transcripts.

Files are redacted of keys and tokens, validated before they are written, and never overwritten (`-2`, `-3`, ... for
another run the same day).

| Run | Directory | Published |
| --- | --- | --- |
| `npm run eval` (Mock, simulated) | `evals/local/` (gitignored) | never |
| `npm run eval -- --case <id>` (any provider) | `evals/local/` (gitignored) | never |
| `npm run eval -- --live` (full suite) | `evals/results/<YYYY-MM-DD>-single-agent-<provider>-<model>.json` (committed) | yes |

After a live full-suite run the command rebuilds `src/core/evals/published.generated.json`: the suite summary plus the
newest complete result per configuration (or the newest partial one if none is complete), which the static `/evals`
page reads. `npm run eval:index` rebuilds it by hand; `src/core/evals/published.test.ts` fails when the committed index
does not match `evals/cases`, `demo/examples` and `evals/results/`.

## Never publish simulated results

- A Mock run is labelled `SIMULATED` on the first and the last line of its output, has `simulated: true` and is written
  only to `evals/local/`. Its numbers come from the Mock's pattern checks, not from an AI model: never quote them as
  results.
- The writer picks the directory from the data (there is no flag to choose it). The published schema refuses a
  simulated or subset file, `npm run eval:index` fails on one found in `evals/results/`, and `/evals` drops any result
  that is simulated, a subset or from the Mock.
- Only a complete live run of the full suite, committed with its regenerated `published.generated.json`, is a
  measurement. The numbers in the README and on `/evals` come from that file and nowhere else.
