/**
 * GitHub App webhook, the pure half (ARCHITECTURE.md "Distribution (P5)"): authenticate a delivery and turn it into a
 * typed review request or a fixed ignore reason. The route (`src/app/api/github/webhook/route.ts`) owns HTTP: it caps
 * the raw body at `MAX_WEBHOOK_BODY_BYTES`, calls `verifyWebhookSignature` on the raw bytes BEFORE any JSON parse,
 * and only then parses the JSON and calls `parseWebhookEvent`.
 *
 * Web APIs only (WebCrypto HMAC-SHA256, `TextEncoder`) plus Zod, so any runtime can use it (P5-plan-05: no
 * `@octokit/webhooks`). The signature is checked by `crypto.subtle.verify`, which compares MACs in constant time;
 * nothing here compares a signature as a string. Every payload string is untrusted: the parser reads only the fields
 * it returns, validates each one (owner/repo with the `source/types` patterns, hex head sha), ignores everything else
 * and reports failures as fixed reason codes, so payload text, the secret and the signature are never echoed.
 */
import { z } from "zod";

import {
  GITHUB_OWNER_PATTERN,
  isValidGitHubRepoName,
  MAX_PR_NUMBER,
  type GitHubPrTarget,
} from "../source/types";
import { formatTargetLabel } from "./url";

/** Largest webhook body accepted, in bytes (P5-plan-18); the route answers 413 above it, before verification. */
export const MAX_WEBHOOK_BODY_BYTES = 1_048_576;

/** `pull_request` actions that start a review (P5-plan-19); every other action is acknowledged and ignored. */
export const WEBHOOK_REVIEW_ACTIONS = ["opened", "synchronize"] as const;

export type WebhookReviewAction = (typeof WEBHOOK_REVIEW_ACTIONS)[number];

/** Why a verified delivery starts no review. Fixed codes: nothing from the payload is ever carried along. */
export type WebhookIgnoreReason = "event" | "action" | "no_installation" | "invalid_payload";

/** A `pull_request` delivery that asks for a review, reduced to the validated fields the App needs. */
export interface PullRequestWebhookEvent {
  type: "pull_request";
  action: WebhookReviewAction;
  /** The App installation that received the event (positive integer); installation tokens are minted for it. */
  installationId: number;
  /** Base repository owner and name (`GITHUB_OWNER_PATTERN` / `isValidGitHubRepoName`). */
  owner: string;
  repo: string;
  /** Pull request number, 1..`MAX_PR_NUMBER`. */
  number: number;
  /** Head commit sha (40 or 64 hex characters, lower-cased). */
  headSha: string;
  /** Whether the base repository is private. */
  private: boolean;
  /** Whether the pull request is a draft (drafts are reviewed like any other, P5-plan-19). */
  draft: boolean;
}

export type WebhookEvent =
  | { type: "ping" }
  | { type: "ignored"; reason: WebhookIgnoreReason }
  | PullRequestWebhookEvent;

/** The only accepted `X-Hub-Signature-256` shape: `sha256=` and a 32-byte MAC in hex. */
const SIGNATURE_HEADER_PATTERN = /^sha256=[0-9a-fA-F]{64}$/;
const SIGNATURE_PREFIX_LENGTH = "sha256=".length;
const SIGNATURE_BYTES = 32;

/**
 * True only when `header` is GitHub's `X-Hub-Signature-256` for exactly these body bytes under `secret`.
 *
 * False for an empty secret, a missing header, a header that is not `sha256=<64 hex>` (so a `sha1=` header, a short,
 * long or non-hex MAC never reaches the crypto) or a body over `MAX_WEBHOOK_BODY_BYTES`; otherwise the MAC is checked
 * by `crypto.subtle.verify("HMAC", ...)` (constant time). A string body is UTF-8 encoded, so pass the raw bytes when
 * you have them: decoding a body first (for example `request.text()`) can alter it (BOM, invalid UTF-8) and such a
 * delivery then fails closed. Never throws; any unexpected failure answers false.
 */
export async function verifyWebhookSignature(
  secret: string,
  rawBody: string | Uint8Array,
  header: string | null,
): Promise<boolean> {
  try {
    if (typeof secret !== "string" || secret.length === 0) return false;
    if (typeof header !== "string" || !SIGNATURE_HEADER_PATTERN.test(header)) return false;
    const body = bodyBytes(rawBody);
    if (body === null) return false;
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey(
      "raw",
      encoder.encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["verify"],
    );
    return await crypto.subtle.verify("HMAC", key, hexToBytes(header.slice(SIGNATURE_PREFIX_LENGTH)), body);
  } catch {
    return false;
  }
}

