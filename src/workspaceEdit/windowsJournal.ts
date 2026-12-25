import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { StructuredToolError } from "../policy/errors.js";
import { acquireProcessLock } from "../utils/processLock.js";
import { holdEditDirectory, holdWindowsDirectory, windowsSafeFile } from "../utils/windowsFiles.js";
import type { EditMutation, EditReceipt, EditRequest, WorkspaceEditService } from "./service.js";
import { copySnapshot, outputOperations } from "./windowsSnapshot.js";
import { conflict, current, fail, prepare, publish, rollback, type Intent, type Progress, type Revision } from "./windowsWorkspace.js";

type Batch = {
  id: string;
  time: number;
  fingerprint: string;
  status: EditReceipt["status"] | "publishing";
  intents: Intent[];
  progress: Progress;
  conflicts: string[];
};

function receipt(batch: Batch): EditReceipt {
  if (batch.status === "publishing") fail("EDIT_BUSY", "This batch has not finished");
  return {
    changeId: batch.id, createdAt: batch.time, status: batch.status,
    changes: batch.intents.map(item => ({
      path: item.path,
      action: !item.after ? "delete" : !item.before ? "create" : "modify",
      sha256: item.after?.sha256 ?? null
    })),
    ...(batch.conflicts.length ? { conflicts: batch.conflicts } : {})
  };
}

function preview(value: Revision) {
  if (!value) return null;
  const data = Buffer.from(value.bytes.slice(0, 8192), "base64");
  return data.includes(0) ? null : data.toString("utf8");
}

// The process lock spans all commits, including recovery. Commit the immutable
// before/after images once, then checkpoint only the small progress record.
class Journal {
  constructor(private db: DatabaseSync, private root: string, private identity: string) {
    db.exec(`
      PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS windows_changes (
        id TEXT NOT NULL, identity TEXT NOT NULL, time INTEGER NOT NULL,
        fingerprint TEXT NOT NULL, status TEXT NOT NULL, intents TEXT NOT NULL,
        progress TEXT NOT NULL, conflicts TEXT NOT NULL, PRIMARY KEY(identity, id)
      )
    `);
  }

  get(id: string): Batch | undefined {
    const row = this.db.prepare("SELECT * FROM windows_changes WHERE id=? AND identity=?").get(id, this.identity);
    if (!row) return undefined;
    return {
      id, time: Number(row.time), fingerprint: String(row.fingerprint), status: row.status as Batch["status"],
      intents: JSON.parse(String(row.intents)), progress: JSON.parse(String(row.progress)), conflicts: JSON.parse(String(row.conflicts))
    };
  }

  private save(batch: Batch) {
    this.db.prepare("UPDATE windows_changes SET status=?, progress=?, conflicts=? WHERE identity=? AND id=?")
      .run(batch.status, JSON.stringify(batch.progress), JSON.stringify(batch.conflicts), this.identity, batch.id);
  }

  private recover(batch: Batch) {
    batch.conflicts = rollback(this.root, batch.intents, batch.progress, () => this.save(batch));
    batch.status = batch.conflicts.length ? "interrupted" : "rolled_back";
    this.save(batch);
  }

  pending() {
    const rows = this.db.prepare("SELECT id FROM windows_changes WHERE identity=? AND status='publishing'").all(this.identity);
    for (const row of rows) this.recover(this.get(String(row.id))!);
    this.db.prepare("DELETE FROM windows_changes WHERE time<? AND status<>'publishing'").run(Math.floor(Date.now() / 1000) - 7 * 86400);
  }

  list() {
    const rows = this.db.prepare("SELECT id FROM windows_changes WHERE identity=? AND status<>'publishing' ORDER BY rowid DESC LIMIT 32")
      .all(this.identity);
    return { history: rows.map(row => receipt(this.get(String(row.id))!)) };
  }

  detail(id: string) {
    const batch = this.get(id);
    if (!batch) fail("EDIT_NOT_FOUND", "Change record is unavailable");
    return {
      change: receipt(batch),
      files: batch.intents.map(item => ({
        path: item.path, before: preview(item.before), after: preview(item.after),
        beforeTruncated: (item.before?.bytes.length ?? 0) > 8192, afterTruncated: (item.after?.bytes.length ?? 0) > 8192
      }))
    };
  }

