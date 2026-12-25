import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(SCRIPT_DIR, "..");

export const ALLOWED_STUDIO_ENV_KEYS = new Set([
  "RELAY_BASE_URL",
  "RELAY_ADMIN_TOKEN",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "REPOSPACE_STATE_DIR"
]);

const MAX_ENV_FILE_BYTES = 16 * 1024;

export function isSupportedNodeVersion(versionString = process.versions.node) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(versionString ?? "").trim());
  if (!match) return false;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  return (major === 22 && minor >= 18) || major === 24 || major === 26;
}

export function defaultStudioEnvPath(homeDir = os.homedir()) {
  return path.join(homeDir, ".repospace", "studio.env");
}

export function parseStudioEnvText(content) {
  const values = {};
  const ignoredKeys = [];
  for (const [index, rawLine] of content.split(/\r?\n/).entries()) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const withoutExport = trimmed.startsWith("export ") ? trimmed.slice(7).trim() : trimmed;
    const eqIndex = withoutExport.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = withoutExport.slice(0, eqIndex).trim();
    if (!/^[A-Z][A-Z0-9_]*$/.test(key)) continue;

    const rawValue = withoutExport.slice(eqIndex + 1).trim();
    const quoted = /^(["'])(.*?)\1\s*(?:#.*)?$/.exec(rawValue);
    const value = quoted ? quoted[2] : rawValue.split("#", 1)[0].trimEnd();
    if (value.includes("\0")) throw new Error(`NUL in ${key} on line ${index + 1}.`);

    if (!ALLOWED_STUDIO_ENV_KEYS.has(key)) {
      ignoredKeys.push(key);
      continue;
    }
    if (value !== "") {
      values[key] = value;
    }
  }
  return { values, ignoredKeys };
}

export async function loadPrivateStudioEnv(envFilePath, currentEnv = process.env, safeFileModulePath = path.join(REPO_ROOT, "dist", "utils", "safeFile.js")) {
  const resolvedPath = path.resolve(envFilePath);
  const safeFile = await import(pathToFileURL(safeFileModulePath).href);
  const handle = await safeFile.openRegularFile(resolvedPath, { privateOwner: true, singleLink: true });
  let text;
  try {
    const bytes = await safeFile.readBoundedFile(handle, MAX_ENV_FILE_BYTES + 1);
    if (bytes.length > MAX_ENV_FILE_BYTES) {
      throw new Error(`Private studio env file exceeds ${MAX_ENV_FILE_BYTES} bytes: ${resolvedPath}`);
    }
    text = bytes.toString("utf8");
  } finally {
    await handle.close();
  }

  const { values, ignoredKeys } = parseStudioEnvText(text);
  const applied = {};
  const loadedKeys = [];
  const relayKeys = ["RELAY_BASE_URL", "RELAY_ADMIN_TOKEN"];
  const shellDefinesRelay = relayKeys.some((key) => Object.hasOwn(currentEnv, key));
  for (const [key, value] of Object.entries(values)) {
    if (!Object.hasOwn(currentEnv, key) && !(shellDefinesRelay && relayKeys.includes(key))) {
      applied[key] = value;
      loadedKeys.push(key);
    }
  }
  return { env: applied, loadedKeys, ignoredKeys };
}

export function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "0ms";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function redactProxyUrl(raw) {
  try {
    const trimmed = String(raw ?? "").trim();
    if (!trimmed) return "";
    const normalized = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
    const url = new URL(normalized);
    if (!["http:", "https:", "socks:", "socks4:", "socks5:"].includes(url.protocol)) {
      return "[invalid-proxy-url]";
    }
    return url.username || url.password ? `${url.protocol}//***@${url.host}` : `${url.protocol}//${url.host}`;
  } catch {
    return "[invalid-proxy-url]";
  }
}
