import type { NextRequest } from 'next/server';
import {
  type CoreConfig,
  createProvider,
  createRedactingSink,
  createRunRecorder,
  createShareId,
  formatTargetLabel,
  getConfig,
  getStore,
  type KeyValueStore,
  type LLMProvider,
  parseReviewMode,
  parseReviewTargetInput,
  type ReviewMode,
  type ReviewTarget,
  reviewTarget,
  resolveSandbox,
  type RunEventSink,
  type RunRecorder,
  type SandboxProvider,
  saveRun,
  secretValues,
  toErrorInfo,
} from '@/core';
import { guardRunAccess, readJsonBody, setupErrorResponse, splitByok } from '@/lib/run-guard';
import { SHARE_ID_HEADER } from '@/lib/run-protocol';
import { sseResponse } from '@/lib/sse';

// Octokit, the provider SDKs and long-lived streams need the Node.js runtime; runs are per request, never cached.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// Deliberately above the agent's 240 s wall-time limit (DEFAULT_AGENT_LIMITS.maxWallTimeMs), leaving room for the
// GitHub fetches before the first step, a multi-agent run's sandbox detection (memoised for 60 s) and the final
// events. Both modes share the same per-run limits. On Vercel this needs Fluid compute (the default).
export const maxDuration = 300;

/**
 * The body is `{ url } | { demo }` (a GitHub URL is at most 2 KiB) plus an optional `byok` (a key is at most 512
 * chars) and an optional `mode`, so anything above 8 KiB is rejected before parsing.
 */
const MAX_BODY_BYTES = 8 * 1024;

/**
 * POST /api/review
 * Thin HTTP adapter over core `reviewTarget`. Before streaming, in order: JSON body -> BYOK split -> target (`{ url }`
 * or `{ demo }`) -> review mode (`single-agent` unless `mode: "multi-agent"`) -> config -> store -> provider (the
 * visitor's own key for BYOK) -> demo credit (one per server-key run in either mode; BYOK skips it), answering
 * 400/413/415/429/500 JSON. Then a 200 `text/event-stream` of the run's `RunEvent`s, with the share id (`X-Share-Id`),
 * the credit headers and any new visitor cookie; BYOK streams are redacted of the key. A multi-agent run gets the
 * server's sandbox when `resolveSandbox` finds one (else it runs without proofs, `done.sandbox: "off"`). Once the run
 * settles (unless the client went away) it is saved, sanitized, as the share link before the stream closes. All review
 * logic lives in `src/core/`.
 */
export async function POST(request: NextRequest) {
  let setup: Awaited<ReturnType<typeof prepareRun>>;
  try {
    setup = await prepareRun(request);
  } catch (error) {
    return setupErrorResponse(error, 'review endpoint');
  }
  if (!setup.ok) return setup.response;

  const { input, target, mode, config, store, provider, byokKey, headers } = setup;
  const shareId = createShareId();
  return sseResponse(
    async (send, signal) => {
      const recorder = createRunRecorder();
      const live: RunEventSink = byokKey ? createRedactingSink(send, [byokKey], { cutSecrets: [byokKey] }) : send;
      const emit: RunEventSink = (event) => {
        recorder.sink(event);
        live(event);
      };

      // After the response started, so a cold detection only delays the first event (`: ping` keeps the stream open).
      const sandbox = await sandboxFor(mode, config);
      try {
        // Errors are reported to the client as the run's `error` event before reviewTarget rethrows them.
        await reviewTarget(input, { provider, config, emit, signal, mode, sandbox });
      } catch (error) {
        if (!signal.aborted) console.error('Review run failed:', toErrorInfo(error).code);
      }
      if (signal.aborted) {
        console.info('Review run cancelled: the client disconnected.');
        return;
      }

      // Failed runs are shared too: their terminal `error` event is part of the story.
      await saveShareLink(store, recorder, {
        id: shareId,
        target,
        provider,
        config,
        secrets: [byokKey, ...secretValues(config)],
        cutSecrets: [byokKey],
      });
    },
    { signal: request.signal, headers: { ...headers, [SHARE_ID_HEADER]: shareId } }
  );
}

