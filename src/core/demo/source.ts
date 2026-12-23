/**
 * The `CodeSource` of a bundled demo example: its head tree and changed files served like a GitHub pull request, so
 * `reviewTarget({ demo: slug })` runs the same agent, tools and limits as `reviewTarget({ url })`. Phase 3 eval cases
 * (built with the same `buildDemoExample`) go through `createExampleSource` too, so the model sees a demo example and
 * an eval case exactly the same way.
 *
 * Only the head tree (`example.files`) is listed and readable: never `example.json`, `answer-key.json`, `pr.diff` or
 * base-only content. The answer key is not passed to the source at all.
 *
 * Nothing the model can see names the example: the slug (e.g. `ts-sql-injection`) describes the planted bug, so the
 * source's `label` is the example's PR title (already sent to the model, fenced, as the PR title) and its refs are
 * fixed (`demo:head` / `demo:base`). The display label `demo/<slug>` (`formatTargetLabel`) is used only for events and
 * outcomes, which never reach a model.
 *
 * `createDemoSource` is server-only (reads the bundled catalog); `createExampleSource` is pure. Both return a plain
 * memory source: `runAgentReview` adds the per-run cache and file-read budget itself.
 */
import { InputError } from "../errors";
import { createMemorySource } from "../source/memory";
import type { CodeSource } from "../source/types";
import { getDemoExample } from "./catalog";
import type { DemoExample } from "./schema";

/** `info().ref` of every demo source (slug-free on purpose: refs must not name the planted bug). */
export const DEMO_HEAD_REF = "demo:head";

/** `info().baseRef` of every demo source. */
export const DEMO_BASE_REF = "demo:base";

/** Message of the `InputError` thrown for a slug that is not in the bundled catalog. */
export const UNKNOWN_DEMO_MESSAGE = "Unknown demo example.";

export interface CreateDemoSourceOptions {
  /** Largest file `readFile` returns, in UTF-8 bytes (usually `AgentLimits.maxFileBytes`; agent default if omitted). */
  maxFileBytes?: number;
}

/**
 * Builds the source of a built example (a bundled demo example or a Phase 3 eval case): kind `demo`, label and title =
 * the example's PR title, its PR description, fixed refs `DEMO_HEAD_REF` / `DEMO_BASE_REF`, its head tree and changed
 * files (with GitHub-style patches, so `get_pr_diff` is offered). Nothing model-facing carries the slug, the summary or
 * the answer key.
 */
export function createExampleSource(example: DemoExample, options: CreateDemoSourceOptions = {}): CodeSource {
  return createMemorySource({
    kind: "demo",
    info: {
      label: example.pr.title,
      title: example.pr.title,
      description: example.pr.description,
      ref: DEMO_HEAD_REF,
      baseRef: DEMO_BASE_REF,
      url: null,
    },
    files: example.files,
    changedFiles: example.changedFiles,
    maxFileBytes: options.maxFileBytes,
  });
}

/**
 * Builds the source of demo example `slug` from the bundled catalog (`createExampleSource` of the catalog entry).
 * Throws `InputError('Unknown demo example.')` for a slug that is not in the catalog.
 */
export function createDemoSource(slug: string, options: CreateDemoSourceOptions = {}): CodeSource {
  const example = getDemoExample(slug);
  if (example === null) throw new InputError(UNKNOWN_DEMO_MESSAGE, { issues: [`demo: ${UNKNOWN_DEMO_MESSAGE}`] });
  return createExampleSource(example, options);
}
