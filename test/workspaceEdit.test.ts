import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startHttpMcpServer, type RunningHttpMcpServer } from "../src/server/mcpServer.js";
import { startStudioServer } from "../src/studio/studioServer.js";
import { WorkspaceEditService } from "../src/workspaceEdit/service.js";
import { enforceSafetyMode } from "../src/config/config.js";
import { sandboxTaskStatus } from "../src/sandbox/taskRunner.js";
import { stopSandbox } from "../src/sandbox/dockerClient.js";
import { e2eSandboxImage, privateFixture, testConfig } from "./helpers.js";

const supported = ["darwin", "linux", "win32"].includes(process.platform);
const hash = (text: string) => createHash("sha256").update(text).digest("hex");

describe.skipIf(!supported)("direct workspace editing", () => {
  let temp: string;
  let root: string;
  let running: RunningHttpMcpServer | undefined;
  let client: Client | undefined;

  beforeEach(async () => {
    temp = await privateFixture("repospace-edit-test-");
    root = path.join(temp, "repo");
    await fs.mkdir(root);
    vi.stubEnv("REPOSPACE_STATE_DIR", path.join(temp, "state"));
    vi.stubEnv("SECURE_MCP_TOKEN", "direct-edit-test-token");
  });

  afterEach(async () => {
    await client?.close();
    await running?.close();
    client = undefined;
    running = undefined;
    vi.unstubAllEnvs();
    await fs.rm(temp, { recursive: true, force: true });
  });

  async function connect(config = directConfig(), token = "direct-edit-test-token") {
    running = await startHttpMcpServer(config);
    client = new Client({ name: "workspace-edit-test", version: "1" });
    await client.connect(new StreamableHTTPClientTransport(new URL(running.url), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } }
    }));
    return client;
  }

  function directConfig() {
    return testConfig(root, {
      safetyMode: "workspace-direct-edit",
      server: { transport: "streamable-http", port: 0, toolProfile: "compact", toolResultMode: "summary-only" },
      extensions: { enabled: true, hostMcpEnabled: true },
      codexHandoff: { enabled: true }
    });
  }

  it("publishes one batch through MCP, handles retries and conflicts, and can undo", async () => {
    const connection = await connect();
    const names = (await connection.listTools()).tools.map((tool) => tool.name);
    expect(names).toContain("workspace_edit");
    expect(names).not.toContain("mcp_call");
    expect(names).not.toContain("codex_task_create");
    await fs.writeFile(path.join(root, "file.txt"), "before");
    const args = { operationId: "edit1", operations: [
      { action: "edit", path: "file.txt", sha256: hash("before"), edits: [{ oldText: "before", newText: "after" }] },
      { action: "create", path: "new/test.txt", content: "sample" }
    ] };
    const call = () => connection.callTool({ name: "workspace_edit", arguments: args });
    expect(await call()).toMatchObject({ isError: false, structuredContent: { data: { changeId: "edit1", status: "applied" } } });
    expect(await call()).toMatchObject({ isError: false, structuredContent: { data: { changeId: "edit1" } } });
    expect(await fs.readFile(path.join(root, "file.txt"), "utf8")).toBe("after");
    expect(await fs.readFile(path.join(root, "new/test.txt"), "utf8")).toBe("sample");
    const conflict = await connection.callTool({ name: "workspace_edit", arguments: { ...args, operationId: "edit2" } });
    expect(conflict).toMatchObject({ isError: true, structuredContent: { error: { code: "EDIT_CONFLICT" } } });
    const history = new WorkspaceEditService(root);
    await expect(history.list()).resolves.toMatchObject({ history: [{ changeId: "edit1" }] });
    const otherRoot = path.join(temp, "other");
    await fs.mkdir(otherRoot);
    const otherProject = new WorkspaceEditService(otherRoot);
    expect(await otherProject.list()).toEqual({ history: [] });
    await expect(otherProject.undo("edit1", "undo-edit1")).rejects.toMatchObject({ toolCode: "EDIT_NOT_FOUND" });
    await history.undo("edit1", "undo-edit1");
    expect(await fs.readFile(path.join(root, "file.txt"), "utf8")).toBe("before");
    await expect(fs.stat(path.join(root, "new/test.txt"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("rejects protected and out-of-scope paths without applying the first operation", async () => {
    const config = directConfig();
    const edits = new WorkspaceEditService(root);
    const outside = path.join(temp, "outside.txt");
    await fs.writeFile(outside, "untouched");
    await fs.link(outside, path.join(root, "linked.txt"));
    await fs.symlink(temp, path.join(root, "redirect"), process.platform === "win32" ? "junction" : "dir");
    for (const relative of ["../outside.txt", "redirect/outside.txt", "linked.txt", ".git/config", ".env", ".secure-mcp/local.json"]) {
      await expect(edits.edit(config, {
        operationId: "blocked",
        operations: [{ action: "create", path: "valid.txt", content: "new" }, { action: "create", path: relative, content: "bad" }]
      })).rejects.toThrow();
      await expect(fs.stat(path.join(root, "valid.txt"))).rejects.toMatchObject({ code: "ENOENT" });
    }
    expect(await fs.readFile(outside, "utf8")).toBe("untouched");
  });

  it.each([".dev.vars", ".DEV.VARS.preview", ".Wrangler/state"])("rejects a direct edit to %s", async (file) => {
    const edits = new WorkspaceEditService(root);
    await expect(edits.edit(directConfig(), {
      operationId: "relay-secrets", operations: [{ action: "create", path: file, content: "changed" }]
    })).rejects.toMatchObject({ toolCode: "EDIT_PATH_DENIED" });
    await expect(fs.stat(path.join(root, file))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("rolls back the first file when a later publish fails", async () => {
    const confined = path.join(root, "locked");
    await fs.mkdir(confined, { mode: 0o500 });
    const existing = path.join(root, "existing");
    await fs.mkdir(existing);
    const file = path.join(root, "original.txt");
    await fs.writeFile(file, "keep");
    try {
      const edits = new WorkspaceEditService(root);
      await expect(edits.edit(directConfig(), { operationId: "rollback-check", operations: [
        { action: "replace", path: "original.txt", sha256: hash("keep"), content: "changed" },
        { action: "create", path: "existing/nested/child/file.txt", content: "roll back directories" },
        { action: "create", path: "locked/new.txt", content: "cannot publish" }
      ] })).rejects.toMatchObject({ toolCode: "EDIT_IO" });
      expect(await fs.readFile(file, "utf8")).toBe("keep");
      expect(await fs.readdir(existing)).toEqual([]);
      expect(await edits.list()).toMatchObject({ history: [{ changeId: "rollback-check", status: "rolled_back" }] });
    } finally {
      await fs.chmod(confined, 0o700);
    }
  });

  it.skipIf(process.platform === "win32")("keeps unexpected helper diagnostics in the local runtime log", async () => {
    const edits = new WorkspaceEditService(root);
    Object.defineProperty(edits, "python", { value: process.execPath });
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    try {
      await expect(edits.recover()).rejects.toMatchObject({
        toolCode: "EDIT_UNAVAILABLE",
        message: "The workspace helper stopped before returning a result. Retry with the same operation ID."
      });
      expect(stderr).toHaveBeenCalledWith(expect.stringMatching(/Workspace edit helper stopped: .*bad option: -I/));
    } finally {
      stderr.mockRestore();
    }
  });

  it("rejects edits after shutdown, after directory replacement and in the read-only profile", async () => {
    const config = directConfig();
    const edits = new WorkspaceEditService(root);
    const input = { operationId: "example", operations: [{ action: "create" as const, path: "new.txt", content: "new" }] };
    await fs.rename(root, path.join(temp, "previous"));
    await fs.mkdir(root);
    await expect(edits.edit(config, input)).rejects.toMatchObject({ toolCode: "EDIT_ROOT_CHANGED" });
    await edits.close();
    await expect(edits.edit(config, input)).rejects.toMatchObject({ toolCode: "EDIT_DISABLED" });
    const connection = await connect({ ...config, safetyMode: "read-only-strict" });
    expect((await connection.listTools()).tools.map(({ name }) => name)).not.toContain("workspace_edit");
    expect(await connection.callTool({ name: "workspace_edit", arguments: input }).catch((error) => error))
      .toMatchObject({ isError: true });
  });

  it("stores the Studio profile and exposes history and undo only to Studio users", async () => {
    const studio = await startStudioServer({ port: 0, defaultProjectRoot: root });
    try {
      const headers = { Authorization: `Bearer ${studio.bootstrapToken}`, "Content-Type": "application/json", "X-Studio-Request": "1" };
      const projects = await (await fetch(studio.url + "/api/projects", { headers })).json();
      const project = projects.projects[0];
      const target = studio.url + "/api/projects/" + project.id;
      const changeProfile = (safetyMode: string) => fetch(target, { method: "PATCH", headers, body: JSON.stringify({ safetyMode }) });
      expect(await (await changeProfile("workspace-direct-edit")).json()).toMatchObject({ project: { safetyMode: "workspace-direct-edit" } });
      const edits = new WorkspaceEditService(root);
      await edits.edit(directConfig(), {
        operationId: "studio-edit", operations: [{ action: "create", path: "demo.txt", content: "example" }]
      });
      expect(await (await changeProfile("read-only-strict")).json()).toMatchObject({ project: { safetyMode: "read-only-strict" } });
      const history = target + "/workspace-edits";
      expect((await fetch(history)).status).toBe(401);
      expect(await (await fetch(history, { headers })).json()).toMatchObject({ history: [{ changeId: "studio-edit" }] });
      const detail = history + "/studio-edit";
      expect(await (await fetch(detail, { headers })).json()).toMatchObject({ files: [{ path: "demo.txt", after: "example" }] });
      const undone = await fetch(detail, { method: "POST", headers, body: JSON.stringify({ operationId: "studio-undo" }) });
      expect(await undone.json()).toMatchObject({ changeId: "studio-undo", status: "applied" });
      await expect(fs.stat(path.join(root, "demo.txt"))).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await studio.close();
    }
  });

  it.runIf(process.platform === "win32")("uses a real Studio bridge and MCP revisions without a handoff worker", async () => {
    const studio = await startStudioServer({ port: 0 });
    const headers = { Authorization: "Bearer " + studio.bootstrapToken, "X-Studio-Request": "1", "Content-Type": "application/json" };
    const post = async (url: string, body: object) => {
      const response = await fetch(studio.url + url, { method: "POST", headers, body: JSON.stringify(body) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      return data;
    };
    const target = path.join(root, "中文 文件.txt");
    try {
      await fs.writeFile(target, "\uFEFF原文\r\n");
      expect((await post("/api/environment/inspect", { projectRoot: root })).inspection.directEditAvailable).toBe(true);
      const { status, project } = await post("/api/projects", {
        projectRoot: root, autoStart: true, safetyMode: "workspace-direct-edit", clientPreset: "local-cli"
      });
      expect(status.running).toBe(true);
      client = new Client({ name: "windows-direct", version: "1" });
      await client.connect(new StreamableHTTPClientTransport(new URL(status.localMcpUrl), {
        requestInit: { headers: { Authorization: "Bearer " + status.token } }
      }));
      const file = { path: path.basename(target) };
      const read = await client.callTool({ name: "read_file", arguments: file });
      const version = (read.structuredContent!.data as { sha256: string }).sha256;
      expect(version).toBe(hash("\uFEFF原文\r\n"));
      const result = await client.callTool({ name: "workspace_edit", arguments: {
        operationId: "win-mcp", operations: [
          { action: "edit", ...file, sha256: version, edits: [{ oldText: "原文", newText: "改动" }] }
        ]
      } });
      expect(result.isError).toBe(false);
      expect(await fs.readFile(target, "utf8")).toBe("\uFEFF改动\r\n");
      await post("/api/projects/" + project.id + "/workspace-edits/win-mcp", { operationId: "win-revert" });
      expect(await fs.readFile(target, "utf8")).toBe("\uFEFF原文\r\n");
    } finally {
      await client?.close();
      client = undefined;
      await post("/api/bridge/stop", { projectRoot: root }).finally(() => studio.close());
    }
  }, 30_000);

  it.runIf(process.platform === "win32")("blocks streams, DOS devices, ambiguous names, aliases and overlapping paths", async () => {
    const service = new WorkspaceEditService(root);
    const config = directConfig();
    for (const file of ["a:b", "file.txt::$DATA", "C:/other", "sub\\a", "sub/../a", "file.", "file ", "a/NUL.txt",
      "COM¹", ".GIT/config", ".git /x", ".SsH/x", ".ENV.prod", ".repospace-edit-test", "PROGRA~1/x"]) {
      await expect(service.edit(config, { operationId: "invalid", operations: [{ action: "create", path: file, content: "x" }] }))
        .rejects.toMatchObject({ toolCode: "EDIT_PATH_DENIED" });
    }
    for (const second of ["file", "FILE", "File/child"]) {
      await expect(service.edit(config, { operationId: "duplicate", operations: [
        { action: "create", path: "File", content: "a" }, { action: "create", path: second, content: "b" }
      ] })).rejects.toMatchObject({ toolCode: "EDIT_OVERLAP" });
    }
    expect(await fs.readdir(root)).toEqual([]);
  });

  it.runIf(process.platform === "win32")("rejects linked roots, alternate streams and editing the installed server", async () => {
    const junction = path.join(temp, "junction");
    await fs.symlink(root, junction, "junction");
    expect(() => new WorkspaceEditService(junction)).toThrow();
    expect(() => new WorkspaceEditService(process.cwd())).toThrow();
    const service = new WorkspaceEditService(root);
    const file = path.join(root, "has-stream");
    await fs.writeFile(file, "primary");
    await fs.writeFile(file + ":test", "other stream");
    await expect(service.edit(directConfig(), { operationId: "named-stream", operations: [
      { action: "replace", path: "has-stream", content: "changed", sha256: hash("primary") }
    ] })).rejects.toMatchObject({ toolCode: "EDIT_PATH_DENIED" });
    expect(await fs.readFile(file + ":test", "utf8")).toBe("other stream");
    expect(await fs.readFile(file, "utf8")).toBe("primary");
  });

  it.runIf(process.platform === "win32")("filters snapshot secrets and rejects stale output publication", async () => {
    const service = new WorkspaceEditService(root);
    const snapshot = path.join(temp, "snapshot");
    await fs.mkdir(snapshot);
    await fs.mkdir(path.join(root, "out"));
    await fs.writeFile(path.join(root, "out", "result"), "before");
    await fs.writeFile(path.join(root, ".env"), "private");
    const paths = ["out"];
    const { baseline } = await service.call<{ baseline: Record<string, string> }>({
      action: "snapshot", snapshot, paths, maxEntries: 20, maxBytes: 128
    });
    expect(baseline).toEqual({ "out/result": hash("before") });
    expect(await fs.readdir(snapshot)).toEqual(["out"]);
    await fs.writeFile(path.join(snapshot, "out", "result"), "generated");
    await fs.writeFile(path.join(snapshot, "out", "extra"), "extra output");
    await fs.writeFile(path.join(root, "out", "result"), "external edit");
    await expect(service.mutate({
      action: "publish_snapshot", snapshot, paths, baseline, operationId: "outputs", fingerprint: "command"
    })).rejects.toMatchObject({ toolCode: "EDIT_CONFLICT" });
    expect(await fs.readFile(path.join(root, "out", "result"), "utf8")).toBe("external edit");
    expect(await fs.readdir(path.join(root, "out"))).toEqual(["result"]);
  });

  it.runIf(process.platform === "win32")("serializes conflicting writers, preserves concurrent edits and undoes moves and deletes", async () => {
    const service = new WorkspaceEditService(root);
    const config = directConfig();
    const target = path.join(root, "a");
    await fs.writeFile(target, "initial");
    const results = await Promise.allSettled(["one", "two"].map(id => new WorkspaceEditService(root).edit(config, {
      operationId: id, operations: [{ action: "replace", path: "a", content: id, sha256: hash("initial") }]
    })));
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(results.find(result => result.status === "rejected")).toMatchObject({ reason: { toolCode: "EDIT_CONFLICT" } });
    const value = await fs.readFile(target, "utf8");
    await fs.writeFile(path.join(root, "b"), "");
    await service.edit(config, { operationId: "move-delete", operations: [
      { action: "move", path: "a", to: "nested/file", sha256: hash(value) },
      { action: "delete", path: "b", sha256: hash("") }
    ] });
    await expect(service.edit(config, { operationId: "move-delete", operations: [
      { action: "create", path: "new", content: "x" }
    ] })).rejects.toMatchObject({ toolCode: "EDIT_ID_REUSED" });
    const moved = path.join(root, "nested/file");
    await fs.writeFile(moved, "other");
    await expect(service.undo("move-delete", "undo")).rejects.toMatchObject({ toolCode: "EDIT_CONFLICT" });
    expect(await fs.readFile(moved, "utf8")).toBe("other");
    await fs.writeFile(moved, value);
    await service.undo("move-delete", "undo");
    expect(await fs.readFile(target, "utf8")).toBe(value);
    expect(await fs.readFile(path.join(root, "b"), "utf8")).toBe("");
  });

  it.runIf(process.platform === "win32")("rolls back staged files and created directories after a read-only target fails", async () => {
    const service = new WorkspaceEditService(root);
    const target = path.join(root, "locked");
    await fs.writeFile(target, "keep");
    await fs.chmod(target, 0o444);
    try {
      await expect(service.edit(directConfig(), { operationId: "rollback", operations: [
        { action: "create", path: "nested/child/file.txt", content: "temporary" },
        { action: "replace", path: "locked", sha256: hash("keep"), content: "blocked" }
      ] })).rejects.toMatchObject({ toolCode: "EDIT_IO" });
      expect(await fs.readdir(root)).toEqual(["locked"]);
      expect(await fs.readFile(target, "utf8")).toBe("keep");
      expect((await service.list()).history[0].status).toBe("rolled_back");
    } finally { await fs.chmod(target, 0o666); }
  });

  it.runIf(process.platform === "win32")("recovers an interrupted batch on restart without overwriting external changes", async () => {
    const service = new WorkspaceEditService(root);
    const original = path.join(root, "before");
    await fs.writeFile(original, "original");
    await service.edit(directConfig(), { operationId: "interrupted", operations: [
      { action: "replace", path: "before", content: "replacement", sha256: hash("original") },
      { action: "create", path: "new.txt", content: "new" }
    ] });
    await service.close();
    // Simulate termination after the final rename, before the applied checkpoint.
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(path.join(service.state, "changes.sqlite3"));
    try { db.exec("UPDATE windows_changes SET status='publishing' WHERE id='interrupted'"); }
    finally { db.close(); }
    await fs.writeFile(path.join(root, "new.txt"), "user edit");
    const restarted = new WorkspaceEditService(root);
    await restarted.list();
    expect(await fs.readFile(original, "utf8")).toBe("replacement");
    await restarted.recover();
    expect(await fs.readFile(original, "utf8")).toBe("original");
    expect(await fs.readFile(path.join(root, "new.txt"), "utf8")).toBe("user edit");
    expect((await restarted.list()).history[0]).toMatchObject({ status: "interrupted", conflicts: ["new.txt"] });
  });

  it.skipIf(process.env.RUN_E2E !== "1")("verifies the edited version and saves selected Docker output", async () => {
    const config = directConfig();
    config.sandbox = {
      ...config.sandbox, image: e2eSandboxImage,
      startMode: "on-demand", timeoutMs: 12_000, containerName: `repospace-direct-test-${path.basename(temp)}`
    };
    const connection = await connect(config);
    try {
      const edited = await connection.callTool({ name: "workspace_edit", arguments: {
        operationId: "edit-for-command", operations: [{ action: "create", path: "input.txt", content: "edited" }]
      } });
      expect(edited).toMatchObject({ isError: false });
      const command = { name: "exec_container", arguments: {
        command: "cp input.txt generated.txt && touch cache.tmp",
        persistPaths: ["generated.txt"], operationId: "save-command", yieldMs: 12000
      } };
      const response = await connection.callTool(command);
      expect(response).toMatchObject({ isError: false, structuredContent: {
        data: { snapshotId: expect.any(String), writeback: { status: "saved" } }
      } });
      expect(await fs.readFile(path.join(root, "generated.txt"), "utf8")).toBe("edited");
      await expect(fs.stat(path.join(root, "cache.tmp"))).rejects.toMatchObject({ code: "ENOENT" });
      const again = await connection.callTool(command);
      expect(again.structuredContent).toMatchObject({ data: { snapshotId: (response.structuredContent?.data as { snapshotId: string }).snapshotId } });

      const asyncCommand = (output: string) => connection.callTool({ name: "exec_container", arguments: {
        command: `sleep 1 && cp input.txt ${output}`,
        persistPaths: [output], operationId: output.replace(".", "-"), yieldMs: 1
      } });
      const toCancel = await asyncCommand("canceled.txt");
      expect(toCancel.structuredContent).toMatchObject({ status: "accepted" });
      await expect(connection.callTool({
        name: "sandbox_task_cancel", arguments: { taskId: (toCancel.structuredContent?.data as { taskId: string }).taskId }
      })).resolves.toMatchObject({ structuredContent: { data: { task: { status: "canceled" } } } });
      await expect(fs.stat(path.join(root, "canceled.txt"))).rejects.toMatchObject({ code: "ENOENT" });

      const pending = await asyncCommand("revoked.txt");
      expect(pending.structuredContent).toMatchObject({ status: "accepted" });
      const pendingId = (pending.structuredContent?.data as { taskId: string }).taskId;
      await client?.close();
      client = undefined;
      await running?.close();
      running = undefined;
      await expect.poll(() => sandboxTaskStatus(enforceSafetyMode(config), pendingId), { timeout: 7000 })
        .toMatchObject({ task: { writeback: { status: "failed" } } });
      await expect(fs.stat(path.join(root, "revoked.txt"))).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await stopSandbox(config);
    }
  }, 30_000);
});
