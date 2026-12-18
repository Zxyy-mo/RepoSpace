import { accessSync, constants, statSync } from "node:fs";
import path from "node:path";
import { isSupportedNodeVersion, REPO_ROOT } from "./startup.mjs";

const artifacts = [
  "dist/index.js", "dist/cli/studioServer.js", "dist/cli/relayRunner.js", "dist/cli/codexWorker.js",
  "studio/dist/index.html", "examples/first-project/note.txt", "scripts/workspace_edit.py"
];

function available(file, executable = false) {
  try {
    const stat = statSync(file);
    if (!stat.isFile() || (!executable && !stat.size)) return false;
    accessSync(file, executable ? constants.X_OK : constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

// Inspect only absolute PATH entries. Never execute a program found during diagnosis.
function onPath(command) {
  const extensions = process.platform === "win32" ? [".exe", ".cmd", ".bat", ".com"] : [""];
  return (process.env.PATH ?? "").split(path.delimiter).some(dir =>
    path.isAbsolute(dir) && extensions.some(ext => available(path.join(dir, command + ext), true))
  );
}

export async function checkPlatform() {
  if (process.platform === "win32") {
    try {
      const { windowsKoffi } = await import("../dist/utils/windowsKoffi.js");
      windowsKoffi();
    } catch {
      return { ok: false, error: "Missing Windows koffi binding for ACL and Job protection. Reinstall with optional dependencies." };
    }
  } else if (!["darwin", "linux"].includes(process.platform)) {
    return { ok: false, error: "Secure file access requires macOS, Linux or Windows." };
  }
  return { ok: true };
}

export async function doctor(json) {
  const node = { version: process.versions.node, ok: isSupportedNodeVersion() };
  const platform = { name: process.platform, arch: process.arch, ...await checkPlatform() };
  const files = Object.fromEntries(artifacts.map(file => [file, available(path.join(REPO_ROOT, file))]));
  const optional = Object.fromEntries(["docker", "cloudflared", "python3"].map(name => [name, onPath(name)]));
  const ok = node.ok && platform.ok && Object.values(files).every(Boolean);
  if (json) {
    console.log(JSON.stringify({ ok, node, platform, files, optional }, null, 2));
  } else {
    console.log(`Node ${node.version}: ${node.ok ? "OK" : "requires 22.18+ (22.x), 24.x or 26.x"}`);
    console.log(`${platform.name} ${platform.arch}: ${platform.error ?? "OK"}`);
    for (const [file, present] of Object.entries(files)) console.log(`${file}: ${present ? "OK" : "missing or unreadable"}`);
    for (const [name, found] of Object.entries(optional)) console.log(`${name} (optional): ${found ? "found" : "not found"}`);
  }
  if (!ok) process.exitCode = 1;
}
