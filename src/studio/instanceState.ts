import fs from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { writePrivateFileAtomic } from "../control/bridgeController.js";
import { ensureSafeDirectory, isMissingFile, openRegularFile, readBoundedFile } from "../utils/safeFile.js";
import { canonicalizeSystemPath, resolveServiceStateRoot } from "../utils/serviceState.js";

export const STUDIO_INSTANCE_STATE_VERSION = 1;
const MAX_INSTANCE_STATE_BYTES = 8 * 1024;
const MAX_CONTROL_RESPONSE_BYTES = 16 * 1024;
const LOOPBACK_STUDIO_URL_RE = /^http:\/\/127\.0\.0\.1:\d{1,5}(?:\/auth\?ticket=[A-Za-z0-9_-]{16,128})?$/;

const StudioInstanceStateSchema = z.object({
  version: z.literal(STUDIO_INSTANCE_STATE_VERSION),
  instanceId: z.string().min(8).max(128),
  pid: z.number().int().positive(),
  port: z.number().int().min(1).max(65535),
  url: z.string().min(1).max(128),
  reopenSecret: z.string().min(16).max(256),
  startedAt: z.string().min(1).max(64),
  packageVersion: z.string().min(1).max(64),
  buildFingerprint: z.string().min(1).max(128).optional()
});

export type StudioInstanceState = z.infer<typeof StudioInstanceStateSchema>;

const TicketResponseSchema = z.object({
  ok: z.literal(true),
  instanceId: z.string().min(8).max(128),
  pid: z.number().int().positive(),
  port: z.number().int().min(1).max(65535),
  url: z.string().min(1).max(128),
  version: z.string().min(1).max(64),
  buildFingerprint: z.string().min(1).max(128).optional(),
  authUrl: z.string().min(1).max(512).optional(),
  expiresInMs: z.number().int().positive().optional()
});

const ShutdownResponseSchema = z.object({
  ok: z.literal(true),
  stopping: z.literal(true),
  pid: z.number().int().positive().optional(),
  port: z.number().int().min(1).max(65535).optional()
});

export type LiveStudioAttachResult = {
  state: StudioInstanceState;
  pid: number;
  port: number;
  url: string;
  version: string;
  buildFingerprint?: string;
  authUrl?: string;
  expiresInMs?: number;
};

export function studioInstanceStateDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(resolveServiceStateRoot(env), "studio");
}

export function studioInstanceFileName(port: number): string {
  return `studio-${port}.json`;
}

export function studioInstanceStatePath(port: number, stateDir = studioInstanceStateDir()): string {
  return path.join(canonicalizeSystemPath(path.resolve(stateDir)), studioInstanceFileName(port));
}

export function isSafeLoopbackStudioUrl(rawUrl: string): boolean {
  if (!LOOPBACK_STUDIO_URL_RE.test(rawUrl)) return false;
  try {
    const parsed = new URL(rawUrl);
    const port = Number(parsed.port);
    return (
      parsed.protocol === "http:" &&
      parsed.hostname === "127.0.0.1" &&
      Number.isInteger(port) &&
      port >= 1 &&
      port <= 65535 &&
      !parsed.username &&
      !parsed.password &&
      !parsed.hash
    );
  } catch {
    return false;
  }
}

export async function writeStudioInstanceState(
  state: StudioInstanceState,
  stateDir = studioInstanceStateDir()
): Promise<string> {
  const validated = StudioInstanceStateSchema.parse(state);
  const expectedUrl = `http://127.0.0.1:${validated.port}`;
  if (validated.url !== expectedUrl) {
    throw new Error(`Studio instance URL must match ${expectedUrl}`);
  }
  const targetDir = canonicalizeSystemPath(path.resolve(stateDir));
  await ensureSafeDirectory(targetDir, { privateOwner: true });
  const realDir = await fs.realpath(targetDir);
  if (process.platform !== "win32") {
    await fs.chmod(realDir, 0o700).catch(() => undefined);
  }
  const fileName = studioInstanceFileName(validated.port);
  await writePrivateFileAtomic(realDir, fileName, `${JSON.stringify(validated, null, 2)}\n`);
  return path.join(realDir, fileName);
}

export async function readStudioInstanceState(
  port: number,
  stateDir = studioInstanceStateDir()
): Promise<StudioInstanceState | undefined> {
  const filePath = studioInstanceStatePath(port, stateDir);
  let handle: fs.FileHandle;
  try {
    handle = await openRegularFile(filePath, { privateOwner: true, singleLink: true });
  } catch {
    return undefined;
  }
  try {
    const bytes = await readBoundedFile(handle, MAX_INSTANCE_STATE_BYTES + 1);
    if (bytes.length === 0 || bytes.length > MAX_INSTANCE_STATE_BYTES) return undefined;
    const parsed = StudioInstanceStateSchema.safeParse(JSON.parse(bytes.toString("utf8")));
    if (!parsed.success) return undefined;
    if (parsed.data.port !== port || parsed.data.url !== `http://127.0.0.1:${port}`) {
      return undefined;
    }
    return parsed.data;
  } catch {
    return undefined;
  } finally {
    await handle.close();
  }
}

