import type { NextConfig } from "next";

/**
 * For every answer of this server. The addresses of shared runs are secrets, so other sites get no referrer. No other site
 * may put a page of ours in a frame, where a press could be led to "Post". Forms go here and, to sign in, on to GitHub:
 * browsers check the redirect of a form too. Scripts have no rule, because the theme needs an inline one.
 */
const SECURITY_HEADERS = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "same-origin" },
  {
    key: "Content-Security-Policy",
    value: [
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "object-src 'none'",
      "form-action 'self' https://github.com",
    ].join("; "),
  },
];

const nextConfig: NextConfig = {
  // Emits a minimal self-contained server in .next/standalone, used by the
  // Dockerfile. Vercel ignores this setting, so it is safe to keep on.
  output: "standalone",
  poweredByHeader: false,
  async headers() {
    return [
      { source: "/:path*", headers: SECURITY_HEADERS },
      // Shared run pages (/r/<id>) are unlisted: keep crawlers out even for
      // non-HTML responses, on top of the page's robots meta tag.
      {
        source: "/r/:path*",
        headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }],
      },
    ];
  },
};

export default nextConfig;
