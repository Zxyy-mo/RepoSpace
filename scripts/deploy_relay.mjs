#!/usr/bin/env node
import { randomBytes } from "node:crypto";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { Writable } from "node:stream";
import { createInterface } from "node:readline/promises";
import { chooseHostname, cloudflareClient, deployWithDomain, DomainError, normalizeCustomDomain } from "./relay_domain.mjs";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  ALLOWED_STUDIO_ENV_KEYS,
  REPO_ROOT,
  defaultStudioEnvPath,
  isSupportedNodeVersion,
  loadPrivateStudioEnv,
  parseStudioEnvText,
  resolveNpmInvocation
} from "../bin/startup.mjs";

export const RELAY_DIR = path.join(REPO_ROOT, "relay");
export const RELAY_CONSOLE_DIR = path.join(RELAY_DIR, "console");
const packagedConsole = path.join(REPO_ROOT, "dist", "relay-console");
export const REQUIRED_RELAY_SECRETS = ["RELAY_ADMIN_TOKEN", "RELAY_ADMIN_PASSWORD"];

const MAX_ENV_FILE_BYTES = 16 * 1024;
const WORKERS_DEV_URL_PATTERN = /https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.workers\.dev(?![.\w:-])/gi;
const ANY_HTTPS_ORIGIN_PATTERN = /https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+(?::\d+)?\b/gi;

export function parseRelayDeployArgs(rawArgs) {
  const args = rawArgs[0] === "--" ? rawArgs.slice(1) : [...rawArgs];
  const options = {
    help: false,
    checkOnly: false,
    dryRun: false,
    install: false,
    noSecrets: false,
    rotateSecrets: false,
    disableConsole: false,
    desktopOAuth: false,
    saveStudioEnv: false,
    showSecrets: false,
    secretsOut: undefined,
    yes: false,
    name: undefined,
    customDomain: undefined,
    publicOrigin: undefined,
    proxy: undefined,
    envFile: undefined
  };

  const readValue = (flag, inlineValue, index) => {
    const value = inlineValue !== undefined ? inlineValue : args[index + 1];
    if (!value || (inlineValue === undefined && value.startsWith("-"))) {
      throw new Error(`${flag} requires a value.`);
    }
    return { value, consumedNext: inlineValue === undefined };
  };

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else if (arg === "--check-only") {
      options.checkOnly = true;
    } else if (arg === "--dry-run") {
      options.dryRun = true;
    } else if (arg === "--install") {
      options.install = true;
    } else if (arg === "--no-secrets") {
      options.noSecrets = true;
    } else if (arg === "--rotate-secrets") {
      options.rotateSecrets = true;
    } else if (arg === "--disable-console") {
      options.disableConsole = true;
    } else if (arg === "--desktop-oauth") {
      options.desktopOAuth = true;
    } else if (arg === "--save-studio-env") {
      options.saveStudioEnv = true;
    } else if (arg === "--show-secrets") {
      options.showSecrets = true;
    } else if (arg === "--secrets-out" || arg.startsWith("--secrets-out=")) {
      const inline = arg.startsWith("--secrets-out=") ? arg.slice("--secrets-out=".length) : undefined;
      const { value, consumedNext } = readValue("--secrets-out", inline, i);
      options.secretsOut = value;
      if (consumedNext) i += 1;
    } else if (arg === "--yes" || arg === "-y") {
      options.yes = true;
    } else if (arg === "--name" || arg.startsWith("--name=")) {
      const inline = arg.startsWith("--name=") ? arg.slice("--name=".length) : undefined;
      const { value, consumedNext } = readValue("--name", inline, i);
      if (!/^[a-z0-9][a-z0-9-]{0,62}$/i.test(value)) {
        throw new Error(`Invalid Worker name: ${value}`);
      }
      options.name = value;
      if (consumedNext) i += 1;
    } else if (arg === "--custom-domain" || arg.startsWith("--custom-domain=")) {
      const inline = arg.startsWith("--custom-domain=") ? arg.slice("--custom-domain=".length) : undefined;
      const { value, consumedNext } = readValue("--custom-domain", inline, i);
      options.customDomain = normalizeCustomDomain(value);
      if (consumedNext) i += 1;
    } else if (arg === "--public-origin" || arg.startsWith("--public-origin=")) {
      const inline = arg.startsWith("--public-origin=") ? arg.slice("--public-origin=".length) : undefined;
      const { value, consumedNext } = readValue("--public-origin", inline, i);
      options.publicOrigin = normalizeHttpsOrigin(value, "--public-origin");
      if (consumedNext) i += 1;
    } else if (arg === "--proxy" || arg.startsWith("--proxy=")) {
      const inline = arg.startsWith("--proxy=") ? arg.slice("--proxy=".length) : undefined;
      const { value, consumedNext } = readValue("--proxy", inline, i);
      options.proxy = normalizeProxyUrl(value);
      if (consumedNext) i += 1;
    } else if (arg === "--env-file" || arg.startsWith("--env-file=")) {
      const inline = arg.startsWith("--env-file=") ? arg.slice("--env-file=".length) : undefined;
      const { value, consumedNext } = readValue("--env-file", inline, i);
      options.envFile = value;
      if (consumedNext) i += 1;
    } else {
      throw new Error(`Unknown option: ${arg}. Run with --help to see supported flags.`);
    }
  }

  if (options.customDomain && options.publicOrigin) {
    throw new Error("--custom-domain and --public-origin cannot be used together.");
  }
  if (options.noSecrets && options.rotateSecrets) {
    throw new Error("--no-secrets and --rotate-secrets cannot be used together.");
  }
  return options;
}

