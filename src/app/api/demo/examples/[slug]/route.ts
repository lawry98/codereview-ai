/**
 * GET /api/demo/examples/[slug]
 *
 * One bundled demo example as a `DemoSourceBody`: the pull request's title and description, every file at the head
 * revision and the diff of the changed ones, for the source pane. Read-only and public: the files are the code a
 * reviewer sees, shown exactly as they are. The answer key (planted bugs, evidence, neutral zones) is never part of it.
 * Reads only the catalog bundled at build time: no store, key or credits.
 */
import { getDemoSource } from '@/lib/demo-source.server';
import { jsonError, setupErrorResponse } from '@/lib/run-guard';

const NOT_FOUND_MESSAGE = 'Demo example not found.';

/** The catalog only changes with a deploy: browsers and CDNs may reuse a reply for five minutes, like the list. */
const CACHE_CONTROL = 'public, max-age=300';

// Rendered per request so the Cache-Control above is the one served (a prerendered handler gets Next's own caching).
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(_request: Request, { params }: { params: Promise<{ slug: string }> }): Promise<Response> {
  try {
    const { slug } = await params;
    const body = getDemoSource(slug);
    if (body === null) return jsonError(NOT_FOUND_MESSAGE, 404, { headers: { 'Cache-Control': 'no-store' } });
    return Response.json(body, { headers: { 'Cache-Control': CACHE_CONTROL } });
  } catch (error) {
    return setupErrorResponse(error, 'demo source endpoint');
  }
}
