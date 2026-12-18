#!/usr/bin/env -S node --
import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import { REPO_ROOT, defaultStudioEnvPath, isSupportedNodeVersion, loadPrivateStudioEnv } from "../bin/startup.mjs";
export {
  ALLOWED_STUDIO_ENV_KEYS, REPO_ROOT, defaultStudioEnvPath, isSupportedNodeVersion, loadPrivateStudioEnv, parseStudioEnvText
} from "../bin/startup.mjs";

const IGNORED_SCAN_DIRS = new Set(["node_modules", "dist", ".git", ".wrangler"]);

export function parseStartupArgs(rawArgs) {
  const args = rawArgs[0] === "--" ? rawArgs.slice(1) : [...rawArgs];
  const options = {
    help: false,
    rebuild: false,
    noBuild: false,
    install: false,
    checkOnly: false,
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

export async function needsBuild(outputFiles, sourcePaths) {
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

  let latestSource = 0;
  for (const srcPath of sourcePaths) {
    const mtime = await newestMtimeMs(srcPath);
    if (mtime > latestSource) latestSource = mtime;
  }
  if (latestSource > oldestOutput) {
    return { needed: true, reason: "source files updated" };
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

function runSubprocess(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: REPO_ROOT,
      stdio: "inherit",
      shell: false,
      ...options
    });
    child.on("error", reject);
    child.on("exit", (code, signal) => {
      if (signal) {
        reject(new Error(`Process terminated by signal ${signal}`));
        return;
      }
      if (code === 0) resolve();
      else reject(Object.assign(new Error(`Command failed with exit code ${code}: ${command}`), { exitCode: code }));
    });
  });
}

async function runNpm(args, stepLabel) {
  logStep(stepLabel);
  const { command, prefixArgs } = resolveNpmInvocation();
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== "RELAY_ADMIN_TOKEN"));
  await runSubprocess(command, [...prefixArgs, ...args], { env });
}

