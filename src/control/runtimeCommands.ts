import path from "node:path";

export function shellQuotePath(filePath: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === "win32") return `"${filePath.replace(/"/g, '""').replace(/%/g, "%%")}"`;
  return `'${filePath.replace(/'/g, "'\\''")}'`;
}

export function codexWorkerCommand(repoRoot: string, configPath: string): string {
  const worker = path.join(repoRoot, "dist", "cli", "codexWorker.js");
  return `node ${shellQuotePath(worker)} --config ${shellQuotePath(configPath)}`;
}
