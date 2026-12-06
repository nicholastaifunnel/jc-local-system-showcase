import type { NextConfig } from "next";
import { execFileSync } from "node:child_process";

function resolveBuildGitHead(): string {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: process.cwd(),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "unknown";
  }
}

const buildGitHead = resolveBuildGitHead();

const nextConfig: NextConfig = {
  serverExternalPackages: ['better-sqlite3', 'pdf-parse'],
  env: {
    JC_BUILD_GIT_HEAD: buildGitHead,
  },
  generateBuildId: async () =>
    buildGitHead !== "unknown" ? buildGitHead : `local-${Date.now()}`,
};

export default nextConfig;
