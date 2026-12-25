import { ServiceStack } from "./ServiceStack";
import * as React from "react";
import {
  ArrowRight,
  BellRing,
  Bot,
  Check,
  ChevronDown,
  Cloud,
  Eye,
  EyeOff,
  FileOutput,
  FolderLock,
  KeyRound,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Terminal,
  Wrench
} from "lucide-react";
import type {
  AuditLogEntry,
  AuditStats,
  BridgeStatusSnapshot,
  ClientSnippetsBundle,
  RelayOAuthStatus,
  StudioProject
} from "@/lib/api";
import {
  OAUTH_MANAGED_TOKEN_SENTINEL,
  READ_ONLY_TOOL_SET,
  UNSTARTED_TOKEN_SENTINEL,
  isHistoricalAdvancedProject,
  isPublicPreset,
  safetyShortLabel,
  normalizeUrlOrigin,
  tunnelShortLabel
} from "@/lib/presets";
import {
  auditHint,
  bridgeActivity,
  cliStartGuidanceCommand,
  countAuditCallsSinceStart,
  extraComponentRequirement,
  firstPromptsForProject,
  isOAuthRelaySession,
  publicOAuthStageSummary,
  safetyScopeSummary,
  windsurfPublicConfig
} from "@/lib/connection";
import { PROVIDER_LABEL, type HandoffController } from "@/lib/handoff";
import { cn } from "@/lib/utils";
import { CopyButton } from "./CopyButton";
import { RelayOAuthPanel } from "./RelayOAuthPanel";
import { WorkerRelayDeployGuide } from "./WorkerRelayDeployGuide";
import { Alert, Badge, Button, CodeBlock, SegmentedControl, StatusDot, type SegmentedOption } from "./ui";

type SuperAssistantTransport = "http" | "stdio";
type LocalClientId = "codex" | "claudeCode" | "cursor";
type PublicClientGuideId = "gemini" | "chatgpt" | "claude" | "devin" | "windsurf" | "other";

const TRANSPORT_OPTIONS: ReadonlyArray<SegmentedOption<SuperAssistantTransport>> = [
  { value: "http", label: "HTTP（推荐）" },
  { value: "stdio", label: "stdio" }
];

const LOCAL_CLIENT_OPTIONS: ReadonlyArray<SegmentedOption<LocalClientId>> = [
  { value: "codex", label: "Codex CLI" },
  { value: "claudeCode", label: "Claude Code" },
  { value: "cursor", label: "Cursor" }
];

const PUBLIC_CLIENT_GUIDE_OPTIONS = [
  { value: "gemini", label: "Gemini" },
  { value: "chatgpt", label: "ChatGPT" },
  { value: "claude", label: "Claude" },
  { value: "devin", label: "Devin" },
  { value: "windsurf", label: "Windsurf" },
  { value: "other", label: "其他客户端" }
] as const satisfies ReadonlyArray<SegmentedOption<PublicClientGuideId>>;

const TASK_STATUS_LABEL: Record<string, string> = {
  queued: "排队中",
  running: "执行中",
  succeeded: "已完成",
  failed: "失败",
  canceled: "已取消"
};

function validateHttpEndpoint(raw: string): string | null {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function posixShellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function formatStartedTime(iso?: string): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleTimeString([], { hour12: false });
}

function summarizeAuditEntry(entry: AuditLogEntry): string {
  const s = entry.summary ?? {};
  if (typeof s.reason === "string") return s.reason;
  if (typeof s.path === "string") return s.path;
  if (Array.isArray(s.paths) && s.paths.length > 0) return `${s.paths.length} 个文件`;
  if (typeof s.command === "string") return s.command;
  if (typeof s.pattern === "string") return `/${s.pattern}/`;
  return "无附加路径";
}

