/**
 * A finished review of a pull request on the page, and a server that keeps the notes of its owner. Test-only: nothing
 * outside `*.test.ts(x)` files may import this module.
 */
import { render } from '@testing-library/react';
import { vi } from 'vitest';

// The page loads these on demand. Here they are there from the start, so no test waits for them.
import '@/components/account/review/AccountReview';
import '@/test/loaded-review';
import ReviewWorkspace, { type ReviewWorkspaceProps } from '@/components/workspace/ReviewWorkspace';
import { ACCOUNT_ERRORS, type AccountErrorCode, type FindingTriage, SIGNED_IN_COOKIE, type Viewer } from '@/lib/account-protocol';
import { buildReviewModel } from '@/lib/review-model';
import { setClientSession } from '@/lib/session-client';
import { richRun } from '@/test/run-fixtures';

export const RUN_ID = 'AbCdEfGhIjKlMnOpQrStU_';
export const TARGET = { kind: 'github_pr', owner: 'acme', repo: 'projects-api', number: 418 } as const;
export const OCTOCAT: Viewer = { login: 'octocat', github: 'connected', reviewMode: 'single-agent' };
/** When everything on this server happens. */
export const NOW = '2026-12-29T14:20:00.000Z';

export const noted = (change: Partial<FindingTriage>): FindingTriage => ({
  status: 'open',
  statusAt: null,
  comments: [],
  posted: null,
  ...change,
});

export interface AccountCall {
  method: string;
  path: string;
  body: unknown;
}

/** An answer other than the usual one: an error code, a whole response, or nothing at all (`network`). */
export type Answer = AccountErrorCode | 'network' | Response | Promise<Response>;

export function refusal(code: AccountErrorCode, extra: object = {}): Response {
  const { status, message } = ACCOUNT_ERRORS[code];
  return Response.json({ error: message, code, ...extra }, { status });
}

/**
 * `answers` are used up in order by requests whose "METHOD path" ends as they say. Everything else is stored and answered
 * like the real routes do.
 */
export function installOwnRun({
  triage = {},
  owned = true,
  posting = 'possible',
}: {
  triage?: Record<string, FindingTriage>;
  owned?: boolean;
  posting?: 'possible' | 'not_a_pull_request';
} = {}) {
  const calls: AccountCall[] = [];
  const answers: { to: string; answer: Answer }[] = [];
  const notes = structuredClone(triage);
  const noteOf = (id: string) => (notes[id] ??= noted({}));

  const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const path = String(input);
    const method = init.method ?? 'GET';
    const body: unknown = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ method, path, body });
    const next = answers.findIndex(({ to }) => `${method} ${path}`.endsWith(to));
    if (next !== -1) {
      const [{ answer }] = answers.splice(next, 1);
      if (answer === 'network') throw new TypeError('Failed to fetch');
      return typeof answer === 'string' ? refusal(answer) : answer;
    }

    if (path === `/api/account/runs/${RUN_ID}`) {
      return Response.json(owned ? { owned, triage: notes, posting } : { owned });
    }
    const [, id, rest] = /\/findings\/(\w+)\/(.+)$/.exec(path) ?? [];
    if (rest === 'status') {
      const { status } = body as { status: FindingTriage['status'] };
      Object.assign(noteOf(id), { status, statusAt: status === 'open' ? null : NOW });
      return Response.json(noteOf(id));
    }
    if (rest === 'comments') {
      const { id: commentId, text } = body as { id: string; text: string };
      const known = noteOf(id).comments.find((comment) => comment.id === commentId);
      const comment = known ?? { id: commentId, text: text.trim(), at: NOW };
      if (known === undefined) noteOf(id).comments.push(comment);
      return Response.json(comment, { status: 201 });
    }
    if (rest?.startsWith('comments/')) {
      noteOf(id).comments = noteOf(id).comments.filter((comment) => rest !== `comments/${comment.id}`);
      return new Response(null, { status: 204 });
    }
    if (path.endsWith('/post/preview')) {
      const { findingIds, placement } = body as { findingIds: string[]; placement: 'inline' | 'body' };
      return Response.json({
        previewId: `preview-${calls.length}`,
        contentHash: 'hash',
        expiresAt: NOW,
        login: OCTOCAT.login,
        pullRequest: 'acme/projects-api#418',
        url: 'https://github.com/acme/projects-api/pull/418',
        body: `## Findings from CodeReview AI\n\n${findingIds.length} findings`,
        comments:
          placement === 'body'
            ? []
            : findingIds.map((finding) => ({ path: `src/${finding}.js`, line: 55, startLine: 51, body: `**${finding}** <b>&</b>` })),
      });
    }
    if (path.endsWith('/post')) {
      return Response.json(
        { url: 'https://github.com/acme/projects-api/pull/418#pullrequestreview-7', inlineCount: 1, bodyCount: 0 },
        { status: 201 },
      );
    }
    return new Response('', { status: 404 });
  });
  vi.stubGlobal('fetch', fetchMock);

  return {
    calls,
    notes,
    /** The next request that ends like this gets this answer. */
    answer: (to: string, answer: Answer) => void answers.push({ to, answer }),
    /** The next request that ends like this waits until the returned function is called. */
    hold(to: string): (answer: Response | Promise<Response>) => void {
      let release: (answer: Response | Promise<Response>) => void = () => undefined;
      answers.push({ to, answer: new Promise((resolve) => (release = resolve)) });
      return (answer) => release(answer);
    },
    bodiesOf: (to: string) => calls.filter(({ method, path }) => `${method} ${path}`.endsWith(to)).map(({ body }) => body),
  };
}

export function signIn(viewer: Viewer = OCTOCAT): void {
  document.cookie = `${SIGNED_IN_COOKIE}=1`;
  setClientSession({ state: 'signed_in', viewer });
}

const model = buildReviewModel({ events: richRun(), status: 'done', error: null });

export function review(overrides: Partial<ReviewWorkspaceProps> = {}) {
  return (
    <ReviewWorkspace
      model={model}
      title="acme/projects-api#418"
      target={TARGET}
      source={{ kind: 'github', target: TARGET, reviewed: null }}
      playback="saved"
      shareId={RUN_ID}
      saved={{ kind: 'shared', createdAt: NOW, expiresAt: '2027-01-05T14:20:00.000Z' }}
      actions={{ newReview: { label: 'Review your own code' } }}
      {...overrides}
    />
  );
}

export const showReview = (overrides?: Partial<ReviewWorkspaceProps>) => render(review(overrides));