  inverse(id: string): Intent[] {
    const batch = this.get(id);
    if (!batch || batch.status !== "applied") fail("EDIT_NOT_FOUND", "Change is unavailable for undo");
    return batch.intents.reverse().map(({ path: file, before, after }) => {
      if (current(this.root, file)?.sha256 !== after?.sha256) conflict(file);
      return { path: file, before: after, after: before };
    });
  }

  apply(request: EditMutation, intents: Intent[]) {
    const batch: Batch = {
      id: request.operationId, time: Math.floor(Date.now() / 1000), status: "publishing",
      fingerprint: request.fingerprint, intents, progress: { started: 0, directories: [] }, conflicts: []
    };
    this.db.prepare("INSERT INTO windows_changes VALUES (?,?,?,?,?,?,?,?)").run(
      batch.id, this.identity, batch.time, batch.fingerprint, batch.status,
      JSON.stringify(intents), JSON.stringify(batch.progress), "[]"
    );
    let completed = 0;
    try {
      for (const intent of intents) {
        batch.progress.started++;
        this.save(batch);
        publish(this.root, intent, batch.progress, () => this.save(batch));
        completed++;
      }
      batch.status = "applied";
      this.save(batch);
    } catch (error) {
      // A synchronous failure before the rename cannot own the destination,
      // even if a competing creator wrote identical bytes.
      batch.status = "publishing";
      batch.progress.started = completed;
      this.recover(batch);
      if (!batch.conflicts.length) throw error;
    }
    this.db.exec("DELETE FROM windows_changes WHERE rowid IN (SELECT rowid FROM windows_changes WHERE status<>'publishing' ORDER BY rowid DESC LIMIT -1 OFFSET 32)");
    return receipt(batch);
  }
}

async function run(service: WorkspaceEditService, db: DatabaseSync, request: EditRequest) {
  const lease = holdEditDirectory(service.root);
  try {
    service.assertOpen();
    const identity = service.identity.join(":");
    if (lease.id.join(":") !== identity) fail("EDIT_ROOT_CHANGED", "The authorized workspace directory changed");
    const journal = new Journal(db, service.root, identity);
    // Merely viewing history in Studio must never change workspace files.
    if (request.action === "list") return journal.list();
    if (request.action === "detail") return journal.detail(request.changeId);
    journal.pending();
    switch (request.action) {
      case "recover": return {};
      case "snapshot": return await copySnapshot(service.root, request);
    }
    const existing = journal.get(request.operationId);
    if (existing) {
      if (existing.fingerprint !== request.fingerprint) fail("EDIT_ID_REUSED", "operationId already names a different request");
      return receipt(existing);
    }
    const intents = request.action === "undo"
      ? journal.inverse(request.changeId)
      : prepare(service.root, request.action === "publish_snapshot" ? await outputOperations(request) : request.operations);
    service.assertOpen();
    return journal.apply(request, intents);
  } finally { lease.release(); }
}

export async function windowsEdit(service: WorkspaceEditService, request: EditRequest) {
  const { DatabaseSync } = await import("node:sqlite");
  const release = holdWindowsDirectory(service.state, true);
  try {
    const unlock = await acquireProcessLock(path.join(service.state, "edit.lock"), 120_000);
    try {
      const file = path.join(service.state, "changes.sqlite3");
      for (const suffix of ["", "-journal", "-wal", "-shm"]) {
        if (!windowsSafeFile(file + suffix, { singleLink: true, privateOwner: true })) {
          fail("EDIT_UNAVAILABLE", "Unsafe Windows edit history");
        }
      }
      const db = new DatabaseSync(file);
      try { return await run(service, db, request); }
      finally { db.close(); }
    } finally { unlock(); }
  } catch (error) {
    if (error instanceof StructuredToolError) throw error;
    fail("EDIT_IO", "Workspace or edit history is unavailable. Check file permissions and open handles.");
  } finally { release(); }
}
