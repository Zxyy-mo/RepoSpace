import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { WorkspaceEditService } from "../workspaceEdit/service.js";
import { PolicyError, StructuredToolError } from "../policy/errors.js";
import { AgentPathsSchema, SafetyModeSchema } from "../config/config.js";
import {
  awaitingLocalApproval,
  cancelCodexTask,
  scanCodexTasks,
  LocalPermissionDecision,
  readApprovalPolicy,
  readCodexTask,
  updateTaskPermission,
  writeApprovalPolicy,
  type CodexTask
} from "../codexHandoff/taskStore.js";
import { isMissingFile } from "../utils/safeFile.js";
import { REPOSPACE_VERSION } from "../version.js";
import { detectLocalSystemProxy } from "../net/envProxy.js";
import { discoverLocalAgents } from "../codexHandoff/agentDiscovery.js";
import { listWorkerHeartbeats } from "../codexHandoff/workerHeartbeat.js";
import {
  ClientPresetSchema,
  DEFAULT_MCP_PORT,
  MissingRelayAdminTokenError,
  RejectedRelayAdminTokenError,
  REPO_ROOT,
  commandExists,
  createRelayStaticOAuthClient,
  deleteRelayStaticOAuthClient,
  discoverRunningCliBridgesInDefaultStateDir,
  ensureSafeStateDir,
  getBridgeStatus,
  getEnvTrustedRelayBaseUrl,
  getRelayConnectorOAuthStatus,
  inspectEnvironment,
  readRecentAuditEntries,
  readRuntimeConfigIfExists,
  resolveStatePaths,
  restartBridge,
  revokeRelayOAuthGrant,
  rotateBridge,
  stopBridge,
  writePrivateFileAtomic,
  type BridgeStartOptions,
  type SafetyMode
} from "../control/bridgeController.js";
import {
  generateClientSnippets,
  generateMultiProjectSuperAssistantConfig,
  superAssistantProxyCommand,
  type MultiProjectSnippetEntry
} from "../control/clientSnippets.js";
import {
  StudioAccessModeSchema,
  StudioProjectRegistry,
  defaultStudioRegistryPath,
  type StudioProjectRecord
} from "./projectRegistry.js";
import { isCustomServiceStateRoot, resolveServiceStateRoot } from "../utils/serviceState.js";
import {
  removeStudioInstanceState,
  studioInstanceStateDir,
  writeStudioInstanceState
} from "./instanceState.js";
import { CLIENT_PRESET_SETTINGS, isValidExactHttpsRedirectUri, MAX_STATIC_REDIRECT_URIS } from "../control/clientPresetSettings.js";
import { canExportToExtension, isStaticBearerToken } from "../control/exportPolicy.js";
import { secretEquals } from "../utils/secretEquals.js";
import { TaskNotifications } from "./taskNotifications.js";
import { readJsonRequestBody, RequestBodyError } from "../server/requestBody.js";
import { WorkerCredentialRequest, editWorkerCredentials, workerSecret } from "./workerCredentials.js";
import { WorkspaceGateway } from "./workspaceGateway.js";
import { CredentialRequest, WorkspaceRequest } from "./workspaceSettings.js";

const execFileAsync = promisify(execFile);

export const DEFAULT_STUDIO_PORT = 8766;
const STUDIO_COOKIE_NAME = "repospace_studio_session";
const MAX_STUDIO_BODY_BYTES = 256 * 1024;
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
export const STUDIO_LOGIN_TICKET_TTL_MS = 5 * 60 * 1000;
const MAX_ACTIVE_LOGIN_TICKETS = 8;
const LOGIN_FAILURE_LIMIT = 5;
const LOGIN_LOCKOUT_MS = 60 * 1000;

export type StudioServerOptions = {
  port?: number;
  defaultProjectRoot?: string;
  staticDir?: string;
  bootstrapToken?: string;
  runtimeEntry?: string;
  trustedRelayBaseUrls?: string[];
  registryPath?: string;
  discoverCliProjects?: boolean;
  instanceStateDir?: string | false;
  buildFingerprint?: string;
  onShutdownRequested?: () => void;
};

export type RunningStudioServer = {
  port: number;
  url: string;
  authUrl: string;
  bootstrapToken: string;
  instanceId?: string;
  reopenSecret?: string;
  buildFingerprint?: string;
  close(): Promise<void>;
};

const LoginSchema = z.object({
  token: z.string().min(1).max(512)
});

const StudioReopenRequestSchema = z.object({
  instanceId: z.string().min(1).max(128),
  mintTicket: z.boolean().optional()
});

const StudioShutdownRequestSchema = z.object({
  instanceId: z.string().min(1).max(128)
});

const ProjectRootSchema = z.object({
  projectRoot: z.string().min(1).max(4096),
  includeSecrets: z.boolean().optional()
});

const ScanAgentsSchema = z.object({
  projectRoot: z.string().min(1).max(4096).optional()
});

const BridgeStartRequestSchema = z.object({
  expectedProjectUpdatedAt: z.string().max(64).optional(),
  handoffAgents: AgentPathsSchema.optional(),
  projectRoot: z.string().min(1).max(4096),
  clientPreset: ClientPresetSchema.optional(),
  safetyMode: SafetyModeSchema.optional(),
  tunnel: z.enum(["none", "local", "external", "cloudflare", "worker-relay"]).optional(),
  port: z.number().int().min(1).max(65535).optional(),
  publicBaseUrl: z.string().url().optional().or(z.literal("")),
  relayBaseUrl: z.string().url().optional().or(z.literal("")),
  relayProxyUrl: z.string().max(1024).optional(),
  relayConnectorId: z.string().max(128).optional(),
  relayAuthMode: z.enum(["bearer", "oauth"]).optional(),
  relayAdminToken: z.string().max(512).optional(),
  approveRelayBaseUrl: z.boolean().optional(),
  sessionMode: z.enum(["stateful", "auto", "stateless"]).optional(),
  toolProfile: z.enum(["full", "compact"]).optional(),
  toolResultMode: z.enum(["summary-only", "text-and-structured"]).optional(),
  maxReadBytes: z.number().int().positive().max(16 * 1024 * 1024).optional(),
  maxBatchReadBytes: z.number().int().positive().max(32 * 1024 * 1024).optional(),
  maxOutputBytes: z.number().int().positive().max(4 * 1024 * 1024).optional(),
  allowedOrigins: z.array(z.string().min(1)).max(50).optional(),
  allowedHosts: z.array(z.string().min(1)).max(50).optional(),
  execMode: z.enum(["denylist", "allowlist"]).optional(),
  allowedCommands: z.array(z.string().min(1)).max(100).optional(),
  extensions: z.boolean().optional(),
  skillDirs: z.array(z.string().min(1)).max(50).optional(),
  restartIfRunning: z.boolean().optional()
});

const RotateRequestSchema = z.object({
  projectRoot: z.string().min(1).max(4096),
  relayBaseUrl: z.string().url().optional().or(z.literal("")),
  relayProxyUrl: z.string().max(1024).optional(),
  relayAdminToken: z.string().max(512).optional(),
  approveRelayBaseUrl: z.boolean().optional()
});

const ExportSnippetSchema = z.object({
  projectRoot: z.string().min(1).max(4096),
  target: z.enum(["superassistant-stdio", "superassistant-http"]),
  credentialVersion: z.string().min(1).max(128).optional()
});

const AddProjectSchema = z.object({
  name: z.string().max(120).optional(),
  projectRoot: z.string().min(1).max(4096),
  port: z.number().int().min(1).max(65535).optional(),
  clientPreset: ClientPresetSchema.optional(),
  safetyMode: SafetyModeSchema.optional(),
  handoffAgents: AgentPathsSchema.optional(),
  tunnel: z.enum(["none", "local", "external", "cloudflare", "worker-relay"]).optional(),
  publicBaseUrl: z.string().url().optional().or(z.literal("")),
  relayBaseUrl: z.string().url().optional().or(z.literal("")),
  relayProxyUrl: z.string().max(1024).optional(),
  relayConnectorId: z.string().max(128).optional(),
  relayAuthMode: z.enum(["bearer", "oauth"]).optional(),
  relayAdminToken: z.string().max(512).optional(),
  approveRelayBaseUrl: z.boolean().optional(),
  toolProfile: z.enum(["full", "compact"]).optional(),
  toolResultMode: z.enum(["summary-only", "text-and-structured"]).optional(),
  sessionMode: z.enum(["stateful", "auto", "stateless"]).optional(),
  maxReadBytes: z.number().int().positive().max(16 * 1024 * 1024).optional(),
  maxBatchReadBytes: z.number().int().positive().max(32 * 1024 * 1024).optional(),
  maxOutputBytes: z.number().int().positive().max(4 * 1024 * 1024).optional(),
  allowedOrigins: z.array(z.string().min(1)).max(50).optional(),
  autoStart: z.boolean().optional()
});

const UpdateProjectSchema = z.object({
  convertToStudioMode: StudioAccessModeSchema.optional(),
  name: z.string().min(1).max(120).optional(),
  port: z.number().int().min(1).max(65535).optional(),
  clientPreset: ClientPresetSchema.optional(),
  safetyMode: SafetyModeSchema.optional(),
  handoffAgents: AgentPathsSchema.optional(),
  tunnel: z.enum(["none", "local", "external", "cloudflare", "worker-relay"]).optional(),
  publicBaseUrl: z.string().url().optional().or(z.literal("")),
  relayBaseUrl: z.string().url().optional().or(z.literal("")),
  relayProxyUrl: z.string().max(1024).optional(),
  relayConnectorId: z.string().max(128).optional(),
  relayAuthMode: z.enum(["bearer", "oauth"]).optional(),
  toolProfile: z.enum(["full", "compact"]).optional(),
  toolResultMode: z.enum(["summary-only", "text-and-structured"]).optional(),
  sessionMode: z.enum(["stateful", "auto", "stateless"]).optional(),
  maxReadBytes: z.number().int().positive().max(16 * 1024 * 1024).optional(),
  maxBatchReadBytes: z.number().int().positive().max(32 * 1024 * 1024).optional(),
  maxOutputBytes: z.number().int().positive().max(4 * 1024 * 1024).optional(),
  allowedOrigins: z.array(z.string().min(1)).max(50).optional()
});

const MultiExportSchema = z.object({
  projectIds: z.array(z.string().trim().min(1)).min(1, "请至少勾选一个极致只读项目。").max(50),
  includeSecrets: z.boolean().optional(),
  previewOnly: z.boolean().optional()
});

const RelayOAuthAdminRequestSchema = z.object({
  projectRoot: z.string().min(1).max(4096),
  relayBaseUrl: z.string().url().optional().or(z.literal("")),
  relayProxyUrl: z.string().max(1024).optional(),
  relayConnectorId: z.string().max(128).optional(),
  relayAdminToken: z.string().max(512).optional(),
  approveRelayBaseUrl: z.boolean().optional()
});

