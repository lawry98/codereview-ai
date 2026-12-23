/**
 * Turns a `ReviewTarget` into the `CodeSource` that serves it. The one place a surface's target becomes a source,
 * so the web route, GitHub App, MCP server and CLI never build GitHub clients themselves. Kinds: GitHub PR/repo and
 * (P2) `demo { slug }`; a later phase adds (P5) `local { root }`.
 *
 * Server-only: it pulls in the GitHub SDK (Octokit). Client components import `./types` instead.
 */
import type { CoreConfig } from "../config";
import { formatIssues, InputError } from "../errors";
import { createGitHubClient } from "../github/client";
import { createGitHubSource } from "../github/source";
import { type CodeSource, type ReviewTarget, ReviewTargetSchema } from "./types";

export interface CreateSourceOptions {
  /** Only `github.token` is read (null -> anonymous requests). A full `CoreConfig` fits. */
  config: Pick<CoreConfig, "github">;
  /** Fetch for API requests (tests pass `createFixtureFetch`). Defaults to a late-bound `globalThis.fetch`. */
  fetch?: typeof fetch;
  /** Largest file `readFile` returns, in bytes (usually `AgentLimits.maxFileBytes`). */
  maxFileBytes: number;
}

/**
 * Builds the source for `target`. The target is validated again with `ReviewTargetSchema` (it may come from any
 * surface, e.g. a webhook payload in P5): an invalid one throws `InputError` with the schema issues. GitHub targets
 * get a client for api.github.com that sends `config.github.token` when one is set; the source detects whether
 * requests are authenticated from the client.
 */
export function createSourceForTarget(target: ReviewTarget, options: CreateSourceOptions): CodeSource {
  const parsed = ReviewTargetSchema.safeParse(target);
  if (!parsed.success) {
    throw new InputError("Invalid review target.", { issues: formatIssues(parsed.error.issues) });
  }
  const valid = parsed.data;

  switch (valid.kind) {
    case "github_pr":
    case "github_repo": {
      const client = createGitHubClient({ token: options.config.github.token, fetch: options.fetch });
      return createGitHubSource(valid, { client, maxFileBytes: options.maxFileBytes });
    }
    case "demo":
      // Placeholder until the demo catalog exists (P2-T04 replaces it with `createDemoSource`).
      throw new InputError("Demo examples are not available yet.");
  }
}