export async function removeStudioInstanceState(
  port: number,
  expectedInstanceId?: string,
  stateDir = studioInstanceStateDir()
): Promise<void> {
  if (expectedInstanceId) {
    const current = await readStudioInstanceState(port, stateDir);
    if (current && current.instanceId !== expectedInstanceId) {
      return;
    }
  }
  const filePath = studioInstanceStatePath(port, stateDir);
  try {
    const stat = await fs.lstat(filePath);
    if (stat.isSymbolicLink() || !stat.isFile()) return;
    await fs.unlink(filePath);
  } catch (error) {
    if (!isMissingFile(error)) {
      // Best-effort cleanup on exit.
    }
  }
}

export async function listStudioInstanceStates(
  stateDir = studioInstanceStateDir(),
  preferredPort = 8766
): Promise<StudioInstanceState[]> {
  const resolvedDir = canonicalizeSystemPath(path.resolve(stateDir));
  let entries: string[];
  try {
    entries = await fs.readdir(resolvedDir);
  } catch {
    return [];
  }
  const ports: number[] = [];
  for (const name of entries) {
    const match = /^studio-(\d+)\.json$/.exec(name);
    if (!match) continue;
    const port = Number(match[1]);
    if (Number.isInteger(port) && port >= 1 && port <= 65535) {
      ports.push(port);
    }
  }
  ports.sort((a, b) => {
    if (a === preferredPort) return -1;
    if (b === preferredPort) return 1;
    return a - b;
  });
  const states: StudioInstanceState[] = [];
  for (const port of ports) {
    const state = await readStudioInstanceState(port, resolvedDir);
    if (state) states.push(state);
  }
  return states;
}

function postLoopbackControlJson(
  port: number,
  pathname: string,
  reopenSecret: string,
  payload: Record<string, unknown>,
  timeoutMs: number
): Promise<{ status: number; body?: unknown } | undefined> {
  return new Promise((resolve) => {
    const bodyText = JSON.stringify(payload);
    let settled = false;
    const done = (value: { status: number; body?: unknown } | undefined): void => {
      if (settled) return;
      settled = true;
      resolve(value);
    };

    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: pathname,
        method: "POST",
        headers: {
          Host: `127.0.0.1:${port}`,
          "Content-Type": "application/json",
          "Content-Length": String(Buffer.byteLength(bodyText, "utf8")),
          "X-Studio-Request": "1",
          "X-Studio-Reopen-Secret": reopenSecret,
          Connection: "close"
        },
        timeout: timeoutMs
      },
      (res) => {
        const chunks: Buffer[] = [];
        let totalBytes = 0;
        res.on("data", (chunk: Buffer) => {
          totalBytes += chunk.length;
          if (totalBytes <= MAX_CONTROL_RESPONSE_BYTES) {
            chunks.push(chunk);
          } else {
            res.destroy();
            done(undefined);
          }
        });
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let parsed: unknown;
          try {
            parsed = text ? JSON.parse(text) : undefined;
          } catch {
            parsed = undefined;
          }
          done({ status: res.statusCode ?? 0, body: parsed });
        });
        res.on("error", () => done(undefined));
      }
    );

    req.on("timeout", () => {
      req.destroy();
      done(undefined);
    });
    req.on("error", () => done(undefined));
    req.write(bodyText);
    req.end();
  });
}

export async function requestLiveStudioTicket(
  state: StudioInstanceState,
  options: { mintTicket?: boolean; timeoutMs?: number } = {}
): Promise<LiveStudioAttachResult | undefined> {
  const response = await postLoopbackControlJson(
    state.port,
    "/api/session/ticket",
    state.reopenSecret,
    {
      instanceId: state.instanceId,
      mintTicket: options.mintTicket ?? true
    },
    options.timeoutMs ?? 1500
  );
  if (!response || response.status !== 200) return undefined;
  const parsed = TicketResponseSchema.safeParse(response.body);
  if (!parsed.success) return undefined;
  if (parsed.data.instanceId !== state.instanceId || parsed.data.port !== state.port) {
    return undefined;
  }
  if (parsed.data.authUrl && !isSafeLoopbackStudioUrl(parsed.data.authUrl)) {
    return undefined;
  }
  return {
    state,
    pid: parsed.data.pid,
    port: parsed.data.port,
    url: parsed.data.url,
    version: parsed.data.version,
    buildFingerprint: parsed.data.buildFingerprint,
    authUrl: parsed.data.authUrl,
    expiresInMs: parsed.data.expiresInMs
  };
}

export async function requestLiveStudioShutdown(
  state: StudioInstanceState,
  options: { timeoutMs?: number } = {}
): Promise<boolean> {
  const response = await postLoopbackControlJson(
    state.port,
    "/api/studio/shutdown",
    state.reopenSecret,
    { instanceId: state.instanceId },
    options.timeoutMs ?? 2000
  );
  if (!response || (response.status !== 200 && response.status !== 202)) {
    return false;
  }
  return ShutdownResponseSchema.safeParse(response.body).success;
}

export function isLoopbackPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => {
      server.close(() => resolve(true));
    });
  });
}

export async function waitForLoopbackPortFree(port: number, timeoutMs = 5000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await isLoopbackPortFree(port)) return true;
    await delay(80);
  }
  return isLoopbackPortFree(port);
}

export async function findFallbackStudioPort(
  blockedPorts: Iterable<number>,
  startPort = 8767,
  maxPort = 8799
): Promise<number | undefined> {
  const blocked = new Set<number>(blockedPorts);
  for (let candidate = startPort; candidate <= maxPort; candidate += 1) {
    if (blocked.has(candidate)) continue;
    if (await isLoopbackPortFree(candidate)) {
      return candidate;
    }
  }
  return undefined;
}
