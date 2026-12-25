#!/usr/bin/env -S node --
import { createHash } from "node:crypto";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  REPO_ROOT,
  defaultStudioEnvPath,
  formatDuration,
  isSupportedNodeVersion,
  loadPrivateStudioEnv,
  redactProxyUrl
} from "../bin/startup.mjs";

export {
  ALLOWED_STUDIO_ENV_KEYS,
  REPO_ROOT,
  defaultStudioEnvPath,
  formatDuration,
  isSupportedNodeVersion,
  loadPrivateStudioEnv,
  parseStudioEnvText,
  redactProxyUrl
} from "../bin/startup.mjs";

const IGNORED_SCAN_DIRS = new Set(["node_modules", "dist", ".git", ".wrangler"]);
const MAX_CAPTURED_LINES = 50;

export function parseStartupArgs(rawArgs) {
  const args = rawArgs[0] === "--" ? rawArgs.slice(1) : [...rawArgs];
  const options = {
    help: false,
    rebuild: false,
    noBuild: false,
    install: false,
    checkOnly: false,
    verbose: false,
    envFile: undefined,
    forwardedArgs: []
  };

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else if (arg === "--rebuild") {
      options.rebuild = true;
    } else if (arg === "--no-build") {
      options.noBuild = true;
    } else if (arg === "--install") {
      options.install = true;
    } else if (arg === "--check-only") {
      options.checkOnly = true;
    } else if (arg === "--verbose" || arg === "-v") {
      options.verbose = true;
    } else if (arg === "--env-file") {
      const next = args[i + 1];
      if (!next || next.startsWith("-")) {
        throw new Error("--env-file requires a file path.");
      }
      options.envFile = next;
      i += 1;
    } else if (arg.startsWith("--env-file=")) {
      const value = arg.slice("--env-file=".length);
      if (!value) throw new Error("--env-file requires a file path.");
      options.envFile = value;
    } else if (arg === "--project-root") {
      const dir = args[++i];
      if (!dir?.trim() || dir.startsWith("--")) throw new Error("--project-root requires a directory.");
      options.forwardedArgs.push(arg, path.resolve(dir));
    } else if (arg.startsWith("--project-root=")) {
      const dir = arg.slice("--project-root=".length);
      if (!dir.trim()) throw new Error("--project-root requires a directory.");
      options.forwardedArgs.push("--project-root=" + path.resolve(dir));
    } else {
      options.forwardedArgs.push(arg);
    }
  }

  if (options.rebuild && options.noBuild) {
    throw new Error("--rebuild and --no-build cannot be used together.");
  }
  return options;
}

function readJsonSyncSafe(filePath) {
  try {
    return JSON.parse(fsSync.readFileSync(filePath, "utf8"));
  } catch {
    return undefined;
  }
}

function summarizeList(items, limit = 3) {
  if (items.length <= limit) return items.join(", ");
  return `${items.slice(0, limit).join(", ")} (+${items.length - limit} more)`;
}

