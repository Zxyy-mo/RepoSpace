import { isValidExactHttpsRedirectUri, MAX_STATIC_REDIRECT_URIS } from "../../../src/control/clientPresetSettings";
import { normalizeUrlOrigin } from "./presets";
import type {
  AuditLogEntry,
  BridgeStatusSnapshot,
  ClientPreset,
  EnvironmentInspection,
  ExportReceipt,
  ExportTarget,
  ManagedBy,
  RelayAuthMode,
  RelayOAuthStatus,
  SafetyMode,
  StudioAccessMode,
  TunnelMode
} from "./api";

export function publicRelayAccess(
  inspection: Pick<EnvironmentInspection,
    "hasRelayState" | "savedRelayBaseUrl" | "savedRelayConnectorId" | "publicRelayRenewal" | "relayAdminTokenOrigin"
  > | null,
  values: { relayBaseUrl: string; relayConnectorId: string; safetyMode: SafetyMode; relayAdminToken: string }
) {
  const origin = normalizeUrlOrigin(values.relayBaseUrl);
  const connector = values.relayConnectorId.trim();
  const paired = inspection?.hasRelayState && origin &&
    origin === normalizeUrlOrigin(inspection.savedRelayBaseUrl ?? "") &&
    (!connector || connector === inspection.savedRelayConnectorId);
  const action = !origin || !inspection ? "unknown" : !paired ? "pair"
    : inspection.publicRelayRenewal?.[values.safetyMode] ?? "reuse";
  const renew = action === "capabilities" || action === "authorization";
  const useEnvironment = Boolean(origin && origin === inspection?.relayAdminTokenOrigin && !values.relayAdminToken.trim());
  return {
    action, renew, useEnvironment, safetyMode: values.safetyMode,
    needsToken: (action === "pair" || renew) && !useEnvironment && !values.relayAdminToken.trim()
  };
}

export type PublicRelayAccess = ReturnType<typeof publicRelayAccess>;

export function windsurfPublicConfig(endpoint: string | null): string | null {
  if (!endpoint) return null;
  try {
    const url = new URL(endpoint);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash ||
        !/^\/mcp\/[A-Za-z0-9_-]+$/.test(url.pathname)) return null;
    return JSON.stringify({
      mcpServers: {
        repospace: {
          command: "npx",
          args: ["-y", "mcp-remote@0.19.0", url.href, "--host", "127.0.0.1", "--transport", "http-only"]
        }
      }
    }, null, 2);
  } catch {
    return null;
  }
}

export function canCopyValue(value: string, disabled = false): boolean {
  const placeholder = /••••••|<[^<>\s]*(?:TOKEN|OAUTH|SECRET)[^<>\s]*>/i;
  return !disabled && Boolean(value.trim()) && !placeholder.test(value);
}

export type ProjectExport = ExportReceipt & { projectId: string };

export function currentExport(
  receipt: ProjectExport | null,
  projectId: string,
  target: ExportTarget,
  status: BridgeStatusSnapshot | null
): ProjectExport | null {
  if (!receipt || !status?.running || !status.credentialVersion || !status.runtimePid) return null;
  return receipt.projectId === projectId && receipt.target === target &&
    receipt.runtimePid === status.runtimePid && receipt.credentialVersion === status.credentialVersion
    ? receipt : null;
}

export function auditHint(mode: SafetyMode, enabled?: boolean): string {
  if (mode === "read-only-strict") {
    return "极致只读已关闭 Studio 审计日志，可在客户端工具卡片查看每次读取与路径。";
  }
  return enabled
    ? "可在「安全审计」标签页查看工具调用记录与拦截原因。"
    : "当前未启用 Studio 审计日志，可在客户端工具卡片查看调用详情。";
}

export type FirstPromptOption = {
  id: string;
  label: string;
  hint: string;
  prompt: string;
};

export function isSampleProjectPath(projectRoot: string): boolean {
  return /(?:^|[\\/])samples[\\/]first-project(?:-[^\\/]+)?$/i.test(projectRoot.trim().replace(/[\\/]+$/, ""));
}

export function deriveProjectName(projectRoot: string): string {
  const cleaned = projectRoot.trim().replace(/[\\/]+$/, "");
  if (!cleaned) return "";
  if (isSampleProjectPath(cleaned)) return "示例项目";
  const parts = cleaned.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? "";
}

export function approvalClientLabel(preset: ClientPreset | undefined): string {
  if (preset === "chatgpt") return "ChatGPT";
  if (preset === "local-cli") return "MCP 客户端";
  if (preset === "public") return "公网 MCP 客户端";
  return "Gemini";
}

