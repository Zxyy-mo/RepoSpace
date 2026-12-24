import { CLIENT_PRESET_SETTINGS, defaultClientOrigins, defaultsToOAuth } from "../../../src/control/clientPresetSettings";
import type {
  BridgeConfigSummary,
  BridgeStatusSnapshot,
  ClientPreset,
  ClientSnippetsBundle,
  RelayAuthMode,
  SafetyMode,
  StudioAccessMode,
  StudioProject,
  TunnelMode
} from "./api";

export { CLIENT_PRESET_SETTINGS, defaultsToOAuth };

export type ClientPresetOption = {
  id: StudioAccessMode;
  title: string;
  shortLabel: string;
  family: string;
  description: string;
  recommendedTunnel: "none" | "worker-relay";
  recommendedRelayAuthMode?: RelayAuthMode;
};

export const PRIMARY_CLIENT_PRESETS: ClientPresetOption[] = [
  {
    id: "local-cli",
    title: "连接本地工具",
    shortLabel: "Local · 本地 MCP",
    family: "Local",
    description: "在本机连接 Codex、Claude Code 或 Cursor，无需公网。",
    recommendedTunnel: "none"
  },
  {
    id: "public",
    title: "连接多个 AI",
    shortLabel: "Public · 公网 MCP",
    family: "Public",
    description: "通过自建中继，让 ChatGPT、Gemini 等共用一个网址。",
    recommendedTunnel: "worker-relay",
    recommendedRelayAuthMode: "oauth"
  },
  {
    id: "gemini-superassistant",
    title: "通过浏览器扩展",
    shortLabel: "Extension · 扩展",
    family: "Extension",
    description: "用 Chrome 扩展和本地代理接入 Gemini，无需公网。",
    recommendedTunnel: "none"
  }
];

export const CLIENT_PRESETS: ClientPresetOption[] = PRIMARY_CLIENT_PRESETS;

export function isStudioAccessMode(preset: ClientPreset | undefined): preset is StudioAccessMode {
  return preset === "local-cli" || preset === "public" || preset === "gemini-superassistant";
}

export function isPublicPreset(preset: ClientPreset | undefined): boolean {
  return preset === "public";
}

export function isLegacyPreset(preset: ClientPreset | undefined): boolean {
  return preset === "gemini-devmode" || preset === "chatgpt";
}

export function isStudioStandardMode(input: {
  clientPreset?: ClientPreset;
  tunnel?: string;
  relayAuthMode?: RelayAuthMode;
}): boolean {
  const tunnel = input.tunnel ?? "none";
  if (input.clientPreset === "local-cli") {
    return tunnel === "none" || tunnel === "local";
  }
  if (input.clientPreset === "gemini-superassistant") {
    return tunnel === "none" || tunnel === "local";
  }
  if (input.clientPreset === "public") {
    return tunnel === "worker-relay" && input.relayAuthMode === "oauth";
  }
  return false;
}

export function isCliManagedProject(project: Pick<StudioProject, "managedBy" | "cliRuntimeOverride">): boolean {
  return project.managedBy === "cli" || Boolean(project.cliRuntimeOverride);
}

export function isHistoricalAdvancedProject(
  project: Pick<StudioProject, "managedBy" | "clientPreset" | "tunnel" | "relayAuthMode">
): boolean {
  return project.managedBy !== "cli" && !isStudioStandardMode(project);
}

export function enforceStudioModeTransport(preset: StudioAccessMode): {
  tunnel: "none" | "worker-relay";
  relayAuthMode: RelayAuthMode | undefined;
} {
  if (preset === "public") {
    return { tunnel: "worker-relay", relayAuthMode: "oauth" };
  }
  return { tunnel: "none", relayAuthMode: undefined };
}

export function enforcePresetTransport(
  preset: ClientPreset,
  tunnel: TunnelMode,
  relayAuthMode: RelayAuthMode
): { tunnel: TunnelMode; relayAuthMode: RelayAuthMode } {
  if (preset === "public") {
    return { tunnel: "worker-relay", relayAuthMode: "oauth" };
  }
  if (preset === "local-cli" || preset === "gemini-superassistant") {
    return { tunnel: "none", relayAuthMode: "bearer" };
  }
  return { tunnel, relayAuthMode };
}