export function checkDependencies(dirPath, options = {}) {
  const fallbackMarker = options.fallbackMarker ?? ["node_modules", "typescript", "package.json"];
  const pkgPath = path.join(dirPath, "package.json");
  const pkg = readJsonSyncSafe(pkgPath);

  if (!pkg) {
    const ok = fsSync.existsSync(path.join(dirPath, ...fallbackMarker));
    return ok ? { ok: true, reason: "in sync" } : { ok: false, reason: "missing node_modules", kind: "missing" };
  }

  const nodeModulesDir = path.join(dirPath, "node_modules");
  if (!fsSync.existsSync(nodeModulesDir)) {
    return { ok: false, reason: "missing node_modules", kind: "missing" };
  }

  const lockPath = path.join(dirPath, "package-lock.json");
  const lock = readJsonSyncSafe(lockPath);
  const lockPackages = lock && typeof lock.packages === "object" ? lock.packages : undefined;

  const directDeps = {
    ...(pkg.dependencies ?? {}),
    ...(pkg.devDependencies ?? {})
  };
  const missingDirect = [];
  const mismatched = [];

  for (const name of Object.keys(directDeps)) {
    const depPkgPath = path.join(nodeModulesDir, ...name.split("/"), "package.json");
    const installed = readJsonSyncSafe(depPkgPath);
    if (!installed || typeof installed.version !== "string") {
      missingDirect.push(name);
      continue;
    }
    const expectedVersion = lockPackages?.[`node_modules/${name}`]?.version;
    if (expectedVersion && installed.version !== expectedVersion) {
      mismatched.push(`${name} (${installed.version} != ${expectedVersion})`);
    }
  }

  if (missingDirect.length > 0) {
    return {
      ok: false,
      kind: "missing",
      missingDirect,
      reason: `missing ${summarizeList(missingDirect)}`
    };
  }
  if (mismatched.length > 0) {
    return {
      ok: false,
      kind: "outdated",
      mismatched,
      reason: `outdated ${summarizeList(mismatched)}`
    };
  }

  if (lockPackages) {
    const hiddenLockPath = path.join(nodeModulesDir, ".package-lock.json");
    const hidden = readJsonSyncSafe(hiddenLockPath);
    if (!hidden || typeof hidden.packages !== "object") {
      return {
        ok: false,
        kind: "outdated",
        reason: "incomplete install (missing node_modules/.package-lock.json)"
      };
    }

    const missingTransitive = [];
    const driftedTransitive = [];
    for (const [pkgKey, expected] of Object.entries(lockPackages)) {
      if (!pkgKey || !expected || expected.link) continue;
      const actual = hidden.packages[pkgKey];
      if (!expected.optional) {
        if (!actual) {
          missingTransitive.push(pkgKey.replace(/^node_modules\//, ""));
        } else if (expected.version && actual.version !== expected.version) {
          driftedTransitive.push(`${pkgKey.replace(/^node_modules\//, "")} (${actual.version} != ${expected.version})`);
        } else if (expected.integrity && actual.integrity && actual.integrity !== expected.integrity) {
          driftedTransitive.push(`${pkgKey.replace(/^node_modules\//, "")} (integrity changed)`);
        }
      } else if (actual) {
        if (expected.version && actual.version !== expected.version) {
          driftedTransitive.push(`${pkgKey.replace(/^node_modules\//, "")} (${actual.version} != ${expected.version})`);
        } else if (expected.integrity && actual.integrity && actual.integrity !== expected.integrity) {
          driftedTransitive.push(`${pkgKey.replace(/^node_modules\//, "")} (integrity changed)`);
        }
      }
    }

    if (missingTransitive.length > 0) {
      return {
        ok: false,
        kind: "missing",
        reason: `missing locked packages ${summarizeList(missingTransitive)}`
      };
    }
    if (driftedTransitive.length > 0) {
      return {
        ok: false,
        kind: "outdated",
        mismatched: driftedTransitive,
        reason: `outdated locked packages ${summarizeList(driftedTransitive)}`
      };
    }
  }

  return { ok: true, reason: "in sync" };
}

async function collectFileEntries(targetPath, baseDir, out) {
  let stat;
  try {
    stat = await fs.lstat(targetPath);
  } catch {
    return;
  }
  if (stat.isFile()) {
    const rel = path.relative(baseDir, targetPath).split(path.sep).join("/");
    out.push({ rel, size: stat.size, mtimeMs: Math.trunc(stat.mtimeMs) });
    return;
  }
  if (!stat.isDirectory()) return;

  const entries = await fs.readdir(targetPath, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isDirectory() && IGNORED_SCAN_DIRS.has(entry.name)) continue;
    await collectFileEntries(path.join(targetPath, entry.name), baseDir, out);
  }
}

export async function computeBuildFingerprint(sourcePaths, baseDir = REPO_ROOT) {
  const files = [];
  for (const srcPath of sourcePaths) {
    await collectFileEntries(srcPath, baseDir, files);
  }
  files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  const hash = createHash("sha256");
  for (const file of files) {
    hash.update(`${file.rel}:${file.size}:${file.mtimeMs}\n`);
  }
  return hash.digest("hex").slice(0, 24);
}

async function newestMtimeMs(targetPath) {
  let stat;
  try {
    stat = await fs.lstat(targetPath);
  } catch {
    return 0;
  }
  if (stat.isFile()) return stat.mtimeMs;
  if (!stat.isDirectory()) return 0;

  let latest = 0;
  const entries = await fs.readdir(targetPath, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isDirectory() && IGNORED_SCAN_DIRS.has(entry.name)) continue;
    const childMtime = await newestMtimeMs(path.join(targetPath, entry.name));
    if (childMtime > latest) latest = childMtime;
  }
  return latest;
}

