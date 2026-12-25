import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { AgentPathsSchema, SafetyModeSchema, type AgentPaths } from "../config/config.js";
import {
  CliLaunchMetaSchema,
  ClientPresetSchema,
  ManagedBySchema,
  validPublicTransport,
  PUBLIC_TRANSPORT_ERROR,
  DEFAULT_MCP_PORT,
  REPO_ROOT,
  type CliDiscoveredProjectInput,
  type CliLaunchMeta,
  type ClientPreset,
  type ManagedBy,
  type RelayAuthMode,
  type SafetyMode,
  type TunnelMode,
  writePrivateFileAtomic
} from "../control/bridgeController.js";
import { acquireProcessLock } from "../utils/processLock.js";
import { ensureSafeDirectory, isMissingFile, openRegularFile, readBoundedFile } from "../utils/safeFile.js";
import { canonicalizeSystemPath } from "../utils/serviceState.js";
import { ensureWindowsStudioDirectory, WindowsAccessGrantError } from "../utils/windowsFiles.js";
import { normalizeRelayProxyUrl } from "../net/envProxy.js";
import { CLIENT_PRESET_SETTINGS, defaultClientOrigins, defaultsToOAuth } from "../control/clientPresetSettings.js";

const TunnelModeSchema = z.enum(["none", "local", "external", "cloudflare", "worker-relay"]);
const RelayAuthModeSchema = z.enum(["bearer", "oauth"]);
export const StudioAccessModeSchema = z.enum(["local-cli", "public", "gemini-superassistant"]);
export type StudioAccessMode = z.infer<typeof StudioAccessModeSchema>;

const MAX_REGISTRY_BYTES = 4 * 1024 * 1024;

const StudioProjectRecordSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().min(1).max(120),
  projectRoot: z.string().min(1).max(4096),
  port: z.number().int().min(1).max(65535),
  managedBy: ManagedBySchema.default("studio"),
  cliMeta: CliLaunchMetaSchema.optional(),
  clientPreset: ClientPresetSchema.default("gemini-superassistant"),
  safetyMode: SafetyModeSchema.default("read-only-strict"),
  handoffAgents: AgentPathsSchema.optional(),
  tunnel: TunnelModeSchema.default("none"),
  publicBaseUrl: z.string().optional(),
  relayBaseUrl: z.string().optional(),
  relayProxyUrl: z.string().optional(),
  relayConnectorId: z.string().optional(),
  relayAuthMode: RelayAuthModeSchema.optional(),
  toolProfile: z.enum(["full", "compact"]).default("compact"),
  toolResultMode: z.enum(["summary-only", "text-and-structured"]).default("text-and-structured"),
  sessionMode: z.enum(["stateful", "auto", "stateless"]).default("auto"),
  maxReadBytes: z.number().int().positive().max(16 * 1024 * 1024).default(65536),
  maxBatchReadBytes: z.number().int().positive().max(32 * 1024 * 1024).optional(),
  maxOutputBytes: z.number().int().positive().max(4 * 1024 * 1024).optional(),
  allowedOrigins: z.array(z.string().min(1)).max(50).default(defaultClientOrigins()),
  createdAt: z.string(),
  updatedAt: z.string()
}).refine(validPublicTransport, PUBLIC_TRANSPORT_ERROR);

const StudioRegistryFileSchema = z.object({
  version: z.literal(1),
  projects: z.array(StudioProjectRecordSchema)
});

export type StudioProjectRecord = z.infer<typeof StudioProjectRecordSchema>;

export type AddStudioProjectInput = {
  name?: string;
  projectRoot: string;
  port?: number;
  managedBy?: ManagedBy;
  cliMeta?: CliLaunchMeta;
  clientPreset?: ClientPreset;
  safetyMode?: SafetyMode;
  handoffAgents?: AgentPaths;
  tunnel?: TunnelMode;
  publicBaseUrl?: string;
  relayBaseUrl?: string;
  relayProxyUrl?: string;
  relayConnectorId?: string;
  relayAuthMode?: RelayAuthMode;
  toolProfile?: "full" | "compact";
  toolResultMode?: "summary-only" | "text-and-structured";
  sessionMode?: "stateful" | "auto" | "stateless";
  maxReadBytes?: number;
  maxBatchReadBytes?: number;
  maxOutputBytes?: number;
  allowedOrigins?: string[];
};