export function normalizeHttpsOrigin(raw, label = "URL") {
  let parsed;
  try {
    parsed = new URL(String(raw).trim());
  } catch {
    throw new Error(`${label} must be a valid https:// origin URL.`);
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
    throw new Error(`${label} must use https:// without embedded credentials.`);
  }
  if ((parsed.pathname && parsed.pathname !== "/") || parsed.search || parsed.hash) {
    throw new Error(`${label} must be an origin only (no path, query, or fragment), e.g. https://repospace-relay.your-name.workers.dev`);
  }
  return parsed.origin;
}

export function normalizeProxyUrl(raw) {
  let parsed;
  try {
    parsed = new URL(String(raw).trim());
  } catch {
    throw new Error(`--proxy must be a valid http(s):// URL (e.g. http://127.0.0.1:7890).`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`--proxy must use http:// or https://.`);
  }
  return parsed.toString().replace(/\/$/, "");
}

export function redactProxyUrl(raw) {
  try {
    const url = new URL(raw);
    if (!["http:", "https:"].includes(url.protocol)) return "[invalid-proxy-url]";
    return url.username || url.password ? `${url.protocol}//***@${url.host}` : raw;
  } catch {
    return "[invalid-proxy-url]";
  }
}

export function maskSecretPreview(value) {
  return value.length <= 10 ? "••••••••" : `${value.slice(0, 4)}••••••${value.slice(-4)}`;
}

export function extractDeployedWorkerUrl(outputText, service) {
  const text = String(outputText ?? "");
  const workersMatches = text.match(WORKERS_DEV_URL_PATTERN);
  if (service) {
    // Never deliver credentials to an arbitrary fallback link in Wrangler logs.
    const match = workersMatches?.findLast((url) => {
      const labels = new URL(url).hostname.split(".");
      return labels.length === 4 && labels[0] === service.toLowerCase();
    });
    return match ? new URL(match).origin : undefined;
  }
  if (workersMatches && workersMatches.length > 0) {
    return new URL(workersMatches[workersMatches.length - 1]).origin;
  }
  const lines = text.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (!/(?:published|deployed|https:\/\/)/i.test(line)) continue;
    const matches = line.match(ANY_HTTPS_ORIGIN_PATTERN);
    if (!matches) continue;
    for (const candidate of matches) {
      const origin = new URL(candidate).origin;
      if (!/cloudflare\.com$/i.test(new URL(origin).hostname)) {
        return origin;
      }
    }
  }
  return undefined;
}

export function parseWranglerSecretList(stdoutText) {
  const text = String(stdoutText ?? "").trim();
  if (!text) return new Set();
  const start = text.indexOf("[");
  const end = text.lastIndexOf("]");
  const slice = start >= 0 && end > start ? text.slice(start, end + 1) : text;
  let parsed;
  try {
    parsed = JSON.parse(slice);
  } catch {
    return new Set();
  }
  if (!Array.isArray(parsed)) return new Set();
  const names = new Set();
  for (const item of parsed) {
    if (item && typeof item === "object" && typeof item.name === "string" && item.name.trim()) {
      names.add(item.name.trim());
    }
  }
  return names;
}

export function generateStrongSecret(bytes = 32) {
  return randomBytes(bytes).toString("base64url");
}

export function buildWranglerDeployArgs(options) {
  const args = ["deploy"];
  if (options.name) {
    args.push("--name", options.name);
  }
  if (options.publicOrigin) {
    args.push("--var", `RELAY_PUBLIC_ORIGIN:${options.publicOrigin}`);
  }
  if (options.disableConsole) {
    args.push("--var", "RELAY_DISABLE_CONSOLE:true");
  }
  if (options.desktopOAuth) {
    args.push("--var", "RELAY_OAUTH_ALLOW_LOOPBACK_REDIRECTS:true");
  }
  return args;
}

function normalizedOriginKey(rawUrl) {
  const trimmed = String(rawUrl ?? "").trim();
  if (!trimmed) return "";
  try {
    return new URL(trimmed).origin.toLowerCase();
  } catch {
    return trimmed.replace(/\/+$/, "").toLowerCase();
  }
}