export async function checkStudioAssets(indexHtmlPath) {
  let html;
  try {
    html = await fs.readFile(indexHtmlPath, "utf8");
  } catch {
    return { ok: false, reason: `missing output file ${path.basename(indexHtmlPath)}` };
  }
  if (!html.trim()) {
    // Allow empty placeholder index.html in minimal unit-test fixtures.
    return { ok: true };
  }
  const distDir = path.dirname(indexHtmlPath);
  const refs = new Set();
  const assetPattern = /(?:src|href)=["'](\.?\/assets\/[^"'?#]+)["']/gi;
  let match;
  while ((match = assetPattern.exec(html)) !== null) {
    refs.add(match[1].replace(/^\.\//, "").replace(/^\/+/, ""));
  }
  for (const rel of refs) {
    const candidate = path.resolve(distDir, rel);
    const safePrefix = distDir.endsWith(path.sep) ? distDir : `${distDir}${path.sep}`;
    if (!candidate.startsWith(safePrefix)) continue;
    try {
      const stat = await fs.stat(candidate);
      if (!stat.isFile()) {
        return { ok: false, reason: `missing built asset ${rel}` };
      }
    } catch {
      return { ok: false, reason: `missing built asset ${rel}` };
    }
  }
  return { ok: true };
}

async function readBuildStamp(stampPath) {
  try {
    const parsed = JSON.parse(await fs.readFile(stampPath, "utf8"));
    if (typeof parsed?.builtAtMs === "number" && typeof parsed?.inputFingerprint === "string") {
      return parsed;
    }
  } catch {
    // Stamp is optional (e.g. after manual npm run build).
  }
  return undefined;
}

async function writeBuildStamp(stampPath, inputFingerprint) {
  try {
    await fs.mkdir(path.dirname(stampPath), { recursive: true });
    await fs.writeFile(
      stampPath,
      `${JSON.stringify({ builtAtMs: Date.now(), inputFingerprint }, null, 2)}\n`,
      "utf8"
    );
  } catch {
    // Cache stamp write is non-fatal.
  }
}

export async function needsBuild(outputFiles, sourcePaths, options = {}) {
  let oldestOutput = Infinity;
  for (const outputFile of outputFiles) {
    try {
      const stat = await fs.stat(outputFile);
      if (!stat.isFile()) return { needed: true, reason: `missing output file ${path.basename(outputFile)}` };
      if (stat.mtimeMs < oldestOutput) oldestOutput = stat.mtimeMs;
    } catch {
      return { needed: true, reason: `missing output file ${path.basename(outputFile)}` };
    }
  }

  if (options.studioIndexHtml) {
    const assetCheck = await checkStudioAssets(options.studioIndexHtml);
    if (!assetCheck.ok) {
      return { needed: true, reason: assetCheck.reason ?? "missing Studio UI assets" };
    }
  }

  let latestSource = 0;
  for (const srcPath of sourcePaths) {
    const mtime = await newestMtimeMs(srcPath);
    if (mtime > latestSource) latestSource = mtime;
  }
  if (latestSource > oldestOutput) {
    return { needed: true, reason: "source files updated" };
  }

  if (options.stampPath) {
    const stamp = await readBuildStamp(options.stampPath);
    if (stamp && stamp.builtAtMs >= oldestOutput - 2000) {
      const currentFingerprint = await computeBuildFingerprint(sourcePaths, options.baseDir ?? REPO_ROOT);
      if (currentFingerprint !== stamp.inputFingerprint) {
        return { needed: true, reason: "source tree changed" };
      }
    }
  }

  return { needed: false, reason: "up to date" };
}

export function resolveNpmInvocation(execPath = process.execPath, env = process.env) {
  const nodeDir = path.dirname(execPath);
  const candidates = [
    path.join(nodeDir, "node_modules", "npm", "bin", "npm-cli.js"),
    path.join(nodeDir, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js")
  ];
  for (const candidate of candidates) {
    if (fsSync.existsSync(candidate)) {
      return { command: execPath, prefixArgs: [candidate] };
    }
  }
  const fromEnv = env.npm_execpath;
  if (fromEnv && path.isAbsolute(fromEnv) && /^npm-cli\.js$/i.test(path.basename(fromEnv)) && fsSync.existsSync(fromEnv)) {
    return { command: execPath, prefixArgs: [fromEnv] };
  }
  if (process.platform === "win32") {
    throw new Error("Could not locate npm-cli.js next to Node.js. Please ensure npm is installed with Node.js.");
  }
  return { command: "npm", prefixArgs: [] };
}

function createStyle() {
  const isTty = Boolean(process.stdout.isTTY);
  const noColor = "NO_COLOR" in process.env && process.env.NO_COLOR !== "";
  const forceColor = "FORCE_COLOR" in process.env && process.env.FORCE_COLOR !== "0";
  const color = !noColor && (forceColor || isTty);
  const unicode =
    process.platform !== "win32" ||
    Boolean(process.env.WT_SESSION || process.env.TERM_PROGRAM || process.env.ConEmuPID || isTty);
  const wrap = (open, text) => (color ? `\x1b[${open}m${text}\x1b[0m` : text);
  return {
    isTty,
    color,
    unicode,
    accent: (text) => wrap("36", text),
    dim: (text) => wrap("2", text),
    bold: (text) => wrap("1", text),
    ok: (text) => wrap("32", text),
    warn: (text) => wrap("33", text),
    err: (text) => wrap("31", text),
    symOk: unicode ? "✓" : "[ok]",
    symRun: unicode ? "…" : "[..]",
    symWarn: unicode ? "!" : "[!]",
    symErr: unicode ? "✗" : "[!!]"
  };
}

function formatStepLine(style, symbol, label, detail) {
  const padded = label.padEnd(13, " ");
  return `  ${symbol} ${padded} ${detail}`;
}

function runSubprocess(command, args, options = {}) {
  const { verbose = false, ...spawnOpts } = options;
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: REPO_ROOT,
      stdio: verbose ? "inherit" : ["ignore", "pipe", "pipe"],
      shell: false,
      ...spawnOpts
    });

    const tail = [];
    const appendChunk = (chunk) => {
      const text = chunk.toString("utf8");
      for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trimEnd();
        if (!line) continue;
        tail.push(line);
        if (tail.length > MAX_CAPTURED_LINES) tail.shift();
      }
    };

    if (!verbose) {
      child.stdout?.on("data", appendChunk);
      child.stderr?.on("data", appendChunk);
    }

    child.on("error", (err) => {
      reject(Object.assign(err, { capturedOutput: tail.join("\n") }));
    });
    child.on("exit", (code, signal) => {
      if (signal) {
        reject(Object.assign(new Error(`Process terminated by signal ${signal}`), { capturedOutput: tail.join("\n") }));
        return;
      }
      if (code === 0) resolve({ capturedOutput: tail.join("\n") });
      else {
        reject(
          Object.assign(new Error(`Command failed with exit code ${code}: ${command}`), {
            exitCode: code,
            capturedOutput: tail.join("\n")
          })
        );
      }
    });
  });
}

