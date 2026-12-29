/**
 * Turns a `ReviewTarget` into the `CodeSource` that serves it. The one place a surface's target becomes a source,
 * so the web route, GitHub App, MCP server and CLI never build GitHub clients themselves. Kinds: GitHub PR/repo and
 * (P2) `demo { slug }`. A local directory is never a `ReviewTarget` (P5-plan-01): only the CLI builds one, with
 * `createLocalSource` (./local.ts), and reviews it through `reviewSource`; `{ kind: "local" }` is rejected here.
 *
 * Server-only: it pulls in the GitHub SDK (Octokit) and the bundled demo catalog. Client components import `./types`
 * instead.
 */
import type { CoreConfig } from "../config";
import { createDemoSource } from "../demo/source";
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
  /** Refuse GitHub repositories that are not public, as if they did not exist (`GitHubSourceOptions`). Default false. */
  publicOnly?: boolean;
}

/**
 * Builds the source for `target`. The target is validated again with `ReviewTargetSchema` (it may come from any
 * surface, e.g. a webhook payload in P5): an invalid one throws `InputError` with the schema issues. GitHub targets
 * get a client for api.github.com that sends `config.github.token` when one is set; the source detects whether
 * requests are authenticated from the client. Demo targets get the example's in-memory source (`createDemoSource`;
 * an unknown slug throws `InputError`).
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
      return createGitHubSource(valid, {
        client,
        maxFileBytes: options.maxFileBytes,
        publicOnly: options.publicOnly,
      });
    }
    case "demo":
      return createDemoSource(valid.slug, { maxFileBytes: options.maxFileBytes });
  }
}
