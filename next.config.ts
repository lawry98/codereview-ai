import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Emits a minimal self-contained server in .next/standalone, used by the
  // Dockerfile. Vercel ignores this setting, so it is safe to keep on.
  output: "standalone",
  poweredByHeader: false,
};

export default nextConfig;
