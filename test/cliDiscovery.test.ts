import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { REPO_ROOT, stopBridge } from "../src/control/bridgeController.js";
import { StudioProjectRegistry } from "../src/studio/projectRegistry.js";
import { startStudioServer, type RunningStudioServer } from "../src/studio/studioServer.js";
import { privateFixture } from "./helpers.js";

const execFileAsync = promisify(execFile);

const REPOSPACE_BIN = path.join(REPO_ROOT, "bin", "repospace.mjs");
const LEGACY_BRIDGE_BIN = path.join(REPO_ROOT, "scripts", "secure_bridge.mjs");

let activeStudio: RunningStudioServer | undefined;
const tempDirs: string[] = [];
const bridgesToStop: Array<{ projectRoot: string; stateDir?: string; home?: string }> = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await privateFixture(prefix);
  if (process.platform !== "win32") {
    await fs.chmod(dir, 0o700);
  }
  tempDirs.push(dir);
  return dir;
}

async function allocateFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close(() => reject(new Error("Could not allocate free port")));
        return;
      }
      const { port } = addr;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

function buildIsolatedCliEnv(
  tempHome: string,
  extra: Record<string, string | undefined> = {}
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.VITEST;
  delete env.VITEST_WORKER_ID;
  delete env.VITEST_POOL_ID;
  delete env.XDG_STATE_HOME;
  delete env.REPOSPACE_STATE_DIR;
  env.HOME = tempHome;
  env.USERPROFILE = tempHome;
  env.LOCALAPPDATA = path.join(tempHome, "AppData", "Local");
  for (const [key, value] of Object.entries(extra)) {
    if (value === undefined) {
      delete env[key];
    } else {
      env[key] = value;
    }
  }
  return env;
}

function stubIsolatedHomeEnv(tempHome: string): void {
  vi.stubEnv("HOME", tempHome);
  vi.stubEnv("USERPROFILE", tempHome);
  vi.stubEnv("LOCALAPPDATA", path.join(tempHome, "AppData", "Local"));
  vi.stubEnv("XDG_STATE_HOME", "");
  vi.stubEnv("REPOSPACE_STATE_DIR", "");
  vi.stubEnv("VITEST", "");
}

async function runCliJson(
  scriptPath: string,
  args: string[],
  env: NodeJS.ProcessEnv
): Promise<Record<string, unknown>> {
  const { stdout } = await execFileAsync(process.execPath, [scriptPath, ...args], {
    cwd: REPO_ROOT,
    env,
    timeout: 30_000,
    maxBuffer: 4 * 1024 * 1024
  });
  return JSON.parse(stdout) as Record<string, unknown>;
}

function studioHeaders(server: RunningStudioServer): Record<string, string> {
  return {
    Authorization: `Bearer ${server.bootstrapToken}`,
    "Content-Type": "application/json",
    "X-Studio-Request": "1"
  };
}

async function fetchStudioProjects(server: RunningStudioServer): Promise<Array<Record<string, unknown>>> {
  const res = await fetch(`${server.url}/api/projects`, {
    headers: { Authorization: `Bearer ${server.bootstrapToken}` }
  });
  expect(res.status).toBe(200);
  const data = (await res.json()) as { projects: Array<Record<string, unknown>> };
  return data.projects;
}

afterEach(async () => {
  for (const entry of bridgesToStop.splice(0)) {
    if (entry.stateDir) {
      await stopBridge({ projectRoot: entry.projectRoot, stateDir: entry.stateDir }).catch(() => undefined);
    } else if (entry.home) {
      await execFileAsync(
        process.execPath,
        [REPOSPACE_BIN, "bridge", "stop", "--project-root", entry.projectRoot],
        { cwd: REPO_ROOT, env: buildIsolatedCliEnv(entry.home), timeout: 15_000 }
      ).catch(() => undefined);
    } else {
      await stopBridge({ projectRoot: entry.projectRoot }).catch(() => undefined);
    }
  }
  if (activeStudio) {
    await activeStudio.close().catch(() => undefined);
    activeStudio = undefined;
  }
  vi.unstubAllEnvs();
  await Promise.all(
    tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true }).catch(() => undefined))
  );
});