export function ConnectTab({
  project,
  status,
  snippets,
  revealSecrets,
  busyAction,
  exportedInfo,
  saTransport,
  setSaTransport,
  relayBaseUrl,
  relayProxyUrl,
  relayConnectorId,
  relayUrlApproved,
  platform,
  auditDisabled,
  auditEntries,
  auditStats,
  handoffConfigured,
  handoff,
  onStart,
  onStop,
  serviceAction,
  onToggleSecrets,
  onExportConfig,
  onGoConfig,
  onGoApprovals,
  onGoAudit,
  onRefreshAudit
}: {
  project: StudioProject;
  status: BridgeStatusSnapshot | null;
  snippets: ClientSnippetsBundle | null;
  revealSecrets: boolean;
  busyAction: "start" | "stop" | "rotate" | "export" | "save" | "convert" | null;
  exportedInfo: { filePath: string; proxyCommand: string } | null;
  saTransport: SuperAssistantTransport;
  setSaTransport: (transport: SuperAssistantTransport) => void;
  relayBaseUrl: string;
  relayProxyUrl: string;
  relayConnectorId: string;
  relayUrlApproved: boolean;
  platform?: string;
  auditDisabled: boolean;
  auditEntries: AuditLogEntry[];
  auditStats?: AuditStats;
  handoffConfigured: boolean;
  handoff: HandoffController;
  onStart: () => void;
  onStop: () => void;
  serviceAction: "start" | "stop" | "rotate" | null;
  onToggleSecrets: () => void;
  onExportConfig: () => void;
  onGoConfig: () => void;
  onGoApprovals: () => void;
  onGoAudit: () => void;
  onRefreshAudit: () => void;
}) {
  const isWindows =
    platform === "win32" ||
    (platform === undefined && typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent));

  const isRunning = Boolean(status?.running);
  const isCliProject = project.managedBy === "cli";
  const isCliOverride = Boolean(project.cliRuntimeOverride && isRunning);
  const isHistoricalProject = !isCliProject && isHistoricalAdvancedProject(project);
  const activeManagedBy = isRunning ? (status?.managedBy ?? project.managedBy) : project.managedBy;
  const exposedTools = status?.toolNames ?? [];
  const activePreset = isRunning
    ? (isCliOverride ? (status?.clientPreset ?? "local-cli") : (status?.clientPreset ?? project.clientPreset))
    : project.clientPreset;
  const activeSafetyMode = isRunning ? (status?.safetyMode ?? project.safetyMode) : project.safetyMode;
  const activeTunnel = isRunning
    ? (status?.tunnelMode ?? (isPublicPreset(activePreset) ? "worker-relay" : project.tunnel))
    : isPublicPreset(activePreset)
      ? "worker-relay"
      : project.tunnel;
  const activeRelayAuthMode = isRunning
    ? (status?.relayAuthMode ?? status?.configSummary?.relayAuthMode ?? (activeTunnel === "worker-relay" ? project.relayAuthMode : undefined))
    : project.relayAuthMode;
  const isOAuthRelayMode = isOAuthRelaySession({
    preset: activePreset,
    snippetsAuthMode: isRunning ? snippets?.authMode : undefined,
    statusAuthMode: isRunning ? status?.configSummary?.authMode : undefined,
    statusRelayAuthMode: isRunning ? status?.relayAuthMode : undefined,
    projectTunnel: activeTunnel,
    projectRelayAuthMode: activeRelayAuthMode
  });
  const isPublicMode = isPublicPreset(activePreset) && isOAuthRelayMode;
  const isSuperAssistantMode = activePreset === "gemini-superassistant";
  const isLoopbackOnly = activeTunnel === "none" || activeTunnel === "local";
  const isLocalClient =
    !isOAuthRelayMode &&
    !isSuperAssistantMode &&
    isLoopbackOnly &&
    (activePreset === "local-cli" || activeManagedBy === "cli");
  const cannotRestartInStudio = !isRunning && isCliProject && project.cliMeta?.canRestartInStudio === false;
  const unrestorableFlags = project.cliMeta?.unrestorableFlags ?? [];

  const [localClient, setLocalClient] = React.useState<LocalClientId>("codex");
  const [publicClientGuide, setPublicClientGuide] = React.useState<PublicClientGuideId>("gemini");
  const [oauthStatus, setOauthStatus] = React.useState<RelayOAuthStatus | null>(null);
  const [staticClientPanelOpen, setStaticClientPanelOpen] = React.useState(false);

  const oauthSectionRef = React.useRef<HTMLDetailsElement>(null);

  React.useEffect(() => {
    setOauthStatus(null);
    if (oauthSectionRef.current) oauthSectionRef.current.open = false;
    setStaticClientPanelOpen(false);
    setPublicClientGuide("gemini");
  }, [project.id]);

  const approvedRelayOrigin = normalizeUrlOrigin(relayBaseUrl);
  const statusRelayOrigin = status?.relayBaseUrl ? normalizeUrlOrigin(status.relayBaseUrl) : null;
  // Never substitute project-owned status.relayBaseUrl under formValues.relayUrlApproved.
  // Approval and credential submission must stay bound to the exact same normalized origin.
  const effectiveRelayBaseUrl = approvedRelayOrigin ?? "";
  const effectiveConnectorId =
    relayConnectorId.trim() ||
    (status?.relayConnectorId && approvedRelayOrigin && statusRelayOrigin === approvedRelayOrigin
      ? status.relayConnectorId
      : "");
  const hasRelayOriginMismatch = Boolean(
    status?.relayBaseUrl && (!approvedRelayOrigin || statusRelayOrigin !== approvedRelayOrigin)
  );

  const activePort = isRunning ? (status?.configSummary?.port ?? project.port) : (project.savedPort ?? project.port);
  const loopbackUrl = `http://127.0.0.1:${activePort}/mcp`;
  const publicHttpsEndpoint =
    status?.publicMcpUrl && /^https:\/\//i.test(status.publicMcpUrl.trim())
      ? status.publicMcpUrl.trim()
      : snippets?.remoteHttpEndpoint && /^https:\/\//i.test(snippets.remoteHttpEndpoint.trim())
        ? snippets.remoteHttpEndpoint.trim()
        : "";
  const endpointUrl = isPublicMode
    ? publicHttpsEndpoint
    : isLocalClient && isLoopbackOnly
      ? snippets?.localClients?.url ?? loopbackUrl
      : snippets?.remoteHttpEndpoint ?? loopbackUrl;
  const safeEndpointUrl = validateHttpEndpoint(endpointUrl);
  const windsurfConfig = isPublicMode ? windsurfPublicConfig(safeEndpointUrl) : null;
  const hasGeneratedToken = Boolean(
    !isOAuthRelayMode &&
    snippets &&
    snippets.bearerToken &&
    snippets.bearerToken !== UNSTARTED_TOKEN_SENTINEL &&
    snippets.bearerToken !== OAUTH_MANAGED_TOKEN_SENTINEL
  );
  const hasUsableCredential = Boolean(hasGeneratedToken && isRunning && revealSecrets);
  const hasRuntimeConfig = Boolean(status?.configPath && !snippets?.stdioWarning);
  const activeSessionMode = status?.configSummary?.sessionMode ?? project.sessionMode;
  const isStatefulMode = activeSessionMode === "stateful";
  const canExportHttp = hasGeneratedToken && isRunning;
  const exportDisabled =
    busyAction !== null || !isRunning || !status?.credentialVersion ||
    (saTransport === "http" && !canExportHttp) ||
    (saTransport === "stdio" && !hasRuntimeConfig);

  const extraReq = extraComponentRequirement(activePreset, activeTunnel, {
    managedBy: activeManagedBy,
    relayAuthMode: activeRelayAuthMode
  });
  const firstPrompts = React.useMemo(() => firstPromptsForProject(project.projectRoot), [project.projectRoot]);
  const startedTime = formatStartedTime(status?.startedAt);
  const relayUnattached = Boolean(isRunning && status?.tunnelMode === "worker-relay" && status.relayAttached === false);

  // Honest 3-stage signals (never fabricate client connection or confuse OAuth grants with live connection)
  const stage1State: "done" | "warning" | "idle" = !isRunning
    ? "idle"
    : relayUnattached
      ? "warning"
      : "done";
  const stage1Detail = !isRunning
    ? "等待启动"
    : relayUnattached
      ? "本地已启 · Relay 未附着"
      : isOAuthRelayMode
        ? `运行中 · Relay 已附着 (:${activePort})`
        : `运行中 · :${activePort}`;

  const oauthStage = publicOAuthStageSummary({ isRunning, relayUnattached, oauthStatus });
  const stage2Label = isOAuthRelayMode ? "OAuth 授权" : "客户端接入";
  const stage2State: "pending-verified" | "warning" | "idle" = isOAuthRelayMode
    ? oauthStage.state
    : !isRunning
      ? "idle"
      : isSuperAssistantMode && Boolean(exportedInfo)
        ? "pending-verified"
        : "idle";
  const stage2Detail = isOAuthRelayMode
    ? oauthStage.detail
    : !isRunning
      ? "请先启动服务"
      : isSuperAssistantMode && exportedInfo
        ? "配置已写入 · 待运行代理并验证扩展"
        : "在客户端确认连接";

  const callsSinceStart = !auditDisabled && isRunning ? countAuditCallsSinceStart(auditEntries, status?.startedAt) : 0;
  const activity = bridgeActivity(status, project.status, project.auditSummary.latestAt, auditDisabled);
  const hasCall = (activity?.value ?? 0) > 0 || callsSinceStart > 0;
  const stage3State = hasCall ? "done" : "idle";
  const stage3Detail = !isRunning
    ? "接入后发起首问"
    : hasCall
      ? "已收到工具调用"
      : auditDisabled && !activity
        ? "在客户端查看详情"
        : "发送首问验证连接";

  const curlTokenValue = hasUsableCredential ? snippets!.bearerToken : "<REPLACE_WITH_BEARER_TOKEN>";
  const authHeaderArg = posixShellQuote(`Authorization: Bearer ${curlTokenValue}`);
  const curlTemplateNotice = !hasUsableCredential
    ? "# 模板命令：请先启动服务并点击「显示明文」获取可用 Bearer Token 后再运行。\n"
    : "";
  const safeDiscoveryUrl = snippets?.oauthProtectedResourceUrl
    ? validateHttpEndpoint(snippets.oauthProtectedResourceUrl)
    : null;
  const curlVerifyCmd = !safeEndpointUrl
    ? "# 当前 MCP 端点 URL 格式无效（仅支持 http:// 或 https://），请先在「模式配置」检查公网地址。"
    : isOAuthRelayMode
      ? [
          "# 1) 检查 RFC 9728 受保护资源发现文档（应返回 HTTP 200 与 per-connector issuer）：",
          ...(safeDiscoveryUrl
            ? [`curl --globoff -sS ${posixShellQuote(safeDiscoveryUrl)}`, ""]
            : []),
          "# 2) 检查未认证请求是否返回 HTTP 401 与 WWW-Authenticate resource_metadata：",
          `curl --globoff -sS -i -X POST ${posixShellQuote(safeEndpointUrl)} \\`,
          "  -H 'Content-Type: application/json' \\",
          "  -H 'Accept: application/json, text/event-stream' \\",
          `  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'`
        ].join("\n")
      : isStatefulMode
        ? [
            `${curlTemplateNotice}# 当前项目为 stateful 会话模式：需先调用 initialize 获取 Mcp-Session-Id 响应头，`,
            "# 后续 tools/list 请求需在请求头携带 -H 'Mcp-Session-Id: <返回的会话ID>'。",
            `curl --globoff -sS -i -X POST ${posixShellQuote(safeEndpointUrl)} \\`,
            "  -H 'Content-Type: application/json' \\",
            "  -H 'Accept: application/json, text/event-stream' \\",
            `  -H ${authHeaderArg} \\`,
            `  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"studio-check","version":"1.0.0"}}}'`
          ].join("\n")
        : [
            ...(curlTemplateNotice ? [curlTemplateNotice.trimEnd()] : []),
            `curl --globoff -sS -X POST ${posixShellQuote(safeEndpointUrl)} \\`,
            "  -H 'Content-Type: application/json' \\",
            "  -H 'Accept: application/json, text/event-stream' \\",
            `  -H ${authHeaderArg} \\`,
            `  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'`
          ].join("\n");

  const localEnvTokenDisplay = hasUsableCredential
    ? snippets!.bearerToken
    : (snippets?.bearerToken ?? "<START_BRIDGE_TO_GENERATE_TOKEN>");
  const localEnvCommand = snippets?.localClients
    ? isWindows
      ? `$env:${snippets.localClients.tokenEnv} = '${localEnvTokenDisplay.replace(/'/g, "''")}'`
      : `export ${snippets.localClients.tokenEnv}=${posixShellQuote(localEnvTokenDisplay)}`
    : "";

  const configuredAgentNames = Object.entries(status?.configSummary?.handoffAgents ?? project.handoffAgents ?? {})
    .filter(([, p]) => Boolean(p?.trim()))
    .map(([id]) => PROVIDER_LABEL[id] ?? id);
  const handoffTasks = handoff.state?.tasks ?? [];
  const pendingApprovalCount = handoffTasks.filter((t) => Boolean(t.permission)).length;
  const activeHandoffCount = handoffTasks.filter((t) => t.status === "queued" || t.status === "running").length;

  const missingRelayBeforeStart =
    !isRunning &&
    !cannotRestartInStudio &&
    (isPublicMode || project.tunnel === "worker-relay") &&
    (!effectiveRelayBaseUrl || !relayUrlApproved);

  function openStaticClientSection() {
    if (oauthSectionRef.current) oauthSectionRef.current.open = true;
    setStaticClientPanelOpen(true);
    window.requestAnimationFrame(() => {
      oauthSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
  }

  const verificationStep = (
    <Step
      num={3}
      done={stage3State === "done"}
      title="发一条消息验证连接"
      description="把下面的问题发给 AI，核对返回的文件路径和内容。"
    >
      <div className="studio-panel overflow-hidden">
        <ul className="divide-y">
          {firstPrompts.map((item) => (
            <li
              key={item.id}
              className="flex flex-wrap items-center justify-between gap-3 p-4 max-sm:flex-col max-sm:items-start"
            >
              <div className="min-w-0 flex-1 space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-medium text-foreground">{item.label}</span>
                  <span className="text-xs text-muted-foreground">{item.hint}</span>
                </div>
                <p className="text-sm leading-relaxed text-foreground">{item.prompt}</p>
              </div>
              <CopyButton value={item.prompt} label="复制首问" size="xs" className="shrink-0" />
            </li>
          ))}
        </ul>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-secondary/35 px-3 py-2 text-xs text-muted-foreground">
        <span className="min-w-0 flex-1 leading-relaxed">
          {auditHint(activeSafetyMode, status?.configSummary?.auditEnabled)}
        </span>
        {!auditDisabled && (
          <div className="flex shrink-0 items-center gap-1.5">
            <Button variant="ghost" size="xs" onClick={onRefreshAudit}>
              <RefreshCw className="size-3" aria-hidden="true" />
              刷新核对
            </Button>
            <Button variant="outline" size="xs" onClick={onGoAudit}>
              打开审计
              <ArrowRight className="size-3" aria-hidden="true" />
            </Button>
          </div>
        )}
      </div>

      <details className="studio-disclosure">
        <summary className="inline-flex select-none items-center gap-1.5 rounded text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <ChevronDown className="disclosure-chevron size-3.5" aria-hidden="true" />
          <Terminal className="size-3.5" aria-hidden="true" />
          <span>终端一键自检命令（验证服务端点是否响应）</span>
        </summary>
        <div className="mt-2">
          <CodeBlock
            title={
              isOAuthRelayMode
                ? "curl 验证 OAuth 2.1 发现文档与 401 WWW-Authenticate"
                : isStatefulMode
                  ? hasUsableCredential
                    ? "curl initialize 验证（stateful 会话模式）"
                    : "curl initialize 验证模板（需先显示明文）"
                  : hasUsableCredential
                    ? "curl tools/list 验证（应返回 JSON 工具列表）"
                    : "curl tools/list 验证模板（需先显示明文）"
            }
            code={curlVerifyCmd}
            copyDisabled={!isOAuthRelayMode && !hasUsableCredential}
          />
        </div>
      </details>
    </Step>
  );

  return (
    <div className="w-full space-y-7 [overflow-wrap:anywhere]">
      {isCliOverride && (
        <Alert variant="info" className="flex flex-wrap items-center justify-between gap-2">
          <span className="min-w-0 flex-1 leading-relaxed">
            当前目录正由 CLI 进程临时运行（端口 <code className="font-mono">:{activePort}</code> ·{" "}
            {tunnelShortLabel(activeTunnel, activeRelayAuthMode)}）。本页展示实时 CLI 端点与状态；你在 Studio 保存的原配置未被覆写，停止后自动恢复。
          </span>
          <Button size="xs" variant="outline" onClick={onGoConfig}>
            查看原配置
          </Button>
        </Alert>
      )}

      <section aria-label="项目授权范围与连接阶段" className="studio-panel overflow-hidden">
        <ServiceStack
          session={`${project.id}:${status?.runtimePid}:${status?.startedAt}`}
          running={isRunning}
          startedAt={status?.startedAt}
          action={serviceAction}
          disabled={busyAction !== null}
          needsRelay={missingRelayBeforeStart}
          cliOnly={cannotRestartInStudio}
          activity={activity}
          onStart={onStart}
          onStop={onStop}
          onConfigure={onGoConfig}
        />
        <div className={cn("grid grid-cols-3 gap-1 px-2 pb-2 sm:gap-3 sm:px-4 sm:pb-3", !isRunning && "max-sm:hidden")}>
          <StageIndicator interactive={isRunning} index={1} label="服务地址" state={stage1State} detail={stage1Detail} />
          <StageIndicator interactive={isRunning} index={2} label={stage2Label} state={stage2State} detail={stage2Detail} />
          <StageIndicator interactive={isRunning} index={3} label="首次调用" state={stage3State} detail={stage3Detail} />
        </div>
        {relayUnattached && (
          <p className="px-4 pb-3 text-center text-xs text-status-warning sm:hidden">本地已启动，Relay 未附着</p>
        )}
        {stage2State === "pending-verified" && (
          <p className="px-4 pb-3 text-center text-xs text-muted-foreground sm:hidden">{stage2Detail}</p>
        )}
        <div className="border-t bg-sidebar/45 px-4 sm:px-6 sm:py-3">
          <div className="hidden items-center justify-between gap-3 text-xs sm:flex">
            <div className="flex min-w-0 items-center gap-2">
              <FolderLock className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className="sr-only">已授权目录</span>
              <code className="truncate text-xs" title={project.projectRoot}>{project.projectRoot}</code>
            </div>
            <Button variant="ghost" size="xs" onClick={onGoConfig} className="shrink-0 text-muted-foreground">
              <SlidersHorizontal className="size-3.5" aria-hidden="true" />
              调整模式
            </Button>
          </div>
          <details className="studio-disclosure text-xs text-muted-foreground max-sm:open:pb-3 sm:mt-1">
            <summary className="flex min-h-12 items-center gap-2 hover:text-foreground sm:min-h-0 sm:items-start">
              <FolderLock className="size-4 shrink-0 sm:hidden" aria-hidden="true" />
              <span>
                <strong className="font-medium text-foreground">{safetyShortLabel(activeSafetyMode)}</strong>
                <span className="hidden sm:inline"> · {extraReq.label}</span>
                <span className="sm:hidden"> · {isLoopbackOnly ? (isSuperAssistantMode ? "本机扩展" : "仅本机") : "公网接入"}</span>
              </span>
              <span className="ml-auto shrink-0 sm:hidden">授权详情</span>
              <ChevronDown className="disclosure-chevron size-4 shrink-0 sm:order-first sm:mt-0.5" aria-hidden="true" />
            </summary>
            <div className="pl-6 sm:hidden">
              已授权目录
              <code className="mt-1 block select-text text-foreground">{project.projectRoot}</code>
            </div>
            <p className="mt-2 pl-6 leading-relaxed">{extraReq.detail}</p>
            {activeSafetyMode !== "workspace-direct-edit" && activeSafetyMode !== "sandbox-plus-handoff" && (
              <p className="mt-1 pl-6 leading-relaxed">{safetyScopeSummary(activeSafetyMode)}</p>
            )}
            <Button variant="outline" size="sm" onClick={onGoConfig} className="ml-6 mt-3 sm:hidden">
              <SlidersHorizontal className="size-3.5" aria-hidden="true" />
              调整模式
            </Button>
          </details>
          {(activeSafetyMode === "workspace-direct-edit" || activeSafetyMode === "sandbox-plus-handoff") && (
            <p className="pl-6 text-xs font-medium leading-relaxed text-status-warning max-sm:pb-3 sm:mt-2">{safetyScopeSummary(activeSafetyMode)}</p>
          )}
        </div>
      </section>

      {/* Main Guided Steps */}
      {!isRunning ? (
        cannotRestartInStudio ? (
          <section
            aria-label="CLI 自定义参数启动指引"
            className="studio-panel space-y-4 p-6"
          >
            <div className="space-y-1">
              <h2 className="text-base font-semibold tracking-tight text-foreground">
                「{project.name}」由 CLI 使用自定义参数启动
              </h2>
              <p className="text-xs leading-relaxed text-muted-foreground">
                检测到以下 CLI 参数无法在 Studio 安全还原：
                <code className="ml-1 font-mono text-foreground">{unrestorableFlags.join(" ")}</code>
                。请用原来的 CLI 命令重启，或在「模式配置」中改用 Studio 管理。
              </p>
            </div>

            <CodeBlock
              title="在终端使用原始 CLI 命令重新启动（请附带你的自定义参数）"
              code={cliStartGuidanceCommand(project.projectRoot, platform)}
            />

            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <Button variant="outline" size="sm" onClick={onGoConfig}>
                <SlidersHorizontal className="size-3.5" aria-hidden="true" />
                查看只读配置或切换为 Studio 模式
              </Button>
            </div>
          </section>
        ) : (
        <section
          aria-label="启动服务以开始接入"
          className="studio-panel space-y-4 p-6"
        >
          <div className="space-y-1">
            <h2 className="text-base font-semibold tracking-tight text-foreground">
              {isCliProject
                ? `按 CLI 配置启动「${project.name}」`
                : isHistoricalProject
                  ? `按历史配置启动「${project.name}」`
                  : isPublicMode
                    ? missingRelayBeforeStart ? "设置公网接入" : "启动公网 MCP 服务"
                    : "启动本地 MCP 服务"}
            </h2>
            <p className="text-sm leading-relaxed text-muted-foreground">
              {isCliProject
                ? "沿用上次的 CLI 参数。要更改接入方式，请先在「模式配置」中改用 Studio 管理。"
                : isHistoricalProject
                  ? "启动将沿用原来的配置。要更改接入方式，请前往「模式配置」。"
                  : isPublicMode
                    ? "启动后，同一个 HTTPS 地址可同时接入多个客户端。每个客户端独立授权，都使用本项目的权限。"
                    : isOAuthRelayMode
                      ? "启动后会拉起本地 MCP 服务与 Relay Runner，使远端客户端可通过 OAuth 2.1 安全转发调用。"
                      : "启动后会生成此项目的专用密钥，并显示客户端接入步骤。"}
            </p>
          </div>

          {!isOAuthRelayMode && (
            <p className="text-xs text-muted-foreground">
              重启服务或轮换密钥后，请更新客户端凭证或重新写入本地代理配置。
            </p>
          )}

          {missingRelayBeforeStart && (
            <div className="space-y-3">
              <p className="text-sm font-medium">请先在模式配置中确认你的 Cloudflare Worker 中继地址。</p>
              {isPublicMode && <WorkerRelayDeployGuide deployed={false} context="connect" />}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 pt-0.5 max-sm:[&>button]:w-full">
            <Button variant={missingRelayBeforeStart ? "default" : "outline"} size="sm" onClick={onGoConfig}>
              <SlidersHorizontal className="size-3.5" aria-hidden="true" />
              {isCliProject || isHistoricalProject
                ? "查看配置与管理方式"
                : isPublicMode
                  ? missingRelayBeforeStart ? "配置中继地址" : "修改中继或权限"
                  : "修改接入方式或权限"}
            </Button>
          </div>
        </section>
        )
      ) : isPublicMode ? (
        /* Unified Public MCP Flow: Single HTTPS URL -> Client Tutorials (local-only UI switch) -> Independent OAuth & Revoke -> First Prompt */
        <ol className="space-y-0" aria-label="Public MCP 快速接入步骤">
          {/* Step 1: Single Copyable HTTPS MCP URL */}
          <Step
            num={1}
            done={Boolean(safeEndpointUrl) && !relayUnattached}
            title="复制项目 MCP 地址"
            description="所有客户端共用一个地址，分别授权。请勿在地址中添加密钥。"
          >
            <EndpointRow url={safeEndpointUrl} relayUnattached={relayUnattached} publicMode />

            {relayUnattached && (
              <Alert variant="warning">
                本地 MCP 服务已运行，但 Relay Runner 尚未附着到 Cloudflare Worker
                {status?.relayLastError ? `（${status.relayLastError}）` : ""}。若曾在 Relay Console 切换模式或轮换密钥，请在「模式配置」填写{" "}
                <code className="font-mono">RELAY_ADMIN_TOKEN</code> 后重新启动以同步。
              </Alert>
            )}

            {exposedTools.length > 0 && (
              <details className="studio-disclosure">
                <summary className="inline-flex select-none items-center gap-1.5 rounded text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <ChevronDown className="disclosure-chevron size-3.5" aria-hidden="true" />
                  <Wrench className="size-3.5" aria-hidden="true" />
                  <span>
                    查看 {exposedTools.length} 个可用工具
                  </span>
                </summary>
                <p className="mt-2 text-xs text-muted-foreground">绿点表示只读，黄点表示涉及沙箱、委派或直接修改。</p>
                <ul className="mt-2 flex flex-wrap gap-1.5">
                  {exposedTools.map((toolName) => (
                    <li
                      key={toolName}
                      className="inline-flex items-center gap-1.5 rounded-sm border border-border bg-card px-1.5 py-0.5 font-mono text-xs text-foreground [overflow-wrap:anywhere]"
                    >
                      <StatusDot tone={READ_ONLY_TOOL_SET.has(toolName) ? "success" : "warning"} />
                      {toolName}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </Step>

          {/* Step 2: Client-Specific Step-by-Step Tutorial (Pure Local UI Switch, Never Restarts or Mutates Project) */}
          <Step
            num={2}
            done={false}
            title="添加一个或多个客户端"
            description={activeSafetyMode === "workspace-direct-edit"
              ? "所有已授权客户端都能直接改文件。你可以在任一客户端下达修改指令，其他客户端重新读取即可看到最新内容。"
              : "切换教程不会断开已接入的客户端。所有客户端共享当前项目权限。"}
          >
            <div className="studio-panel space-y-3 p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <SegmentedControl
                  ariaLabel="选择 Public MCP 客户端分步教程"
                  value={publicClientGuide}
                  onChange={setPublicClientGuide}
                  options={PUBLIC_CLIENT_GUIDE_OPTIONS}
                  className="max-w-full flex-wrap"
                />
              </div>

              {publicClientGuide === "gemini" && (
                <div className="space-y-2 text-xs leading-relaxed text-foreground">
                  <ol className="list-decimal space-y-1.5 pl-4 marker:text-muted-foreground">
                    <li>
                      打开 <code className="font-mono">gemini.google.com/devmode</code>（或{" "}
                      <code className="font-mono">Settings → Connected Apps → Add a custom app</code>）。
                    </li>
                    <li>
                      在 MCP Server URL 粘贴项目地址，<strong>Additional settings 留空</strong>。
                    </li>
                    <li>
                      点击 <strong>Next</strong>，确认浏览器授权页域名属于你自己的 Cloudflare Worker，再输入{" "}
                      <code className="font-mono">RELAY_ADMIN_PASSWORD</code> 同意授权。
                    </li>
                  </ol>
                  <p className="text-xs text-muted-foreground">
                    若自动注册失败，可展开下方授权管理，留空回调地址，生成 Client ID 和 Secret 填入 Additional settings。
                  </p>
                </div>
              )}

              {publicClientGuide === "chatgpt" && (
                <div className="space-y-2 text-xs leading-relaxed text-foreground">
                  <ol className="list-decimal space-y-1.5 pl-4 marker:text-muted-foreground">
                    <li>在 ChatGPT 打开支持自定义远端 MCP / Connectors 的应用设置入口，选择新增 MCP Server。</li>
                    <li>
                      粘贴项目地址，选择 <strong>OAuth</strong>。ChatGPT 可用 <strong>CIMD 公共客户端</strong>（<code className="font-mono">none</code> + PKCE，稳定 Client ID）或动态注册（DCR）。
                    </li>
                    <li>
                      跳转授权时，确认授权页域名属于你自己的 Cloudflare Worker，输入{" "}
                      <code className="font-mono">RELAY_ADMIN_PASSWORD</code> 完成 OAuth 授权。
                    </li>
                    <li>回到 ChatGPT 对话启用该连接器，再用步骤 3 的问题试读文件。</li>
                  </ol>
                </div>
              )}

              {(publicClientGuide === "claude" || publicClientGuide === "devin") && (
                <ol className="list-decimal space-y-1.5 pl-4 text-xs leading-relaxed marker:text-muted-foreground">
                  {publicClientGuide === "claude" ? (
                    <>
                      <li>在 Claude 的 Connectors 中添加自定义连接器，粘贴上方项目地址。</li>
                      <li>选择 OAuth，使用 Claude 的 OAuth 客户端（CIMD）或自动注册（DCR）。</li>
                    </>
                  ) : (
                    <>
                      <li>在 Devin 云端打开 Customize → MCPs，选择 New MCP。</li>
                      <li>传输选 HTTP，粘贴项目地址，认证选 OAuth。保存后点击 Connect。</li>
                    </>
                  )}
                  <li>核对项目、回调地址及 Worker 域名，只在自己的 Worker 授权页输入 RELAY_ADMIN_PASSWORD。</li>
                </ol>
              )}

              {publicClientGuide === "windsurf" && (
                <div className="space-y-2 text-xs leading-relaxed">
                  <p>Windsurf 可通过第三方代理 mcp-remote 连接上方项目地址。代理在本机接收 OAuth 回调，首次运行会通过 npx 下载。</p>
                  <ol className="list-decimal space-y-1.5 pl-4 marker:text-muted-foreground">
                    <li>部署或更新自己的 Worker 时加上 <code>--desktop-oauth</code>，保留原有部署参数。这会为该 Worker 的所有项目启用本机 IP 回调。</li>
                    <li>在 Windsurf 打开 MCP 配置，将下方 repospace 条目合并到 mcpServers，保留已有服务。</li>
                    <li>刷新 MCP 列表。在浏览器核对 Worker 域名和 127.0.0.1 回调，完成授权。</li>
                  </ol>
                  {windsurfConfig
                    ? <CodeBlock title="Windsurf · mcp_config.json" code={windsurfConfig} />
                    : <p className="text-muted-foreground">配置好项目的 HTTPS 地址后即可复制。</p>}
                </div>
              )}

              {publicClientGuide === "other" && (
                <div className="space-y-2.5 text-xs leading-relaxed text-foreground">
                  <ol className="list-decimal space-y-1.5 pl-4 marker:text-muted-foreground">
                    <li>
                      从目标客户端文档获取其精确的 HTTPS OAuth 回调地址（<code className="font-mono">redirect_uri</code>）。
                    </li>
                    <li>
                      点击下方按钮，填写该客户端的<strong>精确 HTTPS 回调地址</strong>并生成静态 OAuth Client ID / Secret。
                    </li>
                    <li>
                      在目标 MCP 客户端填入 HTTPS MCP Server URL 以及刚生成的静态 Client ID / Secret，发起 OAuth 2.1 + PKCE 授权。
                    </li>
                    <li>
                      在你的 Cloudflare Worker 授权页核对来源并输入 <code className="font-mono">RELAY_ADMIN_PASSWORD</code> 同意授权。
                    </li>
                  </ol>
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-secondary/35 px-3 py-2 text-xs text-muted-foreground">
                    <span>注册前，请确认客户端支持 OAuth 2.1 和 PKCE。</span>
                    <Button type="button" size="xs" variant="outline" onClick={openStaticClientSection}>
                      <KeyRound className="size-3" aria-hidden="true" />
                      展开静态 Client 注册
                    </Button>
                  </div>
                </div>
              )}
            </div>
            <details ref={oauthSectionRef} className="studio-disclosure">
              <summary className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground">
                <ChevronDown className="disclosure-chevron size-3.5" aria-hidden="true" />
                管理 OAuth 授权与撤销
                {oauthStatus && <Badge variant="outline">{oauthStatus.grants.length} 项授权</Badge>}
              </summary>
              <div className="mt-3">
                <RelayOAuthPanel
                  projectId={project.id}
                  projectName={project.name}
                  projectRoot={project.projectRoot}
                  effectiveRelayBaseUrl={effectiveRelayBaseUrl}
                  relayProxyUrl={relayProxyUrl}
                  effectiveConnectorId={effectiveConnectorId}
                  relayUrlApproved={relayUrlApproved}
                  statusRelayBaseUrl={status?.relayBaseUrl}
                  hasRelayOriginMismatch={hasRelayOriginMismatch}
                  defaultClientLabel={publicClientGuide === "other" ? "MCP Client" :
                    PUBLIC_CLIENT_GUIDE_OPTIONS.find(option => option.value === publicClientGuide)?.label ?? "MCP Client"}
                  staticSectionOpen={staticClientPanelOpen}
                  onStaticSectionOpenChange={setStaticClientPanelOpen}
                  oauthStatus={oauthStatus}
                  onOAuthStatusChange={setOauthStatus}
                />
              </div>
            </details>
          </Step>

          {verificationStep}
        </ol>
      ) : (
        <ol className="space-y-0" aria-label="快速接入步骤">
          {/* Step 1: Endpoint & Tools */}
          <Step
            num={1}
            done={!relayUnattached}
            title="项目 MCP 地址"
            description={
              startedTime ? (
                <span className={isLocalClient && snippets?.localClients ? "max-sm:sr-only" : undefined}>
                  <span className="max-sm:sr-only">启动于 {startedTime}，</span>
                  重启或轮换密钥后请更新凭证。
                </span>
              ) : (
                `网络方式：${tunnelShortLabel(activeTunnel)}${isOAuthRelayMode ? " · OAuth 2.1 + PKCE" : ""}`
              )
            }
          >
            <EndpointRow url={endpointUrl} relayUnattached={relayUnattached} />

            {relayUnattached && (
              <Alert variant="warning">
                本地 MCP 服务已运行，但 Relay Runner 尚未附着到 Cloudflare Worker
                {status?.relayLastError ? `（${status.relayLastError}）` : ""}。若曾在 Relay Console 切换模式或轮换密钥，请在「模式配置」填写{" "}
                <code className="font-mono">RELAY_ADMIN_TOKEN</code> 后重新启动以同步。
              </Alert>
            )}

            {exposedTools.length > 0 && (
              <details className="studio-disclosure">
                <summary className="inline-flex select-none items-center gap-1.5 rounded text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <ChevronDown className="disclosure-chevron size-3.5" aria-hidden="true" />
                  <Wrench className="size-3.5" aria-hidden="true" />
                  <span>
                    查看 {exposedTools.length} 个可用工具
                  </span>
                </summary>
                <p className="mt-2 text-xs text-muted-foreground">绿点表示只读，黄点表示涉及沙箱、委派或直接修改。</p>
                <ul className="mt-2 flex flex-wrap gap-1.5">
                  {exposedTools.map((toolName) => (
                    <li
                      key={toolName}
                      className="inline-flex items-center gap-1.5 rounded-sm border border-border bg-card px-1.5 py-0.5 font-mono text-xs text-foreground [overflow-wrap:anywhere]"
                    >
                      <StatusDot tone={READ_ONLY_TOOL_SET.has(toolName) ? "success" : "warning"} />
                      {toolName}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </Step>

          {/* Step 2: Client-Specific Next Step Only */}
          <Step
            num={2}
            done={false}
            title={
              isSuperAssistantMode
                ? "写入本地代理配置并在 Chrome 扩展连接"
                : isOAuthRelayMode
                  ? "在远端客户端完成 OAuth 2.1 绑定"
                  : isLocalClient
                    ? "配置本地客户端"
                    : "在远端 MCP 客户端填入连接凭证"
            }
            description={
              isSuperAssistantMode
                ? "先写入 0600 配置文件并启动 3006 本地代理，再于第三方 Chrome 扩展（MCP-SuperAssistant, MIT）连接。"
                : isOAuthRelayMode
                  ? "当前使用按 Connector 隔离的 Cloudflare Worker OAuth 2.1（支持自动 DCR 或手动 Client ID/Secret），无需静态 Bearer Token。"
                  : isLocalClient
                    ? revealSecrets
                      ? "先设置环境变量，再合并客户端配置。"
                      : "选择客户端，点「显示明文」再复制。"
                    : "把上方地址和 Bearer Token 填入支持 Streamable HTTP 的客户端。" +
                      (revealSecrets ? "" : "复制前请点击「显示明文」。")
            }
            action={
              !isOAuthRelayMode && !isSuperAssistantMode ? (
                <Button
                  variant={revealSecrets ? "outline" : "secondary"}
                  size="sm"
                  disabled={busyAction !== null}
                  aria-pressed={revealSecrets}
                  onClick={onToggleSecrets}
                >
                  {revealSecrets ? <EyeOff className="size-3.5" aria-hidden="true" /> : <Eye className="size-3.5" aria-hidden="true" />}
                  {revealSecrets ? "隐藏密钥" : "显示明文"}
                </Button>
              ) : undefined
            }
          >
            {/* Route A: Gemini via MCP-SuperAssistant */}
            {isSuperAssistantMode && snippets ? (
              <div className="space-y-3">
                <div className="studio-panel flex flex-wrap items-center justify-between gap-3 p-4">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-foreground">
                      <span>2A · 生成受保护的本地配置文件</span>
                      <Badge variant={saTransport === "http" ? "success" : "warning"}>
                        {saTransport === "http" ? "托管 HTTP（推荐）" : "stdio 独立进程"}
                      </Badge>
                    </div>
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      写入权限为 <code className="font-mono">0600</code>，不会暴露到项目目录；服务重启或轮换密钥后需重新写入。
                    </p>
                  </div>
                  <Button size="sm" disabled={exportDisabled} onClick={onExportConfig}>
                    <FileOutput className="size-3.5" aria-hidden="true" />
                    {busyAction === "export" ? "写入中..." : exportedInfo ? "重新写入配置文件" : "一键写入配置文件"}
                  </Button>
                </div>

                {saTransport === "http" && !hasGeneratedToken && (
                  <Alert variant="warning">
                    尚未生成该项目的独立 Bearer Token，请在「模式配置」保存并重启服务后再写入配置文件。
                  </Alert>
                )}

                {saTransport === "stdio" && !hasRuntimeConfig && (
                  <Alert variant="warning">
                    {snippets.stdioWarning ?? "尚未生成受信任的 runtime.config.json。请先启动一次服务初始化项目，再导出 stdio 配置。"}
                  </Alert>
                )}

                {saTransport === "stdio" && hasRuntimeConfig && (
                  <Alert variant="warning">
                    当前已切换为 stdio 独立进程模式：由 <code className="font-mono">mcp-superassistant-proxy</code> 自行拉起进程，在 Studio 点击“停止服务”或调整安全模式不会关闭已运行的 stdio 进程，修改后需手动重启 proxy。
                  </Alert>
                )}

                {exportedInfo ? (
                  <div className="space-y-2">
                    <p className="flex items-start gap-1.5 text-xs leading-relaxed text-status-success">
                      <Check className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
                      <span className="min-w-0 [overflow-wrap:anywhere]">
                        已写入 <code className="font-mono">{exportedInfo.filePath}</code>（权限 0600），现在可在新终端启动代理：
                      </span>
                    </p>
                    <CodeBlock
                      title="2B · 在新终端运行本地代理（启动后监听 http://localhost:3006/mcp）"
                      code={exportedInfo.proxyCommand}
                    />
                  </div>
                ) : (
                  <Alert variant="info">
                    <strong>2B · 启动本地代理命令</strong>将在点击上方「一键写入配置文件」后自动解锁。
                  </Alert>
                )}

                <div className="space-y-2 rounded-md border border-border bg-secondary/35 p-3.5">
                  <div className="text-xs font-semibold text-foreground">2C · 在 Chrome 扩展中连接并核对工具</div>
                  <ol className="list-decimal space-y-1.5 pl-4 text-xs leading-relaxed text-foreground marker:text-muted-foreground">
                    <li>
                      打开{" "}
                      <a
                        className="underline underline-offset-2"
                        href="https://chromewebstore.google.com/detail/mcp-superassistant/kngiafgkdnlkgmefdafaibkibegkcaef"
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        Chrome 应用商店的 MCP-SuperAssistant 页面
                      </a>
                      ，核对第三方扩展申请的权限后再安装。
                    </li>
                    <li>
                      在 <code className="font-mono">gemini.google.com</code> 打开扩展侧栏，选{" "}
                      <strong>Streamable HTTP</strong>，地址填{" "}
                      <code className="font-mono font-semibold">http://localhost:3006/mcp</code> 并点击 <strong>Connect</strong>。
                    </li>
                    <li>
                      在右侧 <strong>Tools</strong> 列表中取消勾选自带 <code className="font-mono">browser_*</code>，只保留{" "}
                      <code className="font-mono font-semibold">repospace</code> 工具。
                    </li>
                    <li>
                      新开对话先点输入框旁的 <strong>MCP</strong> 插入 <strong>MCP Instructions</strong>；出现工具卡片时核对工具名和路径再手动点 <strong>Run</strong>（若结果停在卡片里再点 <strong>Insert</strong>）。
                    </li>
                  </ol>
                </div>

                {/* Progressive Disclosure: HTTP/stdio switch & raw config JSON */}
                <details className="studio-disclosure rounded-md border border-border">
                  <summary className="flex select-none items-center gap-2 rounded-md px-3.5 py-2.5 text-xs font-medium text-muted-foreground hover:bg-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    <ChevronDown className="disclosure-chevron size-3.5" aria-hidden="true" />
                    <span>高级传输与原始配置（切换 HTTP / stdio、查看配置 JSON 与明文密钥）</span>
                  </summary>
                  <div className="space-y-3 border-t border-border p-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <SegmentedControl
                        ariaLabel="MCP-SuperAssistant 传输方式"
                        value={saTransport}
                        onChange={setSaTransport}
                        options={TRANSPORT_OPTIONS}
                      />
                      <Button
                        variant="outline"
                        size="xs"
                        disabled={busyAction !== null}
                        aria-pressed={revealSecrets}
                        onClick={onToggleSecrets}
                      >
                        {revealSecrets ? <EyeOff className="size-3" aria-hidden="true" /> : <Eye className="size-3" aria-hidden="true" />}
                        {revealSecrets ? "隐藏明文" : "显示明文（用于手动复制 JSON）"}
                      </Button>
                    </div>
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      {saTransport === "http"
                        ? "Streamable HTTP · 由 Studio 实时托管，停止服务或轮换密钥会立即生效。"
                        : "stdio · 由 mcp-superassistant-proxy 拉起独立子进程运行。"}
                    </p>
                    {!(saTransport === "stdio" && !hasRuntimeConfig) && (
                      <CodeBlock
                        copyDisabled={!hasUsableCredential}
                        title={
                          saTransport === "http"
                            ? "mcp-superassistant.config.json（Streamable HTTP）"
                            : "mcp-superassistant.config.json（stdio 独立进程）"
                        }
                        code={
                          saTransport === "http"
                            ? snippets.superAssistantHttpConfig
                            : snippets.superAssistantStdioConfig
                        }
                      />
                    )}
                  </div>
                </details>
              </div>
            ) : snippets && isOAuthRelayMode ? (
              /* Route B: Legacy OAuth Relay (e.g. historical gemini-devmode or custom OAuth) */
              <div className="space-y-3">
                <Alert variant="info">
                  <div className="flex items-start gap-2">
                    <Cloud className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                    <div className="space-y-1">
                      <div className="font-semibold">Gemini Connected Apps / DevMode 绑定步骤（历史预设）</div>
                      <ol className="list-decimal space-y-1 pl-4 text-xs leading-relaxed">
                        <li>
                          打开 <code className="font-mono">gemini.google.com/devmode</code>（或{" "}
                          <code className="font-mono">Settings → Connected Apps → Add a custom app</code>）。
                        </li>
                        <li>
                          在 <strong>MCP Server URL</strong> 粘贴下方地址；<strong>Additional settings 默认留空</strong>
                          （Worker 会通过 RFC 9728 / 8414 / 7591 自动完成动态客户端注册）。
                        </li>
                        <li>
                          点击 <strong>Next</strong>，确认授权页域名是你自己的 Worker，再输入{" "}
                          <code className="font-mono">RELAY_ADMIN_PASSWORD</code> 并同意授权。
                        </li>
                      </ol>
                    </div>
                  </div>
                </Alert>

                <CodeBlock title="MCP Server URL（粘贴到客户端弹窗）" code={snippets.remoteHttpEndpoint} />

                <RelayOAuthPanel
                  projectId={project.id}
                  projectName={project.name}
                  projectRoot={project.projectRoot}
                  effectiveRelayBaseUrl={effectiveRelayBaseUrl}
                  relayProxyUrl={relayProxyUrl}
                  effectiveConnectorId={effectiveConnectorId}
                  relayUrlApproved={relayUrlApproved}
                  statusRelayBaseUrl={status?.relayBaseUrl}
                  hasRelayOriginMismatch={hasRelayOriginMismatch}
                  defaultClientLabel="Gemini"
                  staticSectionOpen={staticClientPanelOpen}
                  onStaticSectionOpenChange={setStaticClientPanelOpen}
                  oauthStatus={oauthStatus}
                  onOAuthStatusChange={setOauthStatus}
                />
              </div>
            ) : snippets && isLocalClient ? (
              /* Route C: Local MCP Client (Codex / Claude Code / Cursor) */
              <div className="space-y-3">
                {activeSafetyMode !== "read-only-strict" && (
                  <Alert variant="warning">
                    当前并非极致只读模式。客户端将获得当前模式开放的全部工具，请确认授权范围无误。
                  </Alert>
                )}

                {!isLoopbackOnly && (
                  <Alert variant="warning">
                    当前项目已配置公网外接方式（{tunnelShortLabel(activeTunnel)}）。下方本地片段默认指向回环地址；若从远端设备连接，请使用步骤 1 的公网端点地址。
                  </Alert>
                )}

                {snippets.localClients && (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <SegmentedControl
                        ariaLabel="选择本地 MCP 客户端"
                        className="max-sm:w-full max-sm:[&>button]:flex-1 max-sm:[&>button]:justify-center max-sm:[&>button]:px-1.5 max-[360px]:[&>button]:text-xs"
                        value={localClient}
                        onChange={setLocalClient}
                        options={LOCAL_CLIENT_OPTIONS}
                      />
                      <span className="text-xs text-muted-foreground">
                        重启服务或轮换密钥后需更新 <code className="font-mono">{snippets.localClients.tokenEnv}</code>
                      </span>
                    </div>

                    <CodeBlock
                      title={`2A · 在启动客户端的终端设置环境变量（${isWindows ? "PowerShell" : "macOS / Linux Shell"}）`}
                      code={localEnvCommand}
                      copyDisabled={!hasUsableCredential}
                    />

                    {localClient === "codex" && (
                      <CodeBlock
                        title="2B · 合并到 ~/.codex/config.toml（保留环境变量引用，勿写入明文）"
                        code={snippets.localClients.codex}
                        copyDisabled={!hasUsableCredential}
                      />
                    )}
                    {localClient === "claudeCode" && (
                      <CodeBlock
                        title="2B · 合并到客户端项目根目录的 .mcp.json（勿将密钥提交进仓库）"
                        code={snippets.localClients.claudeCode}
                        copyDisabled={!hasUsableCredential}
                      />
                    )}
                    {localClient === "cursor" && (
                      <CodeBlock
                        title="2B · 合并到 ~/.cursor/mcp.json 后重启 Cursor"
                        code={snippets.localClients.cursor}
                        copyDisabled={!hasUsableCredential}
                      />
                    )}
                  </div>
                )}

                <details className="studio-disclosure rounded-md border border-border">
                  <summary className="flex select-none items-center gap-2 rounded-md px-3.5 py-2.5 text-xs font-medium text-muted-foreground hover:bg-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    <ChevronDown className="disclosure-chevron size-3.5" aria-hidden="true" />
                    <span>其他本地客户端配置与原始 Bearer Token（Antigravity / Gemini CLI / 通用）</span>
                  </summary>
                  <div className="space-y-3 border-t border-border p-3.5">
                    {hasGeneratedToken && (
                      <>
                        <CodeBlock
                          title="裸 Bearer Token（不含 Bearer 前缀）"
                          code={snippets.bearerToken}
                          copyDisabled={!hasUsableCredential}
                        />
                        <CodeBlock
                          title="完整 Authorization 请求头"
                          code={`Authorization: Bearer ${snippets.bearerToken}`}
                          copyDisabled={!hasUsableCredential}
                        />
                        <CodeBlock
                          title="Antigravity MCP 配置片段"
                          code={snippets.antigravityMcpConfig}
                          copyDisabled={!hasUsableCredential}
                        />
                        <CodeBlock
                          title="Gemini CLI settings 配置片段"
                          code={snippets.geminiCliSettingsConfig}
                          copyDisabled={!hasUsableCredential}
                        />
                      </>
                    )}
                  </div>
                </details>
              </div>
            ) : snippets ? (
              /* Route D: Remote Streamable HTTP (CLI / Historical Bearer) */
              <div className="space-y-3">
                {project.clientPreset === "gemini-devmode" && (
                  <Alert variant="info">
                    当前历史配置未启用 Cloudflare Worker Relay OAuth 2.1。如需使用 OAuth 2.1 接入 Gemini / ChatGPT / Claude 等客户端，请在「模式配置」显式切换为{" "}
                    <strong>Public（公网 MCP）</strong>。
                  </Alert>
                )}
                {project.clientPreset === "chatgpt" && isLoopbackOnly && (
                  <Alert variant="warning" className="flex flex-wrap items-center justify-between gap-2">
                    <span className="min-w-0 flex-1">
                      当前仅监听本机 127.0.0.1。要连接远端客户端，请在「模式配置」切换为 <strong>Public（公网 MCP）</strong>。
                    </span>
                    <Button size="xs" variant="outline" onClick={onGoConfig}>
                      前往「模式配置」
                    </Button>
                  </Alert>
                )}
                {hasGeneratedToken && (
                  <>
                    <CodeBlock
                      title="裸 Bearer Token（不含 Bearer 前缀）"
                      code={snippets.bearerToken}
                      copyDisabled={!hasUsableCredential}
                    />
                    <CodeBlock
                      title="完整 Authorization 请求头"
                      code={`Authorization: Bearer ${snippets.bearerToken}`}
                      copyDisabled={!hasUsableCredential}
                    />
                  </>
                )}
              </div>
            ) : null}
          </Step>

          {verificationStep}
        </ol>
      )}

      {/* Daily Returning-User Operational Glances (ONLY rendered from real enabled features/data) */}
      {(handoffConfigured || !auditDisabled) && (
        <div className="grid grid-cols-1 gap-4 pt-1 sm:grid-cols-2">
          {handoffConfigured && (
            <section
              aria-label="本地 Agent 委派状态"
              className="studio-panel flex flex-col justify-between gap-3 p-5"
            >
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                    <Bot className="size-3.5 text-muted-foreground" aria-hidden="true" />
                    <span>Agent 委派与审批</span>
                  </div>
                  {isRunning ? (
                    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                      <StatusDot tone={handoff.state?.online ? "success" : "warning"} />
                      {handoff.state?.online ? "Worker 在线" : "等待 Worker 心跳"}
                    </span>
                  ) : (
                    <Badge variant="outline">服务未运行</Badge>
                  )}
                </div>

                <p className="text-xs leading-relaxed text-muted-foreground">
                  已启用 Agent：
                  <strong className="font-medium text-foreground">
                    {configuredAgentNames.length > 0 ? configuredAgentNames.join("、") : "未配置（前往模式配置选择）"}
                  </strong>
                </p>

                {pendingApprovalCount > 0 ? (
                  <Alert variant="warning" className="flex items-center justify-between gap-2 py-2">
                    <span className="inline-flex items-center gap-1.5 font-medium">
                      <BellRing className="size-3.5 shrink-0" aria-hidden="true" />
                      {pendingApprovalCount} 项操作等待本机审批
                    </span>
                    <Button size="xs" onClick={onGoApprovals}>
                      立即审批
                    </Button>
                  </Alert>
                ) : handoffTasks.length > 0 ? (
                  <ul className="space-y-1.5 text-xs">
                    {handoffTasks.slice(0, 3).map((task) => (
                      <li
                        key={task.taskId}
                        className="flex items-center justify-between gap-2 rounded border border-border bg-secondary/35 px-2.5 py-1.5"
                      >
                        <span className="min-w-0 truncate text-foreground">
                          <span className="font-medium">{PROVIDER_LABEL[task.providerId] ?? task.providerId}</span>
                          <span className="mx-1 text-muted-foreground">·</span>
                          {task.title}
                        </span>
                        <Badge variant={task.status === "failed" ? "destructive" : task.status === "succeeded" ? "success" : "info"}>
                          {TASK_STATUS_LABEL[task.status] ?? task.status}
                        </Badge>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    {isRunning
                      ? activeHandoffCount > 0
                        ? `当前有 ${activeHandoffCount} 个任务执行中。`
                        : "当前暂无 Agent 任务；委派请求和待审批操作会实时显示在「任务审批」。"
                      : "启动服务后可查看本机托管 Worker 状态与审批请求。"}
                  </p>
                )}
              </div>

              <div className="flex items-center justify-between gap-2 border-t border-border pt-2.5">
                <Button variant="ghost" size="xs" onClick={onGoConfig}>
                  配置本机 Agent
                </Button>
                <Button variant="outline" size="xs" onClick={onGoApprovals}>
                  打开任务审批
                  <ArrowRight className="size-3" aria-hidden="true" />
                </Button>
              </div>
            </section>
          )}

          {!auditDisabled && (
            <section
              aria-label="最近安全审计动态"
              className={cn(
                "studio-panel flex flex-col justify-between gap-3 p-5",
                !handoffConfigured && "sm:col-span-2"
              )}
            >
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                    <ShieldCheck className="size-3.5 text-muted-foreground" aria-hidden="true" />
                    <span>最近调用审计</span>
                  </div>
                  <span className="font-mono text-xs tabular-nums text-muted-foreground">
                    允许 {auditStats?.allowed ?? auditEntries.filter((e) => e.action === "allow").length} · 拦截{" "}
                    <span className={cn((auditStats?.denied ?? 0) > 0 && "font-semibold text-status-danger")}>
                      {auditStats?.denied ?? auditEntries.filter((e) => e.action !== "allow").length}
                    </span>
                  </span>
                </div>

                {auditEntries.length > 0 ? (
                  <ul className="space-y-1.5 text-xs">
                    {auditEntries.slice(0, 3).map((entry, idx) => (
                      <li
                        key={`${entry.timestamp}-${entry.tool}-${idx}`}
                        className="flex items-center gap-2 rounded border border-border bg-secondary/35 px-2.5 py-1.5"
                      >
                        <StatusDot tone={entry.action === "allow" ? "success" : "danger"} />
                        <span className="shrink-0 font-mono text-xs font-medium text-foreground">{entry.tool}</span>
                        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                          {summarizeAuditEntry(entry)}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    审计日志已开启，目前尚未记录到工具调用。发送首问后可点击下方按钮核查。
                  </p>
                )}
              </div>

              <div className="flex items-center justify-between gap-2 border-t border-border pt-2.5">
                <Button variant="ghost" size="xs" onClick={onRefreshAudit}>
                  <RefreshCw className="size-3" aria-hidden="true" />
                  刷新记录
                </Button>
                <Button variant="outline" size="xs" onClick={onGoAudit}>
                  查看全部审计
                  <ArrowRight className="size-3" aria-hidden="true" />
                </Button>
              </div>
            </section>
          )}
        </div>
      )}
    </div>
  );
}

function EndpointRow({
  url,
  relayUnattached,
  publicMode = false
}: {
  url: string | null;
  relayUnattached: boolean;
  publicMode?: boolean;
}) {
  const warning = !url || relayUnattached;
  const placeholder = "请在「模式配置」填写公网 HTTPS Worker 地址";
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl border bg-card p-2 shadow-xs sm:gap-4 sm:p-3 sm:pl-4">
      <span className={cn("inline-flex shrink-0 items-center gap-1.5 text-xs", !warning && "max-sm:sr-only")}>
        <StatusDot tone={warning ? "warning" : "success"} className={!warning ? "ring-[3px] ring-status-success/20" : undefined} />
        {!url ? "需公网 HTTPS" : relayUnattached ? "Relay 未附着" : publicMode ? "HTTPS URL 就绪" : "端点就绪"}
      </span>
      <span className="hidden h-4 w-px shrink-0 bg-border sm:block" aria-hidden="true" />
      <code
        className={cn("min-w-0 flex-1 font-mono text-xs text-foreground max-sm:pl-1 sm:text-sm", warning && "max-sm:order-last max-sm:basis-full")}
        title={url ?? placeholder}
      >
        {url ?? placeholder}
      </code>
      <CopyButton
        value={url ?? ""}
        disabled={!url}
        label={publicMode ? "复制 URL" : "复制"}
        size="xs"
        compact
        className="ml-auto shrink-0"
      />
    </div>
  );
}

function StageIndicator({
  index,
  label,
  state,
  detail,
  interactive
}: {
  index: 1 | 2 | 3;
  label: string;
  state: "done" | "warning" | "pending-verified" | "idle";
  detail: string;
  interactive: boolean;
}) {
  function goToStep() {
    const target = document.getElementById(`connection-step-${index}`);
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({
      block: "start",
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth"
    });
  }

  const content = (
    <>
      <span className="flex items-center justify-center gap-1 text-xs font-medium min-[380px]:gap-1.5 sm:text-sm sm:font-semibold">
        <StatusDot tone={state === "done" ? "success" : state === "warning" ? "warning" : "neutral"}
          className={state === "pending-verified" ? "bg-foreground" : undefined} />
        {label}
        {interactive && <ChevronDown aria-hidden="true" className="size-3 text-muted-foreground" />}
      </span>
      <span className="mt-1 block text-xs leading-5 text-balance text-muted-foreground tabular-nums max-sm:sr-only">{detail}</span>
    </>
  );
  const layout = "min-w-0 py-2 text-center max-sm:min-h-11 max-sm:justify-center sm:px-1";
  return interactive ? (
    <button type="button" aria-controls={`connection-step-${index}`} onClick={goToStep}
      className={cn(layout, "flex cursor-pointer flex-col items-center rounded-xl transition-colors hover:bg-hover focus-visible:outline-2 focus-visible:outline-ring")}>
      <span className="sr-only">前往步骤 {index}，</span>
      {content}
    </button>
  ) : (
    <div className={layout}>{content}</div>
  );
}

function Step({
  num,
  done,
  title,
  description,
  action,
  children
}: {
  num: number;
  done: boolean;
  title: string;
  description?: React.ReactNode;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <li
      id={`connection-step-${num}`}
      tabIndex={-1}
      className="group relative scroll-mt-6 rounded-xl pb-9 pl-9 last:pb-0 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring sm:pl-12"
    >
      <span
        aria-hidden="true"
        className="absolute bottom-2 left-3.5 top-[36px] w-px -translate-x-1/2 bg-border group-last:hidden"
      />
      <StepCircle num={num} done={done} />
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
        <h2 className="text-base font-semibold leading-7 tracking-tight text-foreground">{title}</h2>
        {action && <div className="flex shrink-0 items-center gap-1.5">{action}</div>}
      </div>
      {description && <p className="mt-1 text-sm leading-relaxed text-pretty text-muted-foreground">{description}</p>}
      <div className="mt-3 space-y-3">{children}</div>
    </li>
  );
}

function StepCircle({ num, done }: { num: number; done: boolean }) {
  return (
    <span
      className={cn(
        "absolute left-0 top-0 inline-flex size-7 items-center justify-center rounded-full border font-mono text-xs font-semibold",
        done ? "border-status-success/25 bg-status-success/10 text-status-success" : "border-border bg-secondary text-foreground"
      )}
    >
      <span aria-hidden="true" className="inline-flex">
        {done ? <Check className="size-3.5" /> : num}
      </span>
      <span className="sr-only">{done ? `步骤 ${num} 已完成` : `步骤 ${num}`}</span>
    </span>
  );
}
