/**
 * Client-safe names of the run API: endpoints, page paths, headers, the visitor cookie and request/response body
 * types, shared by the route handlers and the browser so neither side spells them twice (ARCHITECTURE.md, "Web glue").
 *
 * No server, SDK or Next.js imports: only type imports from SDK-free core modules, which compile away.
 */
import type { Byok } from '@/core/byok';
import type { CreditScope, CreditStatus } from '@/core/credits';
import type { ReviewMode } from '@/core/events';

// Endpoints
/** `POST` a `ReviewRequestBody`: JSON errors before streaming, then a `text/event-stream` of run events. */
export const REVIEW_ENDPOINT = '/api/review';
/** `POST` `{ language, code, byok? }`: one structured review of a snippet. */
export const ANALYZE_ENDPOINT = '/api/analyze';
/** `GET` today's demo credits as a `CreditsStatusBody`; never consumes one. */
export const CREDITS_ENDPOINT = '/api/credits';
/** `GET` the bundled demo examples (no answer keys). */
export const DEMO_EXAMPLES_ENDPOINT = '/api/demo/examples';

/** `GET` one example's files and diff as a `DemoSourceBody` (`lib/demo-source.ts`); never its answer key. */
export function demoSourceEndpoint(slug: string): string {
  return `${DEMO_EXAMPLES_ENDPOINT}/${encodeURIComponent(slug)}`;
}

/** `GET` a saved or bundled run recording as JSON (no key, no credits). */
export function runEndpoint(id: string): string {
  return `/api/runs/${encodeURIComponent(id)}`;
}

/** The shareable page of a run (share id or `demo-<slug>`); ids are URL-safe, so valid ids come back unchanged. */
export function sharePath(id: string): string {
  return `/r/${encodeURIComponent(id)}`;
}

// Headers (lower case: `Headers` lookups ignore case)
/** Share id of a live run, sent up front so the client can link to `/r/<id>` once the run ends. */
export const SHARE_ID_HEADER = 'x-share-id';
/** Free live runs this visitor has left today, after the current one. */
export const CREDITS_REMAINING_HEADER = 'x-demo-credits-remaining';
/** Free live runs per visitor per UTC day. */
export const CREDITS_LIMIT_HEADER = 'x-demo-credits-limit';

/** HttpOnly cookie holding the HMAC-signed visitor id that demo credits are counted against. */
export const VISITOR_COOKIE = 'cr_vid';

// Bodies
/**
 * `POST REVIEW_ENDPOINT`: a GitHub PR/repo URL or a demo slug, plus an optional personal key (skips credits) and an
 * optional review mode (absent = `single-agent`; `multi-agent` costs the same one credit). Any other `mode` -> 400.
 */
export type ReviewRequestBody = ({ url: string } | { demo: string }) & { byok?: Byok; mode?: ReviewMode };

/** `GET CREDITS_ENDPOINT`: today's demo credits for this visitor. */
export type CreditsStatusBody = CreditStatus;

/** The 429 reply of a run route when a demo-credit cap is reached. */
export interface CreditsErrorBody {
  /** Human-readable: names the cap, when it resets and that a personal API key skips the limit. */
  error: string;
  code: 'credits_exhausted';
  scope: CreditScope;
  /** Next UTC midnight (ISO 8601). */
  resetAt: string;
  byokAccepted: true;
}
