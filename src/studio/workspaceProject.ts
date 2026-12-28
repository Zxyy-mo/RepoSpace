import { setTimeout as delay } from "node:timers/promises";
import path from "node:path";
import fs from "node:fs/promises";
import { isInside } from "../codexHandoff/privateState.js";
import { processNextCodexTask } from "../codexHandoff/worker.js";
import { writeWorkerHeartbeat } from "../codexHandoff/workerHeartbeat.js";
import { listCodexTasks, scanCodexTasks, cancelCodexTask } from "../codexHandoff/taskStore.js";
import type { RuntimeConfig } from "../config/config.js";
import {
  buildRuntimeConfig,
  bindDirectEditWorkspace,
  REPO_ROOT,
  getBridgeStatus
} from "../control/bridgeController.js";
import { WorkspaceEditService, type EditMutation } from "../workspaceEdit/service.js";
import type { StudioProjectRecord } from "./projectRegistry.js";
import { fingerprint, rootIdentity, type Member, type WorkspaceSettings } from "./workspaceSettings.js";

// A sandbox command can outlive the MCP request that launched it. Reserve the
// project at the actual point of writeback, including for background commands.
class SharedEdits extends WorkspaceEditService {
  constructor(private readonly project: WorkspaceProject) {
    super(project.config.workspace.root, project.config.workspace.directEditIdentity);
  }
  override mutate(input: EditMutation) {
    return input.action === "publish_snapshot"
      ? this.project.exclusive(() => super.mutate(input))
      : super.mutate(input);
  }
}

// Each project owns its queue, execution directory, audit trail and write coordinator.
// Combined access uses the two existing policies without weakening either standalone mode.
export class WorkspaceProject {
  readonly id: string;
  readonly name: string;
  readonly sandbox: boolean;
  readonly agents: Member["agents"];
  readonly config: RuntimeConfig;
  readonly agentConfig?: RuntimeConfig;
  readonly edits?: WorkspaceEditService;
  readonly key: string;
  private abort = new AbortController();
  private worker?: Promise<void>;
  private busy = false;
  private current?: Promise<unknown>;
  readonly active = () => !this.abort.signal.aborted;

  static async prepare(
    record: StudioProjectRecord,
    member: Member,
    settings: WorkspaceSettings,
    privateDir: string,
    previous?: WorkspaceProject
  ) {
    const { real, identity } = await rootIdentity(record.projectRoot);
    if (isInside(real, privateDir) || (isInside(privateDir, real) && !isInside(path.join(privateDir, "samples"), real)))
      throw new Error("项目目录不能与 Studio 的私有配置目录重叠。");
    if ((await getBridgeStatus({ projectRoot: real })).running)
      throw new Error("请先停止「" + record.name + "」的独立连接，再将它加入共享工作区。");
    const agents: RuntimeConfig["codexHandoff"]["agents"] = {};
    for (const id of member.agents) {
      const file = settings.agentPaths[id];
      if (!file) throw new Error("请为「" + record.name + "」配置 " + id + " 的可执行文件。");
      const executable = await fs.realpath(file);
      if (isInside(real, executable) || isInside(real, REPO_ROOT) || !(await fs.stat(executable)).isFile())
        throw new Error("本地 Agent 与 RepoSpace 需安装在项目目录之外。");
      agents[id] = executable;
    }
    const key = fingerprint([
      record.id,
      record.name,
      identity,
      record.maxReadBytes,
      record.maxBatchReadBytes,
      record.maxOutputBytes,
      member.sandbox,
      member.directEdit,
      agents,
      settings.relayProxyUrl
    ]);
    if (previous?.key === key && previous.active()) return previous;
    const common = {
      allowExec: member.sandbox,
      auditEnabled: true,
      toolProfile: "full" as const,
      relayProxyUrl: settings.relayProxyUrl || undefined,
      maxReadBytes: record.maxReadBytes,
      maxBatchReadBytes: record.maxBatchReadBytes,
      maxOutputBytes: record.maxOutputBytes
    };
    const handoff = member.agents.length
      ? buildRuntimeConfig(real, settings.port, "SECURE_MCP_TOKEN", {
          ...common,
          safetyMode: "sandbox-plus-handoff",
          handoffAgents: agents,
          codexQueuePath: path.join(privateDir, "queues", fingerprint([record.id, identity]))
        })
      : undefined;
    const config =
      member.directEdit || !handoff
        ? buildRuntimeConfig(real, settings.port, "SECURE_MCP_TOKEN", {
            ...common,
            safetyMode: member.directEdit
              ? "workspace-direct-edit"
              : member.sandbox
                ? "read-only-sandbox"
                : "read-only-strict"
          })
        : handoff;
    if (member.directEdit) bindDirectEditWorkspace(config, {}, path.join(REPO_ROOT, "dist", "index.js"));
    const project = new WorkspaceProject(record, member, config, handoff, key, identity);
    await project.edits?.recover();
    return project;
  }

  private constructor(
    record: StudioProjectRecord,
    member: Member,
    config: RuntimeConfig,
    agentConfig: RuntimeConfig | undefined,
    key: string,
    readonly identity: string
  ) {
    this.id = record.id;
    this.name = record.name;
    this.key = key;
    this.sandbox = member.sandbox;
    this.agents = member.agents;
    this.config = config;
    this.agentConfig = agentConfig;
    if (member.directEdit) this.edits = new SharedEdits(this);
  }

  async verifyRoot() {
    if (!this.active() || (await rootIdentity(this.config.workspace.root)).identity !== this.identity)
      throw new Error("项目已停用或目录已变化，请在 Studio 重新确认。");
  }

  async exclusive<T>(fn: () => Promise<T>): Promise<T> {
    if (this.busy || !this.active()) throw new Error("项目正在写入或执行 Agent 任务，请稍后重试。");
    this.busy = true;
    try {
      this.current = this.verifyRoot().then(fn);
      return (await this.current) as T;
    } finally {
      this.current = undefined;
      this.busy = false;
    }
  }

  start() {
    const config = this.agentConfig;
    if (!config || this.worker) return;
    const signal = this.abort.signal;
    const workerId = "studio-" + process.pid + "-" + this.id;
    this.worker = (async () => {
      while (!signal.aborted) {
        try {
          await this.verifyRoot();
          const pending = await listCodexTasks(config, { status: "queued", managed: true, limit: 1 });
          if (!pending.length) {
            await writeWorkerHeartbeat(config, { workerId, pid: process.pid, status: "idle", managed: true });
          } else {
            const result = await this.exclusive(() =>
              processNextCodexTask(config, { workerId, managed: true, signal })
            );
            if (result.processed) continue;
          }
        } catch {
          /* A busy or unavailable project does not block the other queues. */
        }
        await delay(config.codexHandoff.workerPollIntervalMs, undefined, { signal }).catch(() => {});
      }
    })();
  }

  async close() {
    this.abort.abort();
    await Promise.allSettled([this.current, this.worker, this.edits?.close()]);
    const config = this.agentConfig;
    if (config && this.worker) {
      for await (const task of scanCodexTasks(config)) {
        if (task.status === "queued" && task.providerId)
          await cancelCodexTask(config, task.id, "Workspace access stopped", { onlyManagedOrQueued: true });
      }
    }
  }
}
