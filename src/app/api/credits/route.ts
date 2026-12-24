/**
 * GET /api/credits
 *
 * Today's demo credits for this visitor (`CreditsStatusBody`): runs left (the smaller of the visitor and IP headroom),
 * the per-visitor and global caps and when they reset. Reads only: it never consumes a credit. Issues the signed
 * visitor cookie when the request has no valid one, so the count shown matches the one the next run is charged to.
 */
import { getConfig, getCreditStatus, getStore } from '@/core';
import { resolveCreditContext, setupErrorResponse } from '@/lib/run-guard';
import type { CreditsStatusBody } from '@/lib/run-protocol';

// Counts change with every run and depend on the visitor's cookie: never prerendered or cached.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<Response> {
  try {
    const config = getConfig();
    const store = getStore(config);
    const { subject, setCookie } = await resolveCreditContext(request, config);
    const body: CreditsStatusBody = await getCreditStatus(store, subject);

    const headers = new Headers({ 'Cache-Control': 'no-store' });
    if (setCookie) headers.set('Set-Cookie', setCookie);
    return Response.json(body, { headers });
  } catch (error) {
    return setupErrorResponse(error, 'credits endpoint');
  }
}