const RelayStaticOAuthClientRequestSchema = RelayOAuthAdminRequestSchema.extend({
  clientName: z.string().max(120).optional(),
  redirectUris: z.array(z.string().refine(isValidExactHttpsRedirectUri, "Expected an exact HTTPS callback URL."))
    .min(1).max(MAX_STATIC_REDIRECT_URIS).optional(),
  allowVertexRedirect: z.boolean().optional()
});

const RelayOAuthRevokeRequestSchema = RelayOAuthAdminRequestSchema.extend({
  grantId: z.string().max(128).optional()
});

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2"
};

export async function startStudioServer(options: StudioServerOptions = {}): Promise<RunningStudioServer> {
  const requestedPort = options.port ?? DEFAULT_STUDIO_PORT;
  const defaultProjectRoot = options.defaultProjectRoot?.trim() ? path.resolve(options.defaultProjectRoot) : undefined;
  const staticDir = path.resolve(options.staticDir ?? path.join(REPO_ROOT, "studio", "dist"));
  const bootstrapToken = options.bootstrapToken ?? randomBytes(32).toString("base64url");
  const instanceId = randomBytes(16).toString("hex");
  const reopenSecret = randomBytes(32).toString("base64url");
  const buildFingerprint = options.buildFingerprint ?? (await readCachedBuildFingerprint());
  const loginTickets = new Map<string, number>();
  let ephemeralTestRegistryDir: string | undefined;
  let resolvedRegistryPath = options.registryPath;
  if (!resolvedRegistryPath) {
    if (process.env.VITEST) {
      ephemeralTestRegistryDir = path.join(
        resolveServiceStateRoot(),
        "test-registries",
        `repospace-studio-reg-${randomBytes(8).toString("hex")}`
      );
      resolvedRegistryPath = path.join(ephemeralTestRegistryDir, "studio-projects.json");
    } else {
      resolvedRegistryPath = defaultStudioRegistryPath();
    }
  }
  const registry = new StudioProjectRegistry(resolvedRegistryPath);
  const discoverCliProjects = options.discoverCliProjects ?? (!process.env.VITEST && !isCustomServiceStateRoot());
  const workspace = new WorkspaceGateway(registry);
  const notifications = new TaskNotifications(registry, undefined, id => workspace.project(id)?.agentConfig);
  const resolvedInstanceStateDir =
    options.instanceStateDir === false
      ? undefined
      : typeof options.instanceStateDir === "string"
        ? options.instanceStateDir
        : process.env.VITEST
          ? undefined
          : studioInstanceStateDir();

  const sessions = new Map<string, number>();
  let failedLoginCount = 0;
  let loginLockedUntil = 0;
  let boundPort = requestedPort;
  let serverUrl = `http://127.0.0.1:${requestedPort}`;
  let closingPromise: Promise<void> | undefined;

  function pruneExpiredTickets(now: number): void {
    for (const [hash, expiresAt] of loginTickets.entries()) {
      if (expiresAt <= now) loginTickets.delete(hash);
    }
  }

  function mintLoginTicket(): { authUrl: string; expiresInMs: number } {
    const now = Date.now();
    pruneExpiredTickets(now);
    while (loginTickets.size >= MAX_ACTIVE_LOGIN_TICKETS) {
      const oldest = loginTickets.keys().next().value;
      if (!oldest) break;
      loginTickets.delete(oldest);
    }
    const ticket = randomBytes(32).toString("base64url");
    loginTickets.set(sha256Hex(ticket), now + STUDIO_LOGIN_TICKET_TTL_MS);
    return {
      authUrl: `${serverUrl}/auth?ticket=${encodeURIComponent(ticket)}`,
      expiresInMs: STUDIO_LOGIN_TICKET_TTL_MS
    };
  }

  function consumeLoginTicket(providedTicket: string): boolean {
    if (!providedTicket || providedTicket.length > 256) return false;
    const now = Date.now();
    pruneExpiredTickets(now);
    const providedHash = sha256Hex(providedTicket);
    let matchedHash: string | undefined;
    for (const [storedHash, expiresAt] of loginTickets.entries()) {
      if (expiresAt > now && secretEquals(storedHash, providedHash)) {
        matchedHash = storedHash;
      }
    }
    if (!matchedHash) return false;
    loginTickets.delete(matchedHash);
    return true;
  }

  function attemptLogin(
    res: ServerResponse,
    validate: () => boolean,
    invalidStatus: number,
    invalidMessage: string,
    htmlRedirect?: boolean
  ): boolean {
    const now = Date.now();
    if (loginLockedUntil > now) {
      const retryAfterSeconds = Math.ceil((loginLockedUntil - now) / 1000);
      res.setHeader("Retry-After", String(retryAfterSeconds));
      if (htmlRedirect) {
        res.writeHead(303, {
          Location: `/?auth=locked&retryAfter=${retryAfterSeconds}`,
          "Cache-Control": "no-store"
        });
        res.end();
      } else {
        sendJson(res, 429, { error: `Too many failed attempts. Retry in ${retryAfterSeconds}s.` });
      }
      return false;
    }
    if (loginLockedUntil) {
      failedLoginCount = 0;
      loginLockedUntil = 0;
    }
    if (!validate()) {
      if (++failedLoginCount >= LOGIN_FAILURE_LIMIT) {
        loginLockedUntil = now + LOGIN_LOCKOUT_MS;
      }
      if (htmlRedirect) {
        res.writeHead(303, {
          Location: "/?auth=expired",
          "Cache-Control": "no-store"
        });
        res.end();
      } else {
        sendJson(res, invalidStatus, { error: invalidMessage });
      }
      return false;
    }
    failedLoginCount = 0;
    return true;
  }

  let closeServer!: () => Promise<void>;

  const httpServer = http.createServer(async (req, res) => {
    try {
      applyBaseSecurityHeaders(res);
      if (!validateLoopbackHost(req, boundPort)) {
        sendJson(res, 403, { error: "Forbidden host. Local Setup Studio accepts only 127.0.0.1 or localhost." });
        return;
      }

      const method = req.method ?? "GET";
      const parsedUrl = new URL(req.url ?? "/", `http://127.0.0.1:${boundPort}`);
      const pathname = parsedUrl.pathname;

      if (pathname === "/auth" && method === "GET") {
        res.setHeader("Cache-Control", "no-store");
        const providedTicket = parsedUrl.searchParams.get("ticket") ?? "";
        if (hasValidSessionCookie(req, sessions)) {
          if (providedTicket) consumeLoginTicket(providedTicket);
          res.writeHead(302, {
            Location: "/",
            "Cache-Control": "no-store"
          });
          res.end();
          return;
        }
        const accepted = attemptLogin(
          res,
          () => consumeLoginTicket(providedTicket),
          403,
          "Studio sign-in link is invalid or expired. Sign in with your local access token.",
          wantsHtmlNavigation(req)
        );
        if (!accepted) return;
        const sessionCookieValue = createSession(sessions);
        res.writeHead(302, {
          Location: "/",
          "Set-Cookie": buildSessionCookie(sessionCookieValue, SESSION_TTL_MS),
          "Cache-Control": "no-store"
        });
        res.end();
        return;
      }

      if (pathname.startsWith("/api/")) {
        await handleApiRequest({
          req,
          res,
          method,
          pathname,
          parsedUrl,
          boundPort,
          serverUrl,
          instanceId,
          reopenSecret,
          buildFingerprint,
          defaultProjectRoot,
          bootstrapToken,
          runtimeEntry: options.runtimeEntry,
          trustedRelayBaseUrls: options.trustedRelayBaseUrls,
          registry,
          discoverCliProjects,
          notifications,
          workspace,
          sessions,
          attemptLogin,
          mintLoginTicket,
          requestShutdown: () => {
            void closeServer().finally(() => {
              options.onShutdownRequested?.();
            });
          }
        });
        return;
      }

      if (method !== "GET" && method !== "HEAD") {
        sendJson(res, 405, { error: "Method not allowed." });
        return;
      }

      await serveStaticAsset(res, staticDir, pathname, method === "HEAD");
    } catch (error) {
      if (!res.headersSent) {
        if (error instanceof RejectedRelayAdminTokenError) {
          sendJson(res, 400, {
            code: "RELAY_ADMIN_TOKEN_REJECTED",
            error: "Worker 拒绝了管理令牌。请核对中继地址和 RELAY_ADMIN_TOKEN，已保存的令牌可在「快速接入 → 公网 MCP → Worker 凭据」中更新。"
          });
          return;
        }
        if (error instanceof MissingRelayAdminTokenError) {
          sendJson(res, 400, {
            code: "RELAY_ADMIN_TOKEN_REQUIRED",
            error: "此操作需要 Worker 管理令牌（RELAY_ADMIN_TOKEN）。首次配对、更新授权或轮换密钥时，请填写部署时生成的管理令牌。"
          });
          return;
        }
        const message = error instanceof Error ? error.message : String(error);
        const status = error instanceof RequestBodyError ? error.status
          : error instanceof StudioHttpError ? error.statusCode : 500;
        if (status === 413) res.setHeader("Connection", "close");
        sendJson(res, status, { error: message });
      } else {
        res.end();
      }
    }
  });

  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(requestedPort, "127.0.0.1", () => {
      httpServer.off("error", reject);
      resolve();
    });
  });

  const address = httpServer.address();
  if (!address || typeof address === "string") {
    throw new Error("Studio HTTP server did not expose a TCP port");
  }
  boundPort = address.port;
  serverUrl = `http://127.0.0.1:${boundPort}`;
  await notifications.start();

  closeServer = async (): Promise<void> => {
    if (closingPromise) return closingPromise;
    closingPromise = (async () => {
      sessions.clear();
      loginTickets.clear();
      if (resolvedInstanceStateDir) {
        await removeStudioInstanceState(boundPort, instanceId, resolvedInstanceStateDir).catch(() => undefined);
      }
      await notifications.stop();
      await workspace.close();
      httpServer.closeIdleConnections?.();
      await new Promise<void>((resolve, reject) => {
        httpServer.close((error) => {
          if (error && (error as NodeJS.ErrnoException).code !== "ERR_SERVER_NOT_RUNNING") reject(error);
          else resolve();
        });
      });
      if (ephemeralTestRegistryDir) {
        await fs.rm(ephemeralTestRegistryDir, { recursive: true, force: true }).catch(() => undefined);
      }
    })();
    return closingPromise;
  };

  if (resolvedInstanceStateDir) {
    try {
      await writeStudioInstanceState(
        {
          version: 1,
          instanceId,
          pid: process.pid,
          port: boundPort,
          url: serverUrl,
          reopenSecret,
          startedAt: new Date().toISOString(),
          packageVersion: REPOSPACE_VERSION,
          ...(buildFingerprint ? { buildFingerprint } : {})
        },
        resolvedInstanceStateDir
      );
    } catch {
      // Non-fatal: Studio still operates on loopback even if private state cannot be written.
    }
  }

  const { authUrl } = mintLoginTicket();

  return {
    port: boundPort,
    url: serverUrl,
    authUrl,
    bootstrapToken,
    instanceId,
    reopenSecret,
    ...(buildFingerprint ? { buildFingerprint } : {}),
    close: closeServer
  };
}

