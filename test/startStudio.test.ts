import { execFile, spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as safeFile from "../src/utils/safeFile.js";
import { readStudioInstanceState } from "../src/studio/instanceState.js";
import { startStudioServer } from "../src/studio/studioServer.js";
import {
  REPO_ROOT,
  checkDependencies,
  checkStudioAssets,
  computeBuildFingerprint,
  diagnoseStartupError,
  isSupportedNodeVersion,
  loadPrivateStudioEnv,
  needsBuild,
  parseStartupArgs,
  parseStudioEnvText,
  resolveNpmInvocation
} from "../scripts/start_studio.mjs";
import { privateFixture } from "./helpers.js";

const tempDirs: string[] = [];
const safeFileSource = fileURLToPath(new URL("../src/utils/safeFile.ts", import.meta.url));
const launcher = "scripts/start_studio.mjs";

async function tempFixture(prefix: string) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function runNode(args: string[], cwd: string) {
  const result = spawnSync(process.execPath, args, {
    cwd, env: { ...process.env, HOME: cwd, USERPROFILE: cwd }, encoding: "utf8", timeout: 5000
  });
  if (result.error) throw result.error;
  return result;
}

afterEach(async () => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe("one-click Studio launcher (scripts/start_studio.mjs)", () => {
  it("validates supported Node.js versions against package engines", () => {
    expect(isSupportedNodeVersion("22.18.0")).toBe(true);
    expect(isSupportedNodeVersion("v22.22.1")).toBe(true);
    expect(isSupportedNodeVersion("24.0.0")).toBe(true);
    expect(isSupportedNodeVersion("26.3.0")).toBe(true);

    expect(isSupportedNodeVersion("20.19.0")).toBe(false);
    expect(isSupportedNodeVersion("22.17.9")).toBe(false);
    expect(isSupportedNodeVersion("23.5.0")).toBe(false);
    expect(isSupportedNodeVersion("25.0.0")).toBe(false);
    expect(isSupportedNodeVersion("invalid")).toBe(false);
  });

  it("separates launcher flags from forwarded Studio CLI flags", () => {
    const parsed = parseStartupArgs([
      "--",
      "--rebuild",
      "--env-file",
      "/tmp/studio.env",
      "--port",
      "8768",
      "--no-open",
      "--project-root=/workspace/demo"
    ]);
    expect(parsed).toEqual({
      help: false,
      rebuild: true,
      noBuild: false,
      install: false,
      checkOnly: false,
      verbose: false,
      envFile: "/tmp/studio.env",
      forwardedArgs: ["--port", "8768", "--no-open", "--project-root=" + path.resolve("/workspace/demo")]
    });

    const verboseAndControl = parseStartupArgs(["--verbose", "--restart", "--stop", "--new-instance"]);
    expect(verboseAndControl.verbose).toBe(true);
    expect(verboseAndControl.forwardedArgs).toEqual(["--restart", "--stop", "--new-instance"]);

    expect(() => parseStartupArgs(["--rebuild", "--no-build"])).toThrow(/cannot be used together/);
    expect(() => parseStartupArgs(["--env-file"])).toThrow(/requires a file path/);
  });

  it("keeps --env-file after the Node option terminator in the up command", async () => {
    const dir = await tempFixture("start-studio-help-");
    const envFile = path.join(dir, "studio.env");
    await fs.writeFile(envFile, "NODE_OPTIONS=--invalid-node-option\n");
    const pkg = JSON.parse(await fs.readFile(path.join(REPO_ROOT, "package.json"), "utf8"));
    const [node, ...args] = pkg.scripts.up.split(" ");
    expect([node, ...args]).toEqual(["node", "--", launcher]);
    const result = runNode([...args, "--env-file", envFile, "--help"], REPO_ROOT);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Launcher options:");
  });

  it("resolves both project-root forms from the caller's directory", () => {
    const cwd = path.join(REPO_ROOT, "caller");
    vi.spyOn(process, "cwd").mockReturnValue(cwd);
    const relative = "../my project";
    const expected = path.join(REPO_ROOT, "my project");
    expect(() => parseStartupArgs(["--project-root="])).toThrow("requires a directory");
    expect(parseStartupArgs(["--project-root", relative]).forwardedArgs).toEqual(["--project-root", expected]);
    expect(parseStartupArgs(["--project-root=" + relative]).forwardedArgs).toEqual(["--project-root=" + expected]);
  });

  it("parses only allowlisted keys from private studio.env content", () => {
    const parsed = parseStudioEnvText(`
      # Relay settings
      export RELAY_BASE_URL="https://relay.example.com/#test" # test URL
      RELAY_ADMIN_TOKEN='secret#token' # token
      HTTPS_PROXY=http://127.0.0.1:7890 # local proxy
      NODE_OPTIONS=--require=/evil.js
      PATH=/tmp/fake
      EMPTY_KEY=
    `);
    expect(parsed.values).toEqual({
      RELAY_BASE_URL: "https://relay.example.com/#test",
      RELAY_ADMIN_TOKEN: "secret#token",
      HTTPS_PROXY: "http://127.0.0.1:7890"
    });
    expect(parsed.ignoredKeys).toEqual(["NODE_OPTIONS", "PATH", "EMPTY_KEY"]);
  });

  it("rejects NUL values with only the key and line number in the diagnostic", () => {
    expect(() => parseStudioEnvText("# header\nRELAY_ADMIN_TOKEN='private\0value' # secret"))
      .toThrow(/^NUL in RELAY_ADMIN_TOKEN on line 2\.$/);
  });

  it("keeps Relay credentials from one source and respects empty shell variables", async () => {
    const dir = await tempFixture("start-studio-merge-");
    vi.spyOn(safeFile, "openRegularFile").mockImplementation((file) => fs.open(file, "r"));
    const envFile = path.join(dir, "studio.env");
    await fs.writeFile(
      envFile,
      "RELAY_BASE_URL=https://relay.example.com\nRELAY_ADMIN_TOKEN=from-file\nHTTP_PROXY=proxy\n",
      { mode: 0o600 }
    );
    for (const shell of [{ RELAY_BASE_URL: "https://test.example" }, { RELAY_ADMIN_TOKEN: "from-shell" }, { RELAY_BASE_URL: "" }]) {
      expect((await loadPrivateStudioEnv(envFile, shell, safeFileSource)).env).toEqual({ HTTP_PROXY: "proxy" });
    }
    expect((await loadPrivateStudioEnv(envFile, { HTTP_PROXY: "" }, safeFileSource)).env).toEqual({
      RELAY_BASE_URL: "https://relay.example.com", RELAY_ADMIN_TOKEN: "from-file"
    });
  });

  it("loads an owner-private studio.env and rejects symlinks", async () => {
    const dir = await privateFixture("start-studio-env-");
    tempDirs.push(dir);
    const envFile = path.join(dir, "studio.env");
    await fs.writeFile(envFile, "NO_PROXY=localhost\nNODE_OPTIONS=--bad\n", { mode: 0o600 });
    expect(await loadPrivateStudioEnv(envFile, {}, safeFileSource)).toEqual({
      env: { NO_PROXY: "localhost" }, loadedKeys: ["NO_PROXY"], ignoredKeys: ["NODE_OPTIONS"]
    });

    const linkPath = path.join(dir, "linked.env");
    let symlinkCreated = true;
    try {
      await fs.symlink(envFile, linkPath);
    } catch {
      symlinkCreated = false;
    }
    if (symlinkCreated) {
      await expect(loadPrivateStudioEnv(linkPath, {}, safeFileSource)).rejects.toThrow();
    }
  });

  it("detects missing or stale build outputs cleanly", async () => {
    const dir = await tempFixture("start-studio-build-");
    const srcDir = path.join(dir, "src");
    const distDir = path.join(dir, "dist");
    await fs.mkdir(srcDir, { recursive: true });
    await fs.mkdir(distDir, { recursive: true });

    const srcFile = path.join(srcDir, "index.ts");
    const outFile = path.join(distDir, "index.js");
    await fs.writeFile(srcFile, "export const x = 1;\n");

    expect((await needsBuild([outFile], [srcDir])).needed).toBe(true);

    await fs.writeFile(outFile, "export const x = 1;\n");
    const older = new Date(Date.now() - 10_000);
    const newer = new Date(Date.now() - 1_000);
    await fs.utimes(srcFile, older, older);
    await fs.utimes(outFile, newer, newer);
    expect((await needsBuild([outFile], [srcDir])).needed).toBe(false);

    const freshest = new Date(Date.now() + 2_000);
    await fs.utimes(srcFile, freshest, freshest);
    expect((await needsBuild([outFile], [srcDir])).needed).toBe(true);
  });

  it("checks readiness without spawning npm or Studio, even with install and build flags", async () => {
    const dir = await tempFixture("start-studio-check-");
    async function write(relative: string, content = "") {
      const file = path.join(dir, relative);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, content);
      return file;
    }
    await fs.mkdir(path.join(dir, "scripts"));
    await fs.copyFile(path.join(REPO_ROOT, launcher), path.join(dir, launcher));
    await fs.mkdir(path.join(dir, "bin"));
    await fs.copyFile(path.join(REPO_ROOT, "bin/startup.mjs"), path.join(dir, "bin/startup.mjs"));
    const guard = await write("no-spawn.cjs", 'require("node:child_process").spawn = () => { throw Error("unexpected spawn"); };');
    const run = (...args: string[]) => runNode(["--require", guard, "--", launcher, ...args], dir);
    const check = (...args: string[]) => run("--check-only", ...args);
    function expectFailure(result: ReturnType<typeof run>, message: string) {
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(message);
    }

    expectFailure(check("--install"), "Missing root dependencies");
    await write("node_modules/typescript/package.json", "{}");
    expectFailure(check(), "Missing Studio UI dependencies");
    await write("studio/node_modules/vite/package.json", "{}");
    expectFailure(check("--no-build"), "missing output file index.js");
    for (const output of ["dist/index.js", "dist/cli/studioServer.js", "dist/cli/codexWorker.js", "dist/cli/relayRunner.js"]) {
      await write(output);
    }
    await write("dist/utils/safeFile.js", 'export function openRegularFile() { throw Error("unsafe file"); }');
    expectFailure(check(), "missing output file index.html");
    await write("studio/dist/index.html");
    expect(check("--install", "--rebuild").status).toBe(0);

    for (const args of [["--check-only"], []]) {
      expectFailure(run(...args, "--env-file", "missing.env"), "missing.env");
    }
    expectFailure(check("--env-file", await write("studio.env")), "unsafe file");
    const source = await write("studio/public/logo.png");
    const newer = new Date(Date.now() + 5000);
    await fs.utimes(source, newer, newer);
    expectFailure(check("--no-build"), "source files updated. Run npm run build:studio");
  });

  it("resolves npm-cli.js invocation without relying on a shell", () => {
    const invocation = resolveNpmInvocation();
    expect(invocation.command).toBeTruthy();
    if (process.platform === "win32") {
      expect(invocation.command).toBe(process.execPath);
      expect(invocation.prefixArgs[0]).toMatch(/npm-cli\.js$/i);
    }
  });

  it("detects missing scoped deps, version mismatches, and lockfile drift accurately", async () => {
    const dir = await tempFixture("start-studio-deps-");
    const writeJson = async (rel: string, data: unknown) => {
      const target = path.join(dir, rel);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, JSON.stringify(data, null, 2));
    };

    await writeJson("package.json", {
      name: "fixture",
      dependencies: {
        koffi: "3.4.1",
        "@fontsource-variable/inter": "5.3.2"
      },
      devDependencies: {
        vite: "8.4.1"
      }
    });
    await writeJson("package-lock.json", {
      lockfileVersion: 3,
      packages: {
        "": { dependencies: { koffi: "3.4.1", "@fontsource-variable/inter": "5.3.2" }, devDependencies: { vite: "8.4.1" } },
        "node_modules/koffi": { version: "3.4.1", integrity: "sha512-koffi" },
        "node_modules/@fontsource-variable/inter": { version: "5.3.2", integrity: "sha512-inter" },
        "node_modules/vite": { version: "8.4.1", integrity: "sha512-vite" },
        "node_modules/transitive-dep": { version: "1.0.0", integrity: "sha512-trans" },
        "node_modules/other-os-opt": { version: "2.0.0", optional: true, os: ["darwin"] }
      }
    });

    // Missing node_modules entirely
    expect(checkDependencies(dir)).toMatchObject({ ok: false, kind: "missing" });

    // Only vite installed -> catches missing scoped package and koffi
    await writeJson("node_modules/vite/package.json", { name: "vite", version: "8.4.1" });
    const missingDirect = checkDependencies(dir);
    expect(missingDirect.ok).toBe(false);
    expect(missingDirect.reason).toContain("@fontsource-variable/inter");

    // Stale koffi version (3.4.0 != 3.4.1)
    await writeJson("node_modules/@fontsource-variable/inter/package.json", { name: "@fontsource-variable/inter", version: "5.3.2" });
    await writeJson("node_modules/koffi/package.json", { name: "koffi", version: "3.4.0" });
    const versionDrift = checkDependencies(dir);
    expect(versionDrift).toMatchObject({ ok: false, kind: "outdated" });
    expect(versionDrift.reason).toContain("koffi (3.4.0 != 3.4.1)");

    // Fix koffi version, still missing hidden .package-lock.json
    await writeJson("node_modules/koffi/package.json", { name: "koffi", version: "3.4.1" });
    expect(checkDependencies(dir)).toMatchObject({ ok: false, kind: "outdated" });

    // Hidden lockfile missing required transitive dep
    await writeJson("node_modules/.package-lock.json", {
      lockfileVersion: 3,
      packages: {
        "node_modules/koffi": { version: "3.4.1", integrity: "sha512-koffi" },
        "node_modules/@fontsource-variable/inter": { version: "5.3.2", integrity: "sha512-inter" },
        "node_modules/vite": { version: "8.4.1", integrity: "sha512-vite" }
      }
    });
    const missingTransitive = checkDependencies(dir);
    expect(missingTransitive.ok).toBe(false);
    expect(missingTransitive.reason).toContain("transitive-dep");

    // Complete hidden lockfile (without uninstalled platform optional dep) -> passes!
    await writeJson("node_modules/.package-lock.json", {
      lockfileVersion: 3,
      packages: {
        "node_modules/koffi": { version: "3.4.1", integrity: "sha512-koffi" },
        "node_modules/@fontsource-variable/inter": { version: "5.3.2", integrity: "sha512-inter" },
        "node_modules/vite": { version: "8.4.1", integrity: "sha512-vite" },
        "node_modules/transitive-dep": { version: "1.0.0", integrity: "sha512-trans" }
      }
    });
    expect(checkDependencies(dir)).toEqual({ ok: true, reason: "in sync" });
  });

  it("detects deleted source files via build fingerprint stamps and verifies Studio assets", async () => {
    const dir = await tempFixture("start-studio-fingerprint-");
    const srcDir = path.join(dir, "src");
    const distDir = path.join(dir, "dist");
    const stampPath = path.join(dir, "node_modules", ".cache", "repospace", "build-stamp.json");
    await fs.mkdir(srcDir, { recursive: true });
    await fs.mkdir(path.join(distDir, "assets"), { recursive: true });

    const fileA = path.join(srcDir, "a.ts");
    const fileB = path.join(srcDir, "b.ts");
    const outHtml = path.join(distDir, "index.html");
    const outJs = path.join(distDir, "assets", "app-123.js");
    await fs.writeFile(fileA, "export const a = 1;\n");
    await fs.writeFile(fileB, "export const b = 2;\n");
    await fs.writeFile(outHtml, '<!doctype html><script type="module" src="/assets/app-123.js"></script>');

    // Referenced asset missing -> triggers rebuild
    expect(await checkStudioAssets(outHtml)).toMatchObject({ ok: false });
    expect((await needsBuild([outHtml], [srcDir], { studioIndexHtml: outHtml })).needed).toBe(true);

    // Create referenced asset and adjust mtimes so dist is newer than src
    await fs.writeFile(outJs, "console.log('ok');\n");
    const older = new Date(Date.now() - 10_000);
    const newer = new Date(Date.now() - 1_000);
    await fs.utimes(fileA, older, older);
    await fs.utimes(fileB, older, older);
    await fs.utimes(outHtml, newer, newer);
    await fs.utimes(outJs, newer, newer);

    // Without stamp (manual build), mtime-only check reports up to date
    expect((await needsBuild([outHtml], [srcDir], { stampPath, baseDir: dir, studioIndexHtml: outHtml })).needed).toBe(false);

    // Write build stamp, then delete fileB (remaining mtimes do not advance)
    const fp = await computeBuildFingerprint([srcDir], dir);
    await fs.mkdir(path.dirname(stampPath), { recursive: true });
    await fs.writeFile(stampPath, JSON.stringify({ builtAtMs: Date.now(), inputFingerprint: fp }));
    expect((await needsBuild([outHtml], [srcDir], { stampPath, baseDir: dir, studioIndexHtml: outHtml })).needed).toBe(false);

    await fs.unlink(fileB);
    const afterDelete = await needsBuild([outHtml], [srcDir], { stampPath, baseDir: dir, studioIndexHtml: outHtml });
    expect(afterDelete).toEqual({ needed: true, reason: "source tree changed" });
  });

  it("provides actionable startup error hints while redacting proxy credentials", async () => {
    const netHints = await diagnoseStartupError(new Error("npm ci failed: ECONNRESET while fetching registry"), {
      env: { HTTPS_PROXY: "http://alice:super-secret-pass@127.0.0.1:7890" },
      platform: "win32",
      probeTcp: async () => false
    });
    const joined = netHints.join("\n");
    expect(joined).toContain("HTTPS_PROXY=http://***@127.0.0.1:7890");
    expect(joined).not.toContain("super-secret-pass");
    expect(joined).toContain("not accepting connections");
    expect(joined).toContain("registry.npmjs.org");

    const lockHints = await diagnoseStartupError(new Error("EBUSY: resource busy or locked, unlink node_modules/koffi"));
    expect(lockHints.join("\n")).toContain("node_modules/");

    const koffiHints = await diagnoseStartupError(new Error("Missing Windows koffi binding"), { platform: "win32" });
    expect(koffiHints.join("\n")).toContain("--install");
  });

  it("loads and enforces --env-file permissions before running the --stop fast-path", async () => {
    const dir = await privateFixture("start-studio-env-stop-");
    tempDirs.push(dir);
    const stateRoot = path.join(dir, "custom-state");
    const instanceDir = path.join(stateRoot, "studio");
    const envFile = path.join(dir, "studio.env");
    await fs.writeFile(envFile, `REPOSPACE_STATE_DIR="${stateRoot}"\n`, { mode: 0o600 });

    let shutdownRequested = false;
    const running = await startStudioServer({
      port: 0,
      instanceStateDir: instanceDir,
      onShutdownRequested: () => {
        shutdownRequested = true;
      }
    });

    try {
      const envForStop = { ...process.env, HOME: dir, USERPROFILE: dir };
      delete envForStop.REPOSPACE_STATE_DIR;
      delete envForStop.VITEST;

      // Missing --env-file must still fail on --stop
      const missingRes = await promisify(execFile)(
        process.execPath,
        ["--", launcher, "--env-file", path.join(dir, "does-not-exist.env"), "--port", String(running.port), "--stop"],
        { cwd: REPO_ROOT, env: envForStop, timeout: 10_000 }
      ).catch((error) => error);
      expect(missingRes.code).toBe(1);
      expect(String(missingRes.stderr)).toContain("does-not-exist.env");

      // Valid private --env-file supplies REPOSPACE_STATE_DIR and stops the running Studio
      const stopRes = await promisify(execFile)(
        process.execPath,
        ["--", launcher, "--env-file", envFile, "--port", String(running.port), "--stop"],
        { cwd: REPO_ROOT, env: envForStop, timeout: 10_000 }
      );
      expect(stopRes.stdout).toContain(`stopped ${running.url}`);
      await vi.waitFor(async () => {
        expect(shutdownRequested).toBe(true);
        expect(await readStudioInstanceState(running.port, instanceDir)).toBeUndefined();
      });
    } finally {
      await running.close().catch(() => undefined);
    }
  }, 15_000);
});