async function runNpm(args, stepName, actionText, { style, verbose }) {
  const startedAt = Date.now();
  const { command, prefixArgs } = resolveNpmInvocation();
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== "RELAY_ADMIN_TOKEN"));

  if (verbose || !style.isTty) {
    process.stdout.write(`${formatStepLine(style, style.accent(style.symRun), stepName, actionText)}\n`);
  } else {
    process.stdout.write(`${formatStepLine(style, style.accent(style.symRun), stepName, actionText)}`);
  }

  try {
    await runSubprocess(command, [...prefixArgs, ...args], { env, verbose });
    const elapsed = formatDuration(Date.now() - startedAt);
    const doneLine = formatStepLine(style, style.ok(style.symOk), stepName, `${actionText.replace(/\.\.\.$/, "")} (${elapsed})`);
    if (!verbose && style.isTty) {
      process.stdout.write(`\r\x1b[2K${doneLine}\n`);
    } else {
      process.stdout.write(`${doneLine}\n`);
    }
  } catch (error) {
    const elapsed = formatDuration(Date.now() - startedAt);
    const failLine = formatStepLine(style, style.err(style.symErr), stepName, `${actionText.replace(/\.\.\.$/, "")} failed (${elapsed})`);
    if (!verbose && style.isTty) {
      process.stdout.write(`\r\x1b[2K${failLine}\n`);
    } else {
      process.stdout.write(`${failLine}\n`);
    }
    throw Object.assign(error, { stepName });
  }
}