export function presetSettingsToForm(settings: Pick<BridgeConfigSummary,
  "toolProfile" | "toolResultMode" | "sessionMode" | "maxReadBytes" | "maxBatchReadBytes" | "maxOutputBytes"
>) {
  return {
    toolProfile: settings.toolProfile,
    toolResultMode: settings.toolResultMode,
    sessionMode: settings.sessionMode,
    maxReadBytes: String(settings.maxReadBytes),
    maxBatchReadBytes: String(settings.maxBatchReadBytes),
    maxOutputBytes: String(settings.maxOutputBytes)
  };
}

export function presetFormPatch(currentPreset: ClientPreset, nextPreset: StudioAccessMode, allowedOriginsText?: string) {
  if (currentPreset === nextPreset) return undefined;
  const transport = enforceStudioModeTransport(nextPreset);
  const clearRelay = nextPreset !== "public";
  return {
    clientPreset: nextPreset,
    ...(allowedOriginsText === defaultClientOrigins(currentPreset).join(", ")
      ? { allowedOriginsText: defaultClientOrigins(nextPreset).join(", ") } : {}),
    tunnel: transport.tunnel,
    publicBaseUrl: "",
    relayAuthMode: transport.relayAuthMode ?? "bearer",
    ...(clearRelay
      ? {
          relayBaseUrl: "",
          relayProxyUrl: "",
          relayConnectorId: "",
          relayAdminToken: "",
          relayUrlApproved: false
        }
      : {}),
    ...presetSettingsToForm(CLIENT_PRESET_SETTINGS[nextPreset])
  };
}

export const SAFETY_MODES: Array<{
  id: SafetyMode;
  title: string;
  shortLabel: string;
  badge: string;
  badgeVariant: "success" | "info" | "warning";
  description: string;
}> = [
  {
    id: "read-only-strict",
    title: "极致只读",
    shortLabel: "极致只读",
    badge: "默认 · 无需 Docker",
    badgeVariant: "success",
    description: "允许读取、搜索和查看已启用的文档型 Skills。禁用写入、命令、本地 Agent 和 Studio 审计日志。"
  },
  {
    id: "read-only-sandbox",
    title: "安全只读 + Docker 沙箱验证",
    shortLabel: "只读 + 沙箱",
    badge: "无网副本 · 含脱敏审计",
    badgeVariant: "success",
    description: "宿主机零写权限，命令仅在过滤掉敏感文件的一次性 Docker 无网副本中运行，开启 Studio 脱敏审计日志。"
  },
  {
    id: "sandbox-plus-handoff",
    title: "沙箱与本地 Agent",
    shortLabel: "沙箱 + Handoff",
    badge: "委派编码 · 关键操作可审批",
    badgeVariant: "info",
    description: "允许网页 AI 把改动任务委派给本机已安装的 Codex / Claude Code / Antigravity；本地 Agent 可修改文件，关键操作按项目策略与 Agent 自身规则审批。"
  },
  {
    id: "workspace-direct-edit",
    title: "工作区直改（云端模型）",
    shortLabel: "工作区直改",
    badge: "直接写入 · 无逐次确认",
    badgeVariant: "warning",
    description: "允许已授权 MCP 客户端直接创建、修改、移动和删除项目文件。改动直接写入本机、无需逐次确认（支持撤销）。"
  }
];

export const READ_ONLY_TOOL_SET = new Set([
  "read_file",
  "read_files",
  "list_directory",
  "grep_files",
  "find_files",
  "project_task_list",
  "sandbox_status",
  "sandbox_task_status",
  "sandbox_task_tail",
  "workspace_bootstrap",
  "workspace_info",
  "audit_log_tail",
  "extension_discover",
  "skill_read",
  "codex_task_list",
  "codex_task_status",
  "codex_task_tail"
]);

export function presetShortLabel(preset: ClientPreset | undefined): string {
  const primary = PRIMARY_CLIENT_PRESETS.find((item) => item.id === preset);
  if (primary) return primary.shortLabel;
  if (preset === "gemini-devmode") return "历史 · Gemini DevMode";
  if (preset === "chatgpt") return "历史 · 远程 Bearer";
  return "Local · 本地 MCP";
}

export function safetyShortLabel(mode: SafetyMode | undefined): string {
  return SAFETY_MODES.find((item) => item.id === mode)?.shortLabel ?? "极致只读";
}

