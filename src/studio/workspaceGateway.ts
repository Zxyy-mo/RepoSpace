import path from "node:path";
import type { z } from "zod";
import type { StudioProjectRegistry } from "./projectRegistry.js";
import { editWorkerCredentials, workerCredentialSummary, workerSecret } from "./workerCredentials.js";
import { WorkspaceProject } from "./workspaceProject.js";
import {
  type WorkspaceData,
  type WorkspaceSettings,
  type WorkspaceRequest,
  type CredentialRequest,
  membersFor,
  rootIdentity,
  scopeOf,
  syncMembers,
  readWorkspace,
  writeWorkspace,
  newSecret
} from "./workspaceSettings.js";
import {
  buildRuntimeConfig,
  DEFAULT_RELAY_ADMIN_TOKEN_ENV,
  getEnvTrustedRelayBaseUrl,
  normalizeRelayBaseUrl,
  prepareRelayConnector,
  readRelayStateIfExists,
  writePrivateFileAtomic
} from "../control/bridgeController.js";
import { relayCapabilities, type RelayConnectorState, type RelayCapability } from "../control/relayAuthorization.js";
import { isInside } from "../codexHandoff/privateState.js";
import { superAssistantProxyCommand } from "../control/clientSnippets.js";
import { runRelayRunner } from "../relay/runnerClient.js";
import { normalizeRelayProxyUrl } from "../net/envProxy.js";
import { startHttpMcpServer, type RunningHttpMcpServer, type WorkspaceChannel } from "../server/mcpServer.js";
import { compileWorkspaceRouter } from "../server/workspaceRouter.js";
import { isLoopbackPortFree } from "./instanceState.js";
import { acquireProcessLock } from "../utils/processLock.js";
import { ensureSafeDirectory } from "../utils/safeFile.js";

type Update = z.infer<typeof WorkspaceRequest>;
type Running = {
  settings: WorkspaceSettings;
  projects: Map<string, WorkspaceProject>;
  http: RunningHttpMcpServer;
  relay?: RelayConnectorState;
  abort: AbortController;
  attached: boolean;
  runner?: Promise<void>;
  release: () => void;
};

export class WorkspaceGateway {
  private live?: Running;
  private queue = Promise.resolve();
  private closed = false;

  constructor(private readonly registry: StudioProjectRegistry) {}

  get relayRoot() {
    return path.join(this.registry.getDirectory(), "workspace-service");
  }
  private get relayDir() {
    return path.join(this.registry.getDirectory(), "workspace-relay");
  }
  project(id: string) {
    return this.live?.projects.get(id);
  }
  async assertIndependent(root: string) {
    if (!this.live) return;
    const { real } = await rootIdentity(root);
    for (const project of this.live.projects.values()) {
      const active = project.config.workspace.root;
      if (isInside(active, real) || isInside(real, active))
        throw new Error("请先从共享工作区关闭「" + project.name + "」，再启动独立连接。");
    }
  }
  // The historical audit path is derived from the registered root, never supplied by the client.
  auditConfig(root: string) {
    return buildRuntimeConfig(root, 8765, "SECURE_MCP_TOKEN", { auditEnabled: true, safetyMode: "read-only-sandbox" });
  }
  private async serial<T>(action: () => Promise<T>): Promise<T> {
    const result = this.queue.then(action);
    this.queue = result.then(
      () => {},
      () => {}
    );
    return result;
  }

  private async status(data: WorkspaceData) {
    const projects = await this.registry.list();
    const live = this.live;
    const relay = await readRelayStateIfExists(path.join(this.relayDir, "relay-state.json"));
    return {
      settings: syncMembers(data.settings, projects),
      revision: data.revision,
      active: live?.settings,
      running: !!live,
      url: live?.http.url,
      relayAttached: live?.attached ?? false,
      workerCredentials: await workerCredentialSummary(this.registry.getDirectory()).catch(() => null),
      credentialProtection: process.platform === "win32" ? "windows" : "private-file",
      relayAdminTokenOrigin: process.env[DEFAULT_RELAY_ADMIN_TOKEN_ENV]?.trim()
        ? getEnvTrustedRelayBaseUrl()
        : undefined,
      relayConnectorId: relay?.connectorId,
      pairedOrigin: relay?.relayBaseUrl,
      publicMembers: data.publicMembers,
      publicAgentPaths: data.publicAgentPaths,
      publicUrl: relay ? relay.relayBaseUrl + "/mcp/" + encodeURIComponent(relay.connectorId) : undefined,
      relayRoot: this.relayRoot
    };
  }