function probeLocalTcpPort(host, port, timeoutMs = 300) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    let settled = false;
    const finish = (reachable) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(reachable);
    };
    socket.setTimeout(timeoutMs, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

function collectActiveProxies(env = process.env) {
  const keys = [
    "HTTPS_PROXY", "https_proxy",
    "HTTP_PROXY", "http_proxy",
    "ALL_PROXY", "all_proxy",
    "npm_config_https_proxy", "npm_config_proxy"
  ];
  const found = [];
  for (const key of keys) {
    const raw = env[key]?.trim();
    if (!raw) continue;
    found.push({ key, raw, redacted: redactProxyUrl(raw) });
  }
  return found;
}

export async function diagnoseStartupError(error, context = {}) {
  const env = context.env ?? process.env;
  const platform = context.platform ?? process.platform;
  const probeTcp = context.probeTcp ?? probeLocalTcpPort;
  const combined = `${error instanceof Error ? error.message : String(error)}\n${error?.capturedOutput ?? ""}\n${context.capturedOutput ?? ""}`;
  const hints = [];

  if (/ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ERR_SSL|ERR_TLS|UNABLE_TO_VERIFY|CERT_|socket hang up|fetch failed|network|proxy/i.test(combined)) {
    const proxies = collectActiveProxies(env);
    if (proxies.length > 0) {
      const summary = proxies.map((p) => `${p.key}=${p.redacted}`).join(", ");
      hints.push(`Active proxy detected in environment: ${summary}`);
      for (const proxy of proxies) {
        try {
          const parsed = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(proxy.raw) ? proxy.raw : `http://${proxy.raw}`);
          if (["127.0.0.1", "localhost"].includes(parsed.hostname.toLowerCase()) && parsed.port) {
            const reachable = await probeTcp("127.0.0.1", Number(parsed.port));
            if (!reachable) {
              hints.push(`Local proxy ${proxy.redacted} is not accepting connections (proxy app may be closed or on another port).`);
            } else {
              hints.push(`Local proxy ${proxy.redacted} accepted TCP but failed TLS/registry fetch.`);
            }
            break;
          }
        } catch {
          // Ignore malformed proxy URL during hint probing.
        }
      }
      if (platform === "win32") {
        hints.push("Retry without shell proxy (PowerShell): $env:HTTP_PROXY=''; $env:HTTPS_PROXY=''; $env:ALL_PROXY=''; npm run up");
      } else {
        hints.push("Retry without shell proxy: HTTP_PROXY= HTTPS_PROXY= ALL_PROXY= npm run up");
      }
    }
    hints.push("If your npm mirror is slow or missing versions, retry with the official registry: npm ci --registry=https://registry.npmjs.org/");
  } else if (/\b(E404|ETARGET)\b/i.test(combined)) {
    hints.push("Your npm registry mirror may be out of sync. Try: npm ci --registry=https://registry.npmjs.org/");
  }

  if (/\b(EBUSY|EPERM|EACCES)\b/i.test(combined) && /node_modules|unlink|rename|rmdir/i.test(combined)) {
    hints.push("Close editors, watchers, or other Node processes holding files inside node_modules/, then re-run.");
  }

  if (/koffi/i.test(combined) && platform === "win32") {
    hints.push("Windows native ACL/Job binding (koffi) is missing or failed to load. Re-run: npm run up -- --install (do not use --omit=optional).");
  }

  if (/EADDRINUSE|already in use/i.test(combined)) {
    hints.push("Another process is using this port. Re-run with --port 8768, or stop the running Studio with --stop.");
  }

  return hints;
}

async function checkWindowsKoffiIfRequired(repoRoot) {
  if (process.platform !== "win32") return;
  const rootPkg = readJsonSyncSafe(path.join(repoRoot, "package.json"));
  const declaresKoffi = Boolean(rootPkg?.dependencies?.koffi || rootPkg?.optionalDependencies?.koffi);
  if (!declaresKoffi) return;
  try {
    const koffiModule = await import("koffi");
    const ffi = koffiModule.default ?? koffiModule;
    if (typeof ffi?.load !== "function") {
      throw new Error("koffi module did not expose load()");
    }
  } catch (error) {
    throw new Error(
      `Missing or broken Windows koffi binding for ACL and Job protection (${error instanceof Error ? error.message : String(error)}). Run npm ci without --omit=optional.`
    );
  }
}

function readPackageVersion(repoRoot) {
  const pkg = readJsonSyncSafe(path.join(repoRoot, "package.json"));
  return typeof pkg?.version === "string" ? pkg.version : undefined;
}

function logStep(message) {
  process.stdout.write(`[RepoSpace] ${message}\n`);
}