class StudioHttpError extends Error {
  constructor(public readonly statusCode: number, message: string) {
    super(message);
  }
}

function safetyModePolicyOverrides(
  safetyMode: SafetyMode | undefined
): Pick<BridgeStartOptions, "allowExec" | "codexHandoff" | "hostMcpEnabled"> {
  if (safetyMode === "read-only-strict") {
    return { allowExec: false, codexHandoff: false, hostMcpEnabled: false };
  }
  if (safetyMode === "read-only-sandbox") {
    return { allowExec: true, codexHandoff: false };
  }
  if (safetyMode === "workspace-direct-edit") {
    return { allowExec: true, codexHandoff: false, hostMcpEnabled: false };
  }
  if (safetyMode === "sandbox-plus-handoff") {
    return { allowExec: true, codexHandoff: true };
  }
  return {};
}

async function handleApiRequest(context: {
  req: IncomingMessage;
  res: ServerResponse;
  method: string;
  pathname: string;
  parsedUrl: URL;
  boundPort: number;
  serverUrl: string;
  instanceId: string;
  reopenSecret: string;
  buildFingerprint?: string;
  defaultProjectRoot?: string;
  bootstrapToken: string;
  runtimeEntry?: string;
  trustedRelayBaseUrls?: string[];
  registry: StudioProjectRegistry;
  discoverCliProjects: boolean;
  notifications: TaskNotifications;
  workspace: WorkspaceGateway;
  sessions: Map<string, number>;
  attemptLogin: (
    res: ServerResponse,
    validate: () => boolean,
    invalidStatus: number,
    invalidMessage: string,
    htmlRedirect?: boolean
  ) => boolean;
  mintLoginTicket: () => { authUrl: string; expiresInMs: number };
  requestShutdown: () => void;
}): Promise<void> {
  const {
    req,
    res,
    method,
    pathname,
    parsedUrl,
    boundPort,
    serverUrl,
    instanceId,
    reopenSecret,
    buildFingerprint,
    defaultProjectRoot,
    bootstrapToken,
    runtimeEntry,
    trustedRelayBaseUrls,
    registry,
    discoverCliProjects,
    sessions
  } = context;
  const envTrustedRelayBaseUrl = getEnvTrustedRelayBaseUrl();
  const configuredTrustedRelayUrls = [
    ...(envTrustedRelayBaseUrl ? [envTrustedRelayBaseUrl] : []),
    ...(trustedRelayBaseUrls ?? [])
  ];

  res.setHeader("Cache-Control", "no-store");

  if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
    if (!validateCsrfGuards(req, boundPort)) {
      sendJson(res, 403, { error: "Cross-origin or missing anti-CSRF header rejected." });
      return;
    }
  }

  if (pathname === "/api/session" && method === "GET") {
    const authenticated = isAuthorized(req, sessions, bootstrapToken);
    sendJson(res, 200, {
      authenticated,
      defaultProjectRoot,
      platform: process.platform,
      version: REPOSPACE_VERSION,
      studioPort: boundPort,
      mcpDefaultPort: DEFAULT_MCP_PORT,
      ...(authenticated ? { relayDeployCommand: relayDeployCommand() } : {}),
      ...(authenticated && configuredTrustedRelayUrls[0]
        ? { trustedRelayBaseUrl: configuredTrustedRelayUrls[0] }
        : {})
    });
    return;
  }

  if (pathname === "/api/session/login" && method === "POST") {
    const body = LoginSchema.safeParse(await readJsonRequestBody(req, MAX_STUDIO_BODY_BYTES, {}));
    const accepted = context.attemptLogin(
      res,
      () => body.success && secretEquals(body.data.token.trim(), bootstrapToken),
      401,
      "Invalid Studio access token."
    );
    if (!accepted) return;
    const sessionToken = createSession(sessions);
    res.setHeader("Set-Cookie", buildSessionCookie(sessionToken, SESSION_TTL_MS));
    sendJson(res, 200, { authenticated: true });
    return;
  }

  if (pathname === "/api/session/logout" && method === "POST") {
    const cookieToken = readCookie(req, STUDIO_COOKIE_NAME);
    if (cookieToken) {
      sessions.delete(sha256Hex(cookieToken));
    }
    res.setHeader("Set-Cookie", buildClearSessionCookie());
    sendJson(res, 200, { authenticated: false });
    return;
  }

  if (pathname === "/api/session/ticket" && method === "POST") {
    if (hasBrowserRequestHeaders(req)) {
      sendJson(res, 403, { error: "Local CLI control endpoint rejects browser requests." });
      return;
    }
    const body = StudioReopenRequestSchema.safeParse(await readJsonRequestBody(req, MAX_STUDIO_BODY_BYTES, {}));
    const secretHeader = req.headers["x-studio-reopen-secret"];
    const providedSecret = Array.isArray(secretHeader) ? secretHeader[0] : secretHeader;
    const accepted = context.attemptLogin(
      res,
      () =>
        body.success &&
        typeof providedSecret === "string" &&
        providedSecret.length > 0 &&
        secretEquals(providedSecret, reopenSecret) &&
        secretEquals(body.data.instanceId, instanceId),
      403,
      "Invalid Studio reopen credentials."
    );
    if (!accepted) return;
    const ticketInfo = body.success && body.data.mintTicket === false ? undefined : context.mintLoginTicket();
    sendJson(res, 200, {
      ok: true,
      instanceId,
      pid: process.pid,
      port: boundPort,
      url: serverUrl,
      version: REPOSPACE_VERSION,
      ...(buildFingerprint ? { buildFingerprint } : {}),
      ...(ticketInfo ? { authUrl: ticketInfo.authUrl, expiresInMs: ticketInfo.expiresInMs } : {})
    });
    return;
  }

  if (pathname === "/api/studio/shutdown" && method === "POST") {
    if (hasBrowserRequestHeaders(req)) {
      sendJson(res, 403, { error: "Local CLI control endpoint rejects browser requests." });
      return;
    }
    const body = StudioShutdownRequestSchema.safeParse(await readJsonRequestBody(req, MAX_STUDIO_BODY_BYTES, {}));
    const secretHeader = req.headers["x-studio-reopen-secret"];
    const providedSecret = Array.isArray(secretHeader) ? secretHeader[0] : secretHeader;
    const accepted = context.attemptLogin(
      res,
      () =>
        body.success &&
        typeof providedSecret === "string" &&
        providedSecret.length > 0 &&
        secretEquals(providedSecret, reopenSecret) &&
        secretEquals(body.data.instanceId, instanceId),
      403,
      "Invalid Studio reopen credentials."
    );
    if (!accepted) return;
    res.once("finish", () => {
      setImmediate(() => context.requestShutdown());
    });
    sendJson(res, 202, {
      ok: true,
      stopping: true,
      pid: process.pid,
      port: boundPort
    });
    return;
  }

  if (!isAuthorized(req, sessions, bootstrapToken)) {
    sendJson(res, 401, { error: "Unauthorized. Open the printed Studio link or sign in with your local access token." });
    return;
  }

  if (pathname === "/api/workspace" || pathname === "/api/workspace/credential" || pathname === "/api/workspace/worker-credentials") {
    try {
      if (pathname.endsWith("/worker-credentials") && method === "POST") {
        const request = await readApiBody(req, WorkerCredentialRequest);
        sendJson(res, 200, await editWorkerCredentials(await registry.ensureRegistryDir(), request));
      } else if (pathname.endsWith("/credential") && method === "POST") {
        sendJson(res, 200, await context.workspace.credential(await readApiBody(req, CredentialRequest)));
      } else if (pathname === "/api/workspace" && method === "GET") {
        sendJson(res, 200, await context.workspace.inspect());
      } else if (pathname === "/api/workspace" && method === "POST") {
        sendJson(res, 200, await context.workspace.update(await readApiBody(req, WorkspaceRequest)));
      } else throw new StudioHttpError(405, "Method not allowed.");
    } catch (error) {
      if (error instanceof StudioHttpError || error instanceof MissingRelayAdminTokenError ||
          error instanceof RejectedRelayAdminTokenError || error instanceof RequestBodyError) throw error;
      throw new StudioHttpError(409, error instanceof Error ? error.message : "工作区更新失败。");
    }
    return;
  }

  if (pathname === "/api/notifications/settings" && (method === "GET" || method === "POST")) {
    const settings = method === "GET" ? context.notifications.settings()
      : await context.notifications.setEnabled((await readApiBody(req, z.object({ enabled: z.boolean() }))).enabled);
    sendJson(res, 200, settings);
    return;
  }
  if (pathname === "/api/notifications/test" && method === "POST") {
    context.notifications.test();
    sendJson(res, 202, { accepted: true });
    return;
  }
  if (pathname === "/api/notifications/summary" && method === "GET") {
    sendJson(res, 200, context.notifications.summary());
    return;
  }

  if (pathname === "/api/environment/inspect" && method === "POST") {
    const body = await readApiBody(req, ProjectRootSchema);
    const inspection = await inspectEnvironment(body.projectRoot, { includeSecret: true });
    const snippets = generateClientSnippets(inspection.status, {
      projectRoot: inspection.projectRoot,
      maskSecret: !body.includeSecrets
    });
    sendJson(res, 200, {
      inspection: {
        ...inspection,
        directEditAvailable: supportsDirectEdit(inspection.projectRoot),
        status: statusForClient(inspection.status, Boolean(body.includeSecrets))
      },
      snippets
    });
    return;
  }

  if (pathname === "/api/handoff/agents/scan" && method === "POST") {
    const body = await readApiBody(req, ScanAgentsSchema);
    const discovered = await discoverLocalAgents({ projectRoot: body.projectRoot });
    sendJson(res, 200, discovered);
    return;
  }

  if (pathname === "/api/network/proxy/detect" && method === "GET") {
    const detected = await detectLocalSystemProxy();
    sendJson(res, 200, detected);
    return;
  }

  if (pathname === "/api/bridge/status" && method === "GET") {
    const projectRoot = parsedUrl.searchParams.get("projectRoot") || defaultProjectRoot;
    if (!projectRoot?.trim()) throw new StudioHttpError(400, "请先选择项目目录。");
    const includeSecrets = parsedUrl.searchParams.get("includeSecrets") === "1";
    const fullStatus = await getBridgeStatus({ projectRoot, includeSecret: true });
    const snippets = generateClientSnippets(fullStatus, {
      projectRoot,
      maskSecret: !includeSecrets
    });
    sendJson(res, 200, {
      status: statusForClient(fullStatus, includeSecrets),
      snippets
    });
    return;
  }

  if (pathname === "/api/bridge/start" && method === "POST") {
    const parsed = await readApiBody(req, BridgeStartRequestSchema);
    const existingRecord = await registry.findByRoot(parsed.projectRoot);
    try { await context.workspace.assertIndependent(parsed.projectRoot); }
    catch (e) { throw new StudioHttpError(409, (e as Error).message); }
    if (parsed.expectedProjectUpdatedAt !== undefined && parsed.expectedProjectUpdatedAt !== existingRecord?.updatedAt) {
      throw new StudioHttpError(409, "项目配置已更新，请刷新并确认最新配置后再启动。");
    }
    if (existingRecord?.managedBy === "cli" && existingRecord.cliMeta && !existingRecord.cliMeta.canRestartInStudio) {
      const flagList = existingRecord.cliMeta.unrestorableFlags.join(" ");
      throw new StudioHttpError(
        409,
        `该项目包含无法在 Studio 安全还原的自定义 CLI 参数${flagList ? `（${flagList}）` : ""}。请使用原始 CLI 命令启动，或在「模式配置」显式切换为 Local / Public / Extension 后再由 Studio 启动。`
      );
    }
    const existingStatus = await getBridgeStatus({ projectRoot: parsed.projectRoot, includeSecret: false }).catch(() => undefined);
    const startManagedBy = existingRecord?.managedBy === "cli" ? "cli" : "studio";
    const tunnel = parsed.tunnel ?? CLIENT_PRESET_SETTINGS[parsed.clientPreset ?? "gemini-superassistant"].tunnel;
    const safetyOverrides = safetyModePolicyOverrides(parsed.safetyMode);
    const approvedRelayUrls = [
      ...configuredTrustedRelayUrls,
      ...(parsed.approveRelayBaseUrl && parsed.relayBaseUrl ? [parsed.relayBaseUrl] : [])
    ];
    const startOptions: BridgeStartOptions = {
      projectRoot: parsed.projectRoot,
      runtime: runtimeEntry,
      observeToolCalls: true,
      managedBy: startManagedBy,
      ...(startManagedBy === "cli" && existingRecord?.cliMeta ? { cliMeta: existingRecord.cliMeta } : {}),
      clientPreset: startManagedBy === "cli" ? existingRecord?.cliMeta?.explicitPreset : parsed.clientPreset,
      safetyMode: parsed.safetyMode,
      handoffAgents: parsed.handoffAgents,
      ...safetyOverrides,
      tunnel,
      port: parsed.port,
      publicBaseUrl: parsed.publicBaseUrl || undefined,
      relayBaseUrl: parsed.relayBaseUrl || undefined,
      ...(parsed.relayProxyUrl !== undefined ? { relayProxyUrl: parsed.relayProxyUrl } : {}),
      relayConnectorId: parsed.relayConnectorId?.trim() || undefined,
      relayAuthMode: parsed.relayAuthMode,
      relayAdminToken: parsed.relayAdminToken?.trim() || undefined,
      trustedRelayBaseUrls: approvedRelayUrls,
      allowInheritedRelayAdminToken: false,
      sessionMode: parsed.sessionMode,
      toolProfile: parsed.toolProfile,
      toolResultMode: parsed.toolResultMode,
      maxReadBytes: parsed.maxReadBytes,
      maxBatchReadBytes: parsed.maxBatchReadBytes,
      maxOutputBytes: parsed.maxOutputBytes,
      allowedOrigins: parsed.allowedOrigins,
      allowedHosts: parsed.allowedHosts,
      execMode: parsed.execMode,
      allowedCommands: parsed.allowedCommands,
      extensions: parsed.extensions,
      skillDirs: parsed.skillDirs,
      restartIfRunning: parsed.restartIfRunning,
      preserveBaseConfig: !(startManagedBy === "studio" && existingStatus?.managedBy === "cli")
    };
    await restartBridge(startOptions);
    const fullStatus = await getBridgeStatus({ projectRoot: parsed.projectRoot, includeSecret: true });
    const snippets = generateClientSnippets(fullStatus, {
      projectRoot: parsed.projectRoot,
      maskSecret: false
    });
    await registry
      .upsertByRoot(
        {
          projectRoot: parsed.projectRoot,
          managedBy: startManagedBy,
          ...(startManagedBy === "cli" && existingRecord?.cliMeta ? { cliMeta: existingRecord.cliMeta } : {}),
          port: fullStatus.configSummary?.port ?? parsed.port,
          clientPreset: startManagedBy === "cli" ? existingRecord?.clientPreset : parsed.clientPreset,
          safetyMode: parsed.safetyMode,
          ...(parsed.handoffAgents !== undefined ? { handoffAgents: parsed.handoffAgents } : {}),
          tunnel,
          publicBaseUrl: parsed.publicBaseUrl || undefined,
          relayBaseUrl: parsed.relayBaseUrl || undefined,
          ...(parsed.relayProxyUrl !== undefined ? { relayProxyUrl: parsed.relayProxyUrl } : {}),
          relayConnectorId: fullStatus.relayConnectorId ?? (parsed.relayConnectorId?.trim() || undefined),
          relayAuthMode: fullStatus.relayAuthMode ?? parsed.relayAuthMode,
          toolProfile: fullStatus.configSummary?.toolProfile ?? parsed.toolProfile,
          toolResultMode: fullStatus.configSummary?.toolResultMode ?? parsed.toolResultMode,
          sessionMode: fullStatus.configSummary?.sessionMode ?? parsed.sessionMode,
          maxReadBytes: fullStatus.configSummary?.maxReadBytes ?? parsed.maxReadBytes,
          maxBatchReadBytes: fullStatus.configSummary?.maxBatchReadBytes ?? parsed.maxBatchReadBytes,
          maxOutputBytes: fullStatus.configSummary?.maxOutputBytes ?? parsed.maxOutputBytes,
          allowedOrigins: fullStatus.configSummary?.allowedOrigins ?? parsed.allowedOrigins
        },
        boundPort
      )
      .catch(() => undefined);
    sendJson(res, 200, {
      status: statusForClient(fullStatus, true),
      snippets
    });
    return;
  }

  if (pathname === "/api/bridge/stop" && method === "POST") {
    const body = await readApiBody(req, ProjectRootSchema);
    const result = await stopBridge({ projectRoot: body.projectRoot });
    const fullStatus = await getBridgeStatus({ projectRoot: body.projectRoot, includeSecret: true });
    const snippets = generateClientSnippets(fullStatus, {
      projectRoot: body.projectRoot,
      maskSecret: true
    });
    sendJson(res, 200, {
      stopped: result.stopped,
      status: omitSecret(fullStatus),
      snippets
    });
    return;
  }

  if (pathname === "/api/bridge/rotate" && method === "POST") {
    const body = await readApiBody(req, RotateRequestSchema);
    const approvedRelayUrls = [
      ...configuredTrustedRelayUrls,
      ...(body.approveRelayBaseUrl && body.relayBaseUrl ? [body.relayBaseUrl] : [])
    ];
    await rotateBridge({
      projectRoot: body.projectRoot,
      observeToolCalls: true,
      runtime: runtimeEntry,
      relayBaseUrl: body.relayBaseUrl || undefined,
      ...(body.relayProxyUrl !== undefined ? { relayProxyUrl: body.relayProxyUrl } : {}),
      relayAdminToken: body.relayAdminToken?.trim() || undefined,
      trustedRelayBaseUrls: approvedRelayUrls,
      allowInheritedRelayAdminToken: false
    });
    const fullStatus = await getBridgeStatus({ projectRoot: body.projectRoot, includeSecret: true });
    const snippets = generateClientSnippets(fullStatus, {
      projectRoot: body.projectRoot,
      maskSecret: false
    });
    sendJson(res, 200, {
      status: statusForClient(fullStatus, true),
      snippets
    });
    return;
  }

  const oauthAdminToken = async (body: z.infer<typeof RelayOAuthAdminRequestSchema>) =>
    body.relayAdminToken?.trim() || (body.approveRelayBaseUrl && body.relayBaseUrl
      ? await workerSecret(registry.getDirectory(), body.relayBaseUrl, "token") : undefined);

  if (pathname === "/api/relay/oauth/status" && method === "POST") {
    const body = await readApiBody(req, RelayOAuthAdminRequestSchema);
    const approvedRelayUrls = [
      ...configuredTrustedRelayUrls,
      ...(body.approveRelayBaseUrl && body.relayBaseUrl ? [body.relayBaseUrl] : [])
    ];
    const oauthStatus = await getRelayConnectorOAuthStatus({
      projectRoot: body.projectRoot,
      relayBaseUrl: body.relayBaseUrl || undefined,
      ...(body.relayProxyUrl !== undefined ? { relayProxyUrl: body.relayProxyUrl } : {}),
      relayConnectorId: body.relayConnectorId?.trim() || undefined,
      relayAdminToken: await oauthAdminToken(body),
      trustedRelayBaseUrls: approvedRelayUrls,
      allowInheritedRelayAdminToken: false
    });
    sendJson(res, 200, { oauthStatus });
    return;
  }

  if (pathname === "/api/relay/oauth/static-client" && method === "POST") {
    const body = await readApiBody(req, RelayStaticOAuthClientRequestSchema);
    const approvedRelayUrls = [
      ...configuredTrustedRelayUrls,
      ...(body.approveRelayBaseUrl && body.relayBaseUrl ? [body.relayBaseUrl] : [])
    ];
    const client = await createRelayStaticOAuthClient({
      projectRoot: body.projectRoot,
      relayBaseUrl: body.relayBaseUrl || undefined,
      ...(body.relayProxyUrl !== undefined ? { relayProxyUrl: body.relayProxyUrl } : {}),
      relayConnectorId: body.relayConnectorId?.trim() || undefined,
      relayAdminToken: await oauthAdminToken(body),
      trustedRelayBaseUrls: approvedRelayUrls,
      allowInheritedRelayAdminToken: false,
      clientName: body.clientName,
      redirectUris: body.redirectUris,
      allowVertexRedirect: body.allowVertexRedirect
    });
    res.setHeader("Cache-Control", "no-store");
    sendJson(res, 201, { client });
    return;
  }

  if (pathname === "/api/relay/oauth/static-client/delete" && method === "POST") {
    const body = await readApiBody(req, RelayOAuthAdminRequestSchema);
    const approvedRelayUrls = [
      ...configuredTrustedRelayUrls,
      ...(body.approveRelayBaseUrl && body.relayBaseUrl ? [body.relayBaseUrl] : [])
    ];
    await deleteRelayStaticOAuthClient({
      projectRoot: body.projectRoot,
      relayBaseUrl: body.relayBaseUrl || undefined,
      ...(body.relayProxyUrl !== undefined ? { relayProxyUrl: body.relayProxyUrl } : {}),
      relayConnectorId: body.relayConnectorId?.trim() || undefined,
      relayAdminToken: await oauthAdminToken(body),
      trustedRelayBaseUrls: approvedRelayUrls,
      allowInheritedRelayAdminToken: false
    });
    sendJson(res, 200, { ok: true });
    return;
  }

  if (pathname === "/api/relay/oauth/revoke" && method === "POST") {
    const body = await readApiBody(req, RelayOAuthRevokeRequestSchema);
    const approvedRelayUrls = [
      ...configuredTrustedRelayUrls,
      ...(body.approveRelayBaseUrl && body.relayBaseUrl ? [body.relayBaseUrl] : [])
    ];
    await revokeRelayOAuthGrant({
      projectRoot: body.projectRoot,
      relayBaseUrl: body.relayBaseUrl || undefined,
      ...(body.relayProxyUrl !== undefined ? { relayProxyUrl: body.relayProxyUrl } : {}),
      relayConnectorId: body.relayConnectorId?.trim() || undefined,
      relayAdminToken: await oauthAdminToken(body),
      trustedRelayBaseUrls: approvedRelayUrls,
      allowInheritedRelayAdminToken: false,
      grantId: body.grantId
    });
    sendJson(res, 200, { ok: true });
    return;
  }

  if (pathname === "/api/audit/tail" && method === "GET") {
    const projectRoot = parsedUrl.searchParams.get("projectRoot") || defaultProjectRoot;
    if (!projectRoot?.trim()) throw new StudioHttpError(400, "请先选择项目目录。");
    const rawLimit = Number(parsedUrl.searchParams.get("limit") ?? "150");
    const limit = Number.isFinite(rawLimit) ? rawLimit : 150;
    const workspaceProjectId = parsedUrl.searchParams.get("workspaceProjectId");
    const record = workspaceProjectId ? await registry.findById(workspaceProjectId) : undefined;
    if (workspaceProjectId && (!record || record.projectRoot !== projectRoot)) throw new StudioHttpError(404, "未找到项目");
    const entries = await readRecentAuditEntries(projectRoot, limit, record ? context.workspace.auditConfig(record.projectRoot) : undefined);
    let allowed = 0;
    let denied = 0;
    let durationTotal = 0;
    let durationCount = 0;
    for (const entry of entries) {
      if (entry.action === "allow") allowed += 1;
      else denied += 1;
      if (typeof entry.durationMs === "number") {
        durationTotal += entry.durationMs;
        durationCount += 1;
      }
    }
    sendJson(res, 200, {
      entries,
      stats: {
        total: entries.length,
        allowed,
        denied,
        avgDurationMs: durationCount > 0 ? Math.round(durationTotal / durationCount) : undefined
      }
    });
    return;
  }

  if (pathname === "/api/projects" && method === "GET") {
    if (discoverCliProjects && !isCustomServiceStateRoot()) {
      const liveCliProjects = await discoverRunningCliBridgesInDefaultStateDir().catch(() => []);
      for (const item of liveCliProjects) {
        await registry.registerCliProject(item).catch(() => undefined);
      }
    }
    const records = await registry.listOrSeed(defaultProjectRoot, boundPort);
    const enriched = await Promise.all(
      records.map(async (record) => enrichProjectRecord(record))
    );
    const suggestedNextPort = await registry.suggestNextPort(boundPort);
    sendJson(res, 200, {
      projects: enriched,
      suggestedNextPort,
      nativeFolderPickerSupported: isNativeFolderPickerSupported()
    });
    return;
  }

  if (pathname === "/api/projects/sample" && method === "POST") {
    sendJson(res, 201, { projectRoot: await registry.createSampleCopy() });
    return;
  }

  if (pathname === "/api/projects" && method === "POST") {
    const body = await readApiBody(req, AddProjectSchema);
    if (body.autoStart) {
      try { await context.workspace.assertIndependent(body.projectRoot); }
      catch (e) { throw new StudioHttpError(409, (e as Error).message); }
    }
    const added = await registry.add(
      {
        name: body.name,
        projectRoot: body.projectRoot,
        port: body.port,
        clientPreset: body.clientPreset,
        safetyMode: body.safetyMode,
        ...(body.handoffAgents !== undefined ? { handoffAgents: body.handoffAgents } : {}),
        tunnel: body.tunnel,
        publicBaseUrl: body.publicBaseUrl || undefined,
        relayBaseUrl: body.relayBaseUrl || undefined,
        ...(body.relayProxyUrl !== undefined ? { relayProxyUrl: body.relayProxyUrl } : {}),
        relayConnectorId: body.relayConnectorId?.trim() || undefined,
        relayAuthMode: body.relayAuthMode,
        toolProfile: body.toolProfile,
        toolResultMode: body.toolResultMode,
        sessionMode: body.sessionMode,
        maxReadBytes: body.maxReadBytes,
        maxBatchReadBytes: body.maxBatchReadBytes,
        maxOutputBytes: body.maxOutputBytes,
        allowedOrigins: body.allowedOrigins
      },
      boundPort
    );

    if (body.autoStart) {
      const safetyOverrides = safetyModePolicyOverrides(added.safetyMode);
      const approvedRelayUrls = [
        ...configuredTrustedRelayUrls,
        ...(body.approveRelayBaseUrl && added.relayBaseUrl ? [added.relayBaseUrl] : [])
      ];
      try {
        await restartBridge({
          projectRoot: added.projectRoot,
          runtime: runtimeEntry,
          observeToolCalls: true,
          managedBy: "studio",
          clientPreset: added.clientPreset,
          safetyMode: added.safetyMode,
          ...(added.handoffAgents !== undefined ? { handoffAgents: added.handoffAgents } : {}),
          ...safetyOverrides,
          tunnel: added.tunnel,
          port: added.port,
          publicBaseUrl: added.publicBaseUrl,
          relayBaseUrl: added.relayBaseUrl,
          ...(added.relayProxyUrl !== undefined ? { relayProxyUrl: added.relayProxyUrl } : {}),
          relayConnectorId: added.relayConnectorId,
          relayAuthMode: added.relayAuthMode,
          relayAdminToken: body.relayAdminToken?.trim() || undefined,
          trustedRelayBaseUrls: approvedRelayUrls,
          allowInheritedRelayAdminToken: false,
          sessionMode: added.sessionMode,
          toolProfile: added.toolProfile,
          toolResultMode: added.toolResultMode,
          maxReadBytes: added.maxReadBytes,
          maxBatchReadBytes: added.maxBatchReadBytes,
          maxOutputBytes: added.maxOutputBytes,
          allowedOrigins: added.allowedOrigins,
          restartIfRunning: true,
          preserveBaseConfig: true
        });
      } catch (error) {
        // Roll back newly added entry if autoStart fails so retrying in the wizard
        // does not collide with a half-created duplicate project record.
        await registry.remove(added.id).catch(() => undefined);
        throw error;
      }
    }

    const enriched = await enrichProjectRecord(added);
    const fullStatus = await getBridgeStatus({ projectRoot: added.projectRoot, includeSecret: true });
    const snippets = generateClientSnippets(fullStatus, {
      projectRoot: added.projectRoot,
      maskSecret: !body.autoStart
    });
    sendJson(res, 201, {
      project: enriched,
      status: statusForClient(fullStatus, Boolean(body.autoStart)),
      snippets
    });
    return;
  }

  const handoff = /^\/api\/projects\/([A-Za-z0-9_-]+)\/handoff(?:\/(cancel|policy))?$/.exec(pathname);
  if (handoff && (method === "GET" || method === "POST")) {
    const project = await registry.findById(handoff[1]);
    if (!project) throw new StudioHttpError(404, "Project not found");
    const activeProject = context.workspace.project(project.id);
    const config = activeProject ? activeProject.agentConfig : await readRuntimeConfigIfExists(project.projectRoot);
    if (!config?.codexHandoff.enabled || config.safetyMode !== "sandbox-plus-handoff") throw new StudioHttpError(409, "Handoff is not enabled");
    const action = handoff[2];
    if (action && method !== "POST") throw new StudioHttpError(405, "Method not allowed");
    if (method === "POST") {
      try {
        if (action === "policy") {
          await writeApprovalPolicy(config, await readApiBody(req, z.object({ autoAllowWorkspaceEdits: z.boolean() })));
        } else if (action === "cancel") {
          const { taskId } = await readApiBody(req, z.object({ taskId: z.string().max(100) }));
          await cancelCodexTask(config, taskId, "Canceled in local Studio", { onlyManagedOrQueued: true });
        } else {
          const body = await readApiBody(req, z.object({ taskId: z.string().max(100), id: z.uuid(), decision: LocalPermissionDecision }));
          await updateTaskPermission(config, body.taskId, { id: body.id, decision: body.decision });
        }
      } catch (error) {
        if (isMissingFile(error)) throw new StudioHttpError(404, "Task not found");
        if (error instanceof PolicyError) throw new StudioHttpError(409, error.message);
        throw error;
      }
    }
    const [heartbeat, policy] = await Promise.all([
      listWorkerHeartbeats(config),
      readApprovalPolicy(config)
    ]);
    const active: CodexTask[] = [], recent: CodexTask[] = [], unmanaged: CodexTask[] = [];
    for await (const task of scanCodexTasks(config)) {
      if (!task.providerId) {
        if (task.status === "queued") unmanaged.push(task);
      } else if (task.status === "queued" || task.status === "running") active.push(task);
      else recent.push(task);
    }
    const newest = (a: CodexTask, b: CodexTask) => b.createdAt.localeCompare(a.createdAt);
    // Keep the normal list bound while making every approval counted by the sidebar actionable.
    const visibleActive = active.sort(newest).filter((task, index) =>
      index < config.codexHandoff.maxTasksListed || awaitingLocalApproval(task));
    const unmanagedQueued = unmanaged.sort(newest).slice(0, config.codexHandoff.maxTasksListed).map((t) => ({
      taskId: t.id,
      title: t.title,
      createdAt: t.createdAt
    }));
    sendJson(res, 200, {
      online: heartbeat.workers.some(w => w.online && w.managed),
      policy,
      tasks: [...visibleActive, ...recent.sort(newest).slice(0, 6)].map(handoffTaskView),
      unmanagedQueued
    });
    return;
  }

  const editHistory = /^\/api\/projects\/([A-Za-z0-9_-]+)\/workspace-edits(?:\/([A-Za-z0-9_-]{1,100}))?$/.exec(pathname);
  if (editHistory && (method === "GET" || method === "POST")) {
    const project = await registry.findById(editHistory[1]);
    if (!project) throw new StudioHttpError(404, "未找到项目");
    const edits = new WorkspaceEditService(project.projectRoot);
    const changeId = editHistory[2];
    try {
      if (method === "GET") {
        sendJson(res, 200, changeId ? await edits.detail(changeId) : await edits.list());
      } else if (changeId) {
        const body = await readApiBody(req, z.object({ operationId: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/) }));
        const active = context.workspace.project(project.id);
        const undo = () => edits.undo(changeId, body.operationId);
        sendJson(res, 200, await (active ? active.exclusive(undo) : undo()));
      } else {
        throw new StudioHttpError(400, "缺少撤销目标");
      }
    } catch (error) {
      if (error instanceof StructuredToolError) {
        throw new StudioHttpError(error.toolCode === "EDIT_NOT_FOUND" ? 404 : 409, error.message);
      }
      throw error;
    } finally {
      await edits.close();
    }
    return;
  }

  const projectIdMatch = /^\/api\/projects\/([A-Za-z0-9_-]+)$/.exec(pathname);
  if (projectIdMatch && method === "PATCH") {
    const projectId = projectIdMatch[1];
    const body = await readApiBody(req, UpdateProjectSchema);
    const updated = body.convertToStudioMode
      ? await registry.convertToStudioMode(projectId, body.convertToStudioMode, boundPort)
      : await registry.update(
          projectId,
          {
            name: body.name,
            port: body.port,
            clientPreset: body.clientPreset,
            safetyMode: body.safetyMode,
            ...(body.handoffAgents !== undefined ? { handoffAgents: body.handoffAgents } : {}),
            tunnel: body.tunnel,
            publicBaseUrl: body.publicBaseUrl,
            relayBaseUrl: body.relayBaseUrl,
            ...(body.relayProxyUrl !== undefined ? { relayProxyUrl: body.relayProxyUrl } : {}),
            relayConnectorId: body.relayConnectorId,
            relayAuthMode: body.relayAuthMode,
            toolProfile: body.toolProfile,
            toolResultMode: body.toolResultMode,
            sessionMode: body.sessionMode,
            maxReadBytes: body.maxReadBytes,
            maxBatchReadBytes: body.maxBatchReadBytes,
            maxOutputBytes: body.maxOutputBytes,
            allowedOrigins: body.allowedOrigins
          },
          boundPort
        );
    sendJson(res, 200, { project: await enrichProjectRecord(updated) });
    return;
  }

  if (projectIdMatch && method === "DELETE") {
    const projectId = projectIdMatch[1];
    const stopIfRunning = parsedUrl.searchParams.get("stopIfRunning") !== "0";
    const existing = await registry.findById(projectId);
    if (context.workspace.project(projectId)) throw new StudioHttpError(409, "请先关闭该项目的工作区访问并应用变更。");
    if (!existing) {
      throw new StudioHttpError(404, `未找到项目（id: ${projectId}）。`);
    }
    if (stopIfRunning) {
      const currentStatus = await getBridgeStatus({ projectRoot: existing.projectRoot });
      if (currentStatus.running || currentStatus.legacyBridge) {
        await stopBridge({ projectRoot: existing.projectRoot }).catch(() => undefined);
      }
    }
    const removed = await registry.remove(projectId);
    sendJson(res, 200, { removed });
    return;
  }

  if (pathname === "/api/relay/deploy-terminal" && method === "POST") {
    const { desktopOAuth } = await readApiBody(req, z.strictObject({ desktopOAuth: z.boolean() }));
    if (process.platform !== "win32") throw new StudioHttpError(400, "请复制命令到本机终端运行。");
    await openRelayDeployTerminal(desktopOAuth);
    sendJson(res, 202, { opened: true });
    return;
  }

  if (pathname === "/api/fs/pick-directory" && method === "POST") {
    const picked = await pickDirectoryNatively();
    sendJson(res, 200, picked);
    return;
  }

  if (pathname === "/api/fs/pick-file" && method === "POST") {
    const picked = await pickFileNatively();
    sendJson(res, 200, picked);
    return;
  }

  if (pathname === "/api/snippets/export" && method === "POST") {
    const body = await readApiBody(req, ExportSnippetSchema);
    const { projectRoot, stateDir } = resolveStatePaths({ projectRoot: body.projectRoot });
    const stat = await fs.stat(projectRoot).catch(() => undefined);
    if (!stat?.isDirectory()) {
      throw new StudioHttpError(400, `Project root is not a valid directory: ${projectRoot}`);
    }
    const fullStatus = await getBridgeStatus({ projectRoot, includeSecret: true });
    if (fullStatus.legacyBridge) {
      throw new StudioHttpError(409, "请先停止旧版服务，再使用当前配置启动后导出。");
    }
    if (!fullStatus.running || !fullStatus.runtimePid || !fullStatus.credentialVersion) {
      throw new StudioHttpError(400, "项目服务未运行，请先启动服务再导出配置。");
    }
    if (body.credentialVersion && body.credentialVersion !== fullStatus.credentialVersion) {
      throw new StudioHttpError(409, "服务或密钥已变更，请刷新项目状态并重新写入配置文件。");
    }
    if (body.target === "superassistant-stdio" && !fullStatus.configPath) {
      throw new StudioHttpError(
        400,
        "尚未生成受信任的 runtime.config.json。请先点击「启动服务」初始化项目后，再导出 stdio 配置。"
      );
    }
    if (
      body.target === "superassistant-http" &&
      (fullStatus.configSummary?.authMode === "relay-jwt" || fullStatus.relayAuthMode === "oauth")
    ) {
      throw new StudioHttpError(
        400,
        "当前项目使用 Worker Relay OAuth 2.1，无法导出静态 Bearer 配置。请在 Gemini 的「关联应用」中添加项目 MCP 地址，或切换到 Extension 使用本机代理。"
      );
    }
    if (body.target === "superassistant-http" &&
        (fullStatus.configSummary?.authMode !== "static-bearer" || !isStaticBearerToken(fullStatus.token) || !fullStatus.localMcpUrl)) {
      throw new StudioHttpError(400, "未找到有效的静态 Bearer Token 或 HTTP 端点，请重启服务后重试。");
    }
    const snippets = generateClientSnippets(fullStatus, { projectRoot, maskSecret: false });
    if (body.target === "superassistant-stdio" && snippets.stdioWarning) {
      throw new StudioHttpError(409, snippets.stdioWarning);
    }
    const content = body.target === "superassistant-stdio"
      ? snippets.superAssistantStdioConfig
      : snippets.superAssistantHttpConfig;
    const realStateDir = await ensureSafeStateDir(projectRoot, stateDir);
    const filePath = await writePrivateFileAtomic(realStateDir, "mcp-superassistant.config.json", `${content}\n`);
    const proxyCommand = superAssistantProxyCommand(filePath);
    sendJson(res, 200, {
      filePath, proxyCommand, target: body.target,
      runtimePid: fullStatus.runtimePid, credentialVersion: fullStatus.credentialVersion
    });
    return;
  }

  if (pathname === "/api/snippets/export-multi" && method === "POST") {
    const body = await readApiBody(req, MultiExportSchema);
    const allProjects = await registry.list();
    const filterSet = new Set(body.projectIds);
    const entries: MultiProjectSnippetEntry[] = [];
    const exportedProjectIds: string[] = [];
    for (const proj of allProjects) {
      if (!filterSet.has(proj.id)) continue;
      const status = await getBridgeStatus({ projectRoot: proj.projectRoot, includeSecret: true });
      if (!canExportToExtension(proj.safetyMode, status) || !isStaticBearerToken(status.token)) continue;
      exportedProjectIds.push(proj.id);
      entries.push({
        name: proj.name,
        endpointUrl: status.localMcpUrl ?? `http://127.0.0.1:${proj.port}/mcp`,
        token: status.token
      });
    }
    if (entries.length === 0) {
      throw new StudioHttpError(
        400,
        "联合导出仅支持运行中的极致只读项目，且须使用静态 Bearer Token。"
      );
    }
    const { configJson, serverNames } = generateMultiProjectSuperAssistantConfig(entries, { maskSecret: false });
    const { configJson: previewJson } = generateMultiProjectSuperAssistantConfig(entries, {
      maskSecret: !body.includeSecrets
    });
    const registryDir = await registry.ensureRegistryDir();
    const filePath = body.previewOnly
      ? path.join(registryDir, "mcp-superassistant.multi.json")
      : await writePrivateFileAtomic(registryDir, "mcp-superassistant.multi.json", `${configJson}\n`);
    const proxyCommand = superAssistantProxyCommand(filePath);
    sendJson(res, 200, {
      filePath,
      proxyCommand,
      serverNames,
      exportedProjectIds,
      serverCount: serverNames.length,
      configPreview: previewJson
    });
    return;
  }

  sendJson(res, 404, { error: "API route not found." });
}

