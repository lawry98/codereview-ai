/**
 * Client-safe names of the run API: endpoints, page paths, headers, the visitor cookie and request/response body
 * types, shared by the route handlers and the browser so neither side spells them twice (ARCHITECTURE.md, "Web glue").
 *
 * No server, SDK or Next.js imports: only type imports from SDK-free core modules, which compile away.
 */
import type { Byok } from '@/core/byok';
import type { CreditScope, CreditStatus } from '@/core/credits';
import type { ReviewMode } from '@/core/events';
import type { ReviewedSource } from '@/core/source/reviewed';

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
/** Share id of a live run, sent before it starts: a promise, not proof that the run gets saved (`SavedFrame`). */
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
 * `extras: true` asks for the frames below between the run events; anything else means without, and is no error.
 */
export type ReviewRequestBody = ({ url: string } | { demo: string }) & {
  byok?: Byok;
  mode?: ReviewMode;
  extras?: true;
};

// Frames of the review stream that are not run events: named by their `event:` line, without an `id:`. A client that did
// not send `extras` never gets them.
/** At most one, before the first model step: a redacted `ReviewedSource`. Public GitHub targets only. */
export const SOURCE_FRAME = 'source';
/** At most one, after the terminal event: a `SavedFrame`. Missing when the run could not be saved. */
export const SAVED_FRAME = 'saved';

export type ExtraFrameName = typeof SOURCE_FRAME | typeof SAVED_FRAME;

/** Where a reader of the stream wants the frames, each checked against its schema first. */
export interface ExtraFrameHandlers {
  onSource?: (source: ReviewedSource) => void;
  onSaved?: (saved: SavedFrame) => void;
}

/** The run is saved: only now does `sharePath(id)` lead to it (the share id header goes out before the run). */
export interface SavedFrame {
  id: string;
  /** ISO 8601. */
  expiresAt: string;
  /** Will another server instance find it? False when the store is the memory of one instance of many. */
  durable: boolean;
  /** The run is in the history of the signed-in visitor. */
  inHistory: boolean;
}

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