  inspect() {
    return this.serial(async () => this.status(await readWorkspace(this.registry)));
  }
  credential(request: z.infer<typeof CredentialRequest>) {
    return this.serial(async () => {
      const data = await readWorkspace(this.registry);
      const item = data[request.channel];
      if (!item || !this.live?.settings.channels.includes(request.channel) || data.revision !== request.revision)
        throw new Error("连接已变更或未启动，请刷新工作区。");
      if (request.exportConfig && request.channel === "extension") {
        const config = {
          mcpServers: {
            repospace: {
              type: "streamable-http",
              url: this.live.http.url,
              headers: { Authorization: "Bearer " + item.token }
            }
          }
        };
        const filePath = await writePrivateFileAtomic(
          await this.registry.ensureRegistryDir(),
          "workspace-extension.json",
          JSON.stringify(config, null, 2)
        );
        return { filePath, proxyCommand: superAssistantProxyCommand(filePath) };
      }
      return { token: item.token };
    });
  }

  update(request: Update) {
    return this.serial(async () => {
      if (this.closed) throw new Error("Studio 已关闭。");
      const dir = await this.registry.ensureRegistryDir();
      const release =
        this.live?.release ?? (await acquireProcessLock(path.join(dir, "locks", "workspace.sqlite"), 500));
      try {
        const data = await readWorkspace(this.registry);
        if (request.revision !== data.revision) throw new Error("工作区已更新，请刷新后重试。");
        if (request.action === "stop") {
          await this.stop();
          await writeWorkspace(this.registry, data);
        } else if (request.action === "rotate") {
          const channel = request.channel;
          if (!this.live || !channel || channel === "public" || !data[channel]) throw new Error("请先启动本地连接。");
          data[channel].token = newSecret();
          await this.start(data, request, release);
        } else {
          if (!request.settings) throw new Error("缺少工作区设置。");
          if (request.action === "save" && this.live) throw new Error("工作区正在运行，请应用变更或先停止服务。");
          const settings = request.settings;
          const records = await this.registry.list();
          if (settings.members.some((m) => !records.some((p) => p.id === m.id)))
            throw new Error("项目列表已变更，请刷新后重试。");
          if (settings.relayBaseUrl) settings.relayBaseUrl = normalizeRelayBaseUrl(settings.relayBaseUrl).normalizedUrl;
          if (settings.relayProxyUrl) normalizeRelayProxyUrl(settings.relayProxyUrl);
          data.settings = syncMembers(settings, records);
          const empty = !settings.channels.some((channel) => membersFor(settings, channel).length);
          if (empty || request.action === "save") {
            if (empty) {
              await this.stop();
              delete data.local;
              delete data.extension;
              await this.clearPublicScope(data);
            }
            await writeWorkspace(this.registry, data);
          } else await this.start(data, request, release);
        }
        const origin = this.live?.relay?.relayBaseUrl;
        if (
          request.action === "start" &&
          request.rememberRelayToken &&
          request.relayAdminToken &&
          request.approveRelayBaseUrl &&
          origin &&
          origin === data.settings.relayBaseUrl
        ) {
          try {
            await editWorkerCredentials(dir, { action: "save", origin, token: request.relayAdminToken });
          } catch {
            return {
              ...(await this.status(data)),
              credentialWarning: "工作区已启动，但管理令牌未保存。请在「Worker 凭据」中重新保存。"
            };
          }
        }
        return this.status(data);
      } finally {
        if (!this.live) release();
      }
    });
  }

