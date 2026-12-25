import * as React from "react";
import {
  ArrowRight,
  Check,
  ChevronDown,
  Eye,
  EyeOff,
  FolderLock,
  RefreshCw,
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
  normalizeUrlOrigin,
  safetyShortLabel,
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
  safetyBadgeVariant,
  safetyScopeSummary
} from "@/lib/connection";
import { PROVIDER_LABEL, type HandoffController } from "@/lib/handoff";
import { cn } from "@/lib/utils";
import { CopyButton } from "./CopyButton";
import { ServiceStack } from "./ServiceStack";
import { WorkerRelayDeployGuide } from "./WorkerRelayDeployGuide";
import {
  LocalAndExtensionGuides,
  type LocalClientId,
  type SuperAssistantTransport
} from "./connect/LocalAndExtensionGuides";
import { OperationalGlances } from "./connect/OperationalGlances";
import { PublicClientGuides, type PublicClientGuideId } from "./connect/PublicClientGuides";
import { Alert, Badge, Button, CodeBlock, StatusDot } from "./ui";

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
    ? isCliOverride
      ? (status?.clientPreset ?? "local-cli")
      : (status?.clientPreset ?? project.clientPreset)
    : project.clientPreset;
  const activeSafetyMode = isRunning ? (status?.safetyMode ?? project.safetyMode) : project.safetyMode;
  const activeTunnel = isRunning
    ? (status?.tunnelMode ?? (isPublicPreset(activePreset) ? "worker-relay" : project.tunnel))
    : isPublicPreset(activePreset)
      ? "worker-relay"
      : project.tunnel;
  const activeRelayAuthMode = isRunning
    ? (status?.relayAuthMode ??
        status?.configSummary?.relayAuthMode ??
        (activeTunnel === "worker-relay" ? project.relayAuthMode : undefined))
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
      ? (snippets?.localClients?.url ?? loopbackUrl)
      : (snippets?.remoteHttpEndpoint ?? loopbackUrl);
  const safeEndpointUrl = validateHttpEndpoint(endpointUrl);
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
    busyAction !== null ||
    !isRunning ||
    !status?.credentialVersion ||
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
  const stage1State: "done" | "warning" | "idle" = !isRunning ? "idle" : relayUnattached ? "warning" : "done";
  const stage1Detail = !isRunning
    ? "等待启动"
    : relayUnattached
      ? "Relay 未附着"
      : isOAuthRelayMode
        ? `Relay 已附着 :${activePort}`
        : `监听 :${activePort}`;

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
      ? "启动后配置"
      : isSuperAssistantMode && exportedInfo
        ? "配置已写入"
        : "在客户端确认";

  const callsSinceStart = !auditDisabled && isRunning ? countAuditCallsSinceStart(auditEntries, status?.startedAt) : 0;
  const activity = bridgeActivity(status, project.status, project.auditSummary.latestAt, auditDisabled);
  const hasCall = (activity?.value ?? 0) > 0 || callsSinceStart > 0;
  const stage3State = hasCall ? "done" : "idle";
  const stage3Detail = !isRunning
    ? "发首问验证"
    : hasCall
      ? "已收到调用"
      : auditDisabled && !activity
        ? "客户端查看"
        : "发送首问验证";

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
          ...(safeDiscoveryUrl ? [`curl --globoff -sS ${posixShellQuote(safeDiscoveryUrl)}`, ""] : []),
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

  const configuredAgentNames = Object.entries(status?.configSummary?.handoffAgents ?? project.handoffAgents ?? {})
    .filter(([, p]) => Boolean(p?.trim()))
    .map(([id]) => PROVIDER_LABEL[id] ?? id);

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

  const toolsDisclosure = exposedTools.length > 0 && (
    <details className="studio-disclosure">
      <summary className="inline-flex select-none items-center gap-1.5 rounded text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <ChevronDown className="disclosure-chevron size-3.5" aria-hidden="true" />
        <Wrench className="size-3.5" aria-hidden="true" />
        <span>查看 {exposedTools.length} 个可用工具</span>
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
  );

  const verificationStep = (
    <Step
      num={3}
      done={stage3State === "done"}
      title="发一条消息验证连接"
      description="把下面的问题发给 AI，核对返回的文件路径和内容。"
    >
      <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
        {firstPrompts.map((item) => (
          <li
            key={item.id}
            className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 max-sm:flex-col max-sm:items-start"
          >
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-semibold text-foreground">{item.label}</span>
                <span className="text-xs text-muted-foreground">{item.hint}</span>
              </div>
              <p className="text-sm leading-relaxed text-foreground">{item.prompt}</p>
            </div>
            <CopyButton value={item.prompt} label="复制首问" size="xs" className="shrink-0" />
          </li>
        ))}
      </ul>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-secondary/25 px-3 py-2 text-xs text-muted-foreground">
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
          <span>终端一键自检命令（curl）</span>
        </summary>
        <div className="mt-2">
          <CodeBlock
            title={
              isOAuthRelayMode
                ? "curl · OAuth 2.1 发现文档与 401 检查"
                : isStatefulMode
                  ? hasUsableCredential
                    ? "curl · initialize（stateful 会话）"
                    : "curl · initialize 模板（需显示明文）"
                  : hasUsableCredential
                    ? "curl · tools/list 验证"
                    : "curl · tools/list 模板（需显示明文）"
            }
            code={curlVerifyCmd}
            copyDisabled={!isOAuthRelayMode && !hasUsableCredential}
          />
        </div>
      </details>
    </Step>
  );

  const stoppedSummaryText = cannotRestartInStudio
    ? `检测到无法在 Studio 安全还原的自定义 CLI 参数（${unrestorableFlags.join(" ")}），请使用原 CLI 命令重启或在模式配置中切换。`
    : isCliProject
      ? "将沿用上次 CLI 参数启动。要调整接入方式，请先在「模式配置」改用 Studio 管理。"
      : isHistoricalProject
        ? "将沿用历史配置启动。要调整接入方式，请前往「模式配置」。"
        : isPublicMode
          ? missingRelayBeforeStart
            ? "启动公网 MCP 前，请先在模式配置确认你的 Cloudflare Worker 中继地址。"
            : "启动后同一个 HTTPS 地址可同时接入多个客户端，各客户端独立 OAuth 授权并共享本项目权限。"
          : isOAuthRelayMode
            ? "启动后会拉起本地 MCP 服务与 Relay Runner，使远端客户端可通过 OAuth 2.1 安全访问。"
            : "启动后会生成此项目的专用密钥，并在下方显示客户端接入命令。";

  return (
    <div className="w-full space-y-5 [overflow-wrap:anywhere]">
      {isCliOverride && (
        <Alert variant="info" className="flex flex-wrap items-center justify-between gap-2">
          <span className="min-w-0 flex-1 leading-relaxed">
            当前目录正由 CLI 进程临时运行（端口 <code className="font-mono">:{activePort}</code> ·{" "}
            {tunnelShortLabel(activeTunnel, activeRelayAuthMode)}
            ）。本页展示实时 CLI 端点；Studio 保存的原配置未被覆写，停止后自动恢复。
          </span>
          <Button size="xs" variant="outline" onClick={onGoConfig}>
            查看原配置
          </Button>
        </Alert>
      )}

      {/* Compact Live Service Hero + Integrated Stage Bar + Scope Strip */}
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

        {isRunning && (
          <div className="grid grid-cols-3 gap-1 border-t border-border/70 bg-secondary/20 px-2 py-1.5 sm:gap-2 sm:px-4">
            <StageIndicator interactive index={1} label="服务地址" state={stage1State} detail={stage1Detail} />
            <StageIndicator interactive index={2} label={stage2Label} state={stage2State} detail={stage2Detail} />
            <StageIndicator interactive index={3} label="首次调用" state={stage3State} detail={stage3Detail} />
          </div>
        )}

        {relayUnattached && (
          <p className="border-t border-border/70 bg-secondary/20 px-4 py-1.5 text-center text-xs text-status-warning sm:hidden">
            本地已启动，Relay 未附着
          </p>
        )}

        {/* Unified Stopped Launch Readiness Strip (eliminates redundant second card below Hero) */}
        {!isRunning && (
          <div className="space-y-3 border-t border-border bg-card px-4 py-3.5 sm:px-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-sm font-semibold text-foreground">
                    {cannotRestartInStudio
                      ? `CLI 自定义参数项目`
                      : missingRelayBeforeStart
                        ? "启动前需配置中继地址"
                        : isPublicMode
                          ? "准备启动公网 MCP 服务"
                          : "准备启动本地 MCP 服务"}
                  </h2>
                  <Badge variant={safetyBadgeVariant(activeSafetyMode)}>{safetyShortLabel(activeSafetyMode)}</Badge>
                </div>
                <p className="text-xs leading-relaxed text-muted-foreground">{stoppedSummaryText}</p>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-2 max-sm:w-full max-sm:[&>button]:flex-1">
                <Button
                  variant={missingRelayBeforeStart || cannotRestartInStudio ? "default" : "outline"}
                  size="sm"
                  onClick={onGoConfig}
                >
                  <SlidersHorizontal className="size-3.5" aria-hidden="true" />
                  {cannotRestartInStudio
                    ? "查看只读配置"
                    : missingRelayBeforeStart
                      ? "配置中继地址"
                      : "调整模式或权限"}
                </Button>
              </div>
            </div>

            {cannotRestartInStudio && (
              <CodeBlock
                title="终端 CLI 启动命令（请附带原始自定义参数）"
                code={cliStartGuidanceCommand(project.projectRoot, platform)}
              />
            )}

            {missingRelayBeforeStart && isPublicMode && (
              <WorkerRelayDeployGuide deployed={false} context="connect" />
            )}
          </div>
        )}

        {/* Compact Authorized Directory & Scope Strip */}
        <div className="border-t border-border bg-sidebar/45 px-4 py-2 sm:px-5">
          <details className="studio-disclosure text-xs text-muted-foreground">
            <summary className="flex min-h-8 items-center gap-2 hover:text-foreground sm:min-h-7">
              <ChevronDown className="disclosure-chevron size-3.5 shrink-0" aria-hidden="true" />
              <FolderLock className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              <code
                className="min-w-0 flex-1 truncate font-mono text-xs text-foreground"
                title={project.projectRoot}
              >
                {project.projectRoot}
              </code>
              <span className="hidden shrink-0 items-center gap-1.5 md:inline-flex">
                <Badge variant={safetyBadgeVariant(activeSafetyMode)}>{safetyShortLabel(activeSafetyMode)}</Badge>
                <span className="text-muted-foreground">{extraReq.label}</span>
              </span>
              <span className="shrink-0 text-muted-foreground md:hidden">
                {safetyShortLabel(activeSafetyMode)}
              </span>
            </summary>
            <div className="mt-2 space-y-1.5 border-t border-border/60 pt-2 pl-5">
              <p className="leading-relaxed">
                <strong className="font-medium text-foreground">{extraReq.label}：</strong>
                {extraReq.detail}
              </p>
              <p
                className={cn(
                  "leading-relaxed",
                  (activeSafetyMode === "workspace-direct-edit" || activeSafetyMode === "sandbox-plus-handoff") &&
                    "font-medium text-status-warning"
                )}
              >
                {safetyScopeSummary(activeSafetyMode)}
              </p>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <CopyButton value={project.projectRoot} label="复制目录路径" size="xs" />
                <Button variant="outline" size="xs" onClick={onGoConfig}>
                  <SlidersHorizontal className="size-3" aria-hidden="true" />
                  调整模式与权限
                </Button>
              </div>
            </div>
          </details>
          {(activeSafetyMode === "workspace-direct-edit" || activeSafetyMode === "sandbox-plus-handoff") && (
            <p className="mt-1 pl-5 text-xs font-medium leading-relaxed text-status-warning">
              {safetyScopeSummary(activeSafetyMode)}
            </p>
          )}
        </div>
      </section>

      {/* Active Guided Quick-Connect Steps (30-Second Happy Path) */}
      {isRunning &&
        (isPublicMode ? (
          <ol className="space-y-0" aria-label="Public MCP 快速接入步骤">
            <Step
              num={1}
              done={Boolean(safeEndpointUrl) && !relayUnattached}
              title="复制项目 MCP 地址"
              description="所有客户端共用同一 HTTPS 地址，分别 OAuth 授权，请勿在地址中添加密钥。"
            >
              <EndpointRow url={safeEndpointUrl} relayUnattached={relayUnattached} publicMode />

              {relayUnattached && (
                <Alert variant="warning">
                  本地 MCP 服务已运行，但 Relay Runner 尚未附着到 Cloudflare Worker
                  {status?.relayLastError ? `（${status.relayLastError}）` : ""}。若曾在 Relay Console
                  切换模式或轮换密钥，请在「模式配置」填写 <code className="font-mono">RELAY_ADMIN_TOKEN</code>{" "}
                  后重新启动以同步。
                </Alert>
              )}

              {toolsDisclosure}
            </Step>

            <Step
              num={2}
              done={stage2State === "pending-verified"}
              title="添加一个或多个客户端"
              description={
                activeSafetyMode === "workspace-direct-edit"
                  ? "所有已授权客户端都能直接改文件，任一客户端修改后其他客户端重新读取即可同步。"
                  : "切换教程不会断开已接入的客户端，所有客户端共享当前项目权限。"
              }
            >
              <PublicClientGuides
                project={project}
                status={status}
                safeEndpointUrl={safeEndpointUrl}
                effectiveRelayBaseUrl={effectiveRelayBaseUrl}
                relayProxyUrl={relayProxyUrl}
                effectiveConnectorId={effectiveConnectorId}
                relayUrlApproved={relayUrlApproved}
                hasRelayOriginMismatch={hasRelayOriginMismatch}
                publicClientGuide={publicClientGuide}
                onPublicClientGuideChange={setPublicClientGuide}
                oauthStatus={oauthStatus}
                onOAuthStatusChange={setOauthStatus}
                staticClientPanelOpen={staticClientPanelOpen}
                onStaticClientPanelOpenChange={setStaticClientPanelOpen}
                oauthSectionRef={oauthSectionRef}
                onOpenStaticClientSection={openStaticClientSection}
              />
            </Step>

            {verificationStep}
          </ol>
        ) : (
          <ol className="space-y-0" aria-label="快速接入步骤">
            <Step
              num={1}
              done={!relayUnattached}
              title="项目 MCP 地址"
              description={
                startedTime ? (
                  <span>
                    <span className="max-sm:hidden">启动于 {startedTime} · </span>
                    重启或轮换密钥后需更新凭证。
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
                  {status?.relayLastError ? `（${status.relayLastError}）` : ""}。请在「模式配置」填写{" "}
                  <code className="font-mono">RELAY_ADMIN_TOKEN</code> 后重新启动以同步。
                </Alert>
              )}

              {toolsDisclosure}
            </Step>

            <Step
              num={2}
              done={stage2State === "pending-verified"}
              title={
                isSuperAssistantMode
                  ? "写入代理配置并连接 Chrome 扩展"
                  : isOAuthRelayMode
                    ? "在远端客户端完成 OAuth 2.1 绑定"
                    : isLocalClient
                      ? "配置本地客户端"
                      : "填入远端客户端连接凭证"
              }
              description={
                isSuperAssistantMode
                  ? "写入 0600 配置并启动 localhost:3006 代理，再在 MCP-SuperAssistant 扩展连接。"
                  : isOAuthRelayMode
                    ? "使用按 Connector 隔离的 Worker OAuth 2.1（自动 DCR 或手动 Client ID/Secret），无需静态 Bearer Token。"
                    : isLocalClient
                      ? revealSecrets
                        ? "先设置环境变量，再合并下方客户端配置片段。"
                        : "选择客户端后点击「显示明文」即可一键复制完整命令。"
                      : "把上方地址和 Bearer Token 填入支持 Streamable HTTP 的客户端。" +
                        (revealSecrets ? "" : "复制前请先点击「显示明文」。")
              }
              action={
                !isOAuthRelayMode && !isSuperAssistantMode ? (
                  <Button
                    variant={revealSecrets ? "outline" : "secondary"}
                    size="xs"
                    disabled={busyAction !== null}
                    aria-pressed={revealSecrets}
                    onClick={onToggleSecrets}
                  >
                    {revealSecrets ? (
                      <EyeOff className="size-3.5" aria-hidden="true" />
                    ) : (
                      <Eye className="size-3.5" aria-hidden="true" />
                    )}
                    {revealSecrets ? "隐藏密钥" : "显示明文"}
                  </Button>
                ) : undefined
              }
            >
              {snippets && (
                <LocalAndExtensionGuides
                  project={project}
                  status={status}
                  snippets={snippets}
                  isWindows={isWindows}
                  isSuperAssistantMode={isSuperAssistantMode}
                  isOAuthRelayMode={isOAuthRelayMode}
                  isLocalClient={isLocalClient}
                  isLoopbackOnly={isLoopbackOnly}
                  activeSafetyMode={activeSafetyMode}
                  activeTunnel={activeTunnel}
                  hasGeneratedToken={hasGeneratedToken}
                  hasUsableCredential={hasUsableCredential}
                  hasRuntimeConfig={hasRuntimeConfig}
                  revealSecrets={revealSecrets}
                  busyAction={busyAction}
                  exportDisabled={exportDisabled}
                  exportedInfo={exportedInfo}
                  saTransport={saTransport}
                  setSaTransport={setSaTransport}
                  localClient={localClient}
                  setLocalClient={setLocalClient}
                  effectiveRelayBaseUrl={effectiveRelayBaseUrl}
                  relayProxyUrl={relayProxyUrl}
                  effectiveConnectorId={effectiveConnectorId}
                  relayUrlApproved={relayUrlApproved}
                  hasRelayOriginMismatch={hasRelayOriginMismatch}
                  staticClientPanelOpen={staticClientPanelOpen}
                  onStaticClientPanelOpenChange={setStaticClientPanelOpen}
                  oauthStatus={oauthStatus}
                  onOAuthStatusChange={setOauthStatus}
                  onToggleSecrets={onToggleSecrets}
                  onExportConfig={onExportConfig}
                  onGoConfig={onGoConfig}
                />
              )}
            </Step>

            {verificationStep}
          </ol>
        ))}

      {/* Daily Returning-User Operational Glances */}
      <OperationalGlances
        isRunning={isRunning}
        handoffConfigured={handoffConfigured}
        configuredAgentNames={configuredAgentNames}
        handoff={handoff}
        auditDisabled={auditDisabled}
        auditEntries={auditEntries}
        auditStats={auditStats}
        onGoConfig={onGoConfig}
        onGoApprovals={onGoApprovals}
        onGoAudit={onGoAudit}
        onRefreshAudit={onRefreshAudit}
      />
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
    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card px-3 py-2 shadow-2xs sm:gap-3 sm:pl-3.5">
      <span className={cn("inline-flex shrink-0 items-center gap-1.5 text-xs font-medium", !warning && "max-sm:sr-only")}>
        <StatusDot
          tone={warning ? "warning" : "success"}
          className={!warning ? "ring-[3px] ring-status-success/20" : undefined}
        />
        {!url ? "需公网 HTTPS" : relayUnattached ? "Relay 未附着" : publicMode ? "HTTPS 就绪" : "端点就绪"}
      </span>
      <span className="hidden h-4 w-px shrink-0 bg-border sm:block" aria-hidden="true" />
      <code
        className={cn(
          "min-w-0 flex-1 truncate font-mono text-xs text-foreground sm:text-sm",
          warning && "max-sm:order-last max-sm:basis-full"
        )}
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
      <span className="flex items-center justify-center gap-1.5 text-xs font-semibold text-foreground">
        <StatusDot
          tone={state === "done" ? "success" : state === "warning" ? "warning" : "neutral"}
          className={
            state === "pending-verified"
              ? "bg-brand ring-[3px] ring-brand/25"
              : state === "done"
                ? "ring-[3px] ring-status-success/20"
                : undefined
          }
        />
        <span className="truncate">{label}</span>
        {interactive && <ChevronDown aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />}
      </span>
      <span className="mt-0.5 block max-w-full truncate text-[11px] leading-4 text-muted-foreground tabular-nums max-sm:sr-only">
        {detail}
      </span>
    </>
  );

  const layout = "min-w-0 rounded-lg px-2 py-1.5 text-center max-sm:min-h-10 max-sm:justify-center";
  return interactive ? (
    <button
      type="button"
      aria-controls={`connection-step-${index}`}
      onClick={goToStep}
      className={cn(
        layout,
        "flex cursor-pointer flex-col items-center transition-colors hover:bg-hover focus-visible:outline-2 focus-visible:outline-ring"
      )}
    >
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
      className="group relative scroll-mt-4 rounded-xl pb-6 pl-9 last:pb-0 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring sm:pl-11"
    >
      <span
        aria-hidden="true"
        className="absolute bottom-1 left-3.5 top-8 w-px -translate-x-1/2 bg-border group-last:hidden"
      />
      <StepCircle num={num} done={done} />
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <h2 className="text-[15px] font-semibold leading-7 tracking-tight text-foreground">{title}</h2>
        {action && <div className="flex shrink-0 items-center gap-1.5">{action}</div>}
      </div>
      {description && <p className="mt-0.5 text-xs leading-relaxed text-pretty text-muted-foreground">{description}</p>}
      <div className="mt-2.5 space-y-2.5">{children}</div>
    </li>
  );
}

function StepCircle({ num, done }: { num: number; done: boolean }) {
  return (
    <span
      className={cn(
        "absolute left-0 top-0.5 inline-flex size-7 items-center justify-center rounded-full border font-mono text-xs font-semibold tabular-nums",
        done
          ? "border-brand-border bg-brand-soft text-brand"
          : "border-border bg-secondary text-foreground"
      )}
    >
      <span aria-hidden="true" className="inline-flex">
        {done ? <Check className="size-3.5" strokeWidth={2.5} /> : num}
      </span>
      <span className="sr-only">{done ? `步骤 ${num} 已完成` : `步骤 ${num}`}</span>
    </span>
  );
}