export function mergeStudioEnvContent(existingContent, updates) {
  const existing = existingContent ? parseStudioEnvText(existingContent).values : {};
  const merged = { ...existing };

  const previousBaseUrl = existing.RELAY_BASE_URL;
  const nextBaseUrl = typeof updates.RELAY_BASE_URL === "string" ? updates.RELAY_BASE_URL.trim() : "";
  const nextAdminToken = typeof updates.RELAY_ADMIN_TOKEN === "string" ? updates.RELAY_ADMIN_TOKEN.trim() : "";
  if (
    previousBaseUrl &&
    nextBaseUrl &&
    normalizedOriginKey(previousBaseUrl) !== normalizedOriginKey(nextBaseUrl) &&
    !nextAdminToken
  ) {
    // Switching to a different Worker origin without a matching token must clear the previous Worker's admin token.
    delete merged.RELAY_ADMIN_TOKEN;
  }

  for (const [key, value] of Object.entries(updates)) {
    if (!ALLOWED_STUDIO_ENV_KEYS.has(key)) continue;
    if (typeof value === "string" && value.trim()) {
      if (/[\r\n\0]/.test(value)) {
        throw new Error(`Refusing to write newline or NUL character into studio.env for ${key}.`);
      }
      merged[key] = value.trim();
    }
  }

  const orderedKeys = [
    "RELAY_BASE_URL",
    "RELAY_ADMIN_TOKEN",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "NO_PROXY",
    "REPOSPACE_STATE_DIR"
  ];
  const lines = [
    "# Private RepoSpace Studio environment (auto-loaded by RepoSpace Studio)",
    "# Never commit this file or store RELAY_ADMIN_PASSWORD here."
  ];
  for (const key of orderedKeys) {
    if (Object.hasOwn(merged, key)) {
      lines.push(`${key}=${JSON.stringify(merged[key])}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

export async function savePrivateStudioEnv(
  envFilePath,
  updates,
  safeFileModulePath = path.join(REPO_ROOT, "dist", "utils", "safeFile.js")
) {
  const resolvedPath = path.resolve(envFilePath);
  const dirPath = path.dirname(resolvedPath);
  let existingText = "";

  if (fsSync.existsSync(safeFileModulePath)) {
    const safeFile = await import(pathToFileURL(safeFileModulePath).href);
    await safeFile.ensureSafeDirectory(dirPath, { privateOwner: true });
    if (fsSync.existsSync(resolvedPath)) {
      const readHandle = await safeFile.openRegularFile(resolvedPath, { privateOwner: true, singleLink: true });
      try {
        const bytes = await safeFile.readBoundedFile(readHandle, MAX_ENV_FILE_BYTES + 1);
        if (bytes.length > MAX_ENV_FILE_BYTES) {
          throw new Error(`Private studio env file exceeds ${MAX_ENV_FILE_BYTES} bytes: ${resolvedPath}`);
        }
        existingText = bytes.toString("utf8");
      } finally {
        await readHandle.close();
      }
    }
    const nextContent = mergeStudioEnvContent(existingText, updates);
    const flags = fsSync.constants.O_CREAT | fsSync.constants.O_WRONLY | fsSync.constants.O_TRUNC;
    const writeHandle = await safeFile.openRegularFile(resolvedPath, {
      flags,
      mode: 0o600,
      privateOwner: true,
      singleLink: true
    });
    try {
      await writeHandle.writeFile(nextContent, "utf8");
    } finally {
      await writeHandle.close();
    }
    return { path: resolvedPath, saved: true };
  }

  if (process.platform === "win32") {
    throw new Error(
      "Cannot enforce private Windows ACL on studio.env before `npm run build` has generated dist/utils/safeFile.js. Run `npm run build` first or create studio.env manually."
    );
  }

  await fs.mkdir(dirPath, { recursive: true, mode: 0o700 });
  if (fsSync.existsSync(resolvedPath)) {
    const stat = await fs.lstat(resolvedPath);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new Error(`Refusing to write non-regular file: ${resolvedPath}`);
    }
    existingText = await fs.readFile(resolvedPath, "utf8");
  }
  const nextContent = mergeStudioEnvContent(existingText, updates);
  await fs.writeFile(resolvedPath, nextContent, { encoding: "utf8", mode: 0o600 });
  await fs.chmod(resolvedPath, 0o600);
  return { path: resolvedPath, saved: true };
}

export async function savePrivateSecretsFile(
  filePath,
  secrets,
  safeFileModulePath = path.join(REPO_ROOT, "dist", "utils", "safeFile.js")
) {
  if (!filePath.trim() || /[\r\n\0]/.test(filePath)) throw new Error("Invalid secrets file path.");
  const lines = ["# Private RepoSpace Relay credentials. Never commit this file to Git."];
  for (const [key, value] of Object.entries(secrets)) {
    if (!REQUIRED_RELAY_SECRETS.includes(key) || typeof value !== "string" || !value || /[\s\x00-\x1f\x7f]/.test(value)) {
      throw new Error("Invalid Relay secret name or value.");
    }
    lines.push(`${key}=${JSON.stringify(value)}`);
  }
  if (lines.length === 1) throw new Error("No Relay secrets to save.");

  const resolvedPath = path.resolve(filePath);
  const flags = fsSync.constants.O_CREAT | fsSync.constants.O_WRONLY | fsSync.constants.O_EXCL;
  let handle;
  if (fsSync.existsSync(safeFileModulePath)) {
    const safeFile = await import(pathToFileURL(safeFileModulePath).href);
    handle = await safeFile.openRegularFile(resolvedPath, {
      flags, mode: 0o600, createParents: true, privateOwner: true, singleLink: true
    });
  } else {
    if (process.platform === "win32") {
      throw new Error("Run `npm run build` before --secrets-out to enforce private Windows ACLs.");
    }
    // A standalone Relay install may not have built the host yet.
    let dir = path.parse(resolvedPath).root;
    for (const part of path.dirname(resolvedPath).slice(dir.length).split(path.sep).filter(Boolean)) {
      dir = path.join(dir, part);
      try {
        await fs.mkdir(dir, { mode: 0o700 });
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
      }
      const stat = await fs.lstat(dir);
      if (!stat.isDirectory() || (stat.uid !== 0 && stat.uid !== process.getuid()) ||
          ((stat.mode & 0o022) && !(stat.mode & 0o1000))) {
        throw new Error("Refusing an unsafe secrets directory.");
      }
    }
    handle = await fs.open(resolvedPath, flags | fsSync.constants.O_NOFOLLOW, 0o600);
  }
  try {
    await handle.writeFile(`${lines.join("\n")}\n`, "utf8");
  } finally {
    await handle.close();
  }
  return { path: resolvedPath, saved: true };
}

export function resolveWranglerBin(relayDir = RELAY_DIR) {
  return path.join(relayDir, "node_modules", "wrangler", "bin", "wrangler.js");
}

function logStep(message) {
  process.stdout.write(`[RelayDeploy] ${message}\n`);
}

function printUsage() {
  process.stdout.write(`
RepoSpace — Cloudflare Worker Relay 一键部署与密钥引导脚本

Usage:
  npx repospace relay deploy [options]
  npm run relay:deploy [-- <options>]  (source checkout)

Options:
  --check-only              仅检查部署资源，源码版另检查本地依赖和登录状态
  --dry-run                 本地打包验证，不登录、不部署、不写密钥
  --install                 重新安装部署工具
  --no-secrets              仅更新 Worker 和控制台，跳过密钥检查与写入（日常更新推荐）
  --rotate-secrets          强制重新生成或重置 RELAY_ADMIN_TOKEN 与 RELAY_ADMIN_PASSWORD
  --show-secrets            明文输出本次新生成或写入的密钥（默认脱敏，请勿用于共享日志）
  --secrets-out <path>      将本次密钥写入新建的私有文件，切勿提交到 Git
  --name <worker-name>      指定自定义 Worker 名称（默认读取 relay/wrangler.toml）
  --custom-domain <host>    自动绑定自有域名（如 workspace.dev.example.com），保留 workers.dev，不覆盖已有 DNS
                            交互部署可直接选择。与 --yes 同用时按指定域名执行，失败即停止
  --public-origin <https>   固定已绑定的中继地址（RELAY_PUBLIC_ORIGIN），不会绑定域名或修改 DNS
  --disable-console         通过 --var 关闭公网浏览器控制台（不影响 Studio 配对与 OAuth 同意页）
  --desktop-oauth           允许此 Worker 上的桌面 MCP 客户端用 127.0.0.1 或 [::1] 接收 OAuth 回调
  --proxy <http(s)://...>   为 Wrangler 指定代理（如 http://127.0.0.1:7890）
  --save-studio-env         将 RELAY_BASE_URL 与 RELAY_ADMIN_TOKEN 写入私有 ~/.repospace/studio.env
  --env-file <path>         指定自定义私有 studio.env 路径（默认 ~/.repospace/studio.env）
  --yes, -y                 非交互模式（缺失密钥时自动生成 32 字节强随机密钥）
  --help, -h                显示此帮助信息

Credentials reminder:
  - RELAY_ADMIN_TOKEN    Worker 级共用；给 Studio 首次配对 / CLI 调管理 API 使用
  - RELAY_ADMIN_PASSWORD Worker 级共用；给人在浏览器输入（Gemini OAuth 同意页 / Relay 控制台登录）
`);
}

function sanitizedNpmEnv(baseEnv) {
  return Object.fromEntries(
    Object.entries(baseEnv).filter(([key]) => {
      const upper = key.toUpperCase();
      return !["RELAY_ADMIN_TOKEN", "RELAY_ADMIN_PASSWORD", "CLOUDFLARE_API_TOKEN", "CLOUDFLARE_API_KEY"].includes(upper);
    })
  );
}

function runSubprocess(command, args, { cwd = RELAY_DIR, env = process.env, capture = false, stream = true, stdinText } = {}) {
  const output = capture ? "pipe" : stream ? "inherit" : "ignore";
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env,
      shell: false,
      stdio: [stdinText !== undefined ? "pipe" : "inherit", output, output]
    });
    let stdout = "";
    let stderr = "";
    if (capture) {
      child.stdout?.on("data", (chunk) => {
        const text = chunk.toString("utf8");
        stdout += text;
        if (stream) process.stdout.write(text);
      });
      child.stderr?.on("data", (chunk) => {
        const text = chunk.toString("utf8");
        stderr += text;
        if (stream) process.stderr.write(text);
      });
    }
    child.on("error", reject);
    child.on("close", (code, signal) => {
      if (signal) {
        reject(new Error(`Process terminated by signal ${signal}`));
        return;
      }
      resolve({ code: code ?? 1, stdout, stderr });
    });
    if (stdinText !== undefined) {
      child.stdin?.on("error", () => undefined);
      child.stdin?.end(stdinText);
    }
  });
}

async function runNpmInRelay(args, stepLabel, env, cwd = RELAY_DIR) {
  logStep(stepLabel);
  const { command, prefixArgs } = resolveNpmInvocation();
  const result = await runSubprocess(command, [...prefixArgs, ...args], {
    cwd,
    env: sanitizedNpmEnv(env)
  });
  if (result.code !== 0) {
    throw Object.assign(new Error(`npm ${args.join(" ")} failed with exit code ${result.code}`), { exitCode: result.code });
  }
}

async function runWrangler(wranglerArgs, { cwd, ...opts }) {
  const wranglerBin = resolveWranglerBin(cwd);
  if (!fsSync.existsSync(wranglerBin)) {
    throw new Error("Wrangler is unavailable. Retry relay deploy with --install.");
  }
  return runSubprocess(process.execPath, [wranglerBin, ...wranglerArgs], {
    cwd,
    ...opts
  });
}

function hasRelayDependencies() {
  return fsSync.existsSync(resolveWranglerBin()) && fsSync.existsSync(path.join(RELAY_DIR, "node_modules", "zod", "package.json"));
}

function hasConsoleDependencies() {
  return fsSync.existsSync(path.join(RELAY_CONSOLE_DIR, "node_modules", "vite", "package.json"));
}

async function resolveWorkingEnv(options) {
  const env = { ...process.env };
  const envPath = options.envFile ? path.resolve(options.envFile) : defaultStudioEnvPath();

  if (options.proxy) {
    env.HTTP_PROXY = options.proxy;
    env.HTTPS_PROXY = options.proxy;
    logStep(`Using proxy from --proxy: ${redactProxyUrl(options.proxy)}`);
    return { env, envPath, loadedStudioEnv: {} };
  }

  let loadedStudioEnv = {};
  if (fsSync.existsSync(envPath)) {
    const safeFileModule = path.join(REPO_ROOT, "dist", "utils", "safeFile.js");
    if (fsSync.existsSync(safeFileModule)) {
      try {
        const loaded = await loadPrivateStudioEnv(envPath, env, safeFileModule);
        loadedStudioEnv = loaded.env;
        for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY"]) {
          if (loaded.env[key] && !env[key]) {
            env[key] = loaded.env[key];
          }
        }
        if (loaded.env.HTTP_PROXY || loaded.env.HTTPS_PROXY) {
          logStep(`Loaded proxy settings from ${envPath}`);
        }
      } catch (error) {
        if (options.envFile) throw error;
      }
    }
  }
  return { env, envPath, loadedStudioEnv };
}

export async function checkCloudflareLogin(env, cwd) {
  // Wrangler sets a nonzero exit code when unauthenticated. Discard both streams
  // so the login check never forwards or collects the account list or email.
  const { code } = await runWrangler(["whoami", "--json"], { env, cwd, stream: false });
  return code === 0;
}

export async function connectDomainApi(env, cwd) {
  let credentials;
  try {
    // Keep the credential in memory. Never stream stdout/stderr or log the result.
    const result = await runWrangler(["auth", "token", "--json"], {
      env: { ...env, WRANGLER_WRITE_LOGS: "false", WRANGLER_SEND_METRICS: "false" },
      cwd,
      capture: true,
      stream: false
    });
    if (result.code === 0) credentials = JSON.parse(result.stdout);
  } catch { /* Subprocess and JSON diagnostics can include credentials. */ }
  if (!credentials) throw new DomainError("无法读取 Wrangler 授权，请重新登录 Cloudflare。");
  let network;
  try {
    network = await Promise.all([import("../dist/net/envProxy.js"), import("../dist/net/boundedResponse.js")]);
  } catch {
    throw new DomainError("未找到 RepoSpace 网络组件。源码版请先运行 npm run build，或改用默认地址。");
  }
  const [{ proxyAwareFetch }, { readBoundedResponseBytes }] = network;
  const fetcher = (url, init) => proxyAwareFetch(url, init, env);
  return { api: cloudflareClient(credentials, fetcher, readBoundedResponseBytes), fetcher };
}

// Close readline while Wrangler is running so it can use the terminal for login.
async function askDomain(prompt) {
  const rl = createDeployPrompts();
  try { return await rl.question(prompt); }
  finally { rl.close(); }
}

async function listRemoteSecrets(options, env, cwd) {
  const args = ["secret", "list", "--format", "json"];
  if (options.name) args.push("--name", options.name);
  const res = await runWrangler(args, { env, cwd, capture: true, stream: false });
  if (res.code !== 0) {
    throw new Error(`Failed to list Worker secrets: ${(res.stderr || res.stdout).trim() || `exit code ${res.code}`}`);
  }
  return parseWranglerSecretList(res.stdout);
}

async function putRemoteSecret(name, value, options, env, cwd) {
  const args = ["secret", "put", name];
  if (options.name) args.push("--name", options.name);
  const res = await runWrangler(args, {
    env,
    cwd,
    capture: true,
    stream: false,
    stdinText: `${value}\n`
  });
  if (res.code !== 0) {
    throw new Error(`Failed to set Worker secret ${name} (exit code ${res.code}).`);
  }
}

function createDeployPrompts() {
  // Keep pasted credentials out of the terminal and readline history.
  let hidden = false;
  const output = new Writable({
    write(chunk, _encoding, done) {
      if (!hidden) process.stdout.write(chunk);
      done();
    }
  });
  const rl = createInterface({ input: process.stdin, output, terminal: true, historySize: 0 });
  return {
    question: (prompt) => rl.question(prompt),
    async secret(prompt) {
      process.stdout.write(prompt);
      hidden = true;
      try {
        return await rl.question("");
      } finally {
        hidden = false;
        process.stdout.write("\n");
      }
    },
    close: () => rl.close()
  };
}

async function resolveSecretValue(secretName, otherSecret, rl) {
  const purpose =
    secretName === "RELAY_ADMIN_TOKEN"
      ? "Worker 级管理员 Token（填在 Studio 首次配对表单中）"
      : "Worker 级浏览器授权密码（在 Gemini OAuth 同意页 / 控制台登录时输入，必须与 Token 不同）";
  if (rl) process.stdout.write(`\n需要设置 ${secretName} — ${purpose}\n`);
  while (true) {
    const answer = rl ? (await rl.secret(`直接回车自动生成强随机密钥，或粘贴自定义值（不回显） [${secretName}]: `)).trim() : "";
    if (!answer) {
      let generated = generateStrongSecret(32);
      while (otherSecret && generated === otherSecret) {
        generated = generateStrongSecret(32);
      }
      return generated;
    }
    if (/[\s\x00-\x1f\x7f]/.test(answer)) {
      process.stdout.write("  密钥不能包含空白或换行字符，请重新输入。\n");
      continue;
    }
    if (answer.length < 16) {
      process.stdout.write("  建议使用至少 16 位强随机密钥（或直接回车自动生成 43 位随机值）。\n");
      continue;
    }
    if (otherSecret && answer === otherSecret) {
      process.stdout.write("  RELAY_ADMIN_PASSWORD 不能与 RELAY_ADMIN_TOKEN 相同，请使用不同值。\n");
      continue;
    }
    return answer;
  }
}

function formatCredentials(secrets, showSecrets) {
  const lines = [];
  for (const key of REQUIRED_RELAY_SECRETS) {
    const value = secrets[key];
    if (!value) continue;
    const purpose = key === "RELAY_ADMIN_TOKEN" ? "Studio 首次配对 / 管理 API" : "浏览器登录 / OAuth 同意页";
    lines.push(`  [新生成/写入] ${key} (${purpose}): ${showSecrets ? value : maskSecretPreview(value)}`);
  }
  if (showSecrets) lines.push("  请立即将密钥存入密码管理器。");
  return lines.join("\n");
}

async function saveWorkerCredentials(request) {
  const modulePath = path.join(REPO_ROOT, "dist", "studio", "workerCredentials.js");
  const { editWorkerCredentials } = await import(pathToFileURL(modulePath).href);
  await editWorkerCredentials(path.dirname(defaultStudioEnvPath()), request);
}

export async function offerStudioAddress(rl, origin, save = saveWorkerCredentials) {
  const answer = await rl.question(`将已验证的 ${origin} 保存到本机 Studio 吗？旧域名的凭据不会自动复制。 [Y/n]: `);
  if (answer.trim() && !/^y(?:es)?$/i.test(answer.trim())) return false;
  try {
    await save({ action: "remember", origin });
    logStep("已保存中继地址。在「快速接入 → 公网 MCP」确认新地址后，可从备份补录管理令牌。");
    return true;
  } catch {
    logStep("未能保存地址，请在 Studio 手动填写。");
    return false;
  }
}

export async function offerStudioCredentials(rl, origin, secrets, save = saveWorkerCredentials) {
  const { RELAY_ADMIN_TOKEN: token, RELAY_ADMIN_PASSWORD: password } = secrets;
  if (!rl || !origin || (!token && !password)) return false;
  const protection = process.platform === "win32" ? "用当前 Windows 账户加密" : "写入仅当前用户可读的明文文件";
  const names = [token && "管理令牌", password && "浏览器审批密码"].filter(Boolean).join("和");
  const answer = await rl.question(
    `\n将 ${origin} 本次设置的${names}保存到本机 Studio 吗？${protection}，可在「快速接入 → 公网 MCP」查看和复制。 [Y/n]: `
  );
  if (answer.trim() && !/^y(?:es)?$/i.test(answer.trim())) return false;
  try {
    await save({ action: "save", origin, token, password });
    return true;
  } catch {
    logStep("本机 Studio 未能保存新凭据，请在下方选择显示明文并自行保存。");
    return false;
  }
}

export function formatDeploySummary({
  workerUrl, disableConsole, newlySetSecrets = {}, showSecrets = false, secretsOut, savedStudioEnv, savedStudioCredentials
}) {
  const divider = "=".repeat(60);
  const lines = [
    "", divider, "  Cloudflare Worker Relay 部署完成", divider,
    `  Worker Base URL : ${workerUrl ?? "(请查看上方 wrangler deploy 输出中的 *.workers.dev 地址)"}`
  ];
  if (disableConsole) lines.push("  Admin Console   : 已关闭 (Studio 配对与 OAuth 正常可用)");
  if (Object.keys(newlySetSecrets).length) {
    lines.push(formatCredentials(newlySetSecrets, showSecrets));
    if (secretsOut) lines.push(`  私有密钥文件 : ${secretsOut}（切勿提交到 Git）`);
    if (savedStudioCredentials) {
      lines.push("  已保存本次设置的凭据。可在 Studio「快速接入 → 公网 MCP → Worker 凭据」中查看和复制。");
    } else if (!showSecrets && !secretsOut) {
      lines.push("  默认仅显示密钥预览。自动交付请用 --secrets-out <private-path>，明文输出需显式传 --show-secrets。",
        "  --save-studio-env 可将新写入的 RELAY_ADMIN_TOKEN 保存至私有 ~/.repospace/studio.env。",
        "  如未保存密钥，可用 --rotate-secrets 重置。");
    }
  }
  if (savedStudioEnv) lines.push(`  Studio 环境文件 : 已更新 ${savedStudioEnv}（下次启动 Studio 时自动加载）`);
  lines.push("",
    "  下一步:",
    "    1. 返回 Studio，或运行 npx repospace 打开 Studio",
    savedStudioCredentials
      ? "    2. 在「快速接入 → 公网 MCP」选择并确认 Worker 地址。Studio 会复用已保存的同址管理令牌。"
      : "    2. 在「快速接入 → 公网 MCP」填入 Worker 地址并确认归属，使用 RELAY_ADMIN_TOKEN 完成首次配对",
    "    3. 在 Gemini「关联应用」中添加自定义 MCP 应用，填入 https://<Worker>/mcp/<connectorId>，在自己的 Worker 授权页输入 RELAY_ADMIN_PASSWORD",
    divider, "");
  return lines.join("\n");
}

export async function printDeploySummary(summary, rl) {
  process.stdout.write(formatDeploySummary(summary));
  if (!rl || summary.showSecrets || summary.secretsOut || summary.savedStudioCredentials || !Object.keys(summary.newlySetSecrets).length) return;
  const answer = await rl.question("是否现在在终端明文显示本次新生成的密钥以便复制（请确保当前没有录屏或共享屏幕）? [y/N]: ");
  if (/^y(?:es)?$/i.test(answer.trim())) {
    process.stdout.write(`${formatCredentials(summary.newlySetSecrets, true)}\n`);
  } else {
    process.stdout.write("未显示明文。下次可用 --secrets-out 写入私有文件，如未保存请用 --rotate-secrets 重置。\n");
  }
}

export async function main(rawArgs = process.argv.slice(2)) {
  const options = parseRelayDeployArgs(rawArgs);
  if (options.help) {
    printUsage();
    return 0;
  }

  if (!isSupportedNodeVersion(process.versions.node)) {
    throw new Error(
      `Unsupported Node.js version v${process.versions.node}. RepoSpace Relay requires Node.js 22.18+, 24.x, or 26.x.`
    );
  }

  if (fsSync.existsSync(path.join(RELAY_CONSOLE_DIR, "package.json"))) {
    return deploy(options, RELAY_DIR);
  }

  // npm installs can be read-only or shared across processes. Never run npm
  // or Wrangler in the installation directory or the caller's project.
  for (const file of ["package.json", "package-lock.json", "wrangler.toml", "src/worker.ts"]) {
    await fs.access(path.join(RELAY_DIR, file));
  }
  await fs.access(path.join(packagedConsole, "index.html"));
  if (options.checkOnly) {
    logStep("Worker and Relay Console are bundled. Wrangler and Cloudflare login are checked during deployment.");
    return 0;
  }
  const { ensureSafeDirectory } = await import("../dist/utils/safeFile.js");
  const base = path.join(path.dirname(defaultStudioEnvPath()), "deploy");
  await ensureSafeDirectory(base, { privateOwner: true });
  const cwd = await fs.mkdtemp(path.join(base, "worker-"));
  try {
    for (const name of ["package.json", "package-lock.json", "wrangler.toml"]) {
      await fs.copyFile(path.join(RELAY_DIR, name), path.join(cwd, name));
    }
    await fs.cp(path.join(RELAY_DIR, "src"), path.join(cwd, "src"), { recursive: true });
    await fs.cp(packagedConsole, path.join(cwd, "console", "dist"), { recursive: true });
    return await deploy(options, cwd);
  } finally {
    await fs.rm(cwd, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function deploy(options, cwd) {
  const packaged = cwd !== RELAY_DIR;
  const interactive = !options.yes && Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const { env, envPath } = await resolveWorkingEnv(options);
  const relayDepsReady = hasRelayDependencies();
  const consoleDepsReady = hasConsoleDependencies();

  if (options.checkOnly) {
    const loggedIn = relayDepsReady && await checkCloudflareLogin(env, cwd);
    logStep(`Node.js: v${process.versions.node} (ok)`);
    logStep(`relay/ dependencies: ${relayDepsReady ? "ready" : "missing (run `npm ci` in relay/)"}`);
    logStep(`relay/console/ dependencies: ${consoleDepsReady ? "ready" : "missing (run `npm ci --prefix console` in relay/)"}`);
    logStep(
      `Cloudflare login: ${
        !relayDepsReady
          ? "skipped (wrangler not installed)"
          : loggedIn
            ? "authenticated"
            : "not logged in (run relay deploy interactively)"
      }`
    );
    const proxy = env.HTTPS_PROXY || env.HTTP_PROXY;
    logStep(`Proxy: ${proxy ? redactProxyUrl(proxy) : "none (direct)"}`);
    const allReady = relayDepsReady && consoleDepsReady && loggedIn;
    return allReady ? 0 : 1;
  }

  if (packaged) {
    await runNpmInRelay(["ci", "--include=dev", "--ignore-scripts", "--no-audit", "--no-fund"],
      "Preparing pinned Wrangler dependencies...", env, cwd);
  } else if (options.install || !relayDepsReady) {
    await runNpmInRelay(["ci"], "Installing Cloudflare Worker dependencies in relay/ (npm ci)...", env);
  }
  if (!packaged && (options.install || !consoleDepsReady)) {
    await runNpmInRelay(["ci", "--prefix", "console"], "Installing Relay Console dependencies in relay/console/ (npm ci)...", env);
  }
  if (!packaged) await runNpmInRelay(["run", "build:console"], "Building Relay Admin Console...", env);
  const deployArgs = buildWranglerDeployArgs(options);
  if (options.dryRun) {
    if (options.customDomain) logStep("仅校验域名格式和本地构建，未查询 Cloudflare、绑定域名或验证 HTTPS。");
    const result = await runWrangler([...deployArgs, "--dry-run"], { env: sanitizedNpmEnv(env), cwd });
    return result.code;
  }

  const ask = interactive ? askDomain : undefined;
  const hostname = options.customDomain ?? (ask && !options.publicOrigin ? await chooseHostname(ask) : undefined);
  if (hostname === null) {
    logStep("已取消，未部署。");
    return 0;
  }

  // 2. Verify Cloudflare authentication (trigger interactive login if needed)
  logStep("Checking Cloudflare Wrangler authentication...");
  if (!(await checkCloudflareLogin(env, cwd))) {
    if (!interactive) {
      throw new Error(
        "Not logged in to Cloudflare. Run relay deploy interactively or set CLOUDFLARE_API_TOKEN."
      );
    }
    logStep("Not logged in yet — launching `wrangler login` (follow the browser prompt)...");
    const loginRes = await runWrangler(["login"], { env, cwd });
    if (loginRes.code !== 0) {
      throw new Error(
        `wrangler login failed (exit ${loginRes.code}). If you are behind a local proxy, retry with --proxy http://127.0.0.1:7890.`
      );
    }
    if (!(await checkCloudflareLogin(env, cwd))) {
      throw new Error("Cloudflare login did not complete. Please verify your Cloudflare session and try again.");
    }
  }
  logStep("Cloudflare authenticated.");

  // Leave the normal workers.dev trigger enabled. Pinning RELAY_PUBLIC_ORIGIN
  // before the certificate is live would break both retries and fallback.
  const config = await fs.readFile(path.join(cwd, "wrangler.toml"), "utf8");
  const configuredName = config.split(/^\s*\[/m, 1)[0].match(/^\s*name\s*=\s*["']([a-z\d][a-z\d-]{0,62})["']/im)?.[1];
  const service = options.name ?? configuredName;
  if (!service) throw new Error("无法确认 Worker 名称，请用 --name 指定。");
  const publish = async (target) => {
    const args = [...deployArgs];
    if (target) {
      env.CLOUDFLARE_ACCOUNT_ID = target.accountId;
      if (!options.name) args.push("--name", service);
      args.push("--var", "RELAY_DEPLOYMENT_ID:" + target.deploymentId);
    }
    logStep(`Deploying Cloudflare Worker (wrangler ${args.join(" ")})...`);
    const deployRes = await runWrangler(args, { env, cwd, capture: true, stream: true });
    if (deployRes.code !== 0) {
      const hint = !env.HTTPS_PROXY && !env.HTTP_PROXY
        ? " (If network access requires a local proxy, retry with --proxy http://127.0.0.1:7890)"
        : "";
      throw new Error(`wrangler deploy failed with exit code ${deployRes.code}.${hint}`);
    }
    const output = `${deployRes.stdout}\n${deployRes.stderr}`;
    if (options.publicOrigin) return options.publicOrigin;
    return extractDeployedWorkerUrl(output, service);
  };

  // A brand-new Worker must exist before attaching a hostname or uploading secrets.
  const workerUrl = hostname === undefined ? await publish() : await deployWithDomain({
    hostname, service, accountId: env.CLOUDFLARE_ACCOUNT_ID, ask, log: logStep,
    connect: () => connectDomainApi(env, cwd), publish
  });
  if (workerUrl === null) {
    logStep("已取消后续操作，未更改密钥和 Studio 配置。");
    return 0;
  }
  const customBound = hostname !== undefined && workerUrl && !new URL(workerUrl).hostname.endsWith(".workers.dev");

  // 4. Configure required Worker secrets (RELAY_ADMIN_TOKEN & RELAY_ADMIN_PASSWORD)
  const rl = interactive ? createDeployPrompts() : undefined;
  let secretsOut;
  const newlySetSecrets = {};

  try {
    if (!options.noSecrets) {
      logStep("Checking configured Worker secrets...");
      const existingSecrets = await listRemoteSecrets(options, env, cwd);
      const missingSecrets = REQUIRED_RELAY_SECRETS.filter((name) => options.rotateSecrets || !existingSecrets.has(name));

      if (missingSecrets.length === 0) {
        logStep("RELAY_ADMIN_TOKEN and RELAY_ADMIN_PASSWORD are already configured (pass --rotate-secrets to replace them).");
      } else {
        for (const name of missingSecrets) {
          newlySetSecrets[name] = await resolveSecretValue(name, newlySetSecrets.RELAY_ADMIN_TOKEN, rl);
        }
        // Fail before rotating remote credentials if private delivery is unavailable.
        if (options.secretsOut) {
          if (path.relative(envPath, path.resolve(options.secretsOut)) === "") {
            throw new Error("--secrets-out must be separate from studio.env.");
          }
          secretsOut = (await savePrivateSecretsFile(options.secretsOut, newlySetSecrets)).path;
          logStep(`已保存待上传密钥至 ${secretsOut}，切勿提交到 Git。`);
        }
        for (const name of missingSecrets) {
          logStep(`Uploading secret ${name} to Cloudflare Worker...`);
          await putRemoteSecret(name, newlySetSecrets[name], options, env, cwd);
        }
      }
    }

    // Only offer a specific, confirmed Worker origin. Never associate secrets with a fallback URL from logs.
    const savedStudioCredentials = !secretsOut && await offerStudioCredentials(rl, workerUrl, newlySetSecrets);
    if (customBound && !Object.keys(newlySetSecrets).length && rl) {
      await offerStudioAddress(rl, workerUrl);
    }

    // 5. Optionally save RELAY_BASE_URL (+ RELAY_ADMIN_TOKEN if freshly set) into private studio.env
    let savedStudioEnv = false;
    const studioEnvUpdates = {
      ...(workerUrl ? { RELAY_BASE_URL: workerUrl } : {}),
      ...(workerUrl && newlySetSecrets.RELAY_ADMIN_TOKEN ? { RELAY_ADMIN_TOKEN: newlySetSecrets.RELAY_ADMIN_TOKEN } : {}),
      ...(options.proxy ? { HTTP_PROXY: options.proxy, HTTPS_PROXY: options.proxy } : {})
    };

    if (Object.keys(studioEnvUpdates).length > 0) {
      let shouldSave = options.saveStudioEnv;
      if (!shouldSave && interactive && !savedStudioCredentials && !customBound) {
        const keysLabel = Object.keys(studioEnvUpdates).join(", ");
        const answer = (
          await rl.question(`\n是否将 ${keysLabel} 写入本机私有文件 ${envPath}（供 Studio 自动加载，绝不写入 RELAY_ADMIN_PASSWORD）? [Y/n]: `)
        ).trim();
        shouldSave = answer === "" || /^y(?:es)?$/i.test(answer);
      }
      if (shouldSave) {
        try {
          await savePrivateStudioEnv(envPath, studioEnvUpdates);
          savedStudioEnv = true;
          logStep(`Saved private Studio env to ${envPath}`);
        } catch (error) {
          logStep(`Skipped saving studio.env: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }

    await printDeploySummary({
      workerUrl, disableConsole: options.disableConsole, newlySetSecrets,
      showSecrets: options.showSecrets, secretsOut, savedStudioCredentials, savedStudioEnv: savedStudioEnv ? envPath : undefined
    }, rl);
  } finally {
    rl?.close();
  }

  return 0;
}

const isDirectEntry =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectEntry) {
  main().then(
    (code) => {
      if (code !== 0) process.exit(code);
    },
    (error) => {
      process.stderr.write(`[RelayDeploy] Error: ${error instanceof Error ? error.message : String(error)}\n`);
      process.exit(typeof error?.exitCode === "number" && error.exitCode > 0 ? error.exitCode : 1);
    }
  );
}