export type UpdateStudioProjectPatch = Partial<Omit<AddStudioProjectInput, "projectRoot">>;

export function defaultStudioRegistryDir(): string {
  return path.join(os.homedir(), ".repospace");
}

export function defaultStudioRegistryPath(): string {
  return path.join(defaultStudioRegistryDir(), "studio-projects.json");
}

async function canonicalProjectKey(projectRoot: string): Promise<string> {
  const resolved = path.resolve(projectRoot);
  const real = await fs.realpath(resolved).catch(() => resolved);
  return process.platform === "win32" ? real.toLowerCase() : real;
}

function presetDefaults(preset: ClientPreset, tunnel: TunnelMode = CLIENT_PRESET_SETTINGS[preset].tunnel) {
  return {
    ...CLIENT_PRESET_SETTINGS[preset],
    tunnel,
    relayAuthMode: tunnel === "worker-relay" ? (defaultsToOAuth(preset) ? "oauth" : "bearer") : undefined
  };
}

function sameStringArray(a: string[] | undefined, b: string[] | undefined): boolean {
  const left = a ?? [];
  const right = b ?? [];
  if (left.length !== right.length) return false;
  return left.every((value, index) => value === right[index]);
}

function sameCliProjectFields(current: StudioProjectRecord, next: StudioProjectRecord): boolean {
  return (
    current.managedBy === next.managedBy &&
    current.port === next.port &&
    current.clientPreset === next.clientPreset &&
    current.safetyMode === next.safetyMode &&
    current.tunnel === next.tunnel &&
    current.publicBaseUrl === next.publicBaseUrl &&
    current.relayBaseUrl === next.relayBaseUrl &&
    current.relayProxyUrl === next.relayProxyUrl &&
    current.relayConnectorId === next.relayConnectorId &&
    current.relayAuthMode === next.relayAuthMode &&
    current.toolProfile === next.toolProfile &&
    current.toolResultMode === next.toolResultMode &&
    current.sessionMode === next.sessionMode &&
    current.maxReadBytes === next.maxReadBytes &&
    current.maxBatchReadBytes === next.maxBatchReadBytes &&
    current.maxOutputBytes === next.maxOutputBytes &&
    sameStringArray(current.allowedOrigins, next.allowedOrigins) &&
    JSON.stringify(current.handoffAgents ?? null) === JSON.stringify(next.handoffAgents ?? null) &&
    JSON.stringify(current.cliMeta ?? null) === JSON.stringify(next.cliMeta ?? null)
  );
}

export class StudioProjectRegistry {
  private readonly registryPath: string;
  private readonly registryDir: string;
  private readonly registryFileName: string;
  private lock: Promise<void> = Promise.resolve();

  constructor(registryPath = defaultStudioRegistryPath()) {
    this.registryPath = canonicalizeSystemPath(path.resolve(registryPath));
    this.registryDir = path.dirname(this.registryPath);
    this.registryFileName = path.basename(this.registryPath);
  }

  getDirectory(): string {
    return this.registryDir;
  }

  private async runExclusive<T>(fn: () => Promise<T>, options: { crossProcess?: boolean } = {}): Promise<T> {
    const previous = this.lock;
    let release!: () => void;
    this.lock = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous.catch(() => undefined);
    let releaseFileLock: (() => void) | undefined;
    try {
      if (options.crossProcess) {
        const realDir = await this.ensureRegistryDir();
        const lockKey = createHash("sha256").update(path.join(realDir, this.registryFileName)).digest("hex").slice(0, 16);
        releaseFileLock = await acquireProcessLock(path.join(realDir, "locks", `registry-${lockKey}.sqlite`), 15_000);
      }
      return await fn();
    } finally {
      try {
        releaseFileLock?.();
      } finally {
        release();
      }
    }
  }

  private isDefaultWindowsRegistry(): boolean {
    return process.platform === "win32" && this.registryPath === defaultStudioRegistryPath();
  }

