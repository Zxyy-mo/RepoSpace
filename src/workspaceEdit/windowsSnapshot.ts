import fs from "node:fs/promises";
import path from "node:path";
import { StructuredToolError } from "../policy/errors.js";
import { holdEditDirectory, readEditFile, windowsOpen } from "../utils/windowsFiles.js";
import { checkOverlap, digest, editPath, fail, MAX_CHANGES, MAX_FILE, MAX_TOTAL, missing, type OutputOperation } from "./windowsWorkspace.js";
import type { CopyRequest, PublishRequest } from "./service.js";

function included(root: string, relative: string) {
  try { editPath(root, relative); return true; }
  catch (error) {
    if (error instanceof StructuredToolError && error.toolCode === "EDIT_PATH_DENIED") return false;
    throw error;
  }
}

export async function copySnapshot(root: string, request: CopyRequest) {
  let entries = 0, bytes = 0;
  async function walk(relative: string) {
    const source = path.join(root, relative);
    const destination = path.join(request.snapshot, relative);
    const from = holdEditDirectory(source);
    try {
      const to = holdEditDirectory(destination);
      try {
        for await (const entry of await fs.opendir(source)) {
          if (++entries > request.maxEntries) fail("EDIT_LIMIT", "Workspace snapshot exceeds the entry limit");
          const child = relative ? relative + "/" + entry.name : entry.name;
          if (!included(root, child) || entry.isSymbolicLink()) continue;
          const file = path.join(source, entry.name);
          const output = path.join(destination, entry.name);
          const stat = await fs.lstat(file, { bigint: true });
          if (stat.isDirectory()) {
            await fs.mkdir(output);
            await walk(child);
          } else if (stat.isFile() && stat.nlink === 1n) {
            const handle = await windowsOpen(file, { singleLink: true });
            try {
              const start = await handle.stat({ bigint: true });
              if (start.ino !== stat.ino || start.dev !== stat.dev) fail("EDIT_CONFLICT", "Snapshot source changed", child);
              bytes += Number(start.size);
              if (bytes > request.maxBytes) fail("EDIT_LIMIT", "Workspace snapshot exceeds the byte limit");
              const target = await fs.open(output, "wx");
              try {
                const chunk = Buffer.allocUnsafe(Math.min(Number(start.size), 64 * 1024));
                let remaining = Number(start.size);
                while (remaining) {
                  const { bytesRead } = await handle.read(chunk, 0, Math.min(chunk.length, remaining));
                  if (!bytesRead) fail("EDIT_CONFLICT", "Snapshot source changed", child);
                  await target.writeFile(chunk.subarray(0, bytesRead));
                  remaining -= bytesRead;
                }
              } finally { await target.close(); }
              const end = await handle.stat({ bigint: true });
              if (end.size !== start.size || end.mtimeNs !== start.mtimeNs || end.nlink !== 1n) {
                fail("EDIT_CONFLICT", "Snapshot source changed", child);
              }
            } finally { await handle.close(); }
          }
        }
      } finally { to.release(); }
    } finally { from.release(); }
  }
  await walk("");
  const baseline: Record<string, string> = Object.create(null);
  await scan(request, (file, data) => { baseline[file] = digest(data); });
  return { baseline };
}

async function scan(request: CopyRequest | PublishRequest, visit: (file: string, data: Buffer) => void) {
  const root = request.snapshot;
  let count = 0;
  async function walk(relative: string, selected = false) {
    if (++count > 4096) fail("EDIT_LIMIT", "Too many entries in command output paths");
    const file = editPath(root, relative);
    const stat = await fs.lstat(file).catch(error => {
      if (selected && missing(error)) return undefined;
      throw error;
    });
    if (!stat) return;
    if (stat.isDirectory()) {
      const held = holdEditDirectory(file);
      try {
        for await (const entry of await fs.opendir(file)) {
          const child = relative + "/" + entry.name;
          if (included(root, child)) await walk(child);
        }
      } finally { held.release(); }
    } else {
      visit(relative, readEditFile(file, MAX_FILE));
    }
  }
  const seen = new Set<string>();
  for (const relative of request.paths) {
    checkOverlap(seen, relative);
    const file = editPath(root, relative);
    let scanning = false;
    try {
      const held = holdEditDirectory(path.dirname(file));
      scanning = true;
      try { await walk(relative, true); } finally { held.release(); }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EFBIG") fail("EDIT_LIMIT", "Output exceeds the 1 MiB edit limit");
      if ((error as NodeJS.ErrnoException).code === "ELOOP") fail("EDIT_PATH_DENIED", "Unsafe command output", relative);
      // Only a missing selected root represents deletion of the whole tree.
      // Never turn a partially scanned directory into a list of host deletions.
      if (scanning || !missing(error)) throw error;
    }
  }
}

export async function outputOperations(request: PublishRequest) {
  const previous = new Map(Object.entries(request.baseline));
  const operations: (OutputOperation | { action: "delete"; sha256: string; path: string })[] = [];
  let bytes = 0;
  await scan(request, (file, data) => {
    const sha256 = previous.get(file);
    previous.delete(file);
    if (sha256 === digest(data)) return;
    bytes += data.length;
    if (bytes > MAX_TOTAL || operations.length >= MAX_CHANGES) fail("EDIT_LIMIT", "Command output exceeds the write budget");
    operations.push({ action: "save_output", path: file, sha256, data });
  });
  if (operations.length + previous.size > MAX_CHANGES) fail("EDIT_LIMIT", "Too many changed outputs");
  for (const [file, sha256] of previous) operations.push({ action: "delete", path: file, sha256 });
  return operations;
}
