/**
 * GET /api/demo/examples
 *
 * The bundled demo examples as `{ examples: DemoExampleSummary[] }`, sorted by slug, for the gallery. Each summary
 * carries the gallery's display fields and the planted-bug list its "Reveal planted bugs" disclosure shows (title,
 * location, category, severity, explanation), but never file contents, diffs, the evidence strings or the raw
 * answer-key object (`listDemoExamples`). Reads only the catalog bundled at build time: no store, key or credits.
 */
import { listDemoExamples, type DemoExampleSummary } from '@/core';
import { setupErrorResponse } from '@/lib/run-guard';

/** `GET DEMO_EXAMPLES_ENDPOINT`. */
type DemoExamplesBody = { examples: DemoExampleSummary[] };

/** The catalog only changes with a deploy: browsers and CDNs may reuse the list for five minutes. */
const CACHE_CONTROL = 'public, max-age=300';

// Rendered per request so the Cache-Control above is the one served (a prerendered handler gets Next's own caching).
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(): Response {
  try {
    const body: DemoExamplesBody = { examples: listDemoExamples() };
    return Response.json(body, { headers: { 'Cache-Control': CACHE_CONTROL } });
  } catch (error) {
    return setupErrorResponse(error, 'demo examples endpoint');
  }
}
