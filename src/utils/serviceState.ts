import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export function canonicalizeSystemPath(resolved: string): string {
  // macOS exposes /var and /tmp through system-managed aliases.
  return process.platform === "darwin" && /^\/(tmp|var)(\/|$)/.test(resolved)
    ? `/private${resolved}`
    : resolved;
}

export function isCustomServiceStateRoot(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.REPOSPACE_STATE_DIR?.trim());
}

export function resolveServiceStateRoot(env: NodeJS.ProcessEnv = process.env): string {
  const configuredRoot = env.REPOSPACE_STATE_DIR?.trim();
  if (configuredRoot) {
    return path.resolve(configuredRoot);
  }
  if (env.VITEST) {
    return process.platform === "win32"
      ? path.join(os.homedir(), ".repospace", "test-state")
      : path.join(realpathSync(os.tmpdir()), `repospace-vitest-${process.getuid?.() ?? "user"}`);
  }
  return path.join(realpathSync(os.homedir()), ".local", "state", "repospace");
}

export function projectServiceStatePath(projectRoot: string, ...segments: string[]): string {
  const resolved = path.resolve(projectRoot);
  let canonicalRoot = resolved;
  try {
    canonicalRoot = realpathSync(resolved);
  } catch {
    // Callers validate the workspace before using persistent state.
  }
  const stateRoot = resolveServiceStateRoot();
  const workspaceId = createHash("sha256").update(canonicalRoot).digest("hex");
  return path.join(stateRoot, "projects", workspaceId, ...segments);
}