  async ensureRegistryDir(): Promise<string> {
    const targetDir = canonicalizeSystemPath(this.registryDir);
    if (this.isDefaultWindowsRegistry()) {
      ensureWindowsStudioDirectory();
    } else {
      await ensureSafeDirectory(targetDir, { privateOwner: true });
    }
    const stat = await fs.lstat(targetDir);
    if (
      stat.isSymbolicLink() ||
      !stat.isDirectory() ||
      (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o022) !== 0))
    ) {
      throw new Error(`Refusing to use symlinked or unsafe Studio registry path: ${this.registryDir}`);
    }
    const realDir = await fs.realpath(targetDir);
    if (realDir !== targetDir) {
      throw new Error(`Refusing to use symlinked Studio registry path: ${this.registryDir}`);
    }
    if (process.platform !== "win32") {
      await fs.chmod(realDir, 0o700).catch(() => undefined);
    }
    return realDir;
  }

  private async readFileStateUnlocked(options: { failOnCorrupt?: boolean } = {}): Promise<{
    initialized: boolean;
    projects: StudioProjectRecord[];
  }> {
    let handle: fs.FileHandle;
    const open = () => openRegularFile(this.registryPath, { privateOwner: true, singleLink: true });
    try {
      handle = await open().catch(error => {
        // A tool may have added a grant since startup. Retry the directory once,
        // never a file-specific grant or an unsafe ancestor.
        if (!(error instanceof WindowsAccessGrantError) || error.file !== this.registryDir || !this.isDefaultWindowsRegistry()) {
          throw error;
        }
        ensureWindowsStudioDirectory();
        return open();
      });
    } catch (error) {
      if (isMissingFile(error)) {
        return { initialized: false, projects: [] };
      }
      if (options.failOnCorrupt || error instanceof WindowsAccessGrantError) throw error;
      return { initialized: false, projects: [] };
    }
    try {
      const stat = await handle.stat();
      if (stat.size > MAX_REGISTRY_BYTES) {
        if (options.failOnCorrupt) throw new Error("Studio project registry exceeds size limit.");
        return { initialized: false, projects: [] };
      }
      const bytes = await readBoundedFile(handle, stat.size + 1);
      if (bytes.length !== stat.size) {
        if (options.failOnCorrupt) throw new Error("Studio project registry changed during read.");
        return { initialized: false, projects: [] };
      }
      const raw = JSON.parse(bytes.toString("utf8")) as unknown;
      const parsed = StudioRegistryFileSchema.safeParse(raw);
      if (!parsed.success) {
        if (options.failOnCorrupt) throw new Error("Studio project registry has an invalid schema.");
        return { initialized: false, projects: [] };
      }
      return { initialized: true, projects: parsed.data.projects };
    } catch (error) {
      if (options.failOnCorrupt) throw error;
      return { initialized: false, projects: [] };
    } finally {
      await handle.close();
    }
  }

  private async readUnlocked(options: { failOnCorrupt?: boolean } = {}): Promise<StudioProjectRecord[]> {
    return (await this.readFileStateUnlocked(options)).projects;
  }

  private async writeUnlocked(projects: StudioProjectRecord[]): Promise<void> {
    const realDir = await this.ensureRegistryDir();
    const payload = JSON.stringify({ version: 1, projects }, null, 2);
    if (Buffer.byteLength(payload) + 1 > MAX_REGISTRY_BYTES) {
      throw new Error("Studio project registry exceeds size limit.");
    }
    await writePrivateFileAtomic(realDir, this.registryFileName, `${payload}\n`);
  }

  async createSampleCopy(): Promise<string> {
    const samples = path.join(await this.ensureRegistryDir(), "samples");
    await fs.mkdir(samples, { recursive: true, mode: 0o700 });
    if (!(await fs.lstat(samples)).isDirectory()) {
      throw new Error("示例目录必须是本地文件夹，不能使用符号链接。");
    }
    // Copy only the shipped fixture, never local changes such as .env or runtime state.
    const source = path.join(await fs.realpath(REPO_ROOT), "examples", "first-project", "note.txt");
    const handle = await openRegularFile(source, { singleLink: true });
    const contents = await handle.readFile().finally(() => handle.close());
    const copy = await fs.mkdtemp(path.join(samples, "first-project-"));
    try {
      await fs.writeFile(path.join(copy, "note.txt"), contents, { mode: 0o600, flag: "wx" });
      return copy;
    } catch (error) {
      await fs.rm(copy, { recursive: true, force: true });
      throw error;
    }
  }

  async listOrSeed(defaultProjectRoot: string | undefined, studioPort: number): Promise<StudioProjectRecord[]> {
    if (!defaultProjectRoot) {
      return this.runExclusive(() => this.readUnlocked());
    }
    return this.runExclusive(
      async () => {
        const { initialized, projects } = await this.readFileStateUnlocked({ failOnCorrupt: true });
        if (initialized) return projects;

        const resolved = path.resolve(defaultProjectRoot);
        const stat = await fs.stat(resolved).catch(() => undefined);
        if (!stat?.isDirectory()) return [];

        const now = new Date().toISOString();
        const port = await allocateAvailablePort([], studioPort);
        const seeded: StudioProjectRecord = {
          id: `proj_${randomBytes(6).toString("hex")}`,
          name: path.basename(resolved) || "workspace",
          projectRoot: resolved,
          port,
          managedBy: "studio",
          clientPreset: "gemini-superassistant",
          safetyMode: "read-only-strict",
          ...CLIENT_PRESET_SETTINGS["gemini-superassistant"],
          allowedOrigins: defaultClientOrigins(),
          createdAt: now,
          updatedAt: now
        };
        await this.writeUnlocked([seeded]);
        return [seeded];
      },
      { crossProcess: true }
    );
  }

  async list(): Promise<StudioProjectRecord[]> {
    return this.runExclusive(() => this.readUnlocked());
  }

  async findById(id: string): Promise<StudioProjectRecord | undefined> {
    const all = await this.list();
    return all.find((item) => item.id === id);
  }

  async findByRoot(projectRoot: string): Promise<StudioProjectRecord | undefined> {
    const targetKey = await canonicalProjectKey(projectRoot);
    const all = await this.list();
    for (const item of all) {
      if ((await canonicalProjectKey(item.projectRoot)) === targetKey) {
        return item;
      }
    }
    return undefined;
  }

  async add(input: AddStudioProjectInput, studioPort: number): Promise<StudioProjectRecord> {
    return this.runExclusive(
      async () => {
        const resolvedRoot = path.resolve(input.projectRoot.trim());
        const stat = await fs.stat(resolvedRoot).catch(() => undefined);
        if (!stat?.isDirectory()) {
          throw new Error(`项目目录不存在或不是有效文件夹：${resolvedRoot}`);
        }
        const targetKey = await canonicalProjectKey(resolvedRoot);
        const projects = await this.readUnlocked({ failOnCorrupt: true });
        for (const existing of projects) {
          if ((await canonicalProjectKey(existing.projectRoot)) === targetKey) {
            throw new Error(`该项目目录已在工作台中（${existing.name}），请直接从左侧列表选择。`);
          }
        }

        const usedPorts = projects.map((item) => item.port);
        const requestedPort = input.port ?? (await allocateAvailablePort(usedPorts, studioPort));
        if (requestedPort === studioPort) {
          throw new Error(`端口 ${requestedPort} 与 Local Setup Studio 控制面端口冲突，请选择其他端口。`);
        }

        const preset = input.clientPreset ?? "gemini-superassistant";
        const settings = presetDefaults(preset, input.tunnel);
        const now = new Date().toISOString();
        const record: StudioProjectRecord = StudioProjectRecordSchema.parse({
          id: `proj_${randomBytes(6).toString("hex")}`,
          name: input.name?.trim() || path.basename(resolvedRoot) || "project",
          projectRoot: resolvedRoot,
          port: requestedPort,
          managedBy: input.managedBy ?? "studio",
          ...(input.cliMeta ? { cliMeta: input.cliMeta } : {}),
          clientPreset: preset,
          safetyMode: input.safetyMode ?? "read-only-strict",
          handoffAgents: input.handoffAgents,
          tunnel: settings.tunnel,
          publicBaseUrl: input.publicBaseUrl?.trim() || undefined,
          relayBaseUrl: input.relayBaseUrl?.trim() || undefined,
          relayProxyUrl: input.relayProxyUrl?.trim() ? normalizeRelayProxyUrl(input.relayProxyUrl) : undefined,
          relayConnectorId: input.relayConnectorId?.trim() || undefined,
          relayAuthMode: input.relayAuthMode ?? settings.relayAuthMode,
          toolProfile: input.toolProfile ?? settings.toolProfile,
          toolResultMode: input.toolResultMode ?? settings.toolResultMode,
          sessionMode: input.sessionMode ?? settings.sessionMode,
          maxReadBytes: input.maxReadBytes ?? settings.maxReadBytes,
          maxBatchReadBytes: input.maxBatchReadBytes ?? settings.maxBatchReadBytes,
          maxOutputBytes: input.maxOutputBytes ?? settings.maxOutputBytes,
          allowedOrigins: input.allowedOrigins && input.allowedOrigins.length > 0
            ? input.allowedOrigins
            : defaultClientOrigins(preset),
          createdAt: now,
          updatedAt: now
        });

        await this.writeUnlocked([...projects, record]);
        return record;
      },
      { crossProcess: true }
    );
  }

  async update(id: string, patch: UpdateStudioProjectPatch, studioPort: number): Promise<StudioProjectRecord> {
    return this.runExclusive(
      async () => {
        const projects = await this.readUnlocked({ failOnCorrupt: true });
        const index = projects.findIndex((item) => item.id === id);
        if (index < 0) {
          throw new Error(`未找到项目（id: ${id}）。`);
        }
        const current = projects[index];
        if (patch.port !== undefined && patch.port === studioPort) {
          throw new Error(`端口 ${patch.port} 与 Studio 控制面冲突，请使用其他端口。`);
        }
        const definedPatch = Object.fromEntries(
          Object.entries(patch).filter(([, value]) => value !== undefined)
        ) as UpdateStudioProjectPatch;
        const updated: StudioProjectRecord = StudioProjectRecordSchema.parse({
          ...current,
          ...(patch.clientPreset && patch.clientPreset !== current.clientPreset
            ? presetDefaults(patch.clientPreset, patch.tunnel)
            : {}),
          ...definedPatch,
          name: definedPatch.name !== undefined ? definedPatch.name.trim() || current.name : current.name,
          publicBaseUrl:
            definedPatch.publicBaseUrl !== undefined ? definedPatch.publicBaseUrl.trim() || undefined : current.publicBaseUrl,
          relayBaseUrl:
            definedPatch.relayBaseUrl !== undefined ? definedPatch.relayBaseUrl.trim() || undefined : current.relayBaseUrl,
          relayProxyUrl:
            definedPatch.relayProxyUrl !== undefined
              ? definedPatch.relayProxyUrl.trim()
                ? normalizeRelayProxyUrl(definedPatch.relayProxyUrl)
                : undefined
              : current.relayProxyUrl,
          relayConnectorId:
            definedPatch.relayConnectorId !== undefined
              ? definedPatch.relayConnectorId.trim() || undefined
              : current.relayConnectorId,
          updatedAt: new Date().toISOString()
        });
        const next = [...projects];
        next[index] = updated;
        await this.writeUnlocked(next);
        return updated;
      },
      { crossProcess: true }
    );
  }

  async convertToStudioMode(
    id: string,
    targetMode: StudioAccessMode,
    studioPort: number
  ): Promise<StudioProjectRecord> {
    return this.runExclusive(
      async () => {
        const projects = await this.readUnlocked({ failOnCorrupt: true });
        const index = projects.findIndex((item) => item.id === id);
        if (index < 0) {
          throw new Error(`未找到项目（id: ${id}）。`);
        }
        const current = projects[index];
        const settings = CLIENT_PRESET_SETTINGS[targetMode];
        const isPublic = targetMode === "public";
        const usedPorts = projects.filter((item) => item.id !== id).map((item) => item.port);
        const port = current.port === studioPort ? await allocateAvailablePort(usedPorts, studioPort) : current.port;
        const currentIsDefaultOrigins = sameStringArray(
          current.allowedOrigins,
          defaultClientOrigins(current.clientPreset)
        );
        const allowedOrigins =
          current.allowedOrigins.length === 0 || currentIsDefaultOrigins
            ? defaultClientOrigins(targetMode)
            : current.allowedOrigins;
        const updated: StudioProjectRecord = StudioProjectRecordSchema.parse({
          id: current.id,
          name: current.name,
          projectRoot: current.projectRoot,
          port,
          managedBy: "studio",
          clientPreset: targetMode,
          safetyMode: current.safetyMode,
          ...(current.handoffAgents ? { handoffAgents: current.handoffAgents } : {}),
          tunnel: isPublic ? "worker-relay" : "none",
          publicBaseUrl: undefined,
          relayBaseUrl: isPublic ? current.relayBaseUrl : undefined,
          relayProxyUrl: isPublic ? current.relayProxyUrl : undefined,
          relayConnectorId: isPublic ? current.relayConnectorId : undefined,
          relayAuthMode: isPublic ? "oauth" : undefined,
          toolProfile: settings.toolProfile,
          toolResultMode: settings.toolResultMode,
          sessionMode: settings.sessionMode,
          maxReadBytes: settings.maxReadBytes,
          maxBatchReadBytes: settings.maxBatchReadBytes,
          maxOutputBytes: settings.maxOutputBytes,
          allowedOrigins,
          createdAt: current.createdAt,
          updatedAt: new Date().toISOString()
        });
        const next = [...projects];
        next[index] = updated;
        await this.writeUnlocked(next);
        return updated;
      },
      { crossProcess: true }
    );
  }

  async registerCliProject(input: CliDiscoveredProjectInput): Promise<{
    action: "added" | "updated" | "preserved-studio";
    record: StudioProjectRecord;
  }> {
    return this.runExclusive(
      async () => {
        const resolvedRoot = path.resolve(input.projectRoot.trim());
        const stat = await fs.stat(resolvedRoot).catch(() => undefined);
        if (!stat?.isDirectory()) {
          throw new Error(`项目目录不存在或不是有效文件夹：${resolvedRoot}`);
        }
        const realRoot = await fs.realpath(resolvedRoot).catch(() => resolvedRoot);
        const targetKey = process.platform === "win32" ? realRoot.toLowerCase() : realRoot;
        const projects = await this.readUnlocked({ failOnCorrupt: true });
        let existingIndex = -1;
        for (let idx = 0; idx < projects.length; idx += 1) {
          if ((await canonicalProjectKey(projects[idx].projectRoot)) === targetKey) {
            existingIndex = idx;
            break;
          }
        }
        const now = new Date().toISOString();
        if (existingIndex >= 0) {
          const current = projects[existingIndex];
          // Never overwrite an existing Studio-managed project record.
          if (current.managedBy !== "cli") {
            return { action: "preserved-studio", record: current };
          }
          const candidate: StudioProjectRecord = StudioProjectRecordSchema.parse({
            ...current,
            managedBy: "cli",
            cliMeta: input.cliMeta,
            port: input.port,
            clientPreset: input.clientPreset,
            safetyMode: input.safetyMode,
            handoffAgents: input.handoffAgents,
            tunnel: input.tunnel,
            publicBaseUrl: input.tunnel === "external" ? input.publicBaseUrl?.trim() || undefined : undefined,
            relayBaseUrl: input.tunnel === "worker-relay" ? input.relayBaseUrl?.trim() || undefined : undefined,
            relayProxyUrl:
              input.tunnel === "worker-relay" && input.relayProxyUrl?.trim()
                ? normalizeRelayProxyUrl(input.relayProxyUrl)
                : undefined,
            relayConnectorId: input.tunnel === "worker-relay" ? input.relayConnectorId?.trim() || undefined : undefined,
            relayAuthMode: input.tunnel === "worker-relay" ? input.relayAuthMode : undefined,
            toolProfile: input.toolProfile,
            toolResultMode: input.toolResultMode,
            sessionMode: input.sessionMode,
            maxReadBytes: input.maxReadBytes,
            maxBatchReadBytes: input.maxBatchReadBytes,
            maxOutputBytes: input.maxOutputBytes,
            allowedOrigins: input.allowedOrigins,
            updatedAt: now
          });
          if (sameCliProjectFields(current, candidate)) {
            return { action: "updated", record: current };
          }
          const next = [...projects];
          next[existingIndex] = candidate;
          await this.writeUnlocked(next);
          return { action: "updated", record: candidate };
        }

        const record: StudioProjectRecord = StudioProjectRecordSchema.parse({
          id: `proj_${randomBytes(6).toString("hex")}`,
          name: path.basename(realRoot) || "project",
          projectRoot: realRoot,
          port: input.port,
          managedBy: "cli",
          cliMeta: input.cliMeta,
          clientPreset: input.clientPreset,
          safetyMode: input.safetyMode,
          handoffAgents: input.handoffAgents,
          tunnel: input.tunnel,
          publicBaseUrl: input.tunnel === "external" ? input.publicBaseUrl?.trim() || undefined : undefined,
          relayBaseUrl: input.tunnel === "worker-relay" ? input.relayBaseUrl?.trim() || undefined : undefined,
          relayProxyUrl:
            input.tunnel === "worker-relay" && input.relayProxyUrl?.trim()
              ? normalizeRelayProxyUrl(input.relayProxyUrl)
              : undefined,
          relayConnectorId: input.tunnel === "worker-relay" ? input.relayConnectorId?.trim() || undefined : undefined,
          relayAuthMode: input.tunnel === "worker-relay" ? input.relayAuthMode : undefined,
          toolProfile: input.toolProfile,
          toolResultMode: input.toolResultMode,
          sessionMode: input.sessionMode,
          maxReadBytes: input.maxReadBytes,
          maxBatchReadBytes: input.maxBatchReadBytes,
          maxOutputBytes: input.maxOutputBytes,
          allowedOrigins: input.allowedOrigins,
          createdAt: now,
          updatedAt: now
        });
        await this.writeUnlocked([...projects, record]);
        return { action: "added", record };
      },
      { crossProcess: true }
    );
  }

  async upsertByRoot(input: AddStudioProjectInput, studioPort: number): Promise<StudioProjectRecord> {
    return this.runExclusive(
      async () => {
        const resolvedRoot = path.resolve(input.projectRoot.trim());
        const targetKey = await canonicalProjectKey(resolvedRoot);
        const projects = await this.readUnlocked({ failOnCorrupt: true });
        let existingIndex = -1;
        for (let idx = 0; idx < projects.length; idx += 1) {
          if ((await canonicalProjectKey(projects[idx].projectRoot)) === targetKey) {
            existingIndex = idx;
            break;
          }
        }
        const now = new Date().toISOString();
        if (existingIndex >= 0) {
          const current = projects[existingIndex];
          const updated: StudioProjectRecord = StudioProjectRecordSchema.parse({
            ...current,
            ...(input.clientPreset && input.clientPreset !== current.clientPreset
              ? presetDefaults(input.clientPreset, input.tunnel)
              : {}),
            ...(input.name ? { name: input.name.trim() || current.name } : {}),
            ...(input.port !== undefined && input.port !== studioPort ? { port: input.port } : {}),
            ...(input.managedBy !== undefined ? { managedBy: input.managedBy } : {}),
            ...(input.cliMeta !== undefined ? { cliMeta: input.cliMeta } : {}),
            ...(input.clientPreset ? { clientPreset: input.clientPreset } : {}),
            ...(input.safetyMode ? { safetyMode: input.safetyMode } : {}),
            ...(input.handoffAgents !== undefined ? { handoffAgents: input.handoffAgents } : {}),
            ...(input.tunnel ? { tunnel: input.tunnel } : {}),
            ...(input.publicBaseUrl !== undefined ? { publicBaseUrl: input.publicBaseUrl.trim() || undefined } : {}),
            ...(input.relayBaseUrl !== undefined ? { relayBaseUrl: input.relayBaseUrl.trim() || undefined } : {}),
            ...(input.relayProxyUrl !== undefined
              ? { relayProxyUrl: input.relayProxyUrl.trim() ? normalizeRelayProxyUrl(input.relayProxyUrl) : undefined }
              : {}),
            ...(input.relayConnectorId !== undefined ? { relayConnectorId: input.relayConnectorId.trim() || undefined } : {}),
            ...(input.relayAuthMode !== undefined ? { relayAuthMode: input.relayAuthMode } : {}),
            ...(input.toolProfile ? { toolProfile: input.toolProfile } : {}),
            ...(input.toolResultMode ? { toolResultMode: input.toolResultMode } : {}),
            ...(input.sessionMode ? { sessionMode: input.sessionMode } : {}),
            ...(input.maxReadBytes !== undefined ? { maxReadBytes: input.maxReadBytes } : {}),
            ...(input.maxBatchReadBytes !== undefined ? { maxBatchReadBytes: input.maxBatchReadBytes } : {}),
            ...(input.maxOutputBytes !== undefined ? { maxOutputBytes: input.maxOutputBytes } : {}),
            ...(input.allowedOrigins && input.allowedOrigins.length > 0 ? { allowedOrigins: input.allowedOrigins } : {}),
            updatedAt: now
          });
          const next = [...projects];
          next[existingIndex] = updated;
          await this.writeUnlocked(next);
          return updated;
        }

        const usedPorts = projects.map((item) => item.port);
        const port = input.port && input.port !== studioPort
          ? input.port
          : await allocateAvailablePort(usedPorts, studioPort);
        const preset = input.clientPreset ?? "gemini-superassistant";
        const settings = presetDefaults(preset, input.tunnel);
        const record: StudioProjectRecord = StudioProjectRecordSchema.parse({
          id: `proj_${randomBytes(6).toString("hex")}`,
          name: input.name?.trim() || path.basename(resolvedRoot) || "project",
          projectRoot: resolvedRoot,
          port,
          managedBy: input.managedBy ?? "studio",
          ...(input.cliMeta ? { cliMeta: input.cliMeta } : {}),
          clientPreset: preset,
          safetyMode: input.safetyMode ?? "read-only-strict",
          handoffAgents: input.handoffAgents,
          tunnel: settings.tunnel,
          publicBaseUrl: input.publicBaseUrl?.trim() || undefined,
          relayBaseUrl: input.relayBaseUrl?.trim() || undefined,
          relayProxyUrl: input.relayProxyUrl?.trim() ? normalizeRelayProxyUrl(input.relayProxyUrl) : undefined,
          relayConnectorId: input.relayConnectorId?.trim() || undefined,
          relayAuthMode: input.relayAuthMode ?? settings.relayAuthMode,
          toolProfile: input.toolProfile ?? settings.toolProfile,
          toolResultMode: input.toolResultMode ?? settings.toolResultMode,
          sessionMode: input.sessionMode ?? settings.sessionMode,
          maxReadBytes: input.maxReadBytes ?? settings.maxReadBytes,
          maxBatchReadBytes: input.maxBatchReadBytes ?? settings.maxBatchReadBytes,
          maxOutputBytes: input.maxOutputBytes ?? settings.maxOutputBytes,
          allowedOrigins: input.allowedOrigins && input.allowedOrigins.length > 0
            ? input.allowedOrigins
            : defaultClientOrigins(preset),
          createdAt: now,
          updatedAt: now
        });
        await this.writeUnlocked([...projects, record]);
        return record;
      },
      { crossProcess: true }
    );
  }

  async remove(id: string): Promise<StudioProjectRecord> {
    return this.runExclusive(
      async () => {
        const projects = await this.readUnlocked({ failOnCorrupt: true });
        const index = projects.findIndex((item) => item.id === id);
        if (index < 0) {
          throw new Error(`未找到项目（id: ${id}）。`);
        }
        const [removed] = projects.splice(index, 1);
        await this.writeUnlocked(projects);
        return removed;
      },
      { crossProcess: true }
    );
  }

  async suggestNextPort(studioPort: number): Promise<number> {
    const projects = await this.list();
    return allocateAvailablePort(projects.map((item) => item.port), studioPort);
  }
}

export async function allocateAvailablePort(usedPorts: number[], studioPort: number): Promise<number> {
  const blocked = new Set<number>([...usedPorts, studioPort]);
  for (let candidate = DEFAULT_MCP_PORT; candidate < DEFAULT_MCP_PORT + 200; candidate += 1) {
    if (blocked.has(candidate)) continue;
    if (await isLoopbackPortFree(candidate)) {
      return candidate;
    }
  }
  return DEFAULT_MCP_PORT;
}

function isLoopbackPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => {
      server.close(() => resolve(true));
    });
  });
}