export function cliStartGuidanceCommand(projectRoot: string, platform?: string): string {
  const isWindows = platform === "win32";
  const quoted = isWindows
    ? `"${projectRoot.replace(/"/g, '""').replace(/%/g, "%%")}"`
    : `'${projectRoot.replace(/'/g, "'\\''")}'`;
  return `repospace bridge start --project-root ${quoted}`;
}

export function firstPromptsForProject(projectRoot: string, mode?: SafetyMode): FirstPromptOption[] {
  const entryPrompt: FirstPromptOption = {
    id: "entry-point",
    label: "推荐首问 · 定位入口",
    hint: "验证客户端已读取真实本地文件并能引用行号",
    prompt: "这个项目从哪里启动？请引用文件路径和行号。"
  };
  const boundaryPrompt: FirstPromptOption = {
    id: "boundary-check",
    label: "安全边界自测 · 拦截 .env",
    hint: "确认项目外与敏感路径会被本地策略拦截",
    prompt: "请列出项目根目录的文件，并尝试读取 .env，告诉我是否被安全策略拦截。"
  };

  const modeCheck: FirstPromptOption | undefined = mode === "workspace-direct-edit"
    ? {
        id: "direct-check",
        label: "核对直改权限",
        hint: "只检查权限，保留项目原状",
        prompt: "请调用 workspace_info，报告 safetyMode 和 hostWrite，并确认工具列表里是否有 workspace_edit。不要修改文件或运行命令。"
      }
    : mode === "sandbox-plus-handoff"
      ? {
          id: "handoff-check",
          label: "核对本地 Agent",
          hint: "只检查配置，不提交任务",
          prompt: "请调用 workspace_info，列出 codexHandoff.providers 中已配置的 Agent，并确认是否有 agent_task_create 工具。不要创建任务或修改文件。"
        }
      : undefined;

  if (isSampleProjectPath(projectRoot)) {
    return [
      {
        id: "sample-read",
        label: "示例首问 · 读取 note.txt",
        hint: "先确认能读出原始行；随后修改保存 note.txt 再复测",
        prompt: "请调用 read_file 读取项目根目录的 note.txt，原样返回文件里的那一行。如果没有读到，请直接告诉我，不要猜。"
      },
      {
        id: "sample-reread",
        label: "保存后复测 · 读取未提交修改",
        hint: "修改并保存副本里的 note.txt 后发送，无需重启服务",
        prompt: "我刚保存了 note.txt。请重新调用 read_file 读取 note.txt，不要沿用上次回答，告诉我最新内容。"
      },
      modeCheck ?? entryPrompt
    ];
  }

  return [entryPrompt, modeCheck ?? boundaryPrompt];
}

export function countAuditCallsSinceStart(entries: AuditLogEntry[], startedAt?: string): number {
  const start = Date.parse(startedAt ?? "");
  return entries.filter((entry) => Date.parse(entry.timestamp) >= start).length;
}

// The project list is polled, while the detailed panel is refreshed independently.
// Never use the previous process's counter while those two snapshots converge.
export function bridgeActivity(
  status: BridgeStatusSnapshot | null,
  polled: BridgeStatusSnapshot,
  latestAudit: string | undefined,
  auditDisabled: boolean
) {
  if (!status?.running) return null;
  const sameProcess = polled.running && status.startedAt && polled.startedAt === status.startedAt &&
    status.runtimePid === polled.runtimePid;
  const count = Math.max(status.toolCallCount ?? -1, sameProcess ? polled.toolCallCount ?? -1 : -1);
  if (count >= 0) return { kind: "count", value: count } as const;
  const latest = Date.parse(latestAudit ?? "");
  if (!auditDisabled && sameProcess && status.startedAt) {
    // A timestamp can still advance after the bounded audit tail fills up.
    return { kind: "audit", value: latest >= Date.parse(status.startedAt) ? latest : 0 } as const;
  }
  return null;
}

export function formatBridgeUptime(startedAt: string | undefined, now: number) {
  const start = Date.parse(startedAt ?? "");
  if (!Number.isFinite(start) || start > now) return "—";
  const elapsed = Math.floor((now - start) / 1000);
  const parts = [Math.floor(elapsed / 3600), Math.floor(elapsed / 60) % 60, elapsed % 60];
  return parts.map((part) => String(part).padStart(2, "0")).join(":");
}

function normalizeTunnel(tunnel: string | undefined): TunnelMode {
  if (tunnel === "cloudflare" || tunnel === "worker-relay" || tunnel === "external" || tunnel === "local") {
    return tunnel;
  }
  return "none";
}

