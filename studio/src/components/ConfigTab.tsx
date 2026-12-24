import * as React from "react";
import {
  ArrowRightLeft,
  CheckCircle2,
  ChevronDown,
  FolderGit2,
  Plug,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Terminal,
  type LucideIcon,
  Globe,
  Play,
  Save,
  Trash2,
  X,
  MinusCircle
} from "lucide-react";
import {
  detectLocalProxyApi,
  type AgentPaths,
  type BridgeStatusSnapshot,
  type ClientPreset,
  type EnvironmentInspection,
  type RelayAuthMode,
  type SafetyMode,
  type SessionMode,
  type StudioAccessMode,
  type StudioProject,
  type ToolProfile,
  type ToolResultMode,
  type TunnelMode
} from "@/lib/api";
import {
  PRIMARY_CLIENT_PRESETS,
  isHistoricalAdvancedProject,
  isPublicPreset,
  normalizeUrlOrigin,
  presetShortLabel,
  safetyShortLabel,
  tunnelShortLabel
} from "@/lib/presets";
import { cliStartGuidanceCommand } from "@/lib/connection";
import { WorkspaceEditHistory } from "./WorkspaceEditHistory";
import { HandoffWorker } from "./HandoffWorker";
import { AccessModePicker, SafetyModePicker } from "./AccessModePicker";
import { RelaySetupFields } from "./RelaySetupFields";
import { cn } from "@/lib/utils";
import { Alert, Badge, Button, CodeBlock, Input, Label, Select, StatusDot } from "./ui";

export type ConfigFormValues = {
  handoffAgents: AgentPaths;
  name: string;
  clientPreset: ClientPreset;
  safetyMode: SafetyMode;
  tunnel: TunnelMode;
  port: string;
  toolProfile: ToolProfile;
  toolResultMode: ToolResultMode;
  sessionMode: SessionMode;
  maxReadBytes: string;
  maxBatchReadBytes: string;
  maxOutputBytes: string;
  publicBaseUrl: string;
  relayBaseUrl: string;
  relayProxyUrl: string;
  relayConnectorId: string;
  relayAuthMode: RelayAuthMode;
  relayAdminToken: string;
  relayUrlApproved: boolean;
  allowedOriginsText: string;
};

