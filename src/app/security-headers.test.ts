import { describe, expect, it } from 'vitest';

import nextConfig from '../../next.config';

async function headersFor(source: string): Promise<Record<string, string>> {
  const rules = (await nextConfig.headers?.()) ?? [];
  return Object.fromEntries(
    rules.filter((rule) => rule.source === source).flatMap((rule) => rule.headers.map(({ key, value }) => [key, value])),
  );
}

describe('security headers', () => {
  it('are on every path', async () => {
    const headers = await headersFor('/:path*');
    expect(headers['X-Content-Type-Options']).toBe('nosniff');
    // The address of a shared run is a secret, and a link on it can lead to GitHub.
    expect(headers['Referrer-Policy']).toBe('same-origin');
  });

  it('keep the site out of frames, and let forms go only here and to the sign-in of GitHub', async () => {
    const policy = (await headersFor('/:path*'))['Content-Security-Policy'].split('; ');
    expect(policy).toEqual([
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "object-src 'none'",
      "form-action 'self' https://github.com",
    ]);
  });

  it('still keep crawlers away from shared runs', async () => {
    expect((await headersFor('/r/:path*'))['X-Robots-Tag']).toBe('noindex, nofollow');
  });
});
