/**
 * GET /api/runs/[id]
 *
 * One run recording as JSON, for `/r/<id>` replays (and later the MCP `get_run` tool): `demo-<slug>` resolves to the
 * bundled recording, a share id to the sanitized run `/api/review` stored (`getRun`). No key, no credits.
 *
 * Unknown, expired and malformed ids all answer the same 404, so the endpoint never reveals whether an id existed;
 * malformed ids are rejected by `getRun` before the store is touched. Stored runs were sanitized when saved
 * (`saveRun`), so no BYOK key or server secret is ever in the body. Every reply is `noindex`: share links can point
 * at private-repo runs.
 */
import { BUNDLED_RECORDING_PREFIX, getConfig, getRun, getStore } from '@/core';
import { jsonError, setupErrorResponse } from '@/lib/run-guard';

const NOT_FOUND_MESSAGE = 'Run not found or expired.';

/** Bundled recordings only change with a deploy. */
const BUNDLED_CACHE_CONTROL = 'public, max-age=3600';
/**
 * Stored runs expire and may belong to private repositories: never cached. Errors and 404s are not cached either:
 * a live run's share id is sent before the run is saved, so a 404 for it can turn into a 200 moments later.
 */
const PRIVATE_CACHE_CONTROL = 'private, no-store';

// Stored runs come from the shared store at request time: never prerendered.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function withPrivacyHeaders(response: Response, cacheControl: string): Response {
  response.headers.set('Cache-Control', cacheControl);
  response.headers.set('X-Robots-Tag', 'noindex');
  return response;
}

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    const { id } = await params;
    const recording = await getRun(id, { store: getStore(getConfig()) });
    if (recording === null) {
      return withPrivacyHeaders(jsonError(NOT_FOUND_MESSAGE, 404), PRIVATE_CACHE_CONTROL);
    }
    // Only bundled recordings are public; anything else is treated as a stored run.
    const bundled = recording.id.startsWith(BUNDLED_RECORDING_PREFIX);
    return withPrivacyHeaders(Response.json(recording), bundled ? BUNDLED_CACHE_CONTROL : PRIVATE_CACHE_CONTROL);
  } catch (error) {
    return withPrivacyHeaders(setupErrorResponse(error, 'runs endpoint'), PRIVATE_CACHE_CONTROL);
  }
}