function supportsDirectEdit(root: string): boolean {
  try {
    new WorkspaceEditService(root);
    return true;
  } catch {
    return false;
  }
}

async function enrichProjectRecord(record: StudioProjectRecord) {
  const [status, recentAudit] = await Promise.all([
    getBridgeStatus({ projectRoot: record.projectRoot, includeSecret: false }),
    readRecentAuditEntries(record.projectRoot, 100).catch(() => [])
  ]);
  let allowed = 0;
  let denied = 0;
  for (const item of recentAudit) {
    if (item.action === "allow") allowed += 1;
    else denied += 1;
  }
  const managedBy = record.managedBy ?? "studio";
  const cliRuntimeOverride = managedBy === "studio" && Boolean(status.running) && status.managedBy === "cli";
  const activePort = status.running ? (status.configSummary?.port ?? record.port) : record.port;
  return {
    ...record,
    managedBy,
    port: activePort,
    savedPort: record.port,
    cliRuntimeOverride,
    status,
    auditSummary: {
      latestAt: recentAudit[0]?.timestamp,
      total: recentAudit.length,
      allowed,
      denied
    }
  };
}

export function isNativeFolderPickerSupported(platform: NodeJS.Platform = process.platform): boolean {
  if (platform === "win32" || platform === "darwin") return true;
  if (platform === "linux") return commandExists("zenity") || commandExists("kdialog");
  return false;
}