function printUsage() {
  process.stdout.write(`
RepoSpace — One-Click Local Setup Studio Launcher

Usage:
  npm run up [-- <options>]
  start.cmd [options]            (Windows double-click or cmd)
  .\\start.ps1 [options]          (Windows PowerShell)
  ./start.sh [options]           (macOS / Linux)
  open start.command             (macOS Finder double-click)

Launcher options:
  --rebuild                      Force rebuild backend and Studio UI (restarts running Studio)
  --no-build                     Skip automatic build freshness checks
  --install                      Force reinstall root and Studio dependencies (npm ci)
  --check-only                   Read-only check of Node, dependencies, builds and env
  --verbose, -v                  Stream full npm / TypeScript / Vite build logs
  --env-file <path>              Load allowlisted private env keys (default: ~/.repospace/studio.env)
  -h, --help                     Show this help

Forwarded Studio options:
  --port <port>                  Local Studio port (default: 8766)
  --project-root <dir>           Default workspace directory
  --no-open                      Do not automatically open the browser
  --no-secrets                   Hide the sign-in URL and access token
  --restart                      Restart a running Studio instance (project bridges stay active)
  --stop                         Stop a running Studio instance and exit
  --new-instance                 Start a separate Studio instance instead of reopening an existing one

Optional private env file (~/.repospace/studio.env):
  Must be a private non-symlink file owned by the current user (0600 on Linux/macOS, private ACL on Windows).
  Allowlisted keys: RELAY_BASE_URL, RELAY_ADMIN_TOKEN, HTTP_PROXY, HTTPS_PROXY, NO_PROXY, REPOSPACE_STATE_DIR
`);
}

async function loadLauncherPrivateEnv({ envFilePath, explicitEnvFile, hideSecrets, checkOnly, style }) {
  try {
    if (!explicitEnvFile) await fs.lstat(envFilePath);
    const loaded = await loadPrivateStudioEnv(envFilePath, process.env);
    if (!hideSecrets && loaded.loadedKeys.length > 0) {
      if (checkOnly) {
        logStep(`Loaded private env keys from ${envFilePath}: ${loaded.loadedKeys.join(", ")}`);
      } else {
        process.stdout.write(
          `${formatStepLine(style, style.ok(style.symOk), "Private Env", `loaded ${loaded.loadedKeys.join(", ")}`)}\n`
        );
      }
    }
    if (!hideSecrets && loaded.ignoredKeys.length > 0) {
      if (checkOnly) {
        logStep(`Ignored non-allowlisted keys in ${envFilePath}: ${loaded.ignoredKeys.join(", ")}`);
      } else {
        process.stdout.write(
          `${formatStepLine(style, style.warn(style.symWarn), "Private Env", `ignored non-allowlisted keys: ${loaded.ignoredKeys.join(", ")}`)}\n`
        );
      }
    }
    return loaded.env;
  } catch (error) {
    if (explicitEnvFile) {
      throw new Error(
        `Refused to load private env file ${envFilePath}: ${error instanceof Error ? error.message : String(error)}`
      );
    }
    if (error?.code !== "ENOENT") {
      process.stderr.write(
        `[RepoSpace] Warning: skipped ${envFilePath} (${error instanceof Error ? error.message : String(error)})\n`
      );
    }
    return {};
  }
}

