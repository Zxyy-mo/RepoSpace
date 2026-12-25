import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openBrowserBestEffort, runStudioCli } from "../src/cli/studioServer.js";
import * as studio from "../src/studio/studioServer.js";
import { isSafeLoopbackStudioUrl, readStudioInstanceState } from "../src/studio/instanceState.js";
import { REPO_ROOT } from "../src/control/bridgeController.js";
import { privateFixture } from "./helpers.js";

const cli = path.join(REPO_ROOT, "bin/repospace.mjs");
let home: string;
beforeEach(async () => { home = await privateFixture("repospace-cli-"); });
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(home, { recursive: true, force: true });
});

function run(entry: string, ...args: string[]) {
  return promisify(execFile)(process.execPath, ["--", entry, ...args], {
    cwd: home, timeout: 8000,
    env: { ...process.env, HOME: home, USERPROFILE: home, PATH: "", RELAY_ADMIN_TOKEN: "private-canary" }
  });
}

describe("runtime-only CLI", () => {
  it("routes relay deploy outside the checkout without starting Studio or installing on help", async () => {
    const { stdout } = await run(cli, "relay", "deploy", "--help");
    expect(stdout).toContain("npx repospace relay deploy");
    expect(stdout).toContain("--dry-run");
    expect(stdout).not.toContain("private-canary");
    await expect(run(cli, "relay", "unknown")).rejects.toMatchObject({ stderr: expect.stringContaining("Usage:") });
    await expect(run(cli, "relay", "deploy", "--bad")).rejects.toMatchObject({ stderr: expect.stringContaining("Unknown option") });
    expect(await fs.readdir(home)).toEqual([]);
  });

  it("never logs the sign-in link, token or project path in no-secrets mode", async () => {
    const start = vi.spyOn(studio, "startStudioServer").mockResolvedValue({
      url: "http://127.0.0.1:8766", port: 8766, bootstrapToken: "bootstrap-canary",
      authUrl: "http://127.0.0.1:8766/auth?ticket=login-canary", close: async () => {}
    });
    const output = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const listeners = vi.spyOn(process, "on");
    try {
      await runStudioCli(["--no-open", "--no-secrets", "--project-root", "root-canary"]);
      expect(start).toHaveBeenCalledWith({ port: 8766, defaultProjectRoot: "root-canary" });
      const text = output.mock.calls.flat().join("");
      expect(text).toMatch(/Direct URL\s*: http:\/\/127\.0\.0\.1:8766/);
      expect(text).not.toMatch(/canary|ticket|token|local url|sign-in/i);
    } finally {
      for (const [event, callback] of listeners.mock.calls) {
        if (event === "SIGINT" || event === "SIGTERM") process.off(event, callback);
      }
    }
  });

  it("serves an authenticated empty registry with no-open and no-secrets together", async () => {
    const start = vi.spyOn(studio, "startStudioServer");
    const listeners = vi.spyOn(process, "on");
    const output = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    let running: studio.RunningStudioServer | undefined;
    try {
      await runStudioCli(["--port", "0", "--no-open", "--no-secrets"]);
      running = await start.mock.results[0].value;
      const text = output.mock.calls.flat().join("");
      expect(text.includes(running!.bootstrapToken) || text.includes(running!.authUrl)).toBe(false);
      const response = await fetch(running!.url + "/api/projects", {
        headers: { Authorization: "Bearer " + running!.bootstrapToken }
      });
      expect(response.status).toBe(200);
      expect((await response.json()).projects).toEqual([]);
    } finally {
      await running?.close();
      for (const [event, callback] of listeners.mock.calls) {
        if (event === "SIGINT" || event === "SIGTERM") process.off(event, callback);
      }
    }
  });

  it("reports only fixed checks, even without optional tools or a usable environment file", async () => {
    await fs.mkdir(path.join(home, ".repospace"));
    await fs.writeFile(path.join(home, ".repospace/studio.env"), "RELAY_ADMIN_TOKEN=file-canary\0");
    // A minimal fixture also exercises doctor before the Studio UI has been built.
    await fs.cp(path.join(REPO_ROOT, "bin"), path.join(home, "bin"), { recursive: true });
    const fixture = path.join(home, "bin/repospace.mjs");
    const failed = await run(fixture, "doctor", "--json").catch(error => error);
    expect(failed.code).toBe(1);
    const missing = JSON.parse(failed.stdout);
    expect(missing.ok).toBe(false);
    expect(missing.files["dist/index.js"]).toBe(false);
    expect(Object.keys(missing).sort()).toEqual(["files", "node", "ok", "optional", "platform"]);
    expect(missing.optional).toEqual({ docker: false, cloudflared: false, python3: false });
    expect(failed.stdout + failed.stderr).not.toMatch(/canary|RELAY_ADMIN_TOKEN|studio\.env/);
    for (const file of Object.keys(missing.files)) {
      await fs.mkdir(path.dirname(path.join(home, file)), { recursive: true });
      await fs.writeFile(path.join(home, file), "fixture");
    }
    if (process.platform === "win32") {
      const unavailable = await run(fixture, "doctor", "--json").catch(error => error);
      expect(unavailable.code).toBe(1);
      expect(JSON.parse(unavailable.stdout).platform.error).toContain("koffi");
      await fs.mkdir(path.join(home, "dist/utils"));
      await fs.writeFile(path.join(home, "dist/utils/windowsKoffi.js"), "exports.windowsKoffi = () => {};");
    }
    const { stdout, stderr } = await run(fixture, "doctor", "--json");
    expect(JSON.parse(stdout)).toMatchObject({ ok: true, node: { ok: true }, platform: { ok: true } });
    expect(stdout + stderr).not.toMatch(/canary|RELAY_ADMIN_TOKEN|studio\.env/);
  });

  it("selects Worker Relay explicitly for Public MCP and refuses insecure overrides", async () => {
    const projectDir = path.join(home, "project");
    await fs.mkdir(projectDir, { recursive: true });
    const args = ["bridge", "start", "--project-root", projectDir, "--client-preset", "public", "--port", "0"];
    await expect(run(cli, ...args)).rejects.toMatchObject({ stderr: expect.stringContaining("--relay-base-url") });
    for (const flags of [["--tunnel", "none"], ["--relay-auth-mode", "bearer"]]) {
      await expect(run(cli, ...args, ...flags)).rejects.toMatchObject({ stderr: expect.stringContaining("Public MCP requires") });
    }
  }, 20_000);

  it("rejects unknown flags, missing roots, public binds and implicit token disclosure", async () => {
    for (const args of [
      ["--version", "--bad"], ["--help", "--bad"], ["unknown"], ["doctor", "--env-file", ".env"],
      ["studio", "--help", "--bad"], ["studio", "--no-secrets=false"], ["studio", "--project-root="],
      ["bridge", "start", "--project-root", home, "--host", "0.0.0.0"],
      ["bridge", "start", "--project-root", home, "--redact=false"],
      ["bridge", "start", "--project-root", home, "--show-token", "--redact"]
    ]) await expect(run(cli, ...args)).rejects.toMatchObject({ code: 1 });
    for (const action of ["start", "stop", "status", "rotate"]) {
      for (const [entry, prefix] of [[cli, "bridge"], [path.join(REPO_ROOT, "scripts/secure_bridge.mjs")]]) {
        const command = prefix ? [prefix, action] : [action];
        await expect(run(entry, ...command)).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining("--project-root") });
        await expect(run(entry, ...command, "--project-root", home, "--bad")).rejects.toMatchObject({ code: 1 });
      }
    }
  }, 25_000);

  it("reopens a live Studio idempotently, honors --no-secrets, and supports --restart and --stop", async () => {
    const stateDir = path.join(home, "studio-state");
    const freePort = await new Promise<number>((resolve, reject) => {
      const server = net.createServer();
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        server.close(() => (addr && typeof addr !== "string" ? resolve(addr.port) : reject(new Error("no port"))));
      });
    });

    const openedUrls: string[] = [];
    const actions: string[] = [];
    const output = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const listeners = vi.spyOn(process, "on");

    try {
      // 1. Initial start
      await runStudioCli(["--port", String(freePort)], undefined, {
        instanceStateDir: stateDir,
        buildFingerprint: "fp-initial",
        openBrowser: (url) => {
          openedUrls.push(url);
          return { status: "opened" };
        },
        onAction: (action) => actions.push(action),
        onExit: () => undefined
      });
      expect(actions).toEqual(["started"]);
      expect(openedUrls).toHaveLength(1);
      const firstState = await readStudioInstanceState(freePort, stateDir);
      expect(firstState?.instanceId).toBeTruthy();

      // 2. Idempotent relaunch attaches & mints fresh working one-time link
      await runStudioCli(["--port", String(freePort)], undefined, {
        instanceStateDir: stateDir,
        buildFingerprint: "fp-newer",
        openBrowser: (url) => {
          openedUrls.push(url);
          return { status: "opened" };
        },
        onAction: (action) => actions.push(action),
        onExit: () => undefined
      });
      expect(actions).toEqual(["started", "reopened"]);
      expect(openedUrls).toHaveLength(2);
      expect(openedUrls[1]).not.toBe(openedUrls[0]);
      const authResp = await fetch(openedUrls[1], { redirect: "manual" });
      expect(authResp.status).toBe(302);
      expect(authResp.headers.get("location")).toBe("/");

      // 3. Idempotent relaunch with --no-open --no-secrets prints zero secrets/ticket text
      output.mockClear();
      await runStudioCli(["--port", String(freePort), "--no-open", "--no-secrets"], undefined, {
        instanceStateDir: stateDir,
        onAction: (action) => actions.push(action),
        onExit: () => undefined
      });
      const redactedText = output.mock.calls.flat().join("");
      expect(redactedText).toMatch(new RegExp(`Direct URL\\s*: http://127\\.0\\.0\\.1:${freePort}`));
      expect(redactedText).not.toMatch(/ticket|token|local url|sign-in/i);

      // 4. --restart replaces live Studio with a new instanceId on the same port
      await runStudioCli(["--port", String(freePort), "--restart", "--no-open"], undefined, {
        instanceStateDir: stateDir,
        buildFingerprint: "fp-restarted",
        onAction: (action) => actions.push(action),
        onExit: () => undefined
      });
      const restartedState = await readStudioInstanceState(freePort, stateDir);
      expect(restartedState?.instanceId).toBeTruthy();
      expect(restartedState?.instanceId).not.toBe(firstState?.instanceId);
      expect(restartedState?.buildFingerprint).toBe("fp-restarted");

      // 5. --stop cleanly stops the live Studio and removes its instance state
      await runStudioCli(["--port", String(freePort), "--stop"], undefined, {
        instanceStateDir: stateDir,
        onAction: (action) => actions.push(action),
        onExit: () => undefined
      });
      await vi.waitFor(async () => {
        expect(await readStudioInstanceState(freePort, stateDir)).toBeUndefined();
      });
    } finally {
      await runStudioCli(["--port", String(freePort), "--stop"], undefined, {
        instanceStateDir: stateDir,
        onExit: () => undefined
      }).catch(() => undefined);
      for (const [event, callback] of listeners.mock.calls) {
        if (event === "SIGINT" || event === "SIGTERM") process.off(event, callback);
      }
    }
  }, 15_000);

  it("reports an actionable error when an explicit --port is held by another process and validates opener URLs", async () => {
    const stateDir = path.join(home, "studio-conflict-state");
    const blocker = net.createServer();
    const occupiedPort = await new Promise<number>((resolve, reject) => {
      blocker.once("error", reject);
      blocker.listen(0, "127.0.0.1", () => {
        const addr = blocker.address();
        if (addr && typeof addr !== "string") resolve(addr.port);
        else reject(new Error("no port"));
      });
    });

    try {
      await expect(
        runStudioCli(["--port", String(occupiedPort), "--no-open", "--no-secrets"], undefined, {
          instanceStateDir: stateDir
        })
      ).rejects.toThrow(/already in use by another process/i);
    } finally {
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
    }

    expect(isSafeLoopbackStudioUrl("http://127.0.0.1:8766")).toBe(true);
    expect(isSafeLoopbackStudioUrl("http://127.0.0.1:8766/auth?ticket=AbCdEfGhIjKlMnOpQrStUv")).toBe(true);
    expect(isSafeLoopbackStudioUrl("https://evil.example/auth?ticket=AbCdEfGhIjKlMnOpQrStUv")).toBe(false);
    expect(isSafeLoopbackStudioUrl("http://127.0.0.1:8766/auth?ticket=abc&calc")).toBe(false);
    expect(openBrowserBestEffort("http://127.0.0.1:8766/auth?ticket=abc&calc")).toEqual({ status: "rejected-url" });
  });
});
