import { createHash, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { StructuredToolError } from "../policy/errors.js";
import { isDirectEditProtected, isSecretLikeRelativePath } from "../policy/pathPolicy.js";
import {
  holdEditDirectory, publishEditFile, readEditFile, removeEditStage, removeEmptyEditDirectory,
  validateWindowsEditPath
} from "../utils/windowsFiles.js";
import type { EditOperation } from "./service.js";

export const MAX_FILE = 1024 * 1024;
export const MAX_TOTAL = 8 * MAX_FILE;
export const MAX_CHANGES = 64;
export type Revision = { sha256: string; bytes: string } | null;
export type Intent = { path: string; before: Revision; after: Revision };
export type OutputOperation = { action: "save_output"; path: string; sha256?: string; data: Buffer };
export type Entry = { path: string; id: string };
export type Progress = {
  started: number;
  directories: Entry[];
  stage?: Entry & { target: string };
};

export function fail(code: string, message: string, file?: string): never {
  const conflict = code === "EDIT_CONFLICT" && file;
  throw new StructuredToolError({
    code, message, category: conflict ? "validation" : code === "EDIT_PATH_DENIED" ? "permission" : "runtime",
    details: file ? { path: file } : undefined,
    recovery: conflict ? { tool: "read_file", arguments: { path: file }, reason: "Read the latest version before editing again." } : undefined
  });
}

export function conflict(file: string): never {
  fail("EDIT_CONFLICT", "Workspace file changed: " + file, file);
}

export function missing(error: unknown) {
  return (error as NodeJS.ErrnoException)?.code === "ENOENT";
}

function rethrow(error: unknown, file: string): never {
  const code = (error as NodeJS.ErrnoException).code;
  if (code === "ELOOP") fail("EDIT_PATH_DENIED", "Unsafe Windows workspace entry", file);
  if (code === "EFBIG") fail("EDIT_LIMIT", "File exceeds the 1 MiB edit limit", file);
  if (code === "ESTALE" || code === "EEXIST" || code === "ENOENT") conflict(file);
  throw error;
}

export function editPath(root: string, relative: string, type: "file" | "directory" = "file") {
  const parts = relative.split("/");
  const normalized = relative.normalize("NFD").toUpperCase().toLowerCase();
  if (parts.length > 64 || parts.some(part => !part || part === "." || part === ".." ||
      /[\\:\x00-\x1f\x7f]/.test(part) || Buffer.byteLength(part) > 255 || Buffer.from(part).toString() !== part) ||
      isDirectEditProtected(normalized) || isSecretLikeRelativePath(normalized, type)) {
    fail("EDIT_PATH_DENIED", "Expected an unprotected, portable workspace relative path", relative);
  }
  const file = path.join(root, ...parts);
  try { validateWindowsEditPath(file); }
  catch { fail("EDIT_PATH_DENIED", "Unsafe Windows workspace path", relative); }
  return file;
}

export function checkOverlap(seen: Set<string>, relative: string) {
  const key = relative.normalize("NFD").toUpperCase();
  for (const other of seen) {
    if (other === key || key.startsWith(other + "/") || other.startsWith(key + "/")) {
      fail("EDIT_OVERLAP", "Batch contains overlapping file paths", relative);
    }
  }
  seen.add(key);
}

export function digest(data: Buffer) {
  return createHash("sha256").update(data).digest("hex");
}

function revision(data: Buffer) {
  if (data.length > MAX_FILE) fail("EDIT_LIMIT", "File exceeds the 1 MiB edit limit");
  return { sha256: digest(data), bytes: data.toString("base64") };
}

export function current(root: string, relative: string): Revision {
  const file = editPath(root, relative);
  try {
    const parent = holdEditDirectory(path.dirname(file));
    try { return revision(readEditFile(file, MAX_FILE)); }
    finally { parent.release(); }
  } catch (error) {
    if (missing(error)) return null;
    rethrow(error, relative);
  }
}

export function prepare(root: string, operations: Array<EditOperation | OutputOperation>) {
  const intents: Intent[] = [];
  const seen = new Set<string>();
  let budget = 0;
  function take(relative: string) {
    checkOverlap(seen, relative);
    return current(root, relative);
  }
  function add(file: string, before: Revision, after: Revision) {
    if (before?.sha256 === after?.sha256) return;
    budget += (before?.bytes.length ?? 0) + (after?.bytes.length ?? 0);
    if (budget > MAX_TOTAL || intents.length >= MAX_CHANGES) fail("EDIT_LIMIT", "Batch exceeds the workspace edit budget");
    intents.push({ path: file, before, after });
  }
  for (const op of operations) {
    const file = op.path;
    const before = take(file);
    if (before?.sha256 !== (op.action === "create" ? undefined : op.sha256)) conflict(file);
    switch (op.action) {
      case "move":
        if (take(op.to)) conflict(op.to);
        add(op.to, null, before);
        add(file, before, null);
        break;
      case "delete":
        add(file, before, null);
        break;
      case "edit": {
        if (!before) conflict(file);
        let text: string;
        try {
          text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Buffer.from(before.bytes, "base64"));
        } catch { fail("EDIT_ENCODING", "Text edit requires UTF-8", file); }
        for (const { oldText, newText } of op.edits) {
          const index = text.indexOf(oldText);
          if (index < 0 || text.indexOf(oldText, index + 1) !== -1) fail("EDIT_MATCH", "Old text must match exactly once", file);
          text = text.slice(0, index) + newText + text.slice(index + oldText.length);
          if (text.length > MAX_FILE) fail("EDIT_LIMIT", "File exceeds the 1 MiB edit limit", file);
        }
        add(file, before, revision(Buffer.from(text)));
        break;
      }
      default:
        add(file, before, revision(op.action === "save_output" ? op.data : Buffer.from(op.content)));
    }
  }
  return intents;
}