describe("CLI project auto-discovery, isolation, config protection & legacy compatibility", () => {
  it("auto-discovers real CLI Local projects before Studio starts, handles rotate/stop/remove without leaking tokens", async () => {
    const tempHome = await makeTempDir("rs-cli-home-");
    const repoDir = await makeTempDir("rs-cli-local-");
    await fs.writeFile(path.join(repoDir, "README.md"), "# local cli project\n", "utf8");
    const port = await allocateFreePort();
    const cliEnv = buildIsolatedCliEnv(tempHome);

    // 1. Start real CLI BEFORE Studio exists
    const started = await runCliJson(
      REPOSPACE_BIN,
      ["bridge", "start", "--project-root", repoDir, "--port", String(port)],
      cliEnv
    );
    bridgesToStop.push({ projectRoot: repoDir, home: tempHome });

    expect(started.token).toBe("REDACTED");
    expect(started.managedBy).toBe("cli");
    expect(started.localMcpUrl).toBe(`http://127.0.0.1:${port}/mcp`);

    // Verify studio-projects.json was populated token-free
    const registryPath = path.join(tempHome, ".repospace", "studio-projects.json");
    const rawRegistry = await fs.readFile(registryPath, "utf8");
    expect(rawRegistry).not.toContain("SECURE_MCP_TOKEN");
    expect(rawRegistry).not.toContain("pairingSecret");
    const parsedRegistry = JSON.parse(rawRegistry) as { projects: Array<Record<string, unknown>> };
    expect(parsedRegistry.projects).toHaveLength(1);
    expect(parsedRegistry.projects[0]).toMatchObject({
      managedBy: "cli",
      port,
      tunnel: "none",
      safetyMode: "read-only-strict"
    });
    expect(parsedRegistry.projects[0]).not.toHaveProperty("token");

    // 2. Start Studio afterwards -> CLI project appears automatically
    stubIsolatedHomeEnv(tempHome);
    activeStudio = await startStudioServer({
      port: 0,
      registryPath,
      discoverCliProjects: true
    });

    const projects = await fetchStudioProjects(activeStudio);
    expect(projects).toHaveLength(1);
    const project = projects[0]!;
    const projectId = String(project.id);
    expect(project.managedBy).toBe("cli");
    expect(project.cliRuntimeOverride).toBe(false);
    expect(project.port).toBe(port);
    expect(project.tunnel).toBe("none");
    expect(project.safetyMode).toBe("read-only-strict");
    const statusBeforeRotate = project.status as Record<string, unknown>;
    expect(statusBeforeRotate.running).toBe(true);
    expect(statusBeforeRotate.managedBy).toBe("cli");
    expect(statusBeforeRotate.localMcpUrl).toBe(`http://127.0.0.1:${port}/mcp`);
    const initialCredVersion = statusBeforeRotate.credentialVersion;

    // 3. Real CLI rotate preserves managedBy: "cli" and updates credentialVersion without leaking tokens
    const rotated = await runCliJson(
      REPOSPACE_BIN,
      ["bridge", "rotate", "--project-root", repoDir],
      cliEnv
    );
    expect(rotated.token).toBe("REDACTED");
    expect(rotated.managedBy).toBe("cli");

    const afterRotate = await fetchStudioProjects(activeStudio);
    expect(afterRotate).toHaveLength(1);
    const rotatedStatus = afterRotate[0]!.status as Record<string, unknown>;
    expect(rotatedStatus.running).toBe(true);
    expect(rotatedStatus.managedBy).toBe("cli");
    expect(rotatedStatus.credentialVersion).not.toBe(initialCredVersion);

    // Verify plaintext token is NEVER stored in studio-projects.json
    const statusWithToken = await runCliJson(
      REPOSPACE_BIN,
      ["bridge", "status", "--project-root", repoDir, "--show-token"],
      cliEnv
    );
    const realToken = String(statusWithToken.token ?? "");
    expect(realToken.length).toBeGreaterThan(16);
    const registryAfterRotate = await fs.readFile(registryPath, "utf8");
    expect(registryAfterRotate).not.toContain(realToken);

    // 4. Real CLI stop -> project stays in Studio as stopped
    await runCliJson(REPOSPACE_BIN, ["bridge", "stop", "--project-root", repoDir], cliEnv);
    const afterStop = await fetchStudioProjects(activeStudio);
    expect(afterStop).toHaveLength(1);
    expect(afterStop[0]!.managedBy).toBe("cli");
    expect((afterStop[0]!.status as Record<string, unknown>).running).toBe(false);

    // 5. Removing stopped CLI project from Studio works and does not resurrect
    const removeRes = await fetch(`${activeStudio.url}/api/projects/${encodeURIComponent(projectId)}`, {
      method: "DELETE",
      headers: studioHeaders(activeStudio)
    });
    expect(removeRes.status).toBe(200);
    expect(await fetchStudioProjects(activeStudio)).toHaveLength(0);
  });

  it("discovers CLI started AFTER empty Studio launch, deduplicates symlinks, and falls back to default state dir scan", async () => {
    const tempHome = await makeTempDir("rs-cli-after-home-");
    const repoDir = await makeTempDir("rs-cli-after-repo-");
    const linkParent = await makeTempDir("rs-cli-link-parent-");
    const repoSymlink = path.join(linkParent, "linked-repo");
    await fs.symlink(repoDir, repoSymlink, process.platform === "win32" ? "junction" : "dir");
    const registryPath = path.join(tempHome, ".repospace", "studio-projects.json");

    // 1. Start Studio FIRST with empty project list
    stubIsolatedHomeEnv(tempHome);
    activeStudio = await startStudioServer({
      port: 0,
      registryPath,
      discoverCliProjects: true
    });
    expect(await fetchStudioProjects(activeStudio)).toHaveLength(0);

    // 2. Start CLI via scripts/secure_bridge.mjs with external tunnel + read-only-sandbox
    const port1 = await allocateFreePort();
    const cliEnv = buildIsolatedCliEnv(tempHome);
    await runCliJson(
      LEGACY_BRIDGE_BIN,
      [
        "start",
        "--project-root",
        repoDir,
        "--port",
        String(port1),
        "--safety-mode",
        "read-only-sandbox",
        "--tunnel",
        "external",
        "--public-base-url",
        "https://cli-ext.example.com"
      ],
      cliEnv
    );
    bridgesToStop.push({ projectRoot: repoDir, home: tempHome });

    const discovered = await fetchStudioProjects(activeStudio);
    expect(discovered).toHaveLength(1);
    expect(discovered[0]).toMatchObject({
      managedBy: "cli",
      port: port1,
      tunnel: "external",
      publicBaseUrl: "https://cli-ext.example.com",
      safetyMode: "read-only-sandbox"
    });
    expect((discovered[0]!.status as Record<string, unknown>).publicMcpUrl).toBe(
      "https://cli-ext.example.com/mcp"
    );

    // 3. Fallback discovery: remove studio-projects.json while CLI is still running -> Studio still finds it!
    await fs.unlink(registryPath);
    const fallbackDiscovered = await fetchStudioProjects(activeStudio);
    expect(fallbackDiscovered).toHaveLength(1);
    expect(fallbackDiscovered[0]).toMatchObject({
      managedBy: "cli",
      port: port1,
      tunnel: "external"
    });

    // 4. Stop and restart via symlink path -> deduplicated to a single canonical realpath record
    await runCliJson(REPOSPACE_BIN, ["bridge", "stop", "--project-root", repoDir], cliEnv);
    const port2 = await allocateFreePort();
    await runCliJson(
      REPOSPACE_BIN,
      ["bridge", "start", "--project-root", repoSymlink, "--port", String(port2)],
      cliEnv
    );
    const afterSymlinkStart = await fetchStudioProjects(activeStudio);
    expect(afterSymlinkStart).toHaveLength(1);
    expect(afterSymlinkStart[0]!.port).toBe(port2);
    expect(afterSymlinkStart[0]!.managedBy).toBe("cli");
  });

  it("protects an existing Studio project's saved config when CLI temporarily runs in the same directory", async () => {
    const tempHome = await makeTempDir("rs-protect-home-");
    const repoDir = await makeTempDir("rs-protect-repo-");
    const registryPath = path.join(tempHome, ".repospace", "studio-projects.json");
    const studioPort = await allocateFreePort();
    const cliPort = await allocateFreePort();

    stubIsolatedHomeEnv(tempHome);
    activeStudio = await startStudioServer({
      port: 0,
      registryPath,
      discoverCliProjects: true
    });

    // 1. Create a saved Studio Local project (not started)
    const createRes = await fetch(`${activeStudio.url}/api/projects`, {
      method: "POST",
      headers: studioHeaders(activeStudio),
      body: JSON.stringify({
        projectRoot: repoDir,
        name: "My Studio App",
        clientPreset: "local-cli",
        safetyMode: "read-only-strict",
        tunnel: "none",
        port: studioPort,
        autoStart: false
      })
    });
    expect(createRes.status).toBe(201);

    // 2. Start CLI in the SAME directory with completely different port, safetyMode & tunnel
    const cliEnv = buildIsolatedCliEnv(tempHome);
    await runCliJson(
      REPOSPACE_BIN,
      [
        "bridge",
        "start",
        "--project-root",
        repoDir,
        "--port",
        String(cliPort),
        "--safety-mode",
        "read-only-sandbox",
        "--tunnel",
        "external",
        "--public-base-url",
        "https://temp-cli.example.com"
      ],
      cliEnv
    );
    bridgesToStop.push({ projectRoot: repoDir, home: tempHome });

    // Saved Studio registry on disk MUST remain completely untouched
    const savedOnDisk = JSON.parse(await fs.readFile(registryPath, "utf8")) as {
      projects: Array<Record<string, unknown>>;
    };
    expect(savedOnDisk.projects).toHaveLength(1);
    expect(savedOnDisk.projects[0]).toMatchObject({
      name: "My Studio App",
      managedBy: "studio",
      port: studioPort,
      clientPreset: "local-cli",
      safetyMode: "read-only-strict",
      tunnel: "none"
    });
    expect(savedOnDisk.projects[0]!.publicBaseUrl).toBeUndefined();

    // Live Studio API shows temporary CLI runtime override while preserving savedPort & managedBy: "studio"
    const whileRunning = await fetchStudioProjects(activeStudio);
    expect(whileRunning).toHaveLength(1);
    expect(whileRunning[0]).toMatchObject({
      name: "My Studio App",
      managedBy: "studio",
      cliRuntimeOverride: true,
      port: cliPort,
      savedPort: studioPort,
      safetyMode: "read-only-strict",
      tunnel: "none"
    });
    expect(whileRunning[0]!.status).toMatchObject({
      running: true,
      managedBy: "cli",
      safetyMode: "read-only-sandbox",
      tunnelMode: "external",
      publicMcpUrl: "https://temp-cli.example.com/mcp"
    });

    // 3. Stop CLI -> Studio immediately restores saved Studio config & port
    await runCliJson(REPOSPACE_BIN, ["bridge", "stop", "--project-root", repoDir], cliEnv);
    const afterCliStop = await fetchStudioProjects(activeStudio);
    expect(afterCliStop).toHaveLength(1);
    expect(afterCliStop[0]).toMatchObject({
      name: "My Studio App",
      managedBy: "studio",
      cliRuntimeOverride: false,
      port: studioPort,
      savedPort: studioPort,
      safetyMode: "read-only-strict",
      tunnel: "none"
    });
    expect((afterCliStop[0]!.status as Record<string, unknown>).running).toBe(false);

    // 4. Starting via Studio uses original saved Studio config (does not inherit CLI's external/sandbox config)
    const startRes = await fetch(`${activeStudio.url}/api/bridge/start`, {
      method: "POST",
      headers: studioHeaders(activeStudio),
      body: JSON.stringify({
        projectRoot: repoDir,
        clientPreset: "local-cli",
        safetyMode: "read-only-strict",
        tunnel: "none",
        port: studioPort
      })
    });
    expect(startRes.status).toBe(200);
    const startBody = (await startRes.json()) as { status: Record<string, unknown> };
    expect(startBody.status).toMatchObject({
      running: true,
      managedBy: "studio",
      safetyMode: "read-only-strict",
      tunnelMode: "none",
      localMcpUrl: `http://127.0.0.1:${studioPort}/mcp`
    });
  });

  it("rejects a stale Studio restart after a second CLI launch changes the same project's transport", async () => {
    const home = await makeTempDir("rs-cli-relaunch-home-");
    const root = await makeTempDir("rs-cli-relaunch-project-");
    const env = buildIsolatedCliEnv(home);
    stubIsolatedHomeEnv(home);
    activeStudio = await startStudioServer({ port: 0, registryPath: path.join(home, ".repospace", "studio-projects.json") });
    const cli = (action: string, ...args: string[]) =>
      runCliJson(REPOSPACE_BIN, ["bridge", action, "--project-root", root, ...args], env);
    await cli("start", "--port", "0", "--client-preset", "local-cli");
    bridgesToStop.push({ projectRoot: root, home });
    const [first] = await fetchStudioProjects(activeStudio);
    await cli("stop");
    const publicBaseUrl = "https://edge.example.com/second";
    await cli("start", "--port", "0", "--tunnel", "external", "--public-base-url", publicBaseUrl);
    await cli("stop");
    const [second] = await fetchStudioProjects(activeStudio);
    expect(second.id).toBe(first.id);
    expect(second.updatedAt).not.toBe(first.updatedAt);
    const studio = activeStudio;
    const restart = (project: Record<string, unknown>) => fetch(`${studio.url}/api/bridge/start`, {
      method: "POST",
      headers: studioHeaders(studio),
      body: JSON.stringify({
        projectRoot: root, expectedProjectUpdatedAt: project.updatedAt, port: project.port,
        clientPreset: project.clientPreset, tunnel: project.tunnel, publicBaseUrl: project.publicBaseUrl
      })
    });
    expect((await restart(first)).status).toBe(409);
    expect((await cli("status")).running).toBe(false);
    expect((await restart(second)).status).toBe(200);
    expect(await cli("status")).toMatchObject({
      managedBy: "cli", running: true, publicMcpUrl: `${publicBaseUrl}/mcp`,
      localMcpUrl: `http://127.0.0.1:${second.port}/mcp`
    });
  }, 30_000);

  it("strictly isolates --state-dir and REPOSPACE_STATE_DIR from Studio discovery and user registry", async () => {
    const tempHome = await makeTempDir("rs-iso-home-");
    const repoFlag = await makeTempDir("rs-iso-flag-repo-");
    const repoEnv = await makeTempDir("rs-iso-env-repo-");
    const customStateDir = await makeTempDir("rs-iso-state-flag-");
    const customStateRoot = await makeTempDir("rs-iso-state-env-");
    const registryPath = path.join(tempHome, ".repospace", "studio-projects.json");

    // 1. CLI with explicit --state-dir
    const port1 = await allocateFreePort();
    await runCliJson(
      REPOSPACE_BIN,
      [
        "bridge",
        "start",
        "--project-root",
        repoFlag,
        "--port",
        String(port1),
        "--state-dir",
        customStateDir
      ],
      buildIsolatedCliEnv(tempHome)
    );
    bridgesToStop.push({ projectRoot: repoFlag, stateDir: customStateDir });

    // 2. CLI with REPOSPACE_STATE_DIR env override
    const port2 = await allocateFreePort();
    await runCliJson(
      REPOSPACE_BIN,
      ["bridge", "start", "--project-root", repoEnv, "--port", String(port2)],
      buildIsolatedCliEnv(tempHome, { REPOSPACE_STATE_DIR: customStateRoot })
    );
    bridgesToStop.push({
      projectRoot: repoEnv,
      home: tempHome
    });
    // Ensure REPOSPACE_STATE_DIR bridge is stopped cleanly even before afterEach
    const stopEnvBridge = async () => {
      await execFileAsync(
        process.execPath,
        [REPOSPACE_BIN, "bridge", "stop", "--project-root", repoEnv],
        {
          cwd: REPO_ROOT,
          env: buildIsolatedCliEnv(tempHome, { REPOSPACE_STATE_DIR: customStateRoot }),
          timeout: 15_000
        }
      ).catch(() => undefined);
    };

    try {
      // User registry file must NOT even be created
      await expect(fs.access(registryPath)).rejects.toThrow();

      // Studio pointing at default user home must see ZERO projects
      stubIsolatedHomeEnv(tempHome);
      activeStudio = await startStudioServer({
        port: 0,
        registryPath,
        discoverCliProjects: true
      });
      expect(await fetchStudioProjects(activeStudio)).toHaveLength(0);
    } finally {
      await stopEnvBridge();
    }
  });

  it("keeps URL credentials out of automatic project registration", async () => {
    const home = await makeTempDir("rs-private-home-");
    const root = await makeTempDir("rs-private-project-");
    await runCliJson(REPOSPACE_BIN, [
      "bridge", "start", "--project-root", root, "--port", "0", "--tunnel", "external",
      "--public-base-url", "https://user:example-password@edge.example.com/path?key=example-secret"
    ], buildIsolatedCliEnv(home));
    bridgesToStop.push({ projectRoot: root, home });
    const raw = await fs.readFile(path.join(home, ".repospace", "studio-projects.json"), "utf8");
    expect(raw).not.toContain("example-password");
    expect(raw).not.toContain("example-secret");
    expect(JSON.parse(raw).projects[0].cliMeta).toMatchObject({
      canRestartInStudio: false, unrestorableFlags: ["--public-base-url"]
    });
  });

  it("never blocks CLI startup or corrupts files when studio-projects.json is symlinked or corrupt", async () => {
    // Case A: symlinked ~/.repospace/studio-projects.json pointing at an external decoy file
    const symlinkHome = await makeTempDir("rs-sym-home-");
    const decoyDir = await makeTempDir("rs-sym-decoy-");
    const decoyFile = path.join(decoyDir, "decoy.json");
    await fs.writeFile(decoyFile, "DO-NOT-TOUCH", { mode: 0o600 });
    const symlinkRegistryDir = path.join(symlinkHome, ".repospace");
    await fs.mkdir(symlinkRegistryDir, { mode: 0o700, recursive: true });
    await fs.symlink(decoyFile, path.join(symlinkRegistryDir, "studio-projects.json"));
    const repoA = await makeTempDir("rs-sym-repo-");
    const portA = await allocateFreePort();

    const startedA = await runCliJson(
      REPOSPACE_BIN,
      ["bridge", "start", "--project-root", repoA, "--port", String(portA)],
      buildIsolatedCliEnv(symlinkHome)
    );
    bridgesToStop.push({ projectRoot: repoA, home: symlinkHome });
    expect(startedA.localMcpUrl).toBe(`http://127.0.0.1:${portA}/mcp`);
    expect(await fs.readFile(decoyFile, "utf8")).toBe("DO-NOT-TOUCH");

    // Case B: corrupt studio-projects.json
    const corruptHome = await makeTempDir("rs-corrupt-home-");
    const repoB = await makeTempDir("rs-corrupt-repo-");
    const corruptDir = path.join(corruptHome, ".repospace");
    await fs.mkdir(corruptDir, { mode: 0o700, recursive: true });
    const corruptFile = path.join(corruptDir, "studio-projects.json");
    await fs.writeFile(corruptFile, "{not-valid-json", { mode: 0o600 });
    const portB = await allocateFreePort();

    const startedB = await runCliJson(
      REPOSPACE_BIN,
      ["bridge", "start", "--project-root", repoB, "--port", String(portB)],
      buildIsolatedCliEnv(corruptHome)
    );
    bridgesToStop.push({ projectRoot: repoB, home: corruptHome });
    expect(startedB.localMcpUrl).toBe(`http://127.0.0.1:${portB}/mcp`);
    await expect(new StudioProjectRegistry(corruptFile).listOrSeed(repoB, 8766)).rejects.toThrow();
    expect(await fs.readFile(corruptFile, "utf8")).toBe("{not-valid-json");
  });

  it("handles concurrent CLI starts without losing entries in studio-projects.json", async () => {
    const tempHome = await makeTempDir("rs-conc-home-");
    const repos = await Promise.all([
      makeTempDir("rs-conc-1-"),
      makeTempDir("rs-conc-2-"),
      makeTempDir("rs-conc-3-")
    ]);
    const ports = await Promise.all([allocateFreePort(), allocateFreePort(), allocateFreePort()]);
    const cliEnv = buildIsolatedCliEnv(tempHome);

    await Promise.all(
      repos.map(async (repo, idx) => {
        await runCliJson(
          REPOSPACE_BIN,
          ["bridge", "start", "--project-root", repo, "--port", String(ports[idx])],
          cliEnv
        );
        bridgesToStop.push({ projectRoot: repo, home: tempHome });
      })
    );

    const registryPath = path.join(tempHome, ".repospace", "studio-projects.json");
    const saved = JSON.parse(await fs.readFile(registryPath, "utf8")) as {
      projects: Array<{ projectRoot: string; managedBy: string; port: number }>;
    };
    expect(saved.projects).toHaveLength(3);
    const savedRoots = new Set(await Promise.all(saved.projects.map((p) => fs.realpath(p.projectRoot))));
    for (const repo of repos) {
      expect(savedRoots.has(await fs.realpath(repo))).toBe(true);
    }
    expect(saved.projects.every((p) => p.managedBy === "cli")).toBe(true);
  });

  it("refuses to silently downgrade unrestorable custom CLI flags, and allows explicit conversion to Studio modes", async () => {
    const tempHome = await makeTempDir("rs-unrestorable-home-");
    const repoDir = await makeTempDir("rs-unrestorable-repo-");
    const registryPath = path.join(tempHome, ".repospace", "studio-projects.json");
    const port = await allocateFreePort();
    const cliEnv = buildIsolatedCliEnv(tempHome);

    await runCliJson(
      REPOSPACE_BIN,
      [
        "bridge",
        "start",
        "--project-root",
        repoDir,
        "--port",
        String(port),
        "--safety-mode",
        "read-only-sandbox",
        "--exec-mode",
        "allowlist",
        "--allowed-commands",
        "npm test"
      ],
      cliEnv
    );
    bridgesToStop.push({ projectRoot: repoDir, home: tempHome });

    stubIsolatedHomeEnv(tempHome);
    activeStudio = await startStudioServer({
      port: 0,
      registryPath,
      discoverCliProjects: true
    });

    const projects = await fetchStudioProjects(activeStudio);
    expect(projects).toHaveLength(1);
    const cliProject = projects[0]!;
    const projectId = String(cliProject.id);
    expect(cliProject.managedBy).toBe("cli");
    expect(cliProject.cliMeta).toMatchObject({
      canRestartInStudio: false,
      unrestorableFlags: expect.arrayContaining(["--exec-mode", "--allowed-commands"])
    });
    // Must only store flag names, never flag values or secrets
    expect(JSON.stringify(cliProject.cliMeta)).not.toContain("npm test");

    // Stop CLI -> Studio refuses POST /api/bridge/start (HTTP 409) instead of silently downgrading
    await runCliJson(REPOSPACE_BIN, ["bridge", "stop", "--project-root", repoDir], cliEnv);
    const blockedStart = await fetch(`${activeStudio.url}/api/bridge/start`, {
      method: "POST",
      headers: studioHeaders(activeStudio),
      body: JSON.stringify({
        projectRoot: repoDir,
        clientPreset: "local-cli",
        safetyMode: "read-only-sandbox",
        tunnel: "none",
        port
      })
    });
    expect(blockedStart.status).toBe(409);

    // Explicit conversion to Studio Local clears cliMeta and enables normal Studio start
    const convertRes = await fetch(`${activeStudio.url}/api/projects/${encodeURIComponent(projectId)}`, {
      method: "PATCH",
      headers: studioHeaders(activeStudio),
      body: JSON.stringify({ convertToStudioMode: "local-cli" })
    });
    expect(convertRes.status).toBe(200);
    const converted = ((await convertRes.json()) as { project: Record<string, unknown> }).project;
    expect(converted).toMatchObject({
      managedBy: "studio",
      clientPreset: "local-cli",
      tunnel: "none"
    });
    expect(converted.cliMeta).toBeUndefined();

    const startAfterConvert = await fetch(`${activeStudio.url}/api/bridge/start`, {
      method: "POST",
      headers: studioHeaders(activeStudio),
      body: JSON.stringify({
        projectRoot: repoDir,
        clientPreset: "local-cli",
        safetyMode: "read-only-strict",
        tunnel: "none",
        port
      })
    });
    expect(startAfterConvert.status).toBe(200);
    const startedBody = (await startAfterConvert.json()) as { status: Record<string, unknown> };
    expect(startedBody.status).toMatchObject({
      running: true,
      managedBy: "studio",
      tunnelMode: "none"
    });
  });

  it("preserves historical Studio projects for as-is start/stop and supports explicit conversion to all 3 Studio modes", async () => {
    const tempHome = await makeTempDir("rs-legacy-home-");
    const repoDir = await makeTempDir("rs-legacy-repo-");
    const registryPath = path.join(tempHome, ".repospace", "studio-projects.json");
    const port = await allocateFreePort();

    // Seed a historical Studio project (chatgpt + external proxy)
    const registry = new StudioProjectRegistry(registryPath);
    const legacy = await registry.add(
      {
        projectRoot: repoDir,
        name: "Legacy External Proxy",
        clientPreset: "chatgpt",
        safetyMode: "read-only-strict",
        tunnel: "external",
        publicBaseUrl: "https://legacy-proxy.example.com",
        port
      },
      8766
    );
    expect(legacy.managedBy).toBe("studio");

    stubIsolatedHomeEnv(tempHome);
    activeStudio = await startStudioServer({
      port: 0,
      registryPath,
      discoverCliProjects: true
    });

    // Historical project appears as Studio-managed (not CLI) with preserved external config
    const listed = await fetchStudioProjects(activeStudio);
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({
      id: legacy.id,
      managedBy: "studio",
      cliRuntimeOverride: false,
      clientPreset: "chatgpt",
      tunnel: "external",
      publicBaseUrl: "https://legacy-proxy.example.com"
    });

    // As-is start/stop preserves external proxy endpoint without downgrade
    const startRes = await fetch(`${activeStudio.url}/api/bridge/start`, {
      method: "POST",
      headers: studioHeaders(activeStudio),
      body: JSON.stringify({
        projectRoot: repoDir,
        clientPreset: "chatgpt",
        safetyMode: "read-only-strict",
        tunnel: "external",
        publicBaseUrl: "https://legacy-proxy.example.com",
        port
      })
    });
    expect(startRes.status).toBe(200);
    bridgesToStop.push({ projectRoot: repoDir, home: tempHome });
    const startBody = (await startRes.json()) as { status: Record<string, unknown> };
    expect(startBody.status).toMatchObject({
      running: true,
      managedBy: "studio",
      tunnelMode: "external",
      publicMcpUrl: "https://legacy-proxy.example.com/mcp"
    });

    const stopRes = await fetch(`${activeStudio.url}/api/bridge/stop`, {
      method: "POST",
      headers: studioHeaders(activeStudio),
      body: JSON.stringify({ projectRoot: repoDir })
    });
    expect(stopRes.status).toBe(200);

    // Explicit conversion -> Extension clears publicBaseUrl and applies compact preset
    const toExtRes = await fetch(`${activeStudio.url}/api/projects/${encodeURIComponent(legacy.id)}`, {
      method: "PATCH",
      headers: studioHeaders(activeStudio),
      body: JSON.stringify({ convertToStudioMode: "gemini-superassistant" })
    });
    expect(toExtRes.status).toBe(200);
    const extProject = ((await toExtRes.json()) as { project: Record<string, unknown> }).project;
    expect(extProject).toMatchObject({
      managedBy: "studio",
      clientPreset: "gemini-superassistant",
      tunnel: "none",
      toolProfile: "compact"
    });
    expect(extProject.publicBaseUrl).toBeUndefined();

    // Explicit conversion -> Public sets worker-relay + oauth and clears publicBaseUrl
    const toPublicRes = await fetch(`${activeStudio.url}/api/projects/${encodeURIComponent(legacy.id)}`, {
      method: "PATCH",
      headers: studioHeaders(activeStudio),
      body: JSON.stringify({ convertToStudioMode: "public" })
    });
    expect(toPublicRes.status).toBe(200);
    const publicProject = ((await toPublicRes.json()) as { project: Record<string, unknown> }).project;
    expect(publicProject).toMatchObject({
      managedBy: "studio",
      clientPreset: "public",
      tunnel: "worker-relay",
      relayAuthMode: "oauth",
      toolProfile: "full"
    });
    expect(publicProject.publicBaseUrl).toBeUndefined();
  });
});