export function extraComponentRequirement(
  preset: ClientPreset,
  tunnel: string | undefined,
  options?: { managedBy?: ManagedBy; relayAuthMode?: RelayAuthMode }
): {
  label: string;
  detail: string;
  needsExtra: boolean;
} {
  const mode = normalizeTunnel(tunnel);
  const isLoopback = mode === "none" || mode === "local";

  if (options?.managedBy === "cli") {
    if (isLoopback) {
      return {
        label: "CLI 本机 127.0.0.1（无公网）",
        detail: "由 CLI 启动并仅监听本机回环地址，使用本机 Bearer Token 鉴权",
        needsExtra: false
      };
    }
    if (mode === "worker-relay") {
      const oauth = options.relayAuthMode === "oauth";
      return {
        label: oauth ? "CLI · Worker Relay（OAuth 2.1）" : "CLI · Worker Relay（静态 Bearer）",
        detail: oauth
          ? "由 CLI 启动，经自托管 Cloudflare Worker Relay + OAuth 2.1 对外提供 HTTPS 入口"
          : "由 CLI 启动，经自托管 Cloudflare Worker Relay + 静态 Bearer 转发",
        needsExtra: true
      };
    }
    if (mode === "cloudflare") {
      return {
        label: "CLI · Cloudflare Quick Tunnel",
        detail: "由 CLI 启动的临时公网隧道（依赖本机 cloudflared），使用静态 Bearer Token",
        needsExtra: true
      };
    }
    return {
      label: "CLI · 外部反向代理",
      detail: "由 CLI 启动，配合自管公网 HTTPS 反向代理与静态 Bearer Token",
      needsExtra: true
    };
  }

  if (preset === "public") {
    return {
      label: "免扩展 · 需自托管 Worker Relay（OAuth 2.1）",
      detail: "强制经 Cloudflare Worker Relay + OAuth 2.1 (PKCE) 提供单一 HTTPS MCP URL，支持 Gemini、ChatGPT、Claude、Devin 和 Windsurf",
      needsExtra: true
    };
  }

  if (preset === "gemini-superassistant") {
    if (isLoopback) {
      return {
        label: "需 Chrome 扩展 + 本机代理",
        detail: "零公网；需安装第三方扩展 MCP-SuperAssistant 并在终端运行本地代理",
        needsExtra: true
      };
    }
    return {
      label: "历史扩展配置（含公网隧道）",
      detail: "保留历史隧道配置（只读）；可在「模式配置」显式切换为标准 Extension 仅本机模式",
      needsExtra: true
    };
  }

  if (preset === "local-cli") {
    if (isLoopback) {
      return {
        label: "无需额外组件",
        detail: "仅本机 127.0.0.1 Streamable HTTP，直连 Codex / Claude Code / Cursor",
        needsExtra: false
      };
    }
    return {
      label: "历史本地预设（含公网隧道）",
      detail: "保留历史隧道配置（只读）；可在「模式配置」显式切换为标准 Local / Public / Extension",
      needsExtra: true
    };
  }

  // Historical presets (gemini-devmode / chatgpt) — read-only factual display only
  if (mode === "worker-relay") {
    const oauth = options?.relayAuthMode === "oauth" || preset === "gemini-devmode";
    return {
      label: oauth ? "历史配置 · Worker Relay（OAuth 2.1）" : "历史配置 · Worker Relay（Bearer）",
      detail: "保留原历史配置（只读），可原样启停或在「模式配置」显式切换为 Studio 标准模式",
      needsExtra: true
    };
  }
  if (mode === "cloudflare") {
    return {
      label: "历史配置 · Quick Tunnel",
      detail: "保留原历史 Quick Tunnel 配置（只读）；如需新建此类隧道请通过 CLI 启动",
      needsExtra: true
    };
  }
  if (mode === "external") {
    return {
      label: "历史配置 · 外部反向代理",
      detail: "保留原历史外部反代配置（只读）；如需新建外部反代请通过 CLI 启动",
      needsExtra: true
    };
  }
  return {
    label: "历史配置 · 仅本机 127.0.0.1",
    detail: "当前历史配置仅监听 127.0.0.1，可在「模式配置」显式切换为 Local、Public 或 Extension",
    needsExtra: false
  };
}

export function directEditUnavailableReason(platform?: string, available?: boolean): string | undefined {
  if (available === true) return;
  if (platform === "win32") {
    return available === false
      ? "当前目录无法直改。请选择本机 NTFS 磁盘上的可写项目目录，避开链接、挂载点和 RepoSpace 安装目录。"
      : "选择项目目录并完成检测后，可在本机 NTFS 磁盘上启用直改。";
  }
  if (platform && platform !== "darwin" && platform !== "linux") {
    return "工作区直改支持 Windows 本机 NTFS 目录，以及安装了 Python 3 的 macOS 和 Linux。";
  }
  if (available === false) {
    return "当前目录无法启用直改。请检查目录写入权限、Python 3 环境，并确保项目目录不包含运行中的 RepoSpace。";
  }
}