  // Revoking a channel must not resurrect its former grants on the next start.
  private async clearPublicScope(data: WorkspaceData) {
    const relay = await readRelayStateIfExists(path.join(this.relayDir, "relay-state.json"));
    if (relay?.workspaceScope?.length) {
      await writePrivateFileAtomic(this.relayDir, "relay-state.json", JSON.stringify({ ...relay, workspaceScope: [] }));
    }
    data.publicMembers = [];
    delete data.publicAgentPaths;
  }

  private async preparePublic(data: WorkspaceData, request: Update, projects: Map<string, WorkspaceProject>) {
    const settings = data.settings;
    if (!settings.relayBaseUrl || !request.approveRelayBaseUrl)
      throw new Error("请填写并确认你自己的 Worker 中继地址。");
    await ensureSafeDirectory(this.relayRoot, { privateOwner: true });
    await ensureSafeDirectory(this.relayDir, { privateOwner: true });
    const members = membersFor(settings, "public");
    const capabilities = new Set<RelayCapability>(["read"]);
    for (const member of members) {
      for (const cap of relayCapabilities(projects.get(member.id)!.config)) capabilities.add(cap);
      if (member.agents.length) capabilities.add("handoff");
    }
    const identities = new Map(Array.from(projects, ([id, p]) => [id, p.identity]));
    const scope = scopeOf(members, identities, settings);
    const plan = await prepareRelayConnector(
      {
        projectRoot: this.relayRoot,
        stateDir: this.relayDir,
        relayBaseUrl: settings.relayBaseUrl,
        relayAuthMode: "oauth",
        clientPreset: "public",
        relayLabel: settings.name,
        relayAdminToken: request.relayAdminToken,
        relayProxyUrl: settings.relayProxyUrl,
        trustedRelayBaseUrls: [settings.relayBaseUrl],
        allowInheritedRelayAdminToken: false
      },
      this.relayDir,
      [...capabilities],
      scope,
      (origin) => workerSecret(this.registry.getDirectory(), origin, "token")
    );
    data.publicMembers = members;
    data.publicAgentPaths = settings.agentPaths;
    return plan;
  }