export function tunnelShortLabel(mode: string | undefined, relayAuthMode?: RelayAuthMode): string {
  if (!mode || mode === "none" || mode === "local") return "仅本机 127.0.0.1";
  if (mode === "worker-relay") {
    if (relayAuthMode === "oauth") return "Worker Relay (OAuth)";
    if (relayAuthMode === "bearer") return "Worker Relay (Bearer)";
    return "Worker Relay";
  }
  if (mode === "cloudflare") return "Quick Tunnel";
  if (mode === "external") return "外部反向代理";
  return mode;
}

export function projectModeSummaryLabel(
  project: Pick<StudioProject, "managedBy" | "cliRuntimeOverride" | "clientPreset" | "tunnel" | "relayAuthMode">,
  status?: BridgeStatusSnapshot | null
): string {
  const running = Boolean(status?.running);
  if (project.cliRuntimeOverride && running) {
    return tunnelShortLabel(status?.tunnelMode, status?.relayAuthMode ?? status?.configSummary?.relayAuthMode);
  }
  if (project.managedBy === "cli") {
    const activeTunnel = running ? (status?.tunnelMode ?? project.tunnel) : project.tunnel;
    const activeRelayAuth = running
      ? (status?.relayAuthMode ?? status?.configSummary?.relayAuthMode ?? project.relayAuthMode)
      : project.relayAuthMode;
    return tunnelShortLabel(activeTunnel, activeRelayAuth);
  }
  if (!isStudioStandardMode(project)) {
    return `历史 · ${tunnelShortLabel(project.tunnel, project.relayAuthMode)}`;
  }
  return presetShortLabel(project.clientPreset);
}

export const UNSTARTED_TOKEN_SENTINEL = "<START_BRIDGE_TO_GENERATE_TOKEN>";
export const OAUTH_MANAGED_TOKEN_SENTINEL = "<OAUTH_2_1_MANAGED_BY_RELAY>";

export function normalizeUrlOrigin(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.username || parsed.password) return null;
    const host = parsed.hostname.toLowerCase();
    const isLoopback = host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
    if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLoopback)) return null;
    if ((parsed.pathname !== "" && parsed.pathname !== "/") || parsed.search || parsed.hash) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export function maskTokenString(token: string): string {
  if (!token || token === UNSTARTED_TOKEN_SENTINEL || token === OAUTH_MANAGED_TOKEN_SENTINEL) return token;
  if (token.length <= 12) return "••••••••";
  return `${token.slice(0, 6)}••••••${token.slice(-4)}`;
}

export function maskJsonAuthHeadersSynchronously(rawJson: string): string {
  try {
    const parsed = JSON.parse(rawJson) as Record<string, unknown>;
    const redactHeaders = (node: unknown): void => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) {
        for (const item of node) redactHeaders(item);
        return;
      }
      const record = node as Record<string, unknown>;
      for (const [key, val] of Object.entries(record)) {
        if (key.toLowerCase() === "authorization" && typeof val === "string") {
          const bearerMatch = /^Bearer\s+(.+)$/i.exec(val);
          if (bearerMatch) {
            record[key] = `Bearer ${maskTokenString(bearerMatch[1])}`;
          }
        } else {
          redactHeaders(val);
        }
      }
    };
    redactHeaders(parsed);
    return JSON.stringify(parsed, null, 2);
  } catch {
    return rawJson.replace(/Bearer\s+([^\s"'\\]+)/gi, (_match, rawToken: string) => `Bearer ${maskTokenString(rawToken)}`);
  }
}

export function maskSnippetsSynchronously(bundle: ClientSnippetsBundle): ClientSnippetsBundle {
  return {
    ...bundle,
    superAssistantHttpConfig: maskJsonAuthHeadersSynchronously(bundle.superAssistantHttpConfig),
    antigravityMcpConfig: maskJsonAuthHeadersSynchronously(bundle.antigravityMcpConfig),
    geminiCliSettingsConfig: maskJsonAuthHeadersSynchronously(bundle.geminiCliSettingsConfig),
    bearerToken: maskTokenString(bundle.bearerToken)
  };
}

export function formatBytes(bytes: number | undefined): string {
  if (bytes === undefined || !Number.isFinite(bytes)) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