export function normalizePickedPath(raw: string, platform: NodeJS.Platform = process.platform): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (platform === "win32") {
    if (/^[A-Za-z]:[\\/]?$/.test(trimmed)) return `${trimmed.slice(0, 2)}\\`;
    return trimmed.replace(/[\\/]+$/, "");
  }
  return trimmed.replace(/\/+$/, "") || "/";
}

// Windows PowerShell 5.1 ships WinForms' COM definitions for the Explorer dialog.
// Request folders directly so confirming a highlighted child returns that child.
const windowsFolderPicker = `
function Show-StudioPicker($owner) {
  $title = '选择要桥接的本地项目文件夹'
  $native = 'System.Windows.Forms.FileDialogNative+'
  $class = $asm.GetType($native + 'FileOpenDialogRCW')
  $dialog = $asm.GetType($native + 'IFileDialog')
  $item = $asm.GetType($native + 'IShellItem')
  $fos = $asm.GetType($native + 'FOS')
  $sigdn = $asm.GetType($native + 'SIGDN')
  if (-not ($class -and $dialog -and $item -and $fos -and $sigdn)) {
    $browser = New-Object System.Windows.Forms.FolderBrowserDialog
    try {
      $browser.Description = $title
      if ($browser.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) {
        return $browser.SelectedPath
      }
    } finally { $browser.Dispose() }
    return
  }

  $dlg = [Activator]::CreateInstance($class)
  $result = [object[]]@($null)
  try {
    $options = [object[]]@($null)
    [void]$dialog.GetMethod('GetOptions').Invoke($dlg, $options)
    $options[0] = $options[0] -bor $fos::FOS_PICKFOLDERS -bor $fos::FOS_FORCEFILESYSTEM -bor $fos::FOS_PATHMUSTEXIST
    [void]$dialog.GetMethod('SetOptions').Invoke($dlg, $options)
    [void]$dialog.GetMethod('SetTitle').Invoke($dlg, @($title))
    [void]$dialog.GetMethod('SetOkButtonLabel').Invoke($dlg, @('选择文件夹'))
    $hr = $dialog.GetMethod('Show').Invoke($dlg, @($owner.Handle))
    if ($hr -eq 0x800704C7) { return } # ERROR_CANCELLED
    [Runtime.InteropServices.Marshal]::ThrowExceptionForHR($hr)
    [void]$dialog.GetMethod('GetResult').Invoke($dlg, $result)
    $name = [object[]]@($sigdn::SIGDN_FILESYSPATH, $null)
    [void]$item.GetMethod('GetDisplayName').Invoke($result[0], $name)
    return $name[1]
  } finally {
    if ($result[0]) { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($result[0]) }
    [void][Runtime.InteropServices.Marshal]::ReleaseComObject($dlg)
  }
}`;