  private async start(data: WorkspaceData, request: Update, release: () => void) {
    const settings = data.settings;
    if (!settings.channels.length) throw new Error("请至少启用一种接入渠道。");
    const privateDir = this.registry.getDirectory();
    const records = await this.registry.list();
    const old = this.live;
    if (old?.settings.port !== settings.port && !(await isLoopbackPortFree(settings.port)))
      throw new Error("端口 " + settings.port + " 已被占用，请在工作区设置中选择其他端口。");
    const projects = new Map<string, WorkspaceProject>();
    let next: Running | undefined;
    try {
      for (const member of settings.members) {
        if (!member.enabled || !member.channels.some((c) => settings.channels.includes(c))) continue;
        const record = records.find((p) => p.id === member.id);
        if (!record) throw new Error("项目已移除，请刷新后重试。");
        const p = await WorkspaceProject.prepare(record, member, settings, privateDir, old?.projects.get(record.id));
        projects.set(p.id, p);
        for (const other of records) {
          if (other.id !== p.id && isInside(p.config.workspace.root, other.projectRoot))
            throw new Error(
              "「" + p.name + "」包含项目「" + other.name + "」，无法分别限制访问。请选择互不重叠的目录。"
            );
        }
        for (const other of projects.values()) {
          if (
            p !== other &&
            (isInside(p.config.workspace.root, other.config.workspace.root) ||
              isInside(other.config.workspace.root, p.config.workspace.root))
          )
            throw new Error("项目目录重叠，无法独立授权。请检查「" + p.name + "」和「" + other.name + "」。");
        }
      }
      if (!projects.size) throw new Error("请先开放至少一个项目，并为它选择已启用的接入渠道。");
      for (const project of projects.values()) {
        for (const file of Object.values(project.agentConfig?.codexHandoff.agents ?? {})) {
          if (file && [...projects.values()].some((p) => isInside(p.config.workspace.root, file)))
            throw new Error("请将本地 Agent 安装在所有已开放项目的目录之外。");
        }
      }
      const identities = new Map(Array.from(projects, ([id, p]) => [id, p.identity]));
      for (const channel of ["local", "extension"] as const) {
        if (!settings.channels.includes(channel)) {
          delete data[channel];
          continue;
        }
        const scope = scopeOf(membersFor(settings, channel), identities, settings);
        const saved = data[channel];
        const token = saved && !scope.some((key) => !saved.scope.includes(key)) ? saved.token : newSecret();
        data[channel] = { token, scope };
      }
      const plan = membersFor(settings, "public").length
        ? await this.preparePublic(data, request, projects)
        : undefined;
      const gateway = buildRuntimeConfig(
        this.relayRoot,
        settings.port,
        "SECURE_MCP_TOKEN",
        {
          host: "127.0.0.1",
          allowedHosts: ["127.0.0.1", "localhost"],
          clientPreset: plan ? "public" : "local-cli",
          sessionMode: "auto",
          relayProxyUrl: settings.relayProxyUrl || undefined
        },
        plan?.connector
      );
      const tokens = {
        local: data.local?.token,
        extension: data.extension?.token,
        public: plan ? newSecret() : undefined
      };
      const targets = (channel: WorkspaceChannel) => membersFor(settings, channel).map((m) => projects.get(m.id)!);
      const routers = new Map(settings.channels.map((channel) => [channel, compileWorkspaceRouter(targets(channel))]));
      // Validate the new configuration and finish remote approval before retiring a live listener.
      const relay = plan?.commit ? await plan.commit() : plan?.connector;
      if (plan?.commit) await writePrivateFileAtomic(this.relayDir, "relay-state.json", JSON.stringify(relay));
      if (old && settings.port === old.settings.port) {
        await old.http.close();
        this.live = undefined;
      }
      const http = await startHttpMcpServer(gateway, {
        tokens,
        createServer: (channel) => {
          if (!next || this.live !== next) throw new Error("工作区正在更新。");
          return routers.get(channel)!();
        }
      });
      next = { http, settings, projects, abort: new AbortController(), attached: false, release };
      next.relay = relay;
      if (!relay) await this.clearPublicScope(data);
      await writeWorkspace(this.registry, data);
      if (old) await this.dispose(old, projects, this.live !== old);
      this.live = next;
      for (const project of projects.values()) project.start();
      if (next.relay) {
        const captured = next;
        const relay = next.relay;
        next.runner = runRelayRunner({
          ...gateway.relay,
          relayBaseUrl: relay.relayBaseUrl,
          connectorId: relay.connectorId,
          pairingSecret: relay.pairingSecret,
          localMcpUrl: http.url,
          localRelaySecret: tokens.public,
          signal: next.abort.signal,
          onAttached: (value) => {
            captured.attached = value;
          }
        }).catch(() => {
          captured.attached = false;
        });
      }
    } catch (error) {
      await next?.http.close().catch(() => {});
      if (old && !this.live) await this.dispose(old, new Map(), true);
      await Promise.allSettled(
        [...projects.values()].filter((p) => old?.projects.get(p.id) !== p).map((p) => p.close())
      );
      throw error;
    }
  }

  private async dispose(session: Running, keep: Map<string, WorkspaceProject>, httpClosed = false) {
    session.abort.abort();
    await Promise.allSettled([
      ...(httpClosed ? [] : [session.http.close()]),
      ...[...session.projects.values()].filter((p) => keep.get(p.id) !== p).map((p) => p.close())
    ]);
  }

  private async stop() {
    const old = this.live;
    this.live = undefined;
    if (old) await this.dispose(old, new Map());
  }

  close() {
    this.closed = true;
    return this.serial(async () => {
      const release = this.live?.release;
      try {
        await this.stop();
      } finally {
        release?.();
      }
    });
  }
}