function hasDependencies(dirPath, markerSegments) {
  return fsSync.existsSync(path.join(dirPath, ...markerSegments));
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

Launcher options:
  --rebuild                      Force rebuild backend and Studio UI
  --no-build                     Skip automatic build freshness checks
  --install                      Force reinstall root and Studio dependencies (npm ci)
  --check-only                   Read-only check of Node, dependencies, builds and env
  --env-file <path>              Load allowlisted private env keys (default: ~/.repospace/studio.env)
  -h, --help                     Show this help

Forwarded Studio options:
  --port <port>                  Local Studio port (default: 8766)
  --project-root <dir>           Default workspace directory
  --no-open                      Do not automatically open the browser
  --no-secrets                   Hide the sign-in URL and access token

Optional private env file (~/.repospace/studio.env):
  Must be a private non-symlink file owned by the current user (0600 on Linux/macOS, private ACL on Windows).
  Allowlisted keys: RELAY_BASE_URL, RELAY_ADMIN_TOKEN, HTTP_PROXY, HTTPS_PROXY, NO_PROXY, REPOSPACE_STATE_DIR
`);
}

async function main() {
  const options = parseStartupArgs(process.argv.slice(2));
  if (options.help) {
    printUsage();
    return;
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

  const rootReady = hasDependencies(REPO_ROOT, ["node_modules", "typescript", "package.json"]);
  const studioDir = path.join(REPO_ROOT, "studio");
  const studioReady = hasDependencies(studioDir, ["node_modules", "vite", "package.json"]);
  if (options.checkOnly) {
    if (!rootReady) throw new Error("Missing root dependencies. Run npm ci.");
    if (!studioReady) throw new Error("Missing Studio UI dependencies. Run npm ci --prefix studio.");
  } else {
    if (options.install || !rootReady) {
      await runNpm(["ci"], "Installing root dependencies (npm ci)...");
    }
    if (options.install || !studioReady) {
      await runNpm(["ci", "--prefix", "studio"], "Installing Studio UI dependencies (npm ci --prefix studio)...");
    }
  }

  const studioEntry = path.join(REPO_ROOT, "dist", "cli", "studioServer.js");
  const backendOutputs = [
    path.join(REPO_ROOT, "dist", "index.js"),
    studioEntry,
    path.join(REPO_ROOT, "dist", "cli", "codexWorker.js"),
    path.join(REPO_ROOT, "dist", "cli", "relayRunner.js"),
    path.join(REPO_ROOT, "dist", "utils", "safeFile.js")
  ];
  const studioOutputs = [path.join(studioDir, "dist", "index.html")];

  if (options.checkOnly || !options.noBuild) {
    const builds = [
      {
        script: "build",
        dir: REPO_ROOT,
        outputs: backendOutputs,
        inputs: ["src", "tsconfig.json", "package.json", "package-lock.json"]
      },
      {
        script: "build:studio",
        dir: studioDir,
        outputs: studioOutputs,
        inputs: ["src", "public", "index.html", "vite.config.ts", "package.json", "package-lock.json"]
      }
    ];
    for (const { script, dir, outputs, inputs } of builds) {
      const check = options.rebuild && !options.checkOnly
        ? { needed: true, reason: "--rebuild requested" }
        : await needsBuild(outputs, inputs.map((input) => path.join(dir, input)));
      if (!check.needed) continue;
      if (options.checkOnly) throw new Error(`${check.reason}. Run npm run ${script}.`);
      await runNpm(["run", script], `Building with npm run ${script} (${check.reason})...`);
    }
  }

  if (!fsSync.existsSync(studioEntry)) {
    throw new Error(`Compiled Studio entry not found: ${studioEntry}. Re-run without --no-build.`);
  }
  if (!fsSync.existsSync(studioOutputs[0])) {
    throw new Error(`Built Studio UI not found: ${studioOutputs[0]}. Re-run without --no-build.`);
  }

  let extraEnv = {};
  try {
    if (!options.envFile) await fs.lstat(envFilePath);
    const loaded = await loadPrivateStudioEnv(envFilePath, process.env);
    extraEnv = loaded.env;
    if (!options.forwardedArgs.includes("--no-secrets") && loaded.loadedKeys.length > 0) {
      logStep(`Loaded private env keys from ${envFilePath}: ${loaded.loadedKeys.join(", ")}`);
    }
    if (!options.forwardedArgs.includes("--no-secrets") && loaded.ignoredKeys.length > 0) {
      logStep(`Ignored non-allowlisted keys in ${envFilePath}: ${loaded.ignoredKeys.join(", ")}`);
    }
  } catch (error) {
    if (options.envFile) {
      throw new Error(
        `Refused to load private env file ${envFilePath}: ${error instanceof Error ? error.message : String(error)}`
      );
    }
    if (error?.code !== "ENOENT") {
      process.stderr.write(
        `[RepoSpace] Warning: skipped ${envFilePath} (${error instanceof Error ? error.message : String(error)})\n`
      );
    }
  }

  if (options.checkOnly) {
    logStep("Environment, dependencies, and builds are ready.");
    return;
  }

  logStep("Starting Local Setup Studio...");
  const child = spawn(process.execPath, ["--", studioEntry, ...options.forwardedArgs], {
    cwd: REPO_ROOT,
    env: { ...process.env, ...extraEnv },
    stdio: "inherit",
    shell: false
  });

  const forwardSignal = (signal) => {
    if (!child.killed) {
      try {
        child.kill(signal);
      } catch {
        // Child may already have exited.
      }
    }
  };
  process.on("SIGINT", () => forwardSignal("SIGINT"));
  process.on("SIGTERM", () => forwardSignal("SIGTERM"));

  await new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("exit", (code) => {
      process.exitCode = code ?? 1;
      resolve();
    });
  });
}

const isDirectInvocation =
  process.argv[1] && fsSync.existsSync(process.argv[1]) &&
  fsSync.realpathSync(process.argv[1]) === fsSync.realpathSync(fileURLToPath(import.meta.url));

if (isDirectInvocation) {
  main().catch((error) => {
    process.stderr.write(`[RepoSpace] Startup failed: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = error.exitCode ?? 1;
  });
}