/** The body as a private byte copy, or null when it is not a string/byte array or exceeds the cap. */
function bodyBytes(rawBody: unknown): Uint8Array<ArrayBuffer> | null {
  if (typeof rawBody === "string") {
    // UTF-8 never takes fewer bytes than UTF-16 code units, so an over-long string is rejected before encoding.
    if (rawBody.length > MAX_WEBHOOK_BODY_BYTES) return null;
    const encoded = new TextEncoder().encode(rawBody);
    return encoded.byteLength > MAX_WEBHOOK_BODY_BYTES ? null : encoded;
  }
  if (rawBody instanceof Uint8Array) {
    return rawBody.byteLength > MAX_WEBHOOK_BODY_BYTES ? null : new Uint8Array(rawBody);
  }
  return null;
}

/** Decodes the 64 hex digits the header pattern already validated. */
function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(SIGNATURE_BYTES);
  for (let i = 0; i < SIGNATURE_BYTES; i += 1) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

const HEAD_SHA_PATTERN = /^(?:[0-9a-fA-F]{40}|[0-9a-fA-F]{64})$/;

/**
 * The fields of a reviewable `pull_request` delivery (GitHub's webhook payload shape). `z.object` drops every other
 * key, so titles, bodies, branch names and user objects are never read into the event.
 */
const PullRequestPayloadSchema = z.object({
  action: z.enum(WEBHOOK_REVIEW_ACTIONS),
  installation: z.object({
    id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  }),
  repository: z.object({
    name: z.string().refine(isValidGitHubRepoName),
    owner: z.object({ login: z.string().regex(GITHUB_OWNER_PATTERN) }),
    private: z.boolean(),
  }),
  pull_request: z.object({
    number: z.number().int().min(1).max(MAX_PR_NUMBER),
    draft: z.boolean(),
    head: z.object({
      sha: z
        .string()
        .regex(HEAD_SHA_PATTERN)
        .transform((sha) => sha.toLowerCase()),
    }),
  }),
});

/** Just enough of the payload to tell an unreviewed action from a malformed delivery. */
const ActionPayloadSchema = z.object({ action: z.string() });

/**
 * Turns a verified delivery (`X-GitHub-Event` header and the parsed JSON body) into a `WebhookEvent`: `ping`; a typed
 * `pull_request` event for the `WEBHOOK_REVIEW_ACTIONS`; otherwise `ignored` with a fixed reason, checked in this
 * order: another event -> `event`; a payload that is not an object or has no string `action` -> `invalid_payload`;
 * another action -> `action`; no `installation` (or no installation id) -> `no_installation`; any required field
 * missing or invalid -> `invalid_payload`. Never throws.
 */
export function parseWebhookEvent(eventName: string | null, payload: unknown): WebhookEvent {
  if (eventName === "ping") return { type: "ping" };
  if (eventName !== "pull_request") return ignored("event");

  const envelope = ActionPayloadSchema.safeParse(payload);
  if (!envelope.success || !isRecord(payload)) return ignored("invalid_payload");
  if (!isReviewAction(envelope.data.action)) return ignored("action");
  if (!hasInstallationId(payload.installation)) return ignored("no_installation");

  const parsed = PullRequestPayloadSchema.safeParse(payload);
  if (!parsed.success) return ignored("invalid_payload");
  const { action, installation, repository, pull_request: pullRequest } = parsed.data;
  return {
    type: "pull_request",
    action,
    installationId: installation.id,
    owner: repository.owner.login,
    repo: repository.name,
    number: pullRequest.number,
    headSha: pullRequest.head.sha,
    private: repository.private,
    draft: pullRequest.draft,
  };
}

/** The `ReviewTarget` the App reviews for an event (passes `ReviewTargetSchema`). */
export function pullRequestTarget(event: PullRequestWebhookEvent): GitHubPrTarget {
  return { kind: "github_pr", owner: event.owner, repo: event.repo, number: event.number };
}

/** The event's run label, `owner/repo#number`. */
export function pullRequestLabel(event: PullRequestWebhookEvent): string {
  return formatTargetLabel(pullRequestTarget(event));
}

function ignored(reason: WebhookIgnoreReason): WebhookEvent {
  return { type: "ignored", reason };
}

function isReviewAction(action: string): action is WebhookReviewAction {
  return (WEBHOOK_REVIEW_ACTIONS as readonly string[]).includes(action);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** False when the installation (or its id) is absent or null; a present but invalid id is `invalid_payload`. */
function hasInstallationId(installation: unknown): boolean {
  if (installation === undefined || installation === null) return false;
  if (!isRecord(installation)) return true;
  return installation.id !== undefined && installation.id !== null;
}