const windowsAgentFilePicker = `
function Show-StudioPicker($owner) {
  $dlg = New-Object System.Windows.Forms.OpenFileDialog
  try {
    $dlg.Title = '选择本地 Agent 可执行文件或 JS 入口'
    $dlg.Filter = 'Agent 可执行文件 (*.exe;*.js;*.mjs;*.cjs)|*.exe;*.js;*.mjs;*.cjs|所有文件 (*.*)|*.*'
    $dlg.CheckFileExists = $true
    $dlg.CheckPathExists = $true
    if ($dlg.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) {
      return $dlg.FileName
    }
  } finally { $dlg.Dispose() }
}`;

export function buildWindowsOpenFileDialogScript(mode: "directory" | "file"): string {
  return [
    "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
    "Add-Type -AssemblyName System.Windows.Forms",
    "Add-Type -AssemblyName System.Drawing",
    "$asm = [System.Windows.Forms.Form].Assembly",
    "$bf = [System.Reflection.BindingFlags]'Static,Public,NonPublic'",
    mode === "directory" ? windowsFolderPicker : windowsAgentFilePicker,
    "$unm = $asm.GetType('System.Windows.Forms.UnsafeNativeMethods')",
    "$snm = $asm.GetType('System.Windows.Forms.SafeNativeMethods')",
    "$getWin = if ($unm) { $unm.GetMethod('GetWindow', $bf) } else { $null }",
    "$setFg = if ($unm) { $unm.GetMethod('SetForegroundWindow', $bf) } else { $null }",
    "$setPos = if ($snm) { $snm.GetMethod('SetWindowPos', $bf) } else { $null }",
    "$hrTop = [System.Runtime.InteropServices.HandleRef]::new($null, [IntPtr]::new(-1))",
    "$wa = [System.Windows.Forms.Screen]::FromPoint([System.Windows.Forms.Cursor]::Position).WorkingArea",
    "$owner = New-Object System.Windows.Forms.Form",
    "$owner.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::None",
    "$owner.ShowInTaskbar = $false",
    "$owner.StartPosition = [System.Windows.Forms.FormStartPosition]::Manual",
    "$owner.Location = New-Object System.Drawing.Point(($wa.Left + [int]($wa.Width / 2)), ($wa.Top + [int]($wa.Height / 2)))",
    "$owner.Size = New-Object System.Drawing.Size(1, 1)",
    "$owner.Opacity = 0",
    "$owner.TopMost = $true",
    "$script:picked = ''",
    "$script:pickerError = $null",
    "$script:ticks = 0",
    "$script:promoted = 0",
    "$timer = New-Object System.Windows.Forms.Timer",
    "$timer.Interval = 50",
    "$timer.Add_Tick({",
    "  $script:ticks++",
    "  if ($script:ticks -gt 60 -or -not $getWin -or -not $setPos) { $timer.Stop(); return }",
    "  try {",
    "    $oh = $owner.Handle",
    "    $popup = $getWin.Invoke($null, [object[]]@([System.Runtime.InteropServices.HandleRef]::new($owner, $oh), 6))",
    "    if ($popup -is [IntPtr] -and $popup -ne [IntPtr]::Zero -and $popup -ne $oh) {",
    "      $hrPop = [System.Runtime.InteropServices.HandleRef]::new($null, $popup)",
    "      [void]$setPos.Invoke($null, [object[]]@($hrPop, $hrTop, 0, 0, 0, 0, 0x0043))",
    "      if ($setFg) { [void]$setFg.Invoke($null, [object[]]@($hrPop)) }",
    "      $script:promoted++",
    "      if ($script:promoted -ge 4) { $timer.Stop() }",
    "    }",
    "  } catch { $timer.Stop() }",
    "})",
    "$owner.Add_Shown({",
    "  $owner.Activate()",
    "  try {",
    "    $hrO = [System.Runtime.InteropServices.HandleRef]::new($owner, $owner.Handle)",
    "    if ($setPos) { [void]$setPos.Invoke($null, [object[]]@($hrO, $hrTop, 0, 0, 0, 0, 0x0043)) }",
    "    if ($setFg) { [void]$setFg.Invoke($null, [object[]]@($hrO)) }",
    "  } catch {}",
    "  $timer.Start()",
    "  try {",
    "    $script:picked = Show-StudioPicker $owner",
    "  } catch {",
    "    $script:pickerError = $_",
    "  } finally {",
    "    $timer.Stop()",
    "    $owner.Close()",
    "  }",
    "})",
    "[void]$owner.ShowDialog()",
    "$timer.Dispose()",
    "$owner.Dispose()",
    "if ($script:pickerError) { throw $script:pickerError }",
    "if ($script:picked) { [Console]::Out.Write($script:picked) }"
  ].join("\n");
}