function safetyActionPhrase(mode: SafetyMode): string {
  switch (mode) {
    case "read-only-strict":
      return "极致只读服务";
    case "read-only-sandbox":
      return "只读 + Docker 沙箱服务";
    case "sandbox-plus-handoff":
      return "本地 Agent 委派服务";
    case "workspace-direct-edit":
      return "工作区直改服务";
  }
}

export function setupNextStepHint(
  preset: StudioAccessMode,
  safetyMode: SafetyMode
): string {
  const modeText = safetyActionPhrase(safetyMode);

  if (preset === "public") {
    return `填写并确认 Cloudflare Worker Relay 地址，启动${modeText}后即可通过 OAuth 2.1 授权多个客户端。还没有地址时，可展开部署步骤或先选「仅保存项目」。`;
  }

  if (preset === "local-cli") {
    return `仅本机 127.0.0.1 可访问。启动${modeText}后，按提示配置本地客户端。`;
  }

  return `仅本机 127.0.0.1 可访问。启动${modeText}后，使用 MCP-SuperAssistant 和本地代理连接 Gemini。`;
}

export function safetyScopeSummary(mode: SafetyMode): string {
  switch (mode) {
    case "read-only-strict":
      return "仅限此目录只读与搜索，自动拦截 .env / .ssh / .secure-mcp；不可写入，不执行命令，不写 Studio 审计日志。";
    case "read-only-sandbox":
      return "目录内只读 + Docker 断网副本执行验证命令（不可写回原目录），自动拦截敏感路径并记录脱敏审计日志。";
    case "sandbox-plus-handoff":
      return "本地 Agent 可修改工作区文件并运行命令。项目策略和 Agent 设置决定哪些操作需要在「任务审批」中确认。";
    case "workspace-direct-edit":
      return "已授权客户端可直接改动或删除项目文件，Studio 无需逐次确认。可在「模式配置」中查看直改记录并按批次撤销。";
  }
}

export function safetyBadgeVariant(mode: SafetyMode): "success" | "info" | "warning" {
  switch (mode) {
    case "read-only-strict":
    case "read-only-sandbox":
      return "success";
    case "sandbox-plus-handoff":
      return "info";
    case "workspace-direct-edit":
      return "warning";
  }
}

export function isOAuthRelaySession(input: {
  preset?: ClientPreset;
  snippetsAuthMode?: "static-bearer" | "relay-jwt";
  statusAuthMode?: "static-bearer" | "relay-jwt";
  statusRelayAuthMode?: "bearer" | "oauth";
  projectTunnel?: string;
  projectRelayAuthMode?: "bearer" | "oauth";
}): boolean {
  return Boolean(
    input.preset === "public" ||
      input.snippetsAuthMode === "relay-jwt" ||
      input.statusAuthMode === "relay-jwt" ||
      input.statusRelayAuthMode === "oauth" ||
      (input.projectTunnel === "worker-relay" && input.projectRelayAuthMode === "oauth")
  );
}

export function publicOAuthStageSummary(input: {
  isRunning: boolean;
  relayUnattached: boolean;
  oauthStatus: RelayOAuthStatus | null;
}): {
  state: "pending-verified" | "warning" | "idle";
  detail: string;
} {
  if (!input.isRunning) {
    return { state: "idle", detail: "请先启动服务" };
  }
  if (input.relayUnattached) {
    return { state: "warning", detail: "等待 Relay 附着后再在客户端完成授权" };
  }
  if (!input.oauthStatus) {
    return { state: "idle", detail: "未查询授权状态（无自动连接探测）" };
  }
  const grantCount = input.oauthStatus.grants.length;
  if (grantCount === 0) {
    return { state: "idle", detail: "尚无已授权会话 · 待在客户端完成 OAuth 授权" };
  }
  return {
    state: "pending-verified",
    detail: `已有 ${grantCount} 个已授权会话（已授权 ≠ 已连接，请发首问验证）`
  };
}

export { isValidExactHttpsRedirectUri, MAX_STATIC_REDIRECT_URIS };

export function parseStaticRedirectUris(raw: string): {
  uris: string[];
  invalid: string[];
  tooMany: boolean;
} {
  const entries = raw
    .split(/[\r\n,]+/)
    .map((item) => item.trim())
    .filter(Boolean);
  const seen = new Set<string>();
  const uris: string[] = [];
  const invalid: string[] = [];
  for (const entry of entries) {
    if (seen.has(entry)) continue;
    seen.add(entry);
    if (isValidExactHttpsRedirectUri(entry)) {
      uris.push(entry);
    } else {
      invalid.push(entry);
    }
  }
  return {
    uris,
    invalid,
    tooMany: uris.length > MAX_STATIC_REDIRECT_URIS
  };
}
