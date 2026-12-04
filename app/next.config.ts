import type { NextConfig } from "next";

// Next.js writes agent instructions into the project unless told not to: an AGENTS.md
// of its own rules, and from 16.5 upgrade reminders in the same file on `next dev`.
const nextConfig: NextConfig = {
  agentRules: false,
  experimental: { agentUpgrade: false },
};

export default nextConfig;