function relayDeployCommand(): string {
  // This branch still shares its version with the published 0.5.1, whose CLI
  // lacks relay deploy. Use the local CLI for that build and source checkouts.
  if (REPOSPACE_VERSION !== "0.5.1" && !fsSync.existsSync(path.join(REPO_ROOT, "relay", "console", "package.json"))) {
    return `npx repospace@${REPOSPACE_VERSION} relay deploy`;
  }
  const cli = path.join(REPO_ROOT, "bin", "repospace.mjs");
  const quoted = process.platform === "win32" ? cli.replace(/['‘’‚‛]/g, "$&$&") : cli.replaceAll("'", "'\\''");
  return `node -- '${quoted}' relay deploy`;
}

export function buildWindowsRelayTerminalScript(desktopOAuth: boolean): string {
  // Only fixed arguments enter the command. Paths are passed as data.
  return [
    "$ErrorActionPreference = 'Stop'",
    `$arguments = '-- "' + $env:REPOSPACE_RELAY_TERMINAL + '"${desktopOAuth ? " --desktop-oauth" : ""}'`,
    "Start-Process -FilePath $env:REPOSPACE_NODE -ArgumentList $arguments -WorkingDirectory $env:REPOSPACE_INSTALL -WindowStyle Normal"
  ].join("\n");
}

async function openRelayDeployTerminal(desktopOAuth: boolean): Promise<void> {
  const powershell = path.join(process.env.SystemRoot!, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const script = buildWindowsRelayTerminalScript(desktopOAuth);
  await execFileAsync(powershell, ["-NoProfile", "-NonInteractive", "-Command", script], {
    windowsHide: true, timeout: 10000, cwd: REPO_ROOT,
    env: { ...process.env, REPOSPACE_NODE: process.execPath, REPOSPACE_INSTALL: REPO_ROOT,
      REPOSPACE_RELAY_TERMINAL: path.join(REPO_ROOT, "bin", "relay-terminal.mjs") }
  });
}

async function runWindowsPowerShellDialog(script: string): Promise<{ supported: boolean; path?: string; cancelled?: boolean }> {
  // Use plain -Command via execFile (never -EncodedCommand, which Windows AV/EDR commonly blocks).
  const { stdout } = await execFileAsync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-STA", "-Command", script],
    { timeout: 120000, windowsHide: true, encoding: "utf8" }
  );
  const selected = normalizePickedPath(stdout, "win32");
  return selected ? { supported: true, path: selected } : { supported: true, cancelled: true };
}

export function isNativePickerCancelError(error: unknown, platform: NodeJS.Platform = process.platform): boolean {
  if (platform === "linux" && typeof error === "object" && error !== null && (error as { code?: unknown }).code === 1) {
    return true;
  }
  const message = error instanceof Error ? error.message : String(error);
  return /User canceled|-128|code 1\b/i.test(message);
}

async function pickDirectoryNatively(): Promise<{ supported: boolean; path?: string; cancelled?: boolean }> {
  try {
    if (process.platform === "win32") {
      return await runWindowsPowerShellDialog(buildWindowsOpenFileDialogScript("directory"));
    }
    if (process.platform === "darwin") {
      const { stdout } = await execFileAsync(
        "osascript",
        ["-e", "activate", "-e", 'POSIX path of (choose folder with prompt "选择要桥接的本地项目文件夹")'],
        { timeout: 120000 }
      );
      return { supported: true, path: normalizePickedPath(stdout, "darwin") };
    }
    if (process.platform === "linux") {
      if (commandExists("zenity")) {
        const { stdout } = await execFileAsync(
          "zenity",
          ["--file-selection", "--directory", "--title=选择要桥接的本地项目文件夹"],
          { timeout: 120000 }
        );
        const selected = normalizePickedPath(stdout, "linux");
        return selected ? { supported: true, path: selected } : { supported: true, cancelled: true };
      }
      if (commandExists("kdialog")) {
        const { stdout } = await execFileAsync(
          "kdialog",
          ["--getexistingdirectory", "--title", "选择要桥接的本地项目文件夹"],
          { timeout: 120000 }
        );
        const selected = normalizePickedPath(stdout, "linux");
        return selected ? { supported: true, path: selected } : { supported: true, cancelled: true };
      }
    }
    return { supported: false };
  } catch (error) {
    if (isNativePickerCancelError(error)) {
      return { supported: true, cancelled: true };
    }
    return { supported: false };
  }
}

async function pickFileNatively(): Promise<{ supported: boolean; path?: string; cancelled?: boolean }> {
  try {
    if (process.platform === "win32") {
      return await runWindowsPowerShellDialog(buildWindowsOpenFileDialogScript("file"));
    }
    if (process.platform === "darwin") {
      const { stdout } = await execFileAsync(
        "osascript",
        ["-e", "activate", "-e", 'POSIX path of (choose file with prompt "选择本地 Agent 可执行文件或 JS 入口")'],
        { timeout: 120000 }
      );
      return { supported: true, path: normalizePickedPath(stdout, "darwin") };
    }
    if (process.platform === "linux") {
      if (commandExists("zenity")) {
        const { stdout } = await execFileAsync(
          "zenity",
          ["--file-selection", "--title=选择本地 Agent 可执行文件或 JS 入口"],
          { timeout: 120000 }
        );
        const selected = normalizePickedPath(stdout, "linux");
        return selected ? { supported: true, path: selected } : { supported: true, cancelled: true };
      }
      if (commandExists("kdialog")) {
        const { stdout } = await execFileAsync(
          "kdialog",
          ["--getopenfilename", "--title", "选择本地 Agent 可执行文件或 JS 入口"],
          { timeout: 120000 }
        );
        const selected = normalizePickedPath(stdout, "linux");
        return selected ? { supported: true, path: selected } : { supported: true, cancelled: true };
      }
    }
    return { supported: false };
  } catch (error) {
    if (isNativePickerCancelError(error)) {
      return { supported: true, cancelled: true };
    }
    return { supported: false };
  }
}

async function serveStaticAsset(
  res: ServerResponse,
  staticDir: string,
  pathname: string,
  headOnly: boolean
): Promise<void> {
  if (!fsSync.existsSync(path.join(staticDir, "index.html"))) {
    sendJson(res, 503, {
      error: "Studio assets are missing. Check the installation with repospace doctor."
    });
    return;
  }

  const normalizedPath = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const candidate = path.resolve(staticDir, normalizedPath);
  const safePrefix = staticDir.endsWith(path.sep) ? staticDir : `${staticDir}${path.sep}`;
  let targetPath = candidate;

  if (!candidate.startsWith(safePrefix) && candidate !== staticDir) {
    sendJson(res, 403, { error: "Forbidden path." });
    return;
  }

  const stat = await fs.stat(targetPath).catch(() => undefined);
  if (!stat || !stat.isFile()) {
    targetPath = path.join(staticDir, "index.html");
  }

  const ext = path.extname(targetPath).toLowerCase();
  const contentType = CONTENT_TYPES[ext] ?? "application/octet-stream";
  const cacheControl = targetPath.includes(`${path.sep}assets${path.sep}`)
    ? "public, max-age=31536000, immutable"
    : "no-store";

  const data = await fs.readFile(targetPath);
  res.writeHead(200, {
    "Content-Type": contentType,
    "Content-Length": String(data.byteLength),
    "Cache-Control": cacheControl
  });
  if (headOnly) {
    res.end();
  } else {
    res.end(data);
  }
}

function applyBaseSecurityHeaders(res: ServerResponse): void {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'"
  );
}

function validateLoopbackHost(req: IncomingMessage, boundPort: number): boolean {
  const hostHeader = req.headers.host;
  const hostValue = (Array.isArray(hostHeader) ? hostHeader[0] : hostHeader)?.trim().toLowerCase();
  if (!hostValue) return false;
  const allowed = new Set([
    "127.0.0.1",
    "localhost",
    `127.0.0.1:${boundPort}`,
    `localhost:${boundPort}`
  ]);
  return allowed.has(hostValue);
}

function validateCsrfGuards(req: IncomingMessage, boundPort: number): boolean {
  const customHeader = req.headers["x-studio-request"];
  const customValue = Array.isArray(customHeader) ? customHeader[0] : customHeader;
  if (customValue !== "1") return false;

  const secFetchSite = req.headers["sec-fetch-site"];
  const fetchSiteValue = Array.isArray(secFetchSite) ? secFetchSite[0] : secFetchSite;
  if (fetchSiteValue && fetchSiteValue !== "same-origin" && fetchSiteValue !== "none") {
    return false;
  }

  const originHeader = req.headers.origin;
  if (!originHeader) return true;
  const originValue = (Array.isArray(originHeader) ? originHeader[0] : originHeader).trim().toLowerCase();
  return originValue === `http://127.0.0.1:${boundPort}` || originValue === `http://localhost:${boundPort}`;
}

function hasBrowserRequestHeaders(req: IncomingMessage): boolean {
  return (
    req.headers.origin !== undefined ||
    req.headers.referer !== undefined ||
    req.headers["sec-fetch-site"] !== undefined ||
    req.headers["sec-fetch-mode"] !== undefined ||
    req.headers["sec-fetch-dest"] !== undefined ||
    req.headers.cookie !== undefined
  );
}

function wantsHtmlNavigation(req: IncomingMessage): boolean {
  const acceptHeader = req.headers.accept;
  const accept = (Array.isArray(acceptHeader) ? acceptHeader.join(",") : acceptHeader ?? "").toLowerCase();
  return accept.includes("text/html");
}

function hasValidSessionCookie(req: IncomingMessage, sessions: Map<string, number>): boolean {
  const cookieToken = readCookie(req, STUDIO_COOKIE_NAME);
  if (!cookieToken) return false;
  const hash = sha256Hex(cookieToken);
  const expiresAt = sessions.get(hash);
  if (expiresAt && expiresAt > Date.now()) {
    return true;
  }
  if (expiresAt) {
    sessions.delete(hash);
  }
  return false;
}

async function readCachedBuildFingerprint(): Promise<string | undefined> {
  const parts: string[] = [];
  for (const stampPath of [
    path.join(REPO_ROOT, "node_modules", ".cache", "repospace", "build-stamp.json"),
    path.join(REPO_ROOT, "studio", "node_modules", ".cache", "repospace", "build-stamp.json")
  ]) {
    try {
      const raw = JSON.parse(await fs.readFile(stampPath, "utf8")) as { inputFingerprint?: unknown };
      if (typeof raw.inputFingerprint === "string" && raw.inputFingerprint.length > 0) {
        parts.push(raw.inputFingerprint);
      }
    } catch {
      // Optional cache file created by source-checkout launcher.
    }
  }
  if (parts.length === 0) return undefined;
  return sha256Hex(parts.join("|")).slice(0, 16);
}

function isAuthorized(req: IncomingMessage, sessions: Map<string, number>, bootstrapToken: string): boolean {
  if (hasValidSessionCookie(req, sessions)) {
    return true;
  }
  const authorization = req.headers.authorization;
  const headerValue = Array.isArray(authorization) ? authorization[0] : authorization;
  if (headerValue?.startsWith("Bearer ")) {
    const provided = headerValue.slice("Bearer ".length);
    return secretEquals(provided, bootstrapToken);
  }
  return false;
}

function createSession(sessions: Map<string, number>): string {
  const now = Date.now();
  for (const [hash, expiresAt] of sessions.entries()) {
    if (expiresAt <= now) sessions.delete(hash);
  }
  const token = randomBytes(32).toString("base64url");
  sessions.set(sha256Hex(token), now + SESSION_TTL_MS);
  return token;
}

function buildSessionCookie(token: string, ttlMs: number): string {
  const maxAge = Math.floor(ttlMs / 1000);
  return `${STUDIO_COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}`;
}

function buildClearSessionCookie(): string {
  return `${STUDIO_COOKIE_NAME}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`;
}

function readCookie(req: IncomingMessage, name: string): string | undefined {
  const raw = req.headers.cookie;
  const cookieHeader = Array.isArray(raw) ? raw.join("; ") : raw;
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(";")) {
    const trimmed = part.trim();
    const eqIndex = trimmed.indexOf("=");
    if (eqIndex <= 0) continue;
    if (trimmed.slice(0, eqIndex) === name) {
      try {
        return decodeURIComponent(trimmed.slice(eqIndex + 1));
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

function omitSecret<T extends { token?: string }>(status: T): Omit<T, "token"> {
  const { token: _ignored, ...rest } = status;
  return rest;
}

function statusForClient<
  T extends { token?: string; relayAuthMode?: string; configSummary?: { authMode?: string } }
>(status: T, includeSecrets: boolean): T | Omit<T, "token"> {
  const isRelayJwt =
    status.configSummary?.authMode === "relay-jwt" || status.relayAuthMode === "oauth";
  if (!includeSecrets || isRelayJwt) {
    return omitSecret(status);
  }
  return status;
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

// Local Studio view of a managed task. Only a pending request carries its details and the original prompt.
function handoffTaskView(t: CodexTask) {
  const pending = t.permission && !t.permission.decision ? t.permission : undefined;
  const error =
    t.status === "failed" && t.result?.stderrTail?.trim()
      ? t.result.stderrTail.trim().slice(0, 500)
      : undefined;
  const preexisting = new Set(t.result?.preexistingChanges ?? []);
  const changedFiles = t.result?.changedFiles.filter((file) => !preexisting.has(file)).slice(0, 20);
  return {
    taskId: t.id, title: t.title, providerId: t.providerId, status: t.status, createdAt: t.createdAt,
    startedAt: t.worker?.startedAt, finishedAt: t.result?.finishedAt, canceling: t.status === "running" && !!t.cancellation,
    grantId: t.permissionGrant?.id, changedFiles,
    ...(error ? { error } : {}),
    prompt: pending ? t.prompt : undefined,
    permission: pending && {
      id: pending.id, title: pending.title, canTrustTask: !!pending.sessionScope, requestedAt: pending.requestedAt,
      kind: pending.kind, tool: pending.tool, locations: pending.locations, fields: pending.fields, diffs: pending.diffs
    }
  };
}

async function readApiBody<T>(req: IncomingMessage, schema: z.ZodType<T>): Promise<T> {
  const parsed = schema.safeParse(await readJsonRequestBody(req, MAX_STUDIO_BODY_BYTES, {}));
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const location = issue?.path.length ? ` (${issue.path.join(".")})` : "";
    throw new StudioHttpError(400, `Invalid request${location}. ${issue?.message ?? ""}`.trim());
  }
  return parsed.data;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": String(Buffer.byteLength(payload, "utf8"))
  });
  res.end(payload);
}