export function ConfigTab({
  project,
  values,
  inspection,
  status,
  inspecting,
  busyAction,
  dirty,
  nativePickerSupported,
  platform,
  onChange,
  onPresetChange,
  onConvertMode,
  onInspect,
  onSaveOnly,
  onApplyAndStart,
  onOpenApprovals,
  onRemoveProject
}: {
  project: StudioProject;
  values: ConfigFormValues;
  inspection: EnvironmentInspection | null;
  status: BridgeStatusSnapshot | null;
  inspecting: boolean;
  busyAction: "start" | "stop" | "rotate" | "export" | "save" | "convert" | null;
  dirty: boolean;
  nativePickerSupported?: boolean;
  platform?: string;
  onChange: (patch: Partial<ConfigFormValues>) => void;
  onPresetChange: (preset: StudioAccessMode) => void;
  onConvertMode: (targetMode: StudioAccessMode) => void;
  onInspect: () => void;
  onSaveOnly?: () => void;
  onApplyAndStart: (event: React.FormEvent<HTMLFormElement>) => void;
  onOpenApprovals?: () => void;
  onRemoveProject: () => void;
}) {
  const isRunning = Boolean(status?.running);
  const isCliProject = project.managedBy === "cli";
  const isCliOverride = Boolean(project.cliRuntimeOverride && isRunning);
  const isHistorical = !isCliProject && isHistoricalAdvancedProject(project);
  const isReadOnlyMode = isCliProject || isHistorical || isCliOverride;
  const isPublicMode = isPublicPreset(values.clientPreset);

  const [convertTarget, setConvertTarget] = React.useState<StudioAccessMode>("local-cli");
  const [detectingProxy, setDetectingProxy] = React.useState(false);
  const [proxyDetectHint, setProxyDetectHint] = React.useState<{ ok: boolean; text: string } | null>(null);

  React.useEffect(() => {
    setProxyDetectHint(null);
    if (project.tunnel === "worker-relay") {
      setConvertTarget("public");
    } else if (project.clientPreset === "gemini-superassistant") {
      setConvertTarget("gemini-superassistant");
    } else {
      setConvertTarget("local-cli");
    }
  }, [project.id, project.tunnel, project.clientPreset]);

  async function handleDetectSystemProxy() {
    setDetectingProxy(true);
    setProxyDetectHint(null);
    try {
      const res = await detectLocalProxyApi();
      if (res.detected && res.proxyUrl) {
        onChange({ relayProxyUrl: res.proxyUrl });
        const sourceLabel = res.source === "env" ? "环境变量" : "本机系统代理";
        setProxyDetectHint({ ok: true, text: `已填入${sourceLabel} ${res.proxyUrl}（保存并启动后生效）` });
      } else {
        setProxyDetectHint({
          ok: false,
          text: "未检测到已启用的系统代理；如需代理请手动输入地址，否则留空沿用环境变量（未配置时直连）。"
        });
      }
    } catch (error) {
      setProxyDetectHint({
        ok: false,
        text: error instanceof Error ? `检测失败：${error.message}` : "检测系统代理失败"
      });
    } finally {
      setDetectingProxy(false);
    }
  }

  if (isReadOnlyMode) {
    const activeTunnel = isRunning ? (status?.tunnelMode ?? project.tunnel) : project.tunnel;
    const activeRelayAuth = isRunning
      ? (status?.relayAuthMode ?? status?.configSummary?.relayAuthMode ?? project.relayAuthMode)
      : project.relayAuthMode;
    const activeSafety = isRunning ? (status?.safetyMode ?? project.safetyMode) : project.safetyMode;
    const activePort = isRunning ? (status?.configSummary?.port ?? project.port) : (project.savedPort ?? project.port);
    const activeEndpoint = isRunning
      ? (status?.publicMcpUrl ?? status?.localMcpUrl ?? `http://127.0.0.1:${activePort}/mcp`)
      : project.tunnel === "external" && project.publicBaseUrl
        ? `${project.publicBaseUrl.replace(/\/+$/, "")}/mcp`
        : project.tunnel === "worker-relay" && project.relayBaseUrl && project.relayConnectorId
          ? `${project.relayBaseUrl.replace(/\/+$/, "")}/mcp/${encodeURIComponent(project.relayConnectorId)}`
          : `http://127.0.0.1:${activePort}/mcp`;
    const unrestorableFlags = project.cliMeta?.unrestorableFlags ?? [];
    const cannotRestartInStudio = isCliProject && project.cliMeta?.canRestartInStudio === false;
    const targetOption = PRIMARY_CLIENT_PRESETS.find((item) => item.id === convertTarget) ?? PRIMARY_CLIENT_PRESETS[0];

    return (
      <div className="flex flex-col lg:min-h-0 lg:flex-1">
        <div className="scroll-area lg:min-h-0 lg:flex-1 lg:overflow-y-auto lg:[scrollbar-gutter:stable_both-edges]">
          <div className="studio-width studio-page space-y-5">
            {/* 1. Read-Only Status & Environment */}
            <ConfigSection
              icon={Terminal}
              title={
                isCliOverride
                  ? "CLI 临时运行中"
                  : isCliProject
                    ? "CLI 管理的项目"
                    : "历史配置（只读）"
              }
              description={
                isCliOverride
                  ? "已保留原 Studio 配置。点击顶部「停止服务」后，就能编辑并启动下方保存的 Studio 配置。"
                  : isCliProject
                    ? "当前配置只读。你可以在 CLI 中修改参数，或在下方改用 Studio 管理。"
                    : "该项目保留了原来的启动配置。你可以继续按原配置启停，或在下方切换接入方式。"
              }
              action={
                <Button variant="outline" size="sm" onClick={onInspect} disabled={inspecting}>
                  <RefreshCw className="size-3.5" aria-hidden="true" />
                  {inspecting ? "检测中..." : "重新检测"}
                </Button>
              }
            >
              <div className="space-y-3">
                {cannotRestartInStudio && (
                  <Alert variant="warning" className="space-y-2">
                    <div className="font-medium text-foreground">
                      检测到无法在 Studio 安全还原的自定义 CLI 参数：
                      <code className="ml-1 font-mono">{unrestorableFlags.join(" ")}</code>
                    </div>
                    <p>请用原来的 CLI 命令重启。改用 Studio 管理后，这些自定义参数将不再生效。</p>
                    <CodeBlock
                      title="CLI 启动基础命令（请附带你的原始自定义参数）"
                      code={cliStartGuidanceCommand(project.projectRoot, platform)}
                    />
                  </Alert>
                )}

                {isCliOverride && (
                  <Alert variant="info">
                    <div className="space-y-1">
                      <div className="font-medium text-foreground">Studio 保存的配置</div>
                      <div className="text-xs text-muted-foreground">
                        模式：{presetShortLabel(project.clientPreset)} · 权限：{safetyShortLabel(project.safetyMode)} ·
                        网络：{tunnelShortLabel(project.tunnel, project.relayAuthMode)} · 端口：
                        <code className="font-mono">:{project.savedPort ?? project.port}</code>
                      </div>
                    </div>
                  </Alert>
                )}

                <dl className="grid grid-cols-1 gap-x-6 gap-y-4 border-y py-4 text-sm sm:grid-cols-2">
                  <ReadOnlyField
                    label="管理来源"
                    value={
                      isCliOverride
                        ? "Studio 项目（当前由 CLI 临时运行）"
                        : isCliProject
                          ? "CLI 管理"
                          : "Studio（历史高级配置）"
                    }
                  />
                  <ReadOnlyField
                    label="运行状态与端口"
                    value={`${isRunning ? "运行中" : "已停止"} · :${activePort}`}
                    mono
                  />
                  <ReadOnlyField label="权限与安全边界" value={safetyShortLabel(activeSafety)} />
                  <ReadOnlyField label="传输与鉴权方式" value={tunnelShortLabel(activeTunnel, activeRelayAuth)} />
                  {!isCliProject && !isCliOverride && (
                    <ReadOnlyField label="历史预设标识" value={presetShortLabel(project.clientPreset)} />
                  )}
                  <ReadOnlyField label="接入地址" value={activeEndpoint} mono className="sm:col-span-2" />
                  <ReadOnlyField label="项目根目录" value={project.projectRoot} mono className="sm:col-span-2" />
                  {(status?.relayBaseUrl ?? project.relayBaseUrl) && activeTunnel === "worker-relay" && (
                    <ReadOnlyField
                      label="Worker Relay Base URL"
                      value={status?.relayBaseUrl ?? project.relayBaseUrl ?? ""}
                      mono
                      className="sm:col-span-2"
                    />
                  )}
                  <ReadOnlyField
                    label="工具档位 / 会话模式"
                    value={`${status?.configSummary?.toolProfile ?? project.toolProfile} / ${status?.configSummary?.sessionMode ?? project.sessionMode}`}
                    mono
                  />
                  <ReadOnlyField
                    label="读取预算"
                    value={`${status?.configSummary?.maxReadBytes ?? project.maxReadBytes} B`}
                    mono
                  />
                </dl>

                {inspection && (
                  <div className="grid grid-cols-3 gap-2">
                    <EnvPill
                      ok={inspection.isDirectory}
                      label="目录状态"
                      detail={inspection.isDirectory ? "已就绪" : "不存在"}
                    />
                    <EnvPill
                      ok={inspection.isGitRepo}
                      label="Git 分支"
                      detail={inspection.isGitRepo ? (inspection.gitBranch ?? "HEAD") : "非 Git 目录"}
                    />
                    <EnvPill
                      ok={inspection.dockerRunning}
                      label="Docker 沙箱"
                      detail={inspection.dockerRunning ? "运行中" : inspection.dockerInstalled ? "未启动" : "未安装"}
                    />
                  </div>
                )}

                {inspection?.directEditAvailable !== false && (
                  <WorkspaceEditHistory key={project.id} projectId={project.id} />
                )}
              </div>
            </ConfigSection>

            {/* 2. Explicit Switch to 3 Studio Modes (not shown during temporary CLI override of an already-Studio project) */}
            {!isCliOverride && (
              <ConfigSection
                icon={ArrowRightLeft}
                title="改用 Studio 管理"
                description="切换后将替换原来的连接设置，保留项目文件和当前权限模式。"
              >
                <div className="space-y-3">
                  <AccessModePicker name="convertStudioMode" value={convertTarget} onChange={setConvertTarget} />

                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-secondary/40 px-3.5 py-2.5 text-xs">
                    <span className="min-w-0 flex-1 leading-relaxed text-muted-foreground">
                      {isRunning
                        ? "切换会保存新配置。当前服务会继续运行，停止后再启动即可使用新配置。"
                        : "切换后可在这里编辑配置，服务将保持停止。"}
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      disabled={busyAction !== null}
                      onClick={() => onConvertMode(convertTarget)}
                    >
                      <ArrowRightLeft className="size-3.5" aria-hidden="true" />
                      {busyAction === "convert" ? "切换中..." : `切换为 ${targetOption.shortLabel}`}
                    </Button>
                  </div>
                </div>
              </ConfigSection>
            )}

            {/* 3. Remove Project */}
            <ConfigSection
              icon={Trash2}
              title="从工作台移除项目"
              description="仅停止该项目的本地桥接服务并从 Studio 侧边栏移除记录，绝不会删除你硬盘里的任何源代码。"
            >
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/25 bg-card px-4 py-3">
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="text-xs font-medium text-foreground">移除「{project.name}」</div>
                  <p className="truncate font-mono text-xs text-muted-foreground" title={project.projectRoot}>
                    {project.projectRoot}
                  </p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={busyAction !== null}
                  onClick={onRemoveProject}
                  className="shrink-0 border-destructive/35 text-destructive hover:bg-destructive hover:text-destructive-foreground"
                >
                  <Trash2 className="size-3.5" aria-hidden="true" />
                  从工作台移除
                </Button>
              </div>
            </ConfigSection>
          </div>
        </div>
      </div>
    );
  }

  const needsRelay = isPublicMode && (!normalizeUrlOrigin(values.relayBaseUrl) || !values.relayUrlApproved);
  const saveStatusText = needsRelay
    ? "启动前请填写并确认中继地址"
    : dirty
      ? "有未保存的更改"
      : isRunning
        ? "当前配置已生效，服务运行中"
        : "服务已停止";

  return (
    <form onSubmit={onApplyAndStart} className="flex flex-col lg:min-h-0 lg:flex-1" noValidate>
      <div className="scroll-area lg:min-h-0 lg:flex-1 lg:overflow-y-auto lg:[scrollbar-gutter:stable_both-edges]">
        <div className="studio-width studio-page space-y-5">
          {/* 1. Directory & Environment */}
          <ConfigSection
            icon={FolderGit2}
            title="项目目录与本机环境"
            description={
              <>
                AI 仅能访问此目录，默认屏蔽{" "}
                <code className="font-mono">.env / .ssh / .aws / .secure-mcp</code>。
              </>
            }
            action={
              <Button variant="outline" size="sm" onClick={onInspect} disabled={inspecting}>
                <RefreshCw className="size-3.5" aria-hidden="true" />
                {inspecting ? "检测中..." : "重新检测"}
              </Button>
            }
          >
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor="cfg-project-name">显示名称</Label>
                <Input
                  id="cfg-project-name"
                  name="cfgProjectName"
                  value={values.name}
                  onChange={(e) => onChange({ name: e.target.value })}
                />
              </div>
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="cfg-project-root">项目根目录（只读）</Label>
                <Input
                  id="cfg-project-root"
                  name="cfgProjectRoot"
                  value={project.projectRoot}
                  readOnly
                  title={project.projectRoot}
                  className="bg-secondary/60 font-mono text-xs"
                />
              </div>
            </div>

            {inspection && (
              <div className="mt-3 grid grid-cols-3 gap-2">
                <EnvPill
                  ok={inspection.isDirectory}
                  label="目录状态"
                  detail={inspection.isDirectory ? "已就绪" : "不存在"}
                />
                <EnvPill
                  ok={inspection.isGitRepo}
                  label="Git 分支"
                  detail={inspection.isGitRepo ? (inspection.gitBranch ?? "HEAD") : "非 Git 目录"}
                />
                <EnvPill
                  ok={inspection.dockerRunning}
                  label="Docker 沙箱"
                  detail={inspection.dockerRunning ? "运行中" : inspection.dockerInstalled ? "未启动" : "未安装"}
                />
              </div>
            )}
          </ConfigSection>

          {/* 2. Access Mode (Strictly Local / Public / Extension) */}
          <ConfigSection
            icon={Plug}
            title="接入方式"
            description="选择客户端如何连接这个项目。切换会同步更新网络设置和工具参数。"
          >
            <AccessModePicker name="cfgClientPreset" value={values.clientPreset} onChange={onPresetChange} />
            {isPublicMode && (
              <div className="mt-3 space-y-4">
                <RelaySetupFields
                  context="config"
                  values={{
                    relayBaseUrl: values.relayBaseUrl,
                    relayUrlApproved: values.relayUrlApproved,
                    relayAdminToken: values.relayAdminToken
                  }}
                  paired={
                    inspection?.hasRelayState &&
                    normalizeUrlOrigin(inspection.savedRelayBaseUrl ?? "") === normalizeUrlOrigin(values.relayBaseUrl)
                  }
                  onChange={onChange}
                >
                  {inspection?.savedRelayBaseUrl &&
                    inspection.savedRelayBaseUrl.replace(/\/+$/, "") !==
                      values.relayBaseUrl.trim().replace(/\/+$/, "") && (
                      <Alert
                        variant="warning"
                        className="flex flex-wrap items-center justify-between gap-2 sm:col-span-2"
                      >
                        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                          检测到项目曾保存 Relay 地址 <code className="font-mono">{inspection.savedRelayBaseUrl}</code>
                          {inspection.savedRelayConnectorId ? `（connector: ${inspection.savedRelayConnectorId}）` : ""}
                          ，请确认属于你自己后再采用。
                        </span>
                        <Button
                          size="xs"
                          variant="outline"
                          onClick={() =>
                            onChange({
                              relayBaseUrl: inspection.savedRelayBaseUrl ?? "",
                              relayConnectorId: inspection.savedRelayConnectorId ?? "",
                              relayAdminToken: "",
                              relayUrlApproved: true
                            })
                          }
                        >
                          确认并填入
                        </Button>
                      </Alert>
                    )}
                </RelaySetupFields>
                <details className="studio-disclosure space-y-3">
                  <summary className="flex items-center gap-2 text-xs text-muted-foreground">
                    <ChevronDown className="disclosure-chevron size-4" aria-hidden="true" />
                    连接器与出站代理{values.relayProxyUrl && " · 已设置代理"}
                  </summary>
                  <div className="space-y-1.5">
                    <Label htmlFor="cfg-relay-conn">Connector ID（可选）</Label>
                    <Input
                      id="cfg-relay-conn"
                      name="cfgRelayConnectorId"
                      value={values.relayConnectorId}
                      onChange={(e) => onChange({ relayConnectorId: e.target.value })}
                      placeholder="留空自动生成或复用已有"
                    />
                  </div>
                  <div className="space-y-1.5 sm:col-span-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <Label htmlFor="cfg-relay-proxy">出站代理（可选，留空沿用环境变量）</Label>
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        disabled={detectingProxy}
                        onClick={() => void handleDetectSystemProxy()}
                      >
                        <Globe className="size-3" aria-hidden="true" />
                        {detectingProxy ? "检测中..." : "检测系统代理"}
                      </Button>
                    </div>
                    <div className="relative">
                      <Input
                        id="cfg-relay-proxy"
                        name="cfgRelayProxyUrl"
                        value={values.relayProxyUrl}
                        onChange={(e) => {
                          onChange({ relayProxyUrl: e.target.value });
                          if (proxyDetectHint) setProxyDetectHint(null);
                        }}
                        placeholder="留空沿用环境变量（未配置时直连）；若直连 workers.dev 超时，填如 http://127.0.0.1:7890 或 http://127.0.0.1:7897"
                        className={values.relayProxyUrl ? "pr-8 font-mono text-xs" : "font-mono text-xs"}
                      />
                      {values.relayProxyUrl && (
                        <button
                          type="button"
                          aria-label="清空出站代理"
                          title="清空（恢复直连）"
                          onClick={() => {
                            onChange({ relayProxyUrl: "" });
                            setProxyDetectHint(null);
                          }}
                          className="absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer rounded p-0.5 text-muted-foreground hover:bg-hover hover:text-foreground"
                        >
                          <X className="size-3.5" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                    {proxyDetectHint ? (
                      <p
                        className={cn(
                          "text-xs leading-relaxed",
                          proxyDetectHint.ok ? "text-status-success" : "text-muted-foreground"
                        )}
                      >
                        {proxyDetectHint.text}
                      </p>
                    ) : (
                      <p className="text-xs leading-relaxed text-muted-foreground">
                        用于本机连接 Cloudflare Worker（配对、WebSocket 隧道、OAuth 公钥拉取），并自动透传给本地托管
                        Agent（Claude / Codex / agy）；本机 127.0.0.1 流量始终直连。网络可直连时请留空。
                      </p>
                    )}
                  </div>
                </details>
              </div>
            )}
          </ConfigSection>

          {/* 3. Safety & Permissions */}
          <ConfigSection
            icon={ShieldCheck}
            title="权限与安全边界"
            description={<>所有已接入的客户端共享项目权限。重启后保留配置文件中的命令白名单。</>}
          >
            <fieldset className="relative min-w-0 space-y-2">
              <legend className="sr-only">权限与安全边界</legend>
              <SafetyModePicker
                name="cfgSafetyMode"
                value={values.safetyMode}
                onChange={(safetyMode) => onChange({ safetyMode })}
              />
              {values.safetyMode === "workspace-direct-edit" && (
                <div className="space-y-1 text-xs text-muted-foreground">
                  <p className="break-all">
                    可写目录 <code>{project.projectRoot}</code>
                  </p>
                  {inspection?.directEditAvailable === false && (
                    <p>
                      当前目录无法启用直改。请使用 macOS 或 Linux、可用的 Python 3，且项目目录需独立于运行中的 RepoSpace
                      安装。
                    </p>
                  )}
                </div>
              )}
            </fieldset>
            {values.safetyMode === "sandbox-plus-handoff" && (
              <HandoffWorker
                key={project.id}
                projectRoot={project.projectRoot}
                paths={values.handoffAgents}
                nativePickerSupported={nativePickerSupported}
                onOpenApprovals={
                  isRunning && status?.safetyMode === "sandbox-plus-handoff" ? onOpenApprovals : undefined
                }
                onChange={(handoffAgents) => onChange({ handoffAgents })}
              />
            )}
            {inspection?.directEditAvailable !== false && (
              <WorkspaceEditHistory key={project.id} projectId={project.id} />
            )}
          </ConfigSection>

          {/* 4. Network & Advanced */}
          <ConfigSection
            icon={SlidersHorizontal}
            title="高级参数"
            description={
              isPublicMode ? "本机向中继发起连接，无需开放入站端口。" : "仅监听本机 127.0.0.1，使用独立的随机令牌。"
            }
          >
            <div className="space-y-4">
              <details className="studio-disclosure rounded-md border border-border">
                <summary className="flex select-none items-center gap-2 rounded-md px-3.5 py-2.5 text-xs font-medium hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <ChevronDown className="disclosure-chevron size-4 text-muted-foreground" aria-hidden="true" />
                  <span>端口、工具、会话和允许访问的来源</span>
                </summary>
                <div className="grid grid-cols-1 gap-3 border-t border-border p-3.5 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="cfg-port">本机 MCP 监听端口</Label>
                    <Input
                      id="cfg-port"
                      name="cfgPort"
                      inputMode="numeric"
                      value={values.port}
                      onChange={(e) => onChange({ port: e.target.value })}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="cfg-max-read">单次读取上限（字节）</Label>
                    <Input
                      id="cfg-max-read"
                      name="cfgMaxReadBytes"
                      inputMode="numeric"
                      value={values.maxReadBytes}
                      onChange={(e) => onChange({ maxReadBytes: e.target.value })}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="cfg-max-batch-read">批量读取上限（字节）</Label>
                    <Input
                      id="cfg-max-batch-read"
                      name="cfgMaxBatchReadBytes"
                      inputMode="numeric"
                      value={values.maxBatchReadBytes}
                      onChange={(e) => onChange({ maxBatchReadBytes: e.target.value })}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="cfg-max-output">沙箱命令输出上限（字节）</Label>
                    <Input
                      id="cfg-max-output"
                      name="cfgMaxOutputBytes"
                      inputMode="numeric"
                      value={values.maxOutputBytes}
                      onChange={(e) => onChange({ maxOutputBytes: e.target.value })}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="cfg-tool-profile">工具暴露档位</Label>
                    <Select
                      id="cfg-tool-profile"
                      name="cfgToolProfile"
                      value={values.toolProfile}
                      onChange={(e) => onChange({ toolProfile: e.target.value as ToolProfile })}
                    >
                      <option value="compact">compact（精简 6~9 工具，适合浏览器扩展）</option>
                      <option value="full">full（完整 17 基础工具，适合原生远端 MCP）</option>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="cfg-result-mode">工具返回格式</Label>
                    <Select
                      id="cfg-result-mode"
                      name="cfgToolResultMode"
                      value={values.toolResultMode}
                      onChange={(e) => onChange({ toolResultMode: e.target.value as ToolResultMode })}
                    >
                      <option value="text-and-structured">text-and-structured（推荐：兼容全部客户端）</option>
                      <option value="summary-only">summary-only（仅结构化客户端旧模式）</option>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="cfg-session-mode">Streamable HTTP 会话模式</Label>
                    <Select
                      id="cfg-session-mode"
                      name="cfgSessionMode"
                      value={values.sessionMode}
                      onChange={(e) => onChange({ sessionMode: e.target.value as SessionMode })}
                    >
                      <option value="auto">auto（推荐：同时兼容 Stateful 与 Stateless）</option>
                      <option value="stateful">stateful（严格要求 mcp-session-id）</option>
                      <option value="stateless">stateless（纯无状态 POST）</option>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="cfg-origins">允许的 Origin（逗号分隔）</Label>
                    <Input
                      id="cfg-origins"
                      name="cfgAllowedOrigins"
                      value={values.allowedOriginsText}
                      onChange={(e) => onChange({ allowedOriginsText: e.target.value })}
                    />
                  </div>
                </div>
              </details>
            </div>
          </ConfigSection>

          {/* 5. Remove Project */}
          <ConfigSection
            icon={Trash2}
            title="从工作台移除项目"
            description="仅停止该项目的本地桥接服务（及托管 Agent Worker）并从 Studio 侧边栏移除记录，绝不会删除你硬盘里的任何源代码。"
          >
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/25 bg-card px-4 py-3">
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="text-xs font-medium text-foreground">移除「{project.name}」</div>
                <p className="truncate font-mono text-xs text-muted-foreground" title={project.projectRoot}>
                  {project.projectRoot}
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busyAction !== null}
                onClick={onRemoveProject}
                className="shrink-0 border-destructive/35 text-destructive hover:bg-destructive hover:text-destructive-foreground"
              >
                <Trash2 className="size-3.5" aria-hidden="true" />
                从工作台移除
              </Button>
            </div>
          </ConfigSection>
        </div>
      </div>

      <div className="shrink-0 border-t border-border bg-card py-3 max-lg:sticky max-lg:bottom-0 max-lg:z-10 lg:overflow-y-auto lg:[scrollbar-gutter:stable_both-edges]">
        <div className="studio-width flex flex-wrap items-center justify-between gap-3">
          <div role="status" className="flex min-w-0 items-center gap-2 text-xs">
            <StatusDot tone={dirty ? "warning" : isRunning ? "success" : "neutral"} />
            <span className={cn("truncate", dirty ? "font-medium text-foreground" : "text-muted-foreground")}>
              {saveStatusText}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {!isRunning && onSaveOnly && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busyAction !== null || status?.legacyBridge || !dirty}
                onClick={onSaveOnly}
              >
                <Save className="size-3.5" aria-hidden="true" />
                {busyAction === "save" ? "保存中..." : "仅保存配置"}
              </Button>
            )}
            <Button
              type="submit"
              size="sm"
              disabled={needsRelay || busyAction !== null || status?.legacyBridge}
              className="shrink-0"
            >
              <Play className="size-3.5" aria-hidden="true" />
              {busyAction === "start" ? "正在应用..." : isRunning ? "保存配置并重启" : "保存并启动服务"}
            </Button>
          </div>
        </div>
      </div>
    </form>
  );
}