// Create each missing parent under a held, validated directory. Record identities
// for rollback so that we never remove an independently replaced directory.
function holdParent(root: string, relative: string, created?: (entry: Entry) => void) {
  const dir = path.dirname(editPath(root, relative));
  try { return holdEditDirectory(dir); }
  catch (error) { if (!created || !missing(error)) throw error; }
  let parent = holdEditDirectory(root);
  let prefix = "";
  try {
    for (const part of relative.split("/").slice(0, -1)) {
      prefix = prefix ? prefix + "/" + part : part;
      const child = path.join(root, prefix);
      let added = false;
      try { mkdirSync(child); added = true; }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
      const next = holdEditDirectory(child);
      parent.release();
      parent = next;
      if (added) created({ path: prefix, id: parent.id.join(":") });
    }
    return parent;
  } catch (error) { parent.release(); throw error; }
}

export function publish(root: string, intent: Intent, progress: Progress, save: () => void) {
  const { before, after, path: relative } = intent;
  const file = editPath(root, relative);
  try {
    const parent = holdParent(root, relative, !before && after ? entry => {
      progress.directories.push(entry);
      save();
    } : undefined);
    try {
      const stage = ".repospace-edit-" + randomUUID();
      publishEditFile(file, path.join(path.dirname(file), stage),
        before && Buffer.from(before.bytes, "base64"), after && Buffer.from(after.bytes, "base64"),
        id => { progress.stage = { path: stage, id, target: relative }; save(); });
      delete progress.stage;
    } finally { parent.release(); }
  } catch (error) { rethrow(error, relative); }
}

export function rollback(root: string, intents: Intent[], progress: Progress, save: () => void) {
  const failed = new Set<string>();
  const pending = intents.slice(0, progress.started).reverse();
  const stage = progress.stage;
  if (stage && pending.length) {
    const relative = stage.target;
    try {
      if (!/^\.repospace-edit-[\da-f-]{36}$/.test(stage.path)) throw new Error("Invalid stage");
      const parent = holdParent(root, relative);
      try { removeEditStage(path.join(path.dirname(editPath(root, relative)), stage.path), stage.id); }
      finally { parent.release(); }
    } catch (error) { if (!missing(error)) failed.add(relative); }
    delete progress.stage;
  }
  for (const item of pending) {
    try {
      const actual = current(root, item.path);
      if (actual?.sha256 === item.before?.sha256) continue;
      if (actual?.sha256 !== item.after?.sha256) conflict(item.path);
      publish(root, { path: item.path, before: actual, after: item.before }, progress, save);
    } catch { failed.add(item.path); }
  }
  for (const entry of [...progress.directories].reverse()) {
    try {
      const directory = editPath(root, entry.path, "directory");
      const parent = holdEditDirectory(path.dirname(directory));
      try { removeEmptyEditDirectory(directory, entry.id); }
      finally { parent.release(); }
    } catch (error) { if (!missing(error)) failed.add(entry.path); }
  }
  return [...failed];
}
