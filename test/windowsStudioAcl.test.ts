import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StudioProjectRegistry } from "../src/studio/projectRegistry.js";
import { ensureSafeDirectory, openRegularFile } from "../src/utils/safeFile.js";
import { privateFixture } from "./helpers.js";

describe.skipIf(process.platform !== "win32")("Windows Studio profile permissions", () => {
  let home: string, dir: string;
  const guests = "*S-1-5-32-546";
  const acl = (target: string, ...args: string[]) => execFileSync(
    path.join(process.env.SystemRoot!, "System32", "icacls.exe"), [target, ...args], { windowsHide: true }
  );

  beforeEach(async () => {
    home = await privateFixture("studio-acl-");
    vi.spyOn(os, "homedir").mockReturnValue(home);
    dir = path.join(home, ".repospace");
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    if (home) await fs.rm(home, { recursive: true, force: true });
  });

  it.each(["R", "RX"])("restores the protected default directory after an extra %s grant", async rights => {
    const registry = new StudioProjectRegistry();
    expect(await registry.ensureRegistryDir()).toBe(dir);
    const env = path.join(dir, "studio.env");
    await fs.writeFile(env, "NO_PROXY=localhost");
    const privateAcl = acl(dir);
    acl(dir, "/grant", `${guests}:(OI)(CI)(${rights})`);
    await expect(ensureSafeDirectory(dir, { privateOwner: true })).rejects.toThrow(/another principal/);
    await registry.ensureRegistryDir();
    expect(acl(dir)).toEqual(privateAcl);
    const file = await openRegularFile(env, { privateOwner: true, singleLink: true });
    try { expect(await file.readFile("utf8")).toBe("NO_PROXY=localhost"); }
    finally { await file.close(); }
    await registry.ensureRegistryDir();
    expect(acl(dir)).toEqual(privateAcl);
  });

  it.each(["write", "deny", "inherited", "custom"])("preserves and rejects %s ACLs", async kind => {
    if (kind === "inherited") await fs.mkdir(dir);
    else await ensureSafeDirectory(dir, { privateOwner: true });
    if (kind === "deny") acl(dir, "/deny", "*S-1-5-32-545:(WD)");
    acl(dir, "/grant", `${guests}:(OI)(CI)(${kind === "write" ? "M" : "RX"})`);
    const before = acl(dir);
    const registry = new StudioProjectRegistry(kind === "custom" ? path.join(dir, "custom.json") : undefined);
    await expect(registry.ensureRegistryDir()).rejects.toThrow(/another principal/);
    expect(acl(dir)).toEqual(before);
  });

  it("recovers a running registry without accepting explicit grants on the project file", async () => {
    const registry = new StudioProjectRegistry();
    const project = await registry.add({ projectRoot: home }, 8766);
    const file = path.join(dir, "studio-projects.json");
    acl(dir, "/grant", `${guests}:(OI)(CI)(RX)`);
    expect(await registry.list()).toEqual([project]);
    acl(file, "/grant", `${guests}:(R)`);
    const before = acl(file);
    await expect(registry.list()).rejects.toThrow(/another principal.*studio-projects\.json/);
    expect(acl(file)).toEqual(before);
  });

  it("leaves a junction target unchanged", async () => {
    const target = path.join(home, "other");
    await ensureSafeDirectory(target, { privateOwner: true });
    acl(target, "/grant", `${guests}:(OI)(CI)(RX)`);
    const before = acl(target);
    await fs.symlink(target, dir, "junction");
    await expect(new StudioProjectRegistry().ensureRegistryDir()).rejects.toThrow(/reparse point/);
    expect(acl(target)).toEqual(before);
  });
});