/**
 * The server's sandbox for a multi-agent run, or null. Single-agent runs never detect one. Never throws and never
 * blocks the run: an unavailable sandbox (or a detection failure) only means no proofs (`done.sandbox: "off"`).
 */
async function sandboxFor(mode: ReviewMode, config: CoreConfig): Promise<SandboxProvider | null> {
  if (mode !== 'multi-agent') return null;
  const availability = await resolveSandbox(config).catch(() => null);
  return availability?.available ? availability.provider : null;
}

/**
 * Everything that can fail with a plain JSON reply, in order: body, BYOK, target, mode, configuration, store,
 * provider, demo credits. The BYOK key is only kept in memory for this request.
 */
async function prepareRun(request: NextRequest) {
  const read = await readJsonBody(request, MAX_BODY_BYTES);
  if (!read.ok) return read;

  // An invalid `byok` throws an InputError (-> 400) whose message never contains the key.
  const {
    input: { mode: requestedMode, ...input },
    byok,
  } = splitByok(read.body);

  // Validates `{ url } | { demo }`: a missing or malformed URL, a non-GitHub URL or an unknown demo example throws an
  // InputError (-> 400) before anything streams. reviewTarget validates the same input again.
  const target = parseReviewTargetInput(input);

  // Absent or null -> single-agent; anything but a `REVIEW_MODES` member throws an InputError (-> 400) with a fixed
  // message that never echoes the value, before any credit is charged.
  const mode = parseReviewMode(requestedMode);

  // Reads env once (throws ConfigError on invalid configuration); never returned or logged.
  const config = getConfig();
  const store = getStore(config);

  const provider = byok
    ? createProvider({ provider: byok.provider, apiKey: byok.apiKey, config })
    : createProvider({ config });

  // Consumes one demo credit (at start, never refunded) unless the visitor brought a key: 429 when a cap is reached.
  const access = await guardRunAccess(request, { config, store, byok });
  if (!access.ok) return access;

  return {
    ok: true as const,
    input,
    target,
    mode,
    config,
    store,
    provider,
    byokKey: byok?.apiKey ?? null,
    headers: access.headers,
  };
}

interface ShareLinkMeta {
  id: string;
  target: ReviewTarget;
  provider: LLMProvider;
  config: Pick<CoreConfig, 'share'>;
  /** The BYOK key (if any) and every configured secret: redacted from the stored run. */
  secrets: readonly (string | null)[];
  /** The BYOK key only, never a configured secret (see `RedactOptions`): its cut starts are redacted too. */
  cutSecrets: readonly (string | null)[];
}

/**
 * Saves the recorded run at its share id. Never throws: a failure is logged by error name only (never a message,
 * which could quote provider output) and the stream still closes normally.
 */
async function saveShareLink(store: KeyValueStore, recorder: RunRecorder, meta: ShareLinkMeta): Promise<void> {
  try {
    // A finished run's provider, model and simulated flag must match its `done` event (the model can be the one the
    // provider reported); a failed run has none, so the provider's own values are used.
    const done = recorder.events().find((event) => event.type === 'done');
    const runBy =
      done?.type === 'done'
        ? done
        : { provider: meta.provider.id, model: meta.provider.model, simulated: meta.provider.simulated };
    const recording = recorder.toRecording({
      id: meta.id,
      target: meta.target,
      label: formatTargetLabel(meta.target),
      provider: runBy.provider,
      model: runBy.model,
      simulated: runBy.simulated,
    });
    const result = await saveRun(store, recording, {
      ttlSeconds: meta.config.share.ttlSeconds,
      secrets: meta.secrets,
      cutSecrets: meta.cutSecrets,
    });
    if (!result.saved) console.warn('Review run not saved as a share link:', result.reason);
  } catch (error) {
    console.error('Failed to save the review run:', error instanceof Error ? error.name : 'non-Error value thrown');
  }
}