function ReadOnlyField({
  label,
  value,
  mono = false,
  className
}: {
  label: string;
  value: string;
  mono?: boolean;
  className?: string;
}) {
  return (
    <div className={cn("min-w-0 space-y-1", className)}>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={cn("[overflow-wrap:anywhere] text-foreground", mono && "font-mono text-xs")} title={value}>
        {value}
      </dd>
    </div>
  );
}

function ConfigSection({
  icon: Icon,
  title,
  description,
  action,
  children
}: {
  icon: LucideIcon;
  title: string;
  description?: React.ReactNode;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="studio-panel p-4 sm:p-6">
      <header className="mb-5">
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-3">
          <h2 className="flex items-center gap-2 text-base font-semibold tracking-tight">
            <Icon className="size-[18px] shrink-0 text-muted-foreground" aria-hidden="true" />
            {title}
          </h2>
          {action}
        </div>
        {description && <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">{description}</p>}
      </header>
      {children}
    </section>
  );
}

function EnvPill({ ok, label, detail }: { ok: boolean; label: string; detail: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5 rounded-md bg-secondary/70 px-2.5 py-2 sm:flex-row sm:items-center sm:gap-2">
      {ok ? (
        <CheckCircle2 className="size-4 shrink-0 text-status-success" aria-hidden="true" />
      ) : (
        <MinusCircle
          className={cn("size-4 shrink-0", label === "目录状态" ? "text-status-danger" : "text-muted-foreground")}
          aria-hidden="true"
        />
      )}
      <div className="min-w-0">
        <div className="text-xs text-muted-foreground">{label}</div>
        <div className="truncate text-xs font-medium" title={detail}>
          {detail}
        </div>
      </div>
    </div>
  );
}