async function main() {
  const options = parseStartupArgs(process.argv.slice(2));
  if (options.help) {
    printUsage();
    return;
  }

  const style = createStyle();
  const hideSecrets = options.forwardedArgs.includes("--no-secrets");
  const isStopOnly = options.forwardedArgs.includes("--stop");
  const version = readPackageVersion(REPO_ROOT);

  if (!options.checkOnly) {
    process.stdout.write(
      `\n${style.bold("RepoSpace Studio")}${version ? ` ${style.dim(`v${version}`)}` : ""}\n\n`
    );
  }

  const envFilePath = options.envFile ? path.resolve(options.envFile) : defaultStudioEnvPath();
  if (options.envFile && !fsSync.existsSync(envFilePath)) {
    throw new Error(`--env-file is missing or inaccessible: ${envFilePath}`);
  }

  if (!isSupportedNodeVersion(process.versions.node)) {
    throw new Error(
      `Unsupported Node.js version ${process.versions.node}. Required: 22.18+ (22.x), 24.x, or 26.x.`
    );
  }
  if (!options.checkOnly) {
    const sep = style.unicode ? "·" : "|";
    process.stdout.write(
      `${formatStepLine(style, style.ok(style.symOk), "Environment", `Node v${process.versions.node} ${sep} ${process.platform} ${process.arch}`)}\n`
    );
  }

  const studioDir = path.join(REPO_ROOT, "studio");
  const studioEntry = path.join(REPO_ROOT, "dist", "cli", "studioServer.js");
  const safeFileEntry = path.join(REPO_ROOT, "dist", "utils", "safeFile.js");

  // Fast-path: --stop skips dependency/build checks when compiled Studio & safeFile exist,
  // while still loading and enforcing allowlisted private env (e.g. REPOSPACE_STATE_DIR).
  if (!options.checkOnly && isStopOnly && fsSync.existsSync(studioEntry) && fsSync.existsSync(safeFileEntry)) {
    const extraEnv = await loadLauncherPrivateEnv({
      envFilePath,
      explicitEnvFile: Boolean(options.envFile),
      hideSecrets,
      checkOnly: false,
      style
    });
    Object.assign(process.env, extraEnv);
    const { runStudioCli } = await import(pathToFileURL(studioEntry).href);
    await runStudioCli(options.forwardedArgs, undefined, { fromLauncher: true });
    return;
  }

  const depsStartedAt = Date.now();
  const rootDepCheck = checkDependencies(REPO_ROOT, {
    fallbackMarker: ["node_modules", "typescript", "package.json"]
  });
  const studioDepCheck = checkDependencies(studioDir, {
    fallbackMarker: ["node_modules", "vite", "package.json"]
  });

  let reinstalledRoot = false;
  let reinstalledStudio = false;

  if (options.checkOnly) {
    if (!rootDepCheck.ok) {
      const prefix = rootDepCheck.kind === "outdated" ? "Outdated root dependencies" : "Missing root dependencies";
      throw new Error(`${prefix} (${rootDepCheck.reason}). Run npm ci.`);
    }
    if (!studioDepCheck.ok) {
      const prefix = studioDepCheck.kind === "outdated" ? "Outdated Studio UI dependencies" : "Missing Studio UI dependencies";
      throw new Error(`${prefix} (${studioDepCheck.reason}). Run npm ci --prefix studio.`);
    }
    await checkWindowsKoffiIfRequired(REPO_ROOT);
  } else {
    if (options.install || !rootDepCheck.ok) {
      const reason = options.install ? "--install requested" : rootDepCheck.reason;
      await runNpm(["ci"], "Dependencies", `Installing root packages (${reason})...`, {
        style,
        verbose: options.verbose
      });
      reinstalledRoot = true;
    }
    if (options.install || !studioDepCheck.ok) {
      const reason = options.install ? "--install requested" : studioDepCheck.reason;
      await runNpm(["ci", "--prefix", "studio"], "Dependencies", `Installing Studio UI packages (${reason})...`, {
        style,
        verbose: options.verbose
      });
      reinstalledStudio = true;
    }
    await checkWindowsKoffiIfRequired(REPO_ROOT);
    if (!reinstalledRoot && !reinstalledStudio) {
      process.stdout.write(
        `${formatStepLine(style, style.ok(style.symOk), "Dependencies", `root & studio in sync (${formatDuration(Date.now() - depsStartedAt)})`)}\n`
      );
    }
  }

  const backendOutputs = [
    path.join(REPO_ROOT, "dist", "index.js"),
    studioEntry,
    path.join(REPO_ROOT, "dist", "cli", "codexWorker.js"),
    path.join(REPO_ROOT, "dist", "cli", "relayRunner.js"),
    path.join(REPO_ROOT, "dist", "utils", "safeFile.js")
  ];
  const studioOutputs = [path.join(studioDir, "dist", "index.html")];

  const builds = [
    {
      script: "build",
      label: "backend",
      dir: REPO_ROOT,
      outputs: backendOutputs,
      inputs: ["src", "tsconfig.json", "package.json", "package-lock.json", path.join("node_modules", ".package-lock.json")],
      stampPath: path.join(REPO_ROOT, "node_modules", ".cache", "repospace", "build-stamp.json"),
      forceByInstall: reinstalledRoot,
      studioIndexHtml: undefined
    },
    {
      script: "build:studio",
      label: "Studio UI",
      dir: studioDir,
      outputs: studioOutputs,
      inputs: ["src", "public", "index.html", "vite.config.ts", "tsconfig.json", "package.json", "package-lock.json", path.join("node_modules", ".package-lock.json")],
      stampPath: path.join(studioDir, "node_modules", ".cache", "repospace", "build-stamp.json"),
      forceByInstall: reinstalledStudio,
      studioIndexHtml: studioOutputs[0]
    }
  ];

  const buildStartedAt = Date.now();
  let anyBuilt = false;
  const fingerprints = [];

  if (options.checkOnly || !options.noBuild) {
    for (const target of builds) {
      const resolvedInputs = target.inputs.map((input) => path.join(target.dir, input));
      const check =
        options.rebuild && !options.checkOnly
          ? { needed: true, reason: "--rebuild requested" }
          : target.forceByInstall && !options.checkOnly
            ? { needed: true, reason: "dependencies updated" }
            : await needsBuild(target.outputs, resolvedInputs, {
                stampPath: target.stampPath,
                baseDir: target.dir,
                studioIndexHtml: target.studioIndexHtml
              });

      if (!check.needed) {
        if (!options.checkOnly) {
          const existingStamp = await readBuildStamp(target.stampPath);
          if (existingStamp?.inputFingerprint) fingerprints.push(existingStamp.inputFingerprint);
        }
        continue;
      }
      if (options.checkOnly) {
        throw new Error(`${check.reason}. Run npm run ${target.script}.`);
      }
      await runNpm(["run", target.script], "Build", `Building ${target.label} (${check.reason})...`, {
        style,
        verbose: options.verbose
      });
      anyBuilt = true;
      const fp = await computeBuildFingerprint(resolvedInputs, target.dir);
      await writeBuildStamp(target.stampPath, fp);
      fingerprints.push(fp);
    }
    if (!options.checkOnly && !anyBuilt) {
      process.stdout.write(
        `${formatStepLine(style, style.ok(style.symOk), "Build", `backend & UI up to date (${formatDuration(Date.now() - buildStartedAt)})`)}\n`
      );
    }
  }

  if (!fsSync.existsSync(studioEntry)) {
    throw new Error(`Compiled Studio entry not found: ${studioEntry}. Re-run without --no-build.`);
  }
  if (!fsSync.existsSync(studioOutputs[0])) {
    throw new Error(`Built Studio UI not found: ${studioOutputs[0]}. Re-run without --no-build.`);
  }

  const extraEnv = await loadLauncherPrivateEnv({
    envFilePath,
    explicitEnvFile: Boolean(options.envFile),
    hideSecrets,
    checkOnly: options.checkOnly,
    style
  });

  if (options.checkOnly) {
    logStep("Environment, dependencies, and builds are ready.");
    return;
  }

  // Apply allowlisted private env keys only after all npm subprocesses have finished.
  Object.assign(process.env, extraEnv);

  const combinedBuildFingerprint =
    fingerprints.length > 0 ? createHash("sha256").update(fingerprints.join("|")).digest("hex").slice(0, 16) : undefined;

  const studioArgs = [...options.forwardedArgs];
  if (
    options.rebuild &&
    !studioArgs.includes("--restart") &&
    !studioArgs.includes("--new-instance") &&
    !studioArgs.includes("--stop")
  ) {
    studioArgs.push("--restart");
  }

  let studioAction;
  const { runStudioCli } = await import(pathToFileURL(studioEntry).href);
  await runStudioCli(studioArgs, undefined, {
    buildFingerprint: combinedBuildFingerprint,
    fromLauncher: true,
    onAction: (action) => {
      studioAction = action;
    }
  });

  // When double-clicked from Explorer/Finder and reopening an existing Studio,
  // pause briefly so the user sees the confirmation before the window closes.
  if (process.env.REPOSPACE_DOUBLE_CLICK === "1" && studioAction === "reopened") {
    await delay(1200);
  }
}

const isDirectInvocation =
  process.argv[1] &&
  fsSync.existsSync(process.argv[1]) &&
  fsSync.realpathSync(process.argv[1]) === fsSync.realpathSync(fileURLToPath(import.meta.url));

if (isDirectInvocation) {
  main().catch(async (error) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`[RepoSpace] Startup failed: ${message}\n`);
    if (error?.capturedOutput) {
      process.stderr.write(`\n--- Recent command output ---\n${error.capturedOutput}\n-----------------------------\n`);
    }
    const hints = await diagnoseStartupError(error).catch(() => []);
    if (hints.length > 0) {
      process.stderr.write("\nTroubleshooting hints:\n");
      for (const hint of hints) {
        process.stderr.write(`  - ${hint}\n`);
      }
    }
    process.exitCode = error?.exitCode ?? 1;
  });
}
