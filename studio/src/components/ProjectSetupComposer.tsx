import * as React from "react";
import {
  Bot,
  CheckCircle2,
  ChevronDown,
  FlaskConical,
  FolderOpen,
  Globe,
  Play,
  RefreshCw,
  Save,
  ShieldCheck,
  X,
  XCircle
} from "lucide-react";
import {
  StudioApiError,
  addProjectApi,
  createSampleProjectApi,
  detectLocalProxyApi,
  inspectProject,
  pickDirectoryApi,
  scanLocalAgents,
  type AgentDiscoveryResult,
  type AgentId,
  type AgentPaths,
  type EnvironmentInspection,
  type SafetyMode,
  type StudioAccessMode,
  type StudioProject
} from "@/lib/api";
import {
  CLIENT_PRESET_SETTINGS,
  enforceStudioModeTransport,
  isPublicPreset,
  normalizeUrlOrigin,
  safetyShortLabel,
  tunnelShortLabel
} from "@/lib/presets";
import { deriveProjectName, directEditUnavailableReason, isSampleProjectPath, publicRelayAccess, safetyBadgeVariant, setupNextStepHint } from "@/lib/connection";
import { cn } from "@/lib/utils";
import { AccessModePicker, DirectEditScope, SafetyModePicker } from "./AccessModePicker";
import { RelayRenewalNotice, RelaySetupFields } from "./RelaySetupFields";
import { Alert, Badge, Button, Input, Label, StatusDot } from "./ui";

type ErrorField = "projectRoot" | "port" | "relayBaseUrl" | "relayUrlApproved" | "relayAdminToken" | "general";

const SETUP_AGENTS: ReadonlyArray<{ id: AgentId; label: string }> = [
  { id: "agy", label: "Antigravity CLI" },
  { id: "claude", label: "Claude Code CLI" },
  { id: "codex", label: "Codex CLI" }
];

