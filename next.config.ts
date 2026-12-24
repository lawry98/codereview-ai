import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Emits a minimal self-contained server in .next/standalone, used by the
  // Dockerfile. Vercel ignores this setting, so it is safe to keep on.
  output: "standalone",
  poweredByHeader: false,
  // Shared run pages (/r/<id>) are unlisted: keep crawlers out even for
  // non-HTML responses, on top of the page's robots meta tag.
  async headers() {
    return [
      {
        source: "/r/:path*",
        headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }],
      },
    ];
  },
};

export default nextConfig;
