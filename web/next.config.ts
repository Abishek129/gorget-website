import type { NextConfig } from "next";

// The browser only talks to this website. /api/* is relayed (server side) to the demo runner, which holds the
// demo keys; the website itself never has a key.
const RUNNER = process.env.RUNNER_URL ?? "http://127.0.0.1:8810";

const config: NextConfig = {
  poweredByHeader: false,
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${RUNNER}/api/:path*` }];
  },
};
export default config;