export function ProjectSetupComposer({
  mode,
  resetKey,
  initialProjectRoot = "",
  suggestedPort,
  nativePickerSupported,
  platform,
  trustedRelayBaseUrl,
  renderModal,
  onCancel,
  onCleared,
  onCreated
}: {
  mode: "empty" | "modal";
  resetKey: string | number;
  initialProjectRoot?: string;
  suggestedPort: number;
  nativePickerSupported: boolean;
  platform?: string;
  trustedRelayBaseUrl?: string;
  renderModal?: (body: React.ReactNode, footer: React.ReactNode, busy: boolean) => React.ReactNode;
  onCancel?: () => void;
  onCleared?: () => void;
  onCreated: (project: StudioProject, autoStarted: boolean) => void;
}) {
  const isWindows =
    platform === "win32" ||
    (platform === undefined && typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent));

  const [projectRoot, setProjectRoot] = React.useState(initialProjectRoot);
  const [name, setName] = React.useState(() => deriveProjectName(initialProjectRoot));
  const [nameEditedByUser, setNameEditedByUser] = React.useState(false);
  const [port, setPort] = React.useState(String(suggestedPort));
  const [portEditedByUser, setPortEditedByUser] = React.useState(false);
  const [clientPreset, setClientPreset] = React.useState<StudioAccessMode>("local-cli");
  const [safetyMode, setSafetyMode] = React.useState<SafetyMode>("read-only-strict");
  const [handoffAgents, setHandoffAgents] = React.useState<AgentPaths>({});
  const [agentScan, setAgentScan] = React.useState<AgentDiscoveryResult | null>(null);
  const [agentScanAttempted, setAgentScanAttempted] = React.useState(false);
  const [scanningAgents, setScanningAgents] = React.useState(false);
  const [agentScanError, setAgentScanError] = React.useState<string | null>(null);
  const [relayBaseUrl, setRelayBaseUrl] = React.useState(trustedRelayBaseUrl ?? "");
  const [relayProxyUrl, setRelayProxyUrl] = React.useState("");
  const [detectingProxy, setDetectingProxy] = React.useState(false);
  const [proxyDetectHint, setProxyDetectHint] = React.useState<string | null>(null);
  const [relayConnectorId, setRelayConnectorId] = React.useState("");
  const [relayAdminToken, setRelayAdminToken] = React.useState("");
  const [relayUrlApproved, setRelayUrlApproved] = React.useState(Boolean(trustedRelayBaseUrl));
  const [advancedOpen, setAdvancedOpen] = React.useState(false);

  const [inspection, setInspection] = React.useState<EnvironmentInspection | null>(null);
  const [inspectedInput, setInspectedInput] = React.useState("");
  const [pickingDir, setPickingDir] = React.useState(false);
  const [creatingSample, setCreatingSample] = React.useState(false);
  const [inspecting, setInspecting] = React.useState(false);
  const [submitting, setSubmitting] = React.useState<"save" | "start" | null>(null);
  const [fieldError, setFieldError] = React.useState<{ field: ErrorField; message: string } | null>(null);

  const genRef = React.useRef(0);
  const inspectSeqRef = React.useRef(0);
  const agentScanSeqRef = React.useRef(0);
  const projectRootRef = React.useRef(projectRoot);
  projectRootRef.current = projectRoot;
  const nameEditedRef = React.useRef(nameEditedByUser);
  nameEditedRef.current = nameEditedByUser;
  const latestSuggestedPortRef = React.useRef(suggestedPort);
  latestSuggestedPortRef.current = suggestedPort;
  const latestTrustedRelayRef = React.useRef(trustedRelayBaseUrl);
  latestTrustedRelayRef.current = trustedRelayBaseUrl;

  const projectRootInputRef = React.useRef<HTMLInputElement>(null);
  const relayBaseUrlInputRef = React.useRef<HTMLInputElement>(null);
  const relayApproveCheckboxRef = React.useRef<HTMLInputElement>(null);
  const relayTokenRef = React.useRef<HTMLInputElement>(null);
  const portInputRef = React.useRef<HTMLInputElement>(null);

  // Reset form strictly when resetKey or initialProjectRoot changes — never when background
  // polling updates suggestedPort while the user is actively filling out this form.
  React.useEffect(() => {
    genRef.current += 1;
    inspectSeqRef.current += 1;
    agentScanSeqRef.current += 1;
    setInspecting(false);
    setPickingDir(false);
    setCreatingSample(false);
    setScanningAgents(false);
    setSubmitting(null);
    setRelayAdminToken("");
    setFieldError(null);
    setProjectRoot(initialProjectRoot);
    setName(deriveProjectName(initialProjectRoot));
    setNameEditedByUser(false);
    setPort(String(latestSuggestedPortRef.current));
    setPortEditedByUser(false);
    setClientPreset("local-cli");
    setSafetyMode("read-only-strict");
    setHandoffAgents({});
    setAgentScan(null);
    setAgentScanAttempted(false);
    setAgentScanError(null);
    setRelayBaseUrl(latestTrustedRelayRef.current ?? "");
    setRelayProxyUrl("");
    setProxyDetectHint(null);
    setRelayConnectorId("");
    setRelayUrlApproved(Boolean(latestTrustedRelayRef.current));
    setAdvancedOpen(false);
    setInspection(null);
    setInspectedInput("");
  }, [resetKey, initialProjectRoot]);

  // Keep default suggested port fresh only if user hasn't manually edited the port.
  React.useEffect(() => {
    if (!portEditedByUser) {
      setPort(String(suggestedPort));
    }
  }, [suggestedPort, portEditedByUser]);

  const focusField = React.useCallback((field: ErrorField) => {
    if (field === "port") {
      setAdvancedOpen(true);
    }
    const resolveTarget = (): HTMLElement | null => {
      switch (field) {
        case "projectRoot":
          return projectRootInputRef.current;
        case "relayBaseUrl":
          return relayBaseUrlInputRef.current;
        case "relayUrlApproved":
          return relayApproveCheckboxRef.current;
        case "relayAdminToken":
          return relayTokenRef.current;
        case "port":
          return portInputRef.current;
        default:
          return null;
      }
    };
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        const target = resolveTarget();
        if (!target) return;
        target.scrollIntoView({ behavior: "smooth", block: "center" });
        target.focus({ preventScroll: true });
      });
    });
  }, []);

  const reportError = React.useCallback(
    (field: ErrorField, message: string, shouldFocus = false) => {
      setFieldError({ field, message });
      if (shouldFocus && field !== "general") {
        focusField(field);
      }
    },
    [focusField]
  );

  const syncAutoName = React.useCallback((targetPath: string) => {
    if (!nameEditedRef.current) {
      setName(deriveProjectName(targetPath));
    }
  }, []);

  const runQuickInspect = React.useCallback(
    async (targetPath: string, focusOnFailure = false): Promise<EnvironmentInspection | null> => {
      const cleaned = targetPath.trim();
      if (!cleaned) return null;
      const gen = genRef.current;
      const seq = ++inspectSeqRef.current;
      setInspecting(true);
      setFieldError((prev) => (prev?.field === "projectRoot" ? null : prev));
      try {
        const result = await inspectProject(cleaned, false);
        if (gen !== genRef.current || seq !== inspectSeqRef.current || projectRootRef.current.trim() !== cleaned) {
          return null;
        }
        setInspection(result.inspection);
        setInspectedInput(cleaned);
        syncAutoName(cleaned);
        if (!result.inspection.isDirectory) {
          reportError("projectRoot", "该路径不存在或不是文件夹，请检查路径后重试。", focusOnFailure);
        }
        return result.inspection;
      } catch (err) {
        if (gen !== genRef.current || seq !== inspectSeqRef.current) return null;
        reportError("projectRoot", err instanceof Error ? err.message : "目录检测失败", focusOnFailure);
        return null;
      } finally {
        if (gen === genRef.current && seq === inspectSeqRef.current) {
          setInspecting(false);
        }
      }
    },
    [reportError, syncAutoName]
  );

  React.useEffect(() => {
    if (initialProjectRoot.trim()) {
      void runQuickInspect(initialProjectRoot, false);
    }
  }, [initialProjectRoot, resetKey, runQuickInspect]);

  async function handlePickFolder() {
    const gen = genRef.current;
    setPickingDir(true);
    setFieldError(null);
    try {
      const res = await pickDirectoryApi();
      if (gen !== genRef.current) return;
      if (res.path) {
        setProjectRoot(res.path);
        projectRootRef.current = res.path;
        setAgentScan(null);
        setAgentScanAttempted(false);
        setHandoffAgents({});
        syncAutoName(res.path);
        await runQuickInspect(res.path, false);
      } else if (!res.supported && !res.cancelled) {
        reportError("projectRoot", "当前环境不支持系统目录弹窗，请直接粘贴项目根目录的绝对路径。", true);
      }
    } catch (err) {
      if (gen !== genRef.current) return;
      reportError("projectRoot", err instanceof Error ? err.message : "选择目录失败", true);
    } finally {
      if (gen === genRef.current) {
        setPickingDir(false);
      }
    }
  }

  async function handleCreateSample() {
    const gen = genRef.current;
    setCreatingSample(true);
    setFieldError(null);
    try {
      const sample = await createSampleProjectApi();
      if (gen !== genRef.current) return;
      setProjectRoot(sample.projectRoot);
      projectRootRef.current = sample.projectRoot;
      setNameEditedByUser(false);
      nameEditedRef.current = false;
      setName(deriveProjectName(sample.projectRoot));
      setAgentScan(null);
      setAgentScanAttempted(false);
      setHandoffAgents({});
      await runQuickInspect(sample.projectRoot, false);
    } catch (err) {
      if (gen !== genRef.current) return;
      reportError("general", err instanceof Error ? err.message : "创建隔离示例副本失败，请重试。");
    } finally {
      if (gen === genRef.current) {
        setCreatingSample(false);
      }
    }
  }

  function applyPreset(next: StudioAccessMode) {
    setClientPreset(next);
    if (next !== "public") setRelayAdminToken("");
    setFieldError(null);
  }

  const runAgentScan = React.useCallback(async () => {
    const gen = genRef.current;
    const seq = ++agentScanSeqRef.current;
    setAgentScanAttempted(true);
    setScanningAgents(true);
    setAgentScanError(null);
    try {
      const result = await scanLocalAgents(projectRootRef.current.trim() || undefined);
      if (gen !== genRef.current || seq !== agentScanSeqRef.current) return;
      setAgentScan(result);
    } catch (err) {
      if (gen !== genRef.current || seq !== agentScanSeqRef.current) return;
      setAgentScanError(err instanceof Error ? err.message : "扫描本机 Agent 失败");
    } finally {
      if (gen === genRef.current && seq === agentScanSeqRef.current) {
        setScanningAgents(false);
      }
    }
  }, []);

  React.useEffect(() => {
    if (advancedOpen && safetyMode === "sandbox-plus-handoff" && !agentScanAttempted && !scanningAgents) {
      void runAgentScan();
    }
  }, [advancedOpen, safetyMode, agentScanAttempted, scanningAgents, runAgentScan]);

  function toggleAgent(id: AgentId, detectedPath: string | undefined, checked: boolean) {
    setHandoffAgents((prev) => {
      const next: AgentPaths = { ...prev };
      if (checked && detectedPath) next[id] = detectedPath;
      else delete next[id];
      return next;
    });
  }

  function selectAllDetectedAgents() {
    if (!agentScan) return;
    const next: AgentPaths = { ...handoffAgents };
    for (const { id } of SETUP_AGENTS) {
      const candidate = agentScan.agents[id]?.path;
      if (agentScan.agents[id]?.found && candidate) {
        next[id] = candidate;
      }
    }
    setHandoffAgents(next);
  }

  async function handleSubmit(autoStart: boolean) {
    setFieldError(null);
    const cleaned = projectRoot.trim();
    if (!cleaned) {
      reportError("projectRoot", "请先选择一个本地项目文件夹，或点击「试用隔离示例」。", true);
      return;
    }

    let currentInspection = inspection;
    const isFreshInspection = Boolean(
      currentInspection && (inspectedInput === cleaned || currentInspection.projectRoot === cleaned)
    );
    if (!isFreshInspection) {
      currentInspection = await runQuickInspect(cleaned, true);
      if (!currentInspection) return;
    }
    if (!currentInspection?.isDirectory) {
      reportError("projectRoot", "该路径不存在或不是文件夹，请检查后再继续。", true);
      return;
    }
    if (safetyMode === "workspace-direct-edit" && directEditUnavailableReason(platform, currentInspection.directEditAvailable)) {
      setAdvancedOpen(true);
      return;
    }

    const parsedPort = Number(port);
    if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
      reportError("port", "监听端口必须是 1~65535 之间的整数。", true);
      return;
    }

    const effectiveTransport = enforceStudioModeTransport(clientPreset);
    const effectiveTunnel = effectiveTransport.tunnel;
    const effectiveRelayAuthMode = effectiveTransport.relayAuthMode;

    if (effectiveTunnel === "worker-relay") {
      const trimmedRelay = relayBaseUrl.trim();
      if (autoStart) {
        if (!trimmedRelay || !normalizeUrlOrigin(trimmedRelay)) {
          reportError(
            "relayBaseUrl",
            "启动 Public（公网 MCP）前，请先部署并填写合法的 Cloudflare Worker Base URL（尚未部署可先点击「仅保存项目」）。",
            true
          );
          return;
        }
      } else if (trimmedRelay && !normalizeUrlOrigin(trimmedRelay)) {
        reportError("relayBaseUrl", "Cloudflare Worker Base URL 格式无效（仅支持纯源站 https://...）。", true);
        return;
      }
      if (trimmedRelay && !relayUrlApproved) {
        reportError("relayUrlApproved", "请确认 Worker 地址属于你，或先清空地址再保存。", true);
        return;
      }
      if (autoStart && publicRelayAccess(currentInspection, relayValues).needsToken) {
        focusField("relayAdminToken");
        return;
      }
    }

    const effectiveName = nameEditedByUser ? name.trim() : deriveProjectName(cleaned);
    const gen = genRef.current;
    setSubmitting(autoStart ? "start" : "save");
    try {
      const result = await addProjectApi({
        name: effectiveName || undefined,
        projectRoot: cleaned,
        port: parsedPort,
        ...CLIENT_PRESET_SETTINGS[clientPreset],
        clientPreset,
        safetyMode,
        handoffAgents: safetyMode === "sandbox-plus-handoff" ? handoffAgents : undefined,
        tunnel: effectiveTunnel,
        relayBaseUrl: effectiveTunnel === "worker-relay" ? relayBaseUrl.trim() || undefined : undefined,
        relayProxyUrl: effectiveTunnel === "worker-relay" ? relayProxyUrl.trim() || undefined : undefined,
        relayConnectorId: effectiveTunnel === "worker-relay" ? relayConnectorId.trim() || undefined : undefined,
        relayAuthMode: effectiveTunnel === "worker-relay" ? effectiveRelayAuthMode : undefined,
        relayAdminToken:
          effectiveTunnel === "worker-relay" && autoStart ? relayAdminToken.trim() || undefined : undefined,
        approveRelayBaseUrl: effectiveTunnel === "worker-relay" && autoStart ? relayUrlApproved : undefined,
        autoStart
      });
      if (gen !== genRef.current) return;
      setRelayAdminToken("");
      onCreated(result.project, autoStart);
    } catch (err) {
      if (gen !== genRef.current) return;
      if (err instanceof StudioApiError && err.code === "RELAY_ADMIN_TOKEN_REQUIRED") {
        reportError("relayAdminToken", err.message, true);
        return;
      }
      reportError("general", err instanceof Error ? err.message : "创建项目失败");
    } finally {
      if (gen === genRef.current) {
        setSubmitting(null);
      }
    }
  }

  const isPublicMode = isPublicPreset(clientPreset);
  const saveForLater = isPublicMode && !relayBaseUrl.trim();
  const effectiveTransport = enforceStudioModeTransport(clientPreset);
  const effectiveTunnel = effectiveTransport.tunnel;
  const trimmedRoot = projectRoot.trim();
  const isSample = isSampleProjectPath(trimmedRoot);
  const hasCurrentInspection = Boolean(
    inspection && (inspectedInput === trimmedRoot || inspection.projectRoot === trimmedRoot)
  );
  const dirReady = Boolean(hasCurrentInspection && inspection?.isDirectory);
  const relayValues = { relayBaseUrl, relayConnectorId, safetyMode, relayAdminToken };
  const relayAccess = publicRelayAccess(dirReady ? inspection : null, relayValues);
  const needsToken = isPublicMode && relayUrlApproved && relayAccess.needsToken;
  const directEditReason = directEditUnavailableReason(platform, dirReady ? inspection?.directEditAvailable : undefined);
  const blocked = safetyMode === "workspace-direct-edit" && Boolean(directEditReason);
  const displayName = nameEditedByUser ? name.trim() || deriveProjectName(trimmedRoot) : deriveProjectName(trimmedRoot);
  const nextStepText = setupNextStepHint(clientPreset, safetyMode);
  const isBusy = submitting !== null || creatingSample || pickingDir;

  const primaryCtaLabel =
    submitting === "start" ? "正在启动…" : needsToken ? "填写管理令牌" : isSample ? "启动隔离示例" : "创建并启动";

  const body = (
    <div className="space-y-5 [overflow-wrap:anywhere]">
      {/* Step 1: Directory or Isolated Sample */}
      <section aria-labelledby={`setup-dir-heading-${mode}`} className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="inline-flex size-6 items-center justify-center rounded-full bg-secondary font-mono text-xs font-semibold text-secondary-foreground">
              1
            </span>
            <h2 id={`setup-dir-heading-${mode}`} className="text-sm font-semibold text-foreground sm:text-base">
              授权目录
            </h2>
          </div>
          {isSample && dirReady && (
            <Badge variant="secondary">
              <FlaskConical className="size-3" aria-hidden="true" />
              隔离示例副本
            </Badge>
          )}
        </div>

        <div className="space-y-2">
          <Label htmlFor={`setup-project-root-${mode}`} className="sr-only">
            项目根目录绝对路径
          </Label>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <div className="relative min-w-0 flex-1">
              <Input
                ref={projectRootInputRef}
                id={`setup-project-root-${mode}`}
                value={projectRoot}
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                aria-invalid={fieldError?.field === "projectRoot" ? "true" : undefined}
                placeholder={
                  isWindows
                    ? "粘贴项目路径（如 C:\\Users\\you\\projects\\my-app）"
                    : "粘贴项目路径（如 /Users/you/projects/my-app）"
                }
                className={cn(
                  "font-mono text-xs",
                  trimmedRoot && "pr-8",
                  fieldError?.field === "projectRoot" && "border-destructive focus-visible:ring-destructive"
                )}
                onChange={(e) => {
                  const nextVal = e.target.value;
                  setProjectRoot(nextVal);
                  projectRootRef.current = nextVal;
                  syncAutoName(nextVal);
                  setInspection(null);
                  setInspectedInput("");
                  setAgentScan(null);
                  setAgentScanAttempted(false);
                  setHandoffAgents({});
                  if (fieldError?.field === "projectRoot") setFieldError(null);
                }}
                onBlur={(e) => {
                  const nextVal = e.currentTarget.value.trim();
                  if (nextVal) void runQuickInspect(nextVal, false);
                }}
              />
              {trimmedRoot && (
                <button
                  type="button"
                  aria-label="清空路径"
                  title="清空路径"
                  disabled={isBusy}
                  onClick={() => {
                    setProjectRoot("");
                    projectRootRef.current = "";
                    setName("");
                    setNameEditedByUser(false);
                    nameEditedRef.current = false;
                    setInspection(null);
                    setInspectedInput("");
                    setFieldError(null);
                    onCleared?.();
                  }}
                  className="touch-target absolute right-1.5 top-1/2 inline-flex size-6 -translate-y-1/2 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors hover:bg-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40"
                >
                  <X className="size-3.5" aria-hidden="true" />
                </button>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-2 max-sm:[&>button]:flex-1">
              {nativePickerSupported && (
                <Button
                  type="button"
                  variant="outline"
                  size="default"
                  loading={pickingDir}
                  disabled={isBusy}
                  onClick={() => void handlePickFolder()}
                  className="shrink-0"
                >
                  {!pickingDir && <FolderOpen className="size-3.5" aria-hidden="true" />}
                  {pickingDir ? "选择中…" : dirReady ? "更换目录" : "选择文件夹"}
                </Button>
              )}

              {!dirReady && (
                <Button
                  type="button"
                  variant="outline"
                  size="default"
                  loading={creatingSample}
                  disabled={isBusy}
                  onClick={() => void handleCreateSample()}
                  className="shrink-0"
                >
                  {!creatingSample && <FlaskConical className="size-3.5" aria-hidden="true" />}
                  {creatingSample ? "创建中…" : "试用隔离示例"}
                </Button>
              )}
            </div>
          </div>

          {fieldError?.field === "projectRoot" && (
            <p role="alert" className="text-xs text-destructive">
              {fieldError.message}
            </p>
          )}

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            {inspecting ? (
              <span className="inline-flex items-center gap-1.5">
                <RefreshCw className="size-3 animate-spin" aria-hidden="true" />
                正在检测目录与本机环境…
              </span>
            ) : hasCurrentInspection && inspection ? (
              <>
                <span
                  className={cn(
                    "inline-flex items-center gap-1 font-medium",
                    inspection.isDirectory ? "text-status-success" : "text-status-danger"
                  )}
                >
                  {inspection.isDirectory ? (
                    <CheckCircle2 className="size-3.5" aria-hidden="true" />
                  ) : (
                    <XCircle className="size-3.5" aria-hidden="true" />
                  )}
                  {inspection.isDirectory ? "目录已就绪" : "目录不可用"}
                </span>
                {inspection.isGitRepo && <span>Git · {inspection.gitBranch ?? "HEAD"}</span>}
                {(safetyMode === "read-only-sandbox" || safetyMode === "sandbox-plus-handoff") && (
                  <span>
                    Docker · {inspection.dockerRunning ? "运行中" : inspection.dockerInstalled ? "未启动" : "未安装"}
                  </span>
                )}
              </>
            ) : (
              <span>
                按项目授权，严格限制在该目录内，默认拦截 <code className="font-mono">.env</code> /{" "}
                <code className="font-mono">.ssh</code> / <code className="font-mono">.secure-mcp</code>。
              </span>
            )}
          </div>
        </div>
      </section>

      <div className="h-px bg-border" aria-hidden="true" />

      {/* Step 2: Access Mode Choice (Strictly Local / Public / Extension) */}
      <section aria-labelledby={`setup-client-heading-${mode}`} className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="inline-flex size-6 items-center justify-center rounded-full bg-secondary font-mono text-xs font-semibold text-secondary-foreground">
              2
            </span>
            <h2 id={`setup-client-heading-${mode}`} className="text-sm font-semibold text-foreground sm:text-base">
              选择接入方式
            </h2>
          </div>
        </div>

        <AccessModePicker name={`setup-client-family-${mode}`} value={clientPreset} onChange={applyPreset} />

        {!isPublicMode && !blocked && (
          <p className="flex items-start gap-2 text-xs leading-relaxed text-muted-foreground">
            <ShieldCheck className="mt-0.5 size-4 shrink-0 text-brand" aria-hidden="true" />
            <span>{nextStepText}</span>
          </p>
        )}

        {isPublicMode && (
          <RelaySetupFields
            context="setup"
            access={relayAccess}
            tokenRef={relayTokenRef}
            values={{ relayBaseUrl, relayUrlApproved, relayAdminToken }}
            urlRef={relayBaseUrlInputRef}
            approvalRef={relayApproveCheckboxRef}
            error={fieldError}
            onChange={(next) => {
              setRelayBaseUrl(next.relayBaseUrl);
              setRelayUrlApproved(next.relayUrlApproved);
              setRelayAdminToken(next.relayAdminToken);
              if (fieldError?.field === "relayBaseUrl" || fieldError?.field === "relayUrlApproved" || fieldError?.field === "relayAdminToken") setFieldError(null);
            }}
          />
        )}
      </section>

      {/* Progressive Disclosure: Permission Mode & Advanced Settings */}
      <details
        open={advancedOpen}
        onToggle={(e) => setAdvancedOpen((e.currentTarget as HTMLDetailsElement).open)}
        className="studio-disclosure border-y border-border"
      >
        <summary className="flex select-none items-center justify-between gap-2 rounded-md py-3.5 text-sm hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <span className="flex min-w-0 items-center gap-2 font-medium text-foreground">
            <ChevronDown className="disclosure-chevron size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span>
              权限<span className="max-[359px]:hidden">模式</span>与高级设置
            </span>
          </span>
          <span className="flex shrink-0 items-center gap-1.5">
            <Badge variant={safetyBadgeVariant(safetyMode)}>{safetyShortLabel(safetyMode)}</Badge>
          </span>
        </summary>

        <div className="space-y-5 pb-5">
          {/* Safety Mode */}
          <fieldset className="min-w-0 space-y-2">
            <legend className="mb-1 text-xs font-medium text-foreground">
              权限与安全模式（按项目独立，默认极致只读）
            </legend>
            <SafetyModePicker
              name={`setup-safety-${mode}`}
              value={safetyMode}
              directEditDisabledReason={directEditReason}
              onChange={setSafetyMode}
            />

            {safetyMode === "sandbox-plus-handoff" && (
              <div className="mt-2 space-y-2.5 rounded-xl border border-border bg-secondary/30 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                    <Bot className="size-3.5 text-muted-foreground" aria-hidden="true" />
                    <span>选择执行任务的本地 Agent</span>
                    <Badge variant="outline">已选 {Object.keys(handoffAgents).length} 项</Badge>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {agentScan && SETUP_AGENTS.some(({ id }) => agentScan.agents[id]?.found) && (
                      <Button type="button" variant="outline" size="xs" onClick={selectAllDetectedAgents}>
                        全选可用项
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      disabled={scanningAgents}
                      onClick={() => void runAgentScan()}
                    >
                      <RefreshCw className={cn("size-3", scanningAgents && "animate-spin")} aria-hidden="true" />
                      {scanningAgents ? "扫描中…" : "重新扫描"}
                    </Button>
                  </div>
                </div>
                <p className="text-xs leading-5 text-muted-foreground">
                  {Object.keys(handoffAgents).length === 0
                    ? "勾选后，Studio 才能将任务交给对应的 Agent。也可以稍后在「模式配置」中指定路径。"
                    : "在「任务审批」中查看进度和处理请求。项目或 Agent 已允许的操作可能直接执行。"}
                </p>
                {agentScanError && <p className="text-xs text-destructive">{agentScanError}</p>}
                <div className="space-y-1.5">
                  {SETUP_AGENTS.map(({ id, label }) => {
                    const found = agentScan?.agents[id]?.found ?? false;
                    const detectedPath = agentScan?.agents[id]?.path;
                    const selectedPath = handoffAgents[id];
                    const checked = Boolean(selectedPath);
                    const canSelect = checked || (found && Boolean(detectedPath));
                    const needsReview = checked && !scanningAgents && selectedPath !== detectedPath;
                    return (
                      <label
                        key={id}
                        className={cn(
                          "flex items-start gap-2.5 rounded-lg border px-2.5 py-2 text-xs transition-colors",
                          canSelect
                            ? checked
                              ? "cursor-pointer border-brand-border bg-card"
                              : "cursor-pointer border-border bg-background/60 hover:bg-hover"
                            : "cursor-not-allowed border-border/60 bg-background/30 opacity-70"
                        )}
                      >
                        <input
                          type="checkbox"
                          className="mt-0.5 size-3.5 rounded"
                          disabled={!canSelect}
                          checked={checked}
                          onChange={(e) => toggleAgent(id, detectedPath, e.target.checked)}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="flex flex-wrap items-center gap-1.5">
                            <span className="font-medium text-foreground">{label}</span>
                            <Badge variant={needsReview ? "warning" : found ? "success" : "outline"}>
                              {needsReview ? "原路径待核对" : scanningAgents && !agentScan ? "检测中" : found ? "已检测到" : "未检测到"}
                            </Badge>
                          </span>
                          <span
                            className="mt-0.5 block truncate font-mono text-xs text-muted-foreground"
                            title={selectedPath ?? detectedPath}
                          >
                            {selectedPath ?? detectedPath ?? (scanningAgents ? "正在查找可执行文件…" : "安装后可重新扫描")}
                          </span>
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            {safetyMode === "workspace-direct-edit" && dirReady && !blocked && (
              <DirectEditScope root={inspection?.projectRoot ?? trimmedRoot} />
            )}
            {isPublicMode && relayUrlApproved && !blocked && <RelayRenewalNotice access={relayAccess} />}
          </fieldset>

          {/* Name & Port */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor={`setup-name-${mode}`}>项目显示名称（默认跟随目录名）</Label>
              <Input
                id={`setup-name-${mode}`}
                value={name}
                onChange={(e) => {
                  const val = e.target.value;
                  setName(val);
                  const edited = Boolean(val.trim());
                  setNameEditedByUser(edited);
                  nameEditedRef.current = edited;
                }}
                placeholder="自动取文件夹名"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`setup-port-${mode}`}>本机监听端口（自动避开冲突）</Label>
              <Input
                ref={portInputRef}
                id={`setup-port-${mode}`}
                inputMode="numeric"
                aria-invalid={fieldError?.field === "port" ? "true" : undefined}
                value={port}
                onChange={(e) => {
                  setPort(e.target.value);
                  setPortEditedByUser(true);
                  if (fieldError?.field === "port") setFieldError(null);
                }}
                className={
                  fieldError?.field === "port" ? "border-destructive focus-visible:ring-destructive" : undefined
                }
              />
              {fieldError?.field === "port" && (
                <p role="alert" className="text-xs text-destructive">
                  {fieldError.message}
                </p>
              )}
            </div>
          </div>

          {/* Public Mode Relay Optional Parameters */}
          {isPublicMode && (
            <div className="grid grid-cols-1 gap-3 border-t border-border pt-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor={`setup-relay-conn-${mode}`}>Connector ID（可选）</Label>
                <Input
                  id={`setup-relay-conn-${mode}`}
                  value={relayConnectorId}
                  onChange={(e) => setRelayConnectorId(e.target.value)}
                  placeholder="留空自动生成"
                />
              </div>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <Label htmlFor={`setup-relay-proxy-${mode}`}>出站代理（可选）</Label>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    loading={detectingProxy}
                    disabled={detectingProxy}
                    onClick={async () => {
                      setDetectingProxy(true);
                      setProxyDetectHint(null);
                      try {
                        const res = await detectLocalProxyApi();
                        if (res.detected && res.proxyUrl) {
                          setRelayProxyUrl(res.proxyUrl);
                          setProxyDetectHint(`已填入 ${res.proxyUrl}`);
                        } else {
                          setProxyDetectHint("未检测到系统代理，可手动填写或留空直连。");
                        }
                      } catch {
                        setProxyDetectHint("检测系统代理失败，请手动输入或留空。");
                      } finally {
                        setDetectingProxy(false);
                      }
                    }}
                  >
                    {!detectingProxy && <Globe className="size-3" aria-hidden="true" />}
                    {detectingProxy ? "检测中…" : "检测代理"}
                  </Button>
                </div>
                <Input
                  id={`setup-relay-proxy-${mode}`}
                  value={relayProxyUrl}
                  onChange={(e) => {
                    setRelayProxyUrl(e.target.value);
                    if (proxyDetectHint) setProxyDetectHint(null);
                  }}
                  placeholder="留空沿用环境变量，如 http://127.0.0.1:7890"
                  className="font-mono text-xs"
                />
                {proxyDetectHint && <p className="text-xs text-muted-foreground">{proxyDetectHint}</p>}
              </div>
            </div>
          )}
        </div>
      </details>
    </div>
  );

  const footer = (
    <div className="w-full min-w-0 space-y-3">
      {blocked && (
        <p role="alert" className="text-xs text-status-warning">
          工作区直改不可用，请在「权限模式与高级设置」中选择其他模式。
        </p>
      )}
      {fieldError && (!renderModal || fieldError.field === "general") && (
        <Alert
          variant="destructive"
          role="alert"
          className="flex max-h-24 flex-wrap items-center justify-between gap-2 overflow-auto"
        >
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{fieldError.message}</span>
          {fieldError.field !== "general" && (
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => focusField(fieldError.field)}
              className="shrink-0"
            >
              定位到错误项
            </Button>
          )}
        </Alert>
      )}

      {/* Confirmation Summary & Primary Footer Actions */}
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div
          className={cn(
            "setup-footer-summary min-w-0 space-y-1 text-xs text-muted-foreground md:flex-1",
            renderModal && "max-md:hidden"
          )}
        >
          <div className="flex items-center gap-1.5">
            <StatusDot tone={dirReady ? "success" : "neutral"} />
            <span className="min-w-0 truncate font-medium leading-snug text-foreground" title={displayName}>
              {trimmedRoot ? displayName || "未命名项目" : "请先选择项目文件夹或试用示例"}
            </span>
            {trimmedRoot && (
              <Badge variant={safetyBadgeVariant(safetyMode)} className="shrink-0">
                {safetyShortLabel(safetyMode)}
              </Badge>
            )}
          </div>
          {trimmedRoot && (
            <p className="pl-3 font-mono tabular-nums">
              {saveForLater
                ? "可先保存项目，填入中继地址后再启动"
                : `${tunnelShortLabel(effectiveTunnel, effectiveTransport.relayAuthMode)} · :${port}`}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 md:ml-auto">
          {renderModal ? (
            <form method="dialog">
              <Button type="submit" variant="ghost" disabled={submitting !== null}>
                取消
              </Button>
            </form>
          ) : (
            onCancel && (
              <Button type="button" variant="ghost" disabled={submitting !== null} onClick={onCancel}>
                返回
              </Button>
            )
          )}
          <Button
            type="button"
            variant={saveForLater ? "default" : "outline"}
            size="default"
            loading={submitting === "save"}
            disabled={isBusy || !trimmedRoot || blocked}
            title={!trimmedRoot ? "请先选择项目文件夹或试用隔离示例" : undefined}
            onClick={() => void handleSubmit(false)}
          >
            {submitting !== "save" && <Save className="size-3.5" aria-hidden="true" />}
            {submitting === "save" ? "保存中…" : "仅保存项目"}
          </Button>
          {!saveForLater && (
            <Button
              type="button"
              size="default"
              loading={submitting === "start"}
              disabled={isBusy || !trimmedRoot || blocked}
              title={!trimmedRoot ? "请先选择项目文件夹或试用隔离示例" : undefined}
              className="max-sm:w-full"
              onClick={() => void handleSubmit(true)}
            >
              {submitting !== "start" && !needsToken && <Play className="size-3.5" aria-hidden="true" />}
              {primaryCtaLabel}
            </Button>
          )}
        </div>
      </div>
    </div>
  );

  if (renderModal) return renderModal(body, footer, submitting !== null);

  return (
    <div className="studio-panel space-y-5 p-5 sm:px-7 sm:py-6">
      {body}
      {footer}
    </div>
  );
}
