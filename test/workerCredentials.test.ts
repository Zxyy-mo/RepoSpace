import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import { privateFixture } from "./helpers.js";
import { editWorkerCredentials, workerCredentialSummary, workerSecret } from "../src/studio/workerCredentials.js";

describe("Worker credentials", () => {
  let dir: string;
  const origin = "https://one.example.test";
  const token = "synthetic-token-123";
  const password = "synthetic-password-456";
  beforeEach(async () => {
    dir = await privateFixture("worker-credentials-");
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("isolates Workers, normalizes origins, preserves missing fields and keeps summaries secret-free", async () => {
    const other = "https://two.example.test";
    await editWorkerCredentials(dir, { action: "save", origin: "https://ONE.example.test:443/", token, password });
    await editWorkerCredentials(dir, { action: "save", origin: other, token: "other-token" });
    await editWorkerCredentials(dir, { action: "save", origin, password: "new-password" });
    const summary = await workerCredentialSummary(dir);
    expect(summary).toEqual([
      { origin, hasToken: true, hasPassword: true, updatedAt: expect.any(String) },
      { origin: other, hasToken: true, hasPassword: false, updatedAt: expect.any(String) }
    ]);
    expect(await workerSecret(dir, origin, "token")).toBe(token);
    expect(await workerSecret(dir, origin, "password")).toBe("new-password");
    expect(await workerSecret(dir, other, "token")).toBe("other-token");
    expect(await workerSecret(dir, origin + ":8443", "token")).toBeUndefined();
    expect(await workerSecret(dir, origin + ".example.test", "token")).toBeUndefined();
    await editWorkerCredentials(dir, { action: "forget", origin });
    expect(await workerSecret(dir, origin, "token")).toBeUndefined();
    expect(await workerSecret(dir, other, "token")).toBe("other-token");
    await expect(editWorkerCredentials(dir, { action: "reveal", origin, field: "password" })).rejects.toThrow();
  });
  it("remembers a verified address without copying or replacing credentials", async () => {
    const alias = "https://workspace.dev.example.test";
    await editWorkerCredentials(dir, { action: "save", origin, token, password });
    await editWorkerCredentials(dir, { action: "remember", origin: alias });
    await editWorkerCredentials(dir, { action: "remember", origin });
    expect(await workerCredentialSummary(dir)).toMatchObject([
      { origin, hasToken: true, hasPassword: true },
      { origin: alias, hasToken: false, hasPassword: false }
    ]);
    expect(await workerSecret(dir, alias, "token")).toBeUndefined();
    expect(await workerSecret(dir, origin, "token")).toBe(token);
  });
  it("protects the stored values with DPAPI on Windows or owner-only mode on Unix", async () => {
    await editWorkerCredentials(dir, { action: "save", origin, token, password });
    const file = path.join(dir, ".env.worker-credentials");
    if (process.platform !== "win32") {
      expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
      return;
    }
    const content = await fs.readFile(file, "utf8");
    expect(content).not.toContain(token);
    expect(content).not.toContain(password);
    const changed = JSON.parse(content);
    changed.entries[0].token = changed.entries[0].password;
    await fs.writeFile(file, JSON.stringify(changed));
    await expect(workerSecret(dir, origin, "token")).rejects.toThrow();
  });
  it("rejects invalid secrets, shared values and untrusted addresses without losing a valid entry", async () => {
    await editWorkerCredentials(dir, { action: "save", origin, token });
    for (const fields of [
      {},
      { password: token },
      { token: "line\nbreak" },
      { token, origin: "https://name:pass@example.test" },
      { token, origin: origin + "/mcp" },
      { token, origin: "http://external.test" }
    ]) {
      await expect(editWorkerCredentials(dir, { action: "save", origin, ...fields })).rejects.toThrow();
    }
    expect(await workerSecret(dir, origin, "token")).toBe(token);
    expect(await workerSecret(dir, origin, "password")).toBeUndefined();
  });
  it("does not leak or overwrite malformed local data", async () => {
    const file = path.join(dir, ".env.worker-credentials");
    await fs.writeFile(file, token, { mode: 0o600 });
    await expect(editWorkerCredentials(dir, { action: "save", origin, password })).rejects.toThrow("文件格式无效");
    expect(await fs.readFile(file, "utf8")).toBe(token);
  });
});
