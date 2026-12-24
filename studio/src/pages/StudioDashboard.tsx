import * as React from "react";
import { EmptyState, WorkspaceIllustration } from "@/components/Brand";
import {
  BellRing,
  Bot,
  ChevronDown,
  FolderOpen,
  FlaskConical,
  Inbox,
  KeyRound,
  Play,
  RefreshCw,
  Rocket,
  ShieldCheck,
  SlidersHorizontal,
  Square,
  Terminal,
  Trash2,
  X
} from "lucide-react";
import {
  StudioApiError,
  convertProjectModeApi,
  createSampleProjectApi,
  exportSuperAssistantConfig,
  fetchAuditTail,
  inspectProject,
  listProjectsApi,
  logoutStudio,
  pickDirectoryApi,
  removeProjectApi,
  rotateBridgeApi,
  startBridgeApi,
  stopBridgeApi,
  updateProjectApi,
  type AuditLogEntry,
  type AuditStats,
  type BridgeStatusSnapshot,
  type ClientSnippetsBundle,
  type EnvironmentInspection,
  type ExportTarget,
  type SessionInfo,
  type StudioAccessMode,
  type StudioProject
} from "@/lib/api";
import {
  CLIENT_PRESET_SETTINGS,
  enforcePresetTransport,
  enforceStudioModeTransport,
  isCliManagedProject,
  isHistoricalAdvancedProject,
  isStudioAccessMode,
  isStudioStandardMode,
  maskSnippetsSynchronously,
  normalizeUrlOrigin,
  presetFormPatch,
  presetSettingsToForm,
  presetShortLabel,
  projectModeSummaryLabel,
  safetyShortLabel
} from "@/lib/presets";
import { auditHint, currentExport, isOAuthRelaySession, type ProjectExport } from "@/lib/connection";
import { useColorScheme } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { useApprovalAlerts, useHandoff } from "@/lib/handoff";
import { AddProjectWizardModal } from "@/components/AddProjectWizardModal";
import { ApprovalCenter, kindMeta, providerLabel } from "@/components/ApprovalCenter";
import { AuditTab } from "@/components/AuditTab";
import { ConfigTab, type ConfigFormValues } from "@/components/ConfigTab";
import { ConnectTab } from "@/components/ConnectTab";
import { MultiExportModal } from "@/components/MultiExportModal";
import { ProjectSetupComposer } from "@/components/ProjectSetupComposer";
import { ProjectSidebar } from "@/components/ProjectSidebar";
import { Alert, Badge, Button, Input, ModalDialog, PanelErrorBoundary, StatusDot } from "@/components/ui";

type WorkspaceTab = "connect" | "approvals" | "config" | "audit";

type NoticeVariant = "success" | "destructive" | "warning" | "info";
type Notice = { variant: NoticeVariant; text: string };
type ToastNotice = Notice & { id: number };

const TOAST_DURATION_MS = 3800;
const MAX_VISIBLE_TOASTS = 2;

const WORKSPACE_TABS: ReadonlyArray<{ id: WorkspaceTab; label: string; icon: React.ReactNode }> = [
  { id: "connect", label: "快速接入", icon: <Rocket className="size-3.5" aria-hidden="true" /> },
  { id: "approvals", label: "任务审批", icon: <Inbox className="size-3.5" aria-hidden="true" /> },
  { id: "config", label: "模式配置", icon: <SlidersHorizontal className="size-3.5" aria-hidden="true" /> },
  { id: "audit", label: "安全审计", icon: <ShieldCheck className="size-3.5" aria-hidden="true" /> }
];

function formFromProject(project: StudioProject, trustedRelayBaseUrl?: string): ConfigFormValues {
  const preset = project.clientPreset;
  const isStandardStudio = project.managedBy !== "cli" && isStudioStandardMode(project);
  const initialRelay = project.relayBaseUrl ?? (isStandardStudio && preset === "public" ? trustedRelayBaseUrl ?? "" : "");
  const rawRelayAuthMode =
    project.relayAuthMode ?? (preset === "gemini-devmode" || preset === "public" ? "oauth" : "bearer");
  const transport = isStandardStudio
    ? enforcePresetTransport(preset, project.tunnel, rawRelayAuthMode)
    : { tunnel: project.tunnel, relayAuthMode: rawRelayAuthMode };
  const savedPort = project.savedPort ?? project.port;
  return {
    name: project.name,
    handoffAgents: project.handoffAgents ?? {},
    clientPreset: preset,
    safetyMode: project.safetyMode,
    tunnel: transport.tunnel,
    port: String(savedPort),
    ...presetSettingsToForm({
      ...project,
      maxBatchReadBytes: project.maxBatchReadBytes ?? CLIENT_PRESET_SETTINGS[preset].maxBatchReadBytes,
      maxOutputBytes: project.maxOutputBytes ?? CLIENT_PRESET_SETTINGS[preset].maxOutputBytes
    }),
    publicBaseUrl: isStandardStudio ? "" : (project.publicBaseUrl ?? ""),
    relayBaseUrl: initialRelay,
    relayProxyUrl: project.relayProxyUrl ?? "",
    relayConnectorId: project.relayConnectorId ?? "",
    relayAuthMode: transport.relayAuthMode,
    relayAdminToken: "",
    relayUrlApproved: Boolean(initialRelay),
    allowedOriginsText: project.allowedOrigins.join(", ")
  };
}

export function StudioDashboard({
  session,
  onSignedOut
}: {
  session: SessionInfo;
  onSignedOut: () => void;
}) {
  const { resolved: resolvedTheme, toggle: toggleTheme } = useColorScheme();

  const [projects, setProjects] = React.useState<StudioProject[]>([]);
  const [suggestedNextPort, setSuggestedNextPort] = React.useState(session.mcpDefaultPort);
  const [nativePickerSupported, setNativePickerSupported] = React.useState(false);
  const [selectedProjectId, setSelectedProjectId] = React.useState<string | null>(null);
  const [loadingProjects, setLoadingProjects] = React.useState(true);
  const [projectsLoadError, setProjectsLoadError] = React.useState<string | null>(null);

  const [activeTab, setActiveTab] = React.useState<WorkspaceTab>("connect");
  const [emptyDraftRoot, setEmptyDraftRoot] = React.useState("");
  const [emptyManualOpen, setEmptyManualOpen] = React.useState(false);
  const [emptyManualPath, setEmptyManualPath] = React.useState("");
  const [emptyPicking, setEmptyPicking] = React.useState(false);
  const [emptyCreatingSample, setEmptyCreatingSample] = React.useState(false);
  const [emptyError, setEmptyError] = React.useState<string | null>(null);
  const [addWizardOpen, setAddWizardOpen] = React.useState(false);
  const [multiExportOpen, setMultiExportOpen] = React.useState(false);
  const emptyManualInputRef = React.useRef<HTMLInputElement>(null);
  const manualPathTriggerRef = React.useRef<HTMLButtonElement>(null);
  const [projectToRemove, setProjectToRemove] = React.useState<StudioProject | null>(null);
  const [removingProject, setRemovingProject] = React.useState(false);

  const [inspection, setInspection] = React.useState<EnvironmentInspection | null>(null);
  const [status, setStatus] = React.useState<BridgeStatusSnapshot | null>(null);
  const [snippets, setSnippets] = React.useState<ClientSnippetsBundle | null>(null);
  const [loadedProjectId, setLoadedProjectId] = React.useState<string | null>(null);
  const [auditEntries, setAuditEntries] = React.useState<AuditLogEntry[]>([]);
  const [auditStats, setAuditStats] = React.useState<AuditStats | undefined>(undefined);
  const [exportedInfo, setExportedInfo] = React.useState<ProjectExport | null>(null);
  const [transport, setTransport] = React.useState<"http" | "stdio">("http");
  const exportRequest = React.useRef(0);
  const target: ExportTarget = transport === "http" ? "superassistant-http" : "superassistant-stdio";
  const [revealSecrets, setRevealSecrets] = React.useState(false);
  const [liveAuditPolling, setLiveAuditPolling] = React.useState(false);
  const [acknowledgedDeniedCount, setAcknowledgedDeniedCount] = React.useState<number | null>(null);

  const [formValues, setFormValues] = React.useState<ConfigFormValues | null>(null);
  const [formBaseline, setFormBaseline] = React.useState<ConfigFormValues | null>(null);
  const [inspecting, setInspecting] = React.useState(false);
  const [loadingAudit, setLoadingAudit] = React.useState(false);
  const serviceProject = React.useRef<string | null>(null);
  const [busyAction, setBusyAction] = React.useState<"start" | "stop" | "rotate" | "export" | "save" | "convert" | null>(null);
  const [banner, setBanner] = React.useState<Notice | null>(null);
  const [toasts, setToasts] = React.useState<ToastNotice[]>([]);

  const inspectSeqRef = React.useRef(0);
  const auditSeqRef = React.useRef(0);
  const auditInFlightRef = React.useRef(false);
  const visitGenRef = React.useRef(0);
  const revealGenRef = React.useRef(0);
  const toastSeqRef = React.useRef(0);
  const toastTimersRef = React.useRef(new Map<number, number>());
  const tabRefs = React.useRef<Record<WorkspaceTab, HTMLButtonElement | null>>({
    connect: null,
    approvals: null,
    config: null,
    audit: null
  });

  const selectedProject = React.useMemo(
    () => projects.find((item) => item.id === selectedProjectId) ?? null,
    [projects, selectedProjectId]
  );

  const isProjectReady = Boolean(
    selectedProject && loadedProjectId === selectedProject.id && formValues !== null
  );
  const activeRunning = Boolean(isProjectReady && status?.running);
  const activeMode = activeRunning
    ? (status?.safetyMode ?? selectedProject?.safetyMode ?? "read-only-strict")
    : (selectedProject?.safetyMode ?? "read-only-strict");
  const auditDisabled =
    activeMode === "read-only-strict" ||
    (activeRunning
      ? !status?.configSummary?.auditEnabled
      : !status?.configSummary?.auditEnabled && auditEntries.length === 0);
  const handoffConfigured = activeMode === "sandbox-plus-handoff";
  const handoff = useHandoff(
    selectedProject?.id ?? null,
    Boolean(activeRunning && activeMode === "sandbox-plus-handoff")
  );
  const pendingApprovals = React.useMemo(
    () => (handoff.state?.tasks ?? []).filter((task) => task.permission),
    [handoff.state]
  );
  const activeHandoffTasks = React.useMemo(
    () => (handoff.state?.tasks ?? []).filter((task) => !task.permission && (task.status === "queued" || task.status === "running")),
    [handoff.state]
  );
  const approvalNotifications = useApprovalAlerts(
    React.useMemo(
      () =>
        pendingApprovals.map((task) => ({
          key: task.permission!.id,
          projectId: selectedProjectId ?? "",
          body: providerLabel(task.providerId) + " 等待批准" + kindMeta(task.permission!.kind).label
        })),
      [pendingApprovals, selectedProjectId]
    ),
    (id) => { setSelectedProjectId(id); setActiveTab("approvals"); }
  );

  const dismissToast = React.useCallback((id: number) => {
    const timer = toastTimersRef.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      toastTimersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const pushNotice = React.useCallback(
    (variant: NoticeVariant, text: string) => {
      if (variant === "warning" || variant === "destructive") {
        setBanner({ variant, text });
        return;
      }
      const id = ++toastSeqRef.current;
      setToasts((prev) => [...prev, { id, variant, text }].slice(-MAX_VISIBLE_TOASTS));
      toastTimersRef.current.set(
        id,
        window.setTimeout(() => dismissToast(id), TOAST_DURATION_MS)
      );
    },
    [dismissToast]
  );

  React.useEffect(() => {
    const timers = toastTimersRef.current;
    return () => {
      timers.forEach((timer) => window.clearTimeout(timer));
      timers.clear();
    };
  }, []);

  const refreshProjects = React.useCallback(
    async (options?: { selectId?: string }): Promise<StudioProject[]> => {
      try {
        const res = await listProjectsApi();
        setProjectsLoadError(null);
        setProjects(res.projects);
        setSuggestedNextPort(res.suggestedNextPort);
        setNativePickerSupported(res.nativeFolderPickerSupported);
        setSelectedProjectId((current) => {
          if (options?.selectId && res.projects.some((item) => item.id === options.selectId)) {
            return options.selectId;
          }
          if (current && res.projects.some((item) => item.id === current)) return current;
          return res.projects[0]?.id ?? null;
        });
        return res.projects;
      } catch (error) {
        if (error instanceof StudioApiError && error.status === 401) {
          onSignedOut();
          return [];
        }
        const message = error instanceof Error ? error.message : "加载项目列表失败";
        setProjectsLoadError(message);
        pushNotice("destructive", message);
        return [];
      } finally {
        setLoadingProjects(false);
      }
    },
    [onSignedOut, pushNotice]
  );

  const loadProjectContext = React.useCallback(
    async (project: StudioProject, includeSecrets: boolean, hydrateForm: boolean) => {
      const visitGen = visitGenRef.current;
      const revealGen = revealGenRef.current;
      const seq = ++inspectSeqRef.current;
      const auditSeq = ++auditSeqRef.current;
      setInspecting(true);
      try {
        const [inspected, auditRes] = await Promise.all([
          inspectProject(project.projectRoot, includeSecrets),
          fetchAuditTail(project.projectRoot, 150)
        ]);
        if (visitGen !== visitGenRef.current || seq !== inspectSeqRef.current) return;
        const allowPlaintext = includeSecrets && revealGen === revealGenRef.current;

        const nextStatus = allowPlaintext
          ? inspected.inspection.status
          : { ...inspected.inspection.status, token: undefined };
        const nextInspection = allowPlaintext
          ? inspected.inspection
          : { ...inspected.inspection, status: nextStatus };
        const nextSnippets = allowPlaintext
          ? inspected.snippets
          : maskSnippetsSynchronously(inspected.snippets);

        setInspection(nextInspection);
        setStatus(nextStatus);
        setSnippets(nextSnippets);
        setRevealSecrets(allowPlaintext);
        if (auditSeq === auditSeqRef.current) {
          setAuditEntries(auditRes.entries);
          setAuditStats(auditRes.stats);
        }

        if (hydrateForm) {
          let baseForm = formFromProject(project, session.trustedRelayBaseUrl);
          const isStandardStudio = project.managedBy !== "cli" && isStudioStandardMode(project);
          const statusManagedByCli = inspected.inspection.status.managedBy === "cli";
          const shouldOverlayRuntime =
            project.managedBy === "cli" ||
            (Boolean(inspected.inspection.status.running) && !statusManagedByCli);
          const cfg = shouldOverlayRuntime ? inspected.inspection.status.configSummary : undefined;
          if (cfg) {
            baseForm = {
              ...baseForm,
              handoffAgents: cfg.handoffAgents ?? project.handoffAgents ?? {},
              ...presetSettingsToForm(cfg),
              port: String(cfg.port),
              relayProxyUrl: cfg.relayProxyUrl ?? project.relayProxyUrl ?? "",
              clientPreset: inspected.inspection.status.clientPreset ?? baseForm.clientPreset,
              allowedOriginsText: cfg.allowedOrigins.join(", ")
            };
            if (inspected.inspection.status.safetyMode) {
              baseForm.safetyMode = inspected.inspection.status.safetyMode;
            } else {
              if (!cfg.allowExec) baseForm.safetyMode = "read-only-strict";
              else if (cfg.codexHandoffEnabled) baseForm.safetyMode = "sandbox-plus-handoff";
              else baseForm.safetyMode = "read-only-sandbox";
            }
            const detectedTunnel = inspected.inspection.status.tunnelMode;
            if (
              detectedTunnel === "none" ||
              detectedTunnel === "local" ||
              detectedTunnel === "cloudflare" ||
              detectedTunnel === "worker-relay" ||
              detectedTunnel === "external"
            ) {
              baseForm.tunnel = detectedTunnel;
            }
            const detectedRelayAuthMode =
              inspected.inspection.status.relayAuthMode ??
              cfg.relayAuthMode ??
              inspected.inspection.savedRelayAuthMode;
            if (detectedRelayAuthMode === "oauth" || detectedRelayAuthMode === "bearer") {
              baseForm.relayAuthMode = detectedRelayAuthMode;
            }
          } else if (
            shouldOverlayRuntime &&
            (inspected.inspection.savedRelayAuthMode === "oauth" ||
              inspected.inspection.savedRelayAuthMode === "bearer")
          ) {
            baseForm.relayAuthMode = inspected.inspection.savedRelayAuthMode;
          }
          if (isStandardStudio) {
            const enforced = enforcePresetTransport(
              baseForm.clientPreset,
              baseForm.tunnel,
              baseForm.relayAuthMode
            );
            baseForm.tunnel = enforced.tunnel;
            baseForm.relayAuthMode = enforced.relayAuthMode;
            baseForm.publicBaseUrl = "";
          }
          setFormValues(baseForm);
          setFormBaseline(baseForm);
        }
        setLoadedProjectId(project.id);
      } catch (error) {
        if (visitGen !== visitGenRef.current || seq !== inspectSeqRef.current) return;
        if (error instanceof StudioApiError && error.status === 401) {
          onSignedOut();
          return;
        }
        pushNotice("destructive", error instanceof Error ? error.message : "加载项目状态失败");
      } finally {
        if (visitGen === visitGenRef.current && seq === inspectSeqRef.current) {
          setInspecting(false);
        }
      }
    },
    [onSignedOut, session.trustedRelayBaseUrl, pushNotice]
  );

  React.useEffect(() => {
    void refreshProjects();
  }, [refreshProjects]);

  React.useEffect(() => {
    // Immediately invalidate previous project's state/credentials before loading the new one
    // so actions or copy buttons can never operate on stale cross-project state.
    visitGenRef.current += 1;
    revealGenRef.current += 1;
    inspectSeqRef.current += 1;
    auditSeqRef.current += 1;
    auditInFlightRef.current = false;
    setLoadingAudit(false);
    setInspecting(false);
    setLoadedProjectId(null);
    setInspection(null);
    setStatus(null);
    setSnippets(null);
    setAuditEntries([]);
    setAuditStats(undefined);
    setFormValues(null);
    setFormBaseline(null);
    setExportedInfo(null);
    setTransport("http");
    setBanner(null);
    setRevealSecrets(false);

    if (!selectedProject) {
      return;
    }
    void loadProjectContext(selectedProject, false, true);
  }, [selectedProject?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const refreshAuditOnly = React.useCallback(
    async (isPoll = false) => {
      if (!selectedProject || loadedProjectId !== selectedProject.id) return;
      if (isPoll && auditInFlightRef.current) return;
      const visitGen = visitGenRef.current;
      const seq = ++auditSeqRef.current;
      auditInFlightRef.current = true;
      setLoadingAudit(true);
      try {
        const res = await fetchAuditTail(selectedProject.projectRoot, 150);
        if (visitGen !== visitGenRef.current || seq !== auditSeqRef.current) return;
        setAuditEntries(res.entries);
        setAuditStats(res.stats);
      } catch {
        // Preserve last loaded entries on transient failure.
      } finally {
        if (visitGen === visitGenRef.current && seq === auditSeqRef.current) {
          auditInFlightRef.current = false;
          setLoadingAudit(false);
        }
      }
    },
    [selectedProject, loadedProjectId]
  );

  React.useEffect(() => {
    if (!liveAuditPolling || activeTab !== "audit" || !isProjectReady || auditDisabled) return;
    const timer = window.setInterval(() => {
      void refreshAuditOnly(true);
    }, 2000);
    return () => window.clearInterval(timer);
  }, [liveAuditPolling, activeTab, isProjectReady, auditDisabled, refreshAuditOnly]);

  // Keep sidebar, header, tabs and CLI discovery synchronized — including when the project list
  // starts empty — without stealing focus or overwriting any in-progress setup/config form.
  const statusRef = React.useRef(status);
  statusRef.current = status;
  const revealRef = React.useRef(revealSecrets);
  revealRef.current = revealSecrets;
  const selectedProjectIdRef = React.useRef(selectedProjectId);
  selectedProjectIdRef.current = selectedProjectId;
  const selectedProjectRef = React.useRef(selectedProject);
  selectedProjectRef.current = selectedProject;
  const isProjectReadyRef = React.useRef(isProjectReady);
  isProjectReadyRef.current = isProjectReady;
  const emptyDraftRootRef = React.useRef(emptyDraftRoot);
  emptyDraftRootRef.current = emptyDraftRoot;
  const emptyManualOpenRef = React.useRef(emptyManualOpen);
  emptyManualOpenRef.current = emptyManualOpen;
  const addWizardOpenRef = React.useRef(addWizardOpen);
  addWizardOpenRef.current = addWizardOpen;

  React.useEffect(() => {
    if (loadingProjects || busyAction) return;
    let active = true;
    let checking = false;
    const sync = async () => {
      if (checking || document.visibilityState !== "visible") return;
      checking = true;
      try {
        const res = await listProjectsApi();
        if (!active) return;
        setProjectsLoadError(null);
        setProjects(res.projects);
        setSuggestedNextPort(res.suggestedNextPort);
        setNativePickerSupported(res.nativeFolderPickerSupported);

        const currentSelectedId = selectedProjectIdRef.current;
        if (!currentSelectedId) {
          // Only auto-select newly discovered CLI projects when the user is NOT actively typing
          // or filling an onboarding form, so background refresh never steals focus or drops input.
          const userEditingSetup =
            Boolean(emptyDraftRootRef.current) ||
            emptyManualOpenRef.current ||
            addWizardOpenRef.current;
          if (!userEditingSetup && res.projects.length > 0) {
            setSelectedProjectId(res.projects[0].id);
          }
          return;
        }

        if (!isProjectReadyRef.current) return;
        const fresh = res.projects.find((item) => item.id === currentSelectedId);
        const prevProject = selectedProjectRef.current;
        const current = statusRef.current;
        const runtimeChanged =
          fresh &&
          (Boolean(fresh.status.running) !== Boolean(current?.running) ||
            fresh.status.runtimePid !== current?.runtimePid ||
            fresh.status.credentialVersion !== current?.credentialVersion ||
            Boolean(fresh.status.relayAttached) !== Boolean(current?.relayAttached) ||
            fresh.status.managedBy !== current?.managedBy ||
            fresh.status.tunnelMode !== current?.tunnelMode ||
            fresh.status.safetyMode !== current?.safetyMode ||
            fresh.status.publicMcpUrl !== current?.publicMcpUrl ||
            fresh.managedBy !== prevProject?.managedBy ||
            Boolean(fresh.cliRuntimeOverride) !== Boolean(prevProject?.cliRuntimeOverride) ||
            fresh.port !== prevProject?.port);
        if (runtimeChanged) {
          const credChanged = fresh.status.credentialVersion !== current?.credentialVersion;
          if (credChanged) {
            setExportedInfo(null);
            clearPlaintextCredentials();
          }
          // Read-only CLI settings may change outside Studio. Never rehydrate an
          // editable Studio draft just because its runtime changed.
          void loadProjectContext(fresh, !credChanged && revealRef.current, fresh.managedBy === "cli");
        }
      } catch (error) {
        if (error instanceof StudioApiError && error.status === 401) onSignedOut();
      } finally {
        checking = false;
      }
    };
    const timer = window.setInterval(() => void sync(), 3500);
    const onFocus = () => void sync();
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [loadingProjects, busyAction, loadProjectContext, onSignedOut]);

  const auditTotal = auditStats?.total ?? auditEntries.length;
  const deniedCount = React.useMemo(
    () => auditStats?.denied ?? auditEntries.filter((entry) => entry.action !== "allow").length,
    [auditStats, auditEntries]
  );

  React.useEffect(() => {
    if (!isProjectReady) {
      setAcknowledgedDeniedCount(null);
      return;
    }
    setAcknowledgedDeniedCount((prev) =>
      prev === null || activeTab === "audit" ? deniedCount : Math.min(prev, deniedCount)
    );
  }, [isProjectReady, activeTab, deniedCount]);

  const hasUnseenDenied =
    activeTab !== "audit" && acknowledgedDeniedCount !== null && deniedCount > acknowledgedDeniedCount;

  const isFormDirty = React.useMemo(
    () => Boolean(formValues && formBaseline && JSON.stringify(formValues) !== JSON.stringify(formBaseline)),
    [formValues, formBaseline]
  );

  function handleFormPatch(patch: Partial<ConfigFormValues>) {
    setFormValues((prev) => {
      if (!prev) return prev;
      const merged = { ...prev, ...patch };
      if (
        selectedProject &&
        (selectedProject.managedBy === "cli" || isHistoricalAdvancedProject(selectedProject))
      ) {
        return merged;
      }
      const enforced = enforcePresetTransport(merged.clientPreset, merged.tunnel, merged.relayAuthMode);
      return {
        ...merged,
        tunnel: enforced.tunnel,
        relayAuthMode: enforced.relayAuthMode,
        publicBaseUrl: ""
      };
    });
  }

  function handlePresetChange(nextPreset: StudioAccessMode) {
    setFormValues((prev) => {
      const patch = prev && presetFormPatch(prev.clientPreset, nextPreset, prev.allowedOriginsText);
      return patch ? { ...prev, ...patch } : prev;
    });
  }

  async function handleConvertMode(targetMode: StudioAccessMode) {
    if (!selectedProject || loadedProjectId !== selectedProject.id || busyAction !== null) return;
    const targetProject = selectedProject;
    const visitGen = visitGenRef.current;
    setBusyAction("convert");
    setBanner(null);
    try {
      const res = await convertProjectModeApi(targetProject.id, targetMode);
      if (visitGen !== visitGenRef.current) {
        await refreshProjects();
        return;
      }
      const convertedForm = formFromProject(res.project, session.trustedRelayBaseUrl);
      setFormValues(convertedForm);
      setFormBaseline(convertedForm);
      const modeTitle = presetShortLabel(targetMode);
      pushNotice(
        "success",
        status?.running
          ? `已保存「${modeTitle}」。当前服务仍使用旧配置。请点击顶部「停止服务」，再检查新配置并启动。`
          : `已切换为「${modeTitle}」，现在可以编辑配置并启动服务。`
      );
      await refreshProjects({ selectId: res.project.id });
      if (visitGen !== visitGenRef.current) return;
      await loadProjectContext(res.project, false, false);
    } catch (error) {
      if (error instanceof StudioApiError && error.status === 401) {
        onSignedOut();
        return;
      }
      if (visitGen === visitGenRef.current) {
        pushNotice("destructive", error instanceof Error ? error.message : "切换为 Studio 模式失败");
      }
    } finally {
      setBusyAction(null);
    }
  }

  function clearPlaintextCredentials() {
    revealGenRef.current += 1;
    inspectSeqRef.current += 1;
    setRevealSecrets(false);
    setSnippets((prev) => (prev ? maskSnippetsSynchronously(prev) : prev));
    setStatus((prev) => (prev ? { ...prev, token: undefined } : prev));
    setInspection((prev) =>
      prev ? { ...prev, status: { ...prev.status, token: undefined } } : prev
    );
  }

  async function handleToggleSecrets() {
    if (!selectedProject || loadedProjectId !== selectedProject.id || busyAction !== null) return;
    const next = !revealSecrets;
    if (!next) {
      clearPlaintextCredentials();
      return;
    }
    await loadProjectContext(selectedProject, true, false);
  }

  async function handleSaveConfigOnly() {
    if (
      !selectedProject ||
      loadedProjectId !== selectedProject.id ||
      !formValues ||
      status?.legacyBridge ||
      selectedProject.managedBy === "cli" ||
      selectedProject.cliRuntimeOverride ||
      isHistoricalAdvancedProject(selectedProject)
    ) {
      return;
    }
    const targetProject = selectedProject;
    const submittedForm = formValues;
    const visitGen = visitGenRef.current;
    if (!isStudioAccessMode(submittedForm.clientPreset)) {
      pushNotice("destructive", "请先显式切换为 Local、Public 或 Extension 模式后再编辑配置。");
      return;
    }
    const parsedPort = Number(submittedForm.port);
    if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
      pushNotice("destructive", "端口号必须是 1~65535 之间的整数。");
      return;
    }
    const parsedMaxRead = Number(submittedForm.maxReadBytes);
    if (!Number.isInteger(parsedMaxRead) || parsedMaxRead < 1 || parsedMaxRead > 16 * 1024 * 1024) {
      pushNotice("destructive", "单次读取上限必须是 1 ~ 16777216（16 MiB）之间的整数。");
      return;
    }
    const parsedMaxBatchRead = Number(submittedForm.maxBatchReadBytes);
    if (!Number.isInteger(parsedMaxBatchRead) || parsedMaxBatchRead < 1 || parsedMaxBatchRead > 32 * 1024 * 1024) {
      pushNotice("destructive", "批量读取上限必须是 1 ~ 33554432（32 MiB）之间的整数。");
      return;
    }
    const parsedMaxOutput = Number(submittedForm.maxOutputBytes);
    if (!Number.isInteger(parsedMaxOutput) || parsedMaxOutput < 1 || parsedMaxOutput > 4 * 1024 * 1024) {
      pushNotice("destructive", "沙箱命令输出上限必须是 1 ~ 4194304（4 MiB）之间的整数。");
      return;
    }
    const effectiveTransport = enforceStudioModeTransport(submittedForm.clientPreset);
    const trimmedRelay = submittedForm.relayBaseUrl.trim();
    if (effectiveTransport.tunnel === "worker-relay" && trimmedRelay && !normalizeUrlOrigin(trimmedRelay)) {
      pushNotice("destructive", "Cloudflare Worker Base URL 格式无效（仅支持纯源站 https://...）。");
      return;
    }

    if (effectiveTransport.tunnel === "worker-relay" && trimmedRelay && !submittedForm.relayUrlApproved) {
      pushNotice("destructive", "请确认 Worker 地址属于你，或先清空地址再保存。");
      return;
    }
    setBusyAction("save");
    setBanner(null);
    try {
      const origins = submittedForm.allowedOriginsText
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);
      const updated = await updateProjectApi(targetProject.id, {
        name: submittedForm.name.trim() || targetProject.name,
        port: parsedPort,
        clientPreset: submittedForm.clientPreset,
        safetyMode: submittedForm.safetyMode,
        handoffAgents: submittedForm.handoffAgents,
        tunnel: effectiveTransport.tunnel,
        publicBaseUrl: "",
        relayBaseUrl: effectiveTransport.tunnel === "worker-relay" ? trimmedRelay : "",
        relayProxyUrl: effectiveTransport.tunnel === "worker-relay" ? submittedForm.relayProxyUrl.trim() : "",
        relayConnectorId: effectiveTransport.tunnel === "worker-relay" ? submittedForm.relayConnectorId.trim() : "",
        relayAuthMode: effectiveTransport.tunnel === "worker-relay" ? effectiveTransport.relayAuthMode : undefined,
        sessionMode: submittedForm.sessionMode,
        toolProfile: submittedForm.toolProfile,
        toolResultMode: submittedForm.toolResultMode,
        maxReadBytes: parsedMaxRead,
        maxBatchReadBytes: parsedMaxBatchRead,
        maxOutputBytes: parsedMaxOutput,
        allowedOrigins: origins
      });
      if (visitGen !== visitGenRef.current) {
        await refreshProjects();
        return;
      }
      const savedForm: ConfigFormValues = {
        ...submittedForm,
        name: updated.project.name,
        tunnel: effectiveTransport.tunnel,
        publicBaseUrl: "",
        relayBaseUrl: effectiveTransport.tunnel === "worker-relay" ? trimmedRelay : "",
        relayProxyUrl: effectiveTransport.tunnel === "worker-relay" ? submittedForm.relayProxyUrl.trim() : "",
        relayConnectorId: effectiveTransport.tunnel === "worker-relay" ? submittedForm.relayConnectorId.trim() : "",
        relayAuthMode: effectiveTransport.relayAuthMode ?? "bearer",
        relayUrlApproved: effectiveTransport.tunnel === "worker-relay" ? submittedForm.relayUrlApproved : false,
        relayAdminToken: ""
      };
      setFormValues(savedForm);
      setFormBaseline(savedForm);
      pushNotice("success", `已保存「${updated.project.name}」的配置（未启动服务）。`);
      await refreshProjects();
    } catch (error) {
      if (error instanceof StudioApiError && error.status === 401) {
        onSignedOut();
        return;
      }
      if (visitGen === visitGenRef.current) {
        pushNotice("destructive", error instanceof Error ? error.message : "保存配置失败");
      }
    } finally {
      setBusyAction(null);
    }
  }

  async function executeStart(restartIfRunning: boolean) {
    if (!selectedProject || loadedProjectId !== selectedProject.id || !formValues || status?.legacyBridge) return;
    const targetProject = selectedProject;
    if (targetProject.managedBy === "cli" && targetProject.cliMeta?.canRestartInStudio === false) {
      pushNotice(
        "warning",
        "该项目包含无法在 Studio 安全还原的自定义 CLI 参数。请按「快速接入」中的 CLI 指引启动，或在「模式配置」显式切换为 Local / Public / Extension。"
      );
      return;
    }
    const isAsIsMode =
      targetProject.managedBy === "cli" || isHistoricalAdvancedProject(targetProject);
    // The selected ID can stay the same across multiple launches with different
    // CLI flags. The read-only card and restart must use the same record.
    const submittedForm = isAsIsMode ? formFromProject(targetProject) : formValues;
    const visitGen = visitGenRef.current;
    const parsedPort = Number(submittedForm.port);
    if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
      pushNotice("destructive", "端口号必须是 1~65535 之间的整数。");
      return;
    }
    const parsedMaxRead = Number(submittedForm.maxReadBytes);
    if (!Number.isInteger(parsedMaxRead) || parsedMaxRead < 1 || parsedMaxRead > 16 * 1024 * 1024) {
      pushNotice("destructive", "单次读取上限必须是 1 ~ 16777216（16 MiB）之间的整数。");
      return;
    }
    const parsedMaxBatchRead = Number(submittedForm.maxBatchReadBytes);
    if (!Number.isInteger(parsedMaxBatchRead) || parsedMaxBatchRead < 1 || parsedMaxBatchRead > 32 * 1024 * 1024) {
      pushNotice("destructive", "批量读取上限必须是 1 ~ 33554432（32 MiB）之间的整数。");
      return;
    }
    const parsedMaxOutput = Number(submittedForm.maxOutputBytes);
    if (!Number.isInteger(parsedMaxOutput) || parsedMaxOutput < 1 || parsedMaxOutput > 4 * 1024 * 1024) {
      pushNotice("destructive", "沙箱命令输出上限必须是 1 ~ 4194304（4 MiB）之间的整数。");
      return;
    }
    const effectiveTransport = isAsIsMode
      ? { tunnel: submittedForm.tunnel, relayAuthMode: submittedForm.relayAuthMode }
      : isStudioAccessMode(submittedForm.clientPreset)
        ? {
            tunnel: enforceStudioModeTransport(submittedForm.clientPreset).tunnel,
            relayAuthMode: enforceStudioModeTransport(submittedForm.clientPreset).relayAuthMode ?? "bearer"
          }
        : enforcePresetTransport(
            submittedForm.clientPreset,
            submittedForm.tunnel,
            submittedForm.relayAuthMode
          );
    if (effectiveTransport.tunnel === "external" && !submittedForm.publicBaseUrl.trim()) {
      pushNotice("destructive", "外部反向代理配置缺少公网 HTTPS 地址，请通过 CLI 启动或在「模式配置」切换为 Studio 模式。");
      return;
    }
    if (effectiveTransport.tunnel === "worker-relay") {
      if (!submittedForm.relayBaseUrl.trim() || !normalizeUrlOrigin(submittedForm.relayBaseUrl)) {
        pushNotice("destructive", "使用 Cloudflare Worker Relay 时必须填写合法的 Worker Base URL。");
        return;
      }
      if (!submittedForm.relayUrlApproved) {
        pushNotice("destructive", "请先在「模式配置」勾选确认 Cloudflare Worker 源属于你本人。");
        return;
      }
    }

    serviceProject.current = targetProject.id;
    setBusyAction("start");
    clearPlaintextCredentials();
    setBanner(null);
    setExportedInfo(null);
    try {
      const origins = submittedForm.allowedOriginsText
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);

      if (!isAsIsMode && submittedForm.name.trim() && submittedForm.name.trim() !== targetProject.name) {
        await updateProjectApi(targetProject.id, { name: submittedForm.name.trim() });
      }

      const result = await startBridgeApi({
        projectRoot: targetProject.projectRoot,
        expectedProjectUpdatedAt: isAsIsMode ? targetProject.updatedAt : undefined,
        clientPreset: submittedForm.clientPreset,
        safetyMode: submittedForm.safetyMode,
        handoffAgents: submittedForm.handoffAgents,
        tunnel: effectiveTransport.tunnel,
        port: parsedPort,
        publicBaseUrl: effectiveTransport.tunnel === "external" ? submittedForm.publicBaseUrl.trim() : undefined,
        relayBaseUrl: effectiveTransport.tunnel === "worker-relay" ? submittedForm.relayBaseUrl.trim() : undefined,
        relayProxyUrl: effectiveTransport.tunnel === "worker-relay" ? submittedForm.relayProxyUrl.trim() : undefined,
        relayConnectorId:
          effectiveTransport.tunnel === "worker-relay" ? submittedForm.relayConnectorId.trim() || undefined : undefined,
        relayAuthMode: effectiveTransport.tunnel === "worker-relay" ? effectiveTransport.relayAuthMode : undefined,
        relayAdminToken:
          effectiveTransport.tunnel === "worker-relay" ? submittedForm.relayAdminToken.trim() || undefined : undefined,
        approveRelayBaseUrl: effectiveTransport.tunnel === "worker-relay" ? submittedForm.relayUrlApproved : undefined,
        sessionMode: submittedForm.sessionMode,
        toolProfile: submittedForm.toolProfile,
        toolResultMode: submittedForm.toolResultMode,
        maxReadBytes: parsedMaxRead,
        maxBatchReadBytes: parsedMaxBatchRead,
        maxOutputBytes: parsedMaxOutput,
        allowedOrigins: origins,
        restartIfRunning
      });

      if (visitGen !== visitGenRef.current) {
        await refreshProjects();
        return;
      }

      inspectSeqRef.current += 1;
      const cfg = result.status.configSummary;
      const appliedForm: ConfigFormValues = {
        ...submittedForm,
        ...(cfg ? presetSettingsToForm(cfg) : {}),
        tunnel: effectiveTransport.tunnel,
        publicBaseUrl: effectiveTransport.tunnel === "external" ? submittedForm.publicBaseUrl.trim() : "",
        relayBaseUrl: effectiveTransport.tunnel === "worker-relay" ? submittedForm.relayBaseUrl.trim() : "",
        relayConnectorId:
          effectiveTransport.tunnel === "worker-relay"
            ? (result.status.relayConnectorId ?? submittedForm.relayConnectorId.trim())
            : "",
        relayAuthMode: effectiveTransport.relayAuthMode,
        relayUrlApproved: effectiveTransport.tunnel === "worker-relay" ? submittedForm.relayUrlApproved : false,
        port: String(cfg?.port ?? parsedPort),
        relayProxyUrl:
          cfg?.relayProxyUrl ??
          (effectiveTransport.tunnel === "worker-relay" ? submittedForm.relayProxyUrl.trim() : ""),
        allowedOriginsText: (cfg?.allowedOrigins ?? origins).join(", "),
        relayAdminToken: ""
      };
      setStatus({ ...result.status, token: undefined });
      setSnippets(maskSnippetsSynchronously(result.snippets));
      setRevealSecrets(false);
      setFormValues(appliedForm);
      setFormBaseline(appliedForm);
      pushNotice(
        "success",
        `「${appliedForm.name || targetProject.name}」已启动，端口 ${result.status.configSummary?.port ?? appliedForm.port}。`
      );
      await refreshProjects();
      if (visitGen !== visitGenRef.current) return;
      await loadProjectContext(targetProject, false, false);
    } catch (error) {
      if (error instanceof StudioApiError && error.status === 401) {
        onSignedOut();
        return;
      }
      if (visitGen === visitGenRef.current) {
        pushNotice("destructive", error instanceof Error ? error.message : "启动失败");
      }
    } finally {
      setBusyAction(null);
    }
  }

  async function handleStop() {
    if (!selectedProject || loadedProjectId !== selectedProject.id) return;
    const targetProject = selectedProject;
    const visitGen = visitGenRef.current;
    serviceProject.current = targetProject.id;
    setBusyAction("stop");
    setExportedInfo(null);
    setBanner(null);
    clearPlaintextCredentials();
    try {
      const result = await stopBridgeApi(targetProject.projectRoot);
      if (visitGen !== visitGenRef.current) {
        await refreshProjects();
        return;
      }
      const maskedStatus = { ...result.status, token: undefined };
      setStatus(maskedStatus);
      setSnippets(maskSnippetsSynchronously(result.snippets));
      if (result.status.running || result.status.tunnelRunning) {
        pushNotice(
          "warning",
          `已向「${targetProject.name}」发送停止信号，但服务或隧道进程仍未退出，请刷新状态或在终端检查。`
        );
      } else {
        pushNotice("info", `「${targetProject.name}」的服务已停止。`);
      }
      await refreshProjects();
      if (visitGen !== visitGenRef.current) return;
      await loadProjectContext(targetProject, false, false);
    } catch (error) {
      if (visitGen === visitGenRef.current) {
        pushNotice("destructive", error instanceof Error ? error.message : "停止失败");
      }
    } finally {
      setBusyAction(null);
    }
  }

  async function handleRotate() {
    if (!selectedProject || loadedProjectId !== selectedProject.id || !formValues) return;
    const targetProject = selectedProject;
    const visitGen = visitGenRef.current;
    serviceProject.current = targetProject.id;
    setBusyAction("rotate");
    clearPlaintextCredentials();
    setExportedInfo(null);
    setBanner(null);
    try {
      const result = await rotateBridgeApi(targetProject.projectRoot, {
        relayBaseUrl: formValues.relayBaseUrl.trim() || undefined,
        relayProxyUrl: formValues.relayProxyUrl.trim() || undefined,
        relayAdminToken: formValues.relayAdminToken.trim() || undefined,
        approveRelayBaseUrl: formValues.relayUrlApproved
      });
      if (visitGen !== visitGenRef.current) {
        await refreshProjects();
        return;
      }
      inspectSeqRef.current += 1;
      setStatus({ ...result.status, token: undefined });
      setSnippets(maskSnippetsSynchronously(result.snippets));
      setRevealSecrets(false);
      handleFormPatch({ relayAdminToken: "" });
      const rotatedOAuth = isOAuthRelaySession({
        preset: result.status.clientPreset ?? targetProject.clientPreset,
        snippetsAuthMode: result.snippets.authMode,
        statusAuthMode: result.status.configSummary?.authMode,
        statusRelayAuthMode: result.status.relayAuthMode,
        projectTunnel: targetProject.tunnel,
        projectRelayAuthMode: targetProject.relayAuthMode
      });
      pushNotice(
        "success",
        rotatedOAuth
          ? "Worker Relay 配对密钥已安全轮换并重启（OAuth 模式与原有命令策略完整保留）。"
          : "Bearer Token 已安全轮换并重启（原有命令策略完整保留），请在客户端更新配置。"
      );
      await refreshProjects();
      if (visitGen !== visitGenRef.current) return;
      await loadProjectContext(targetProject, false, false);
    } catch (error) {
      if (visitGen === visitGenRef.current) {
        pushNotice("destructive", error instanceof Error ? error.message : "轮换密钥失败");
      }
    } finally {
      setBusyAction(null);
    }
  }

  async function handleExportConfig() {
    if (!selectedProject || loadedProjectId !== selectedProject.id || !status?.running || !status.credentialVersion) return;
    const request = ++exportRequest.current;
    setExportedInfo(null);
    const targetProject = selectedProject;
    const visitGen = visitGenRef.current;
    setBusyAction("export");
    setBanner(null);
    try {
      const res = await exportSuperAssistantConfig(targetProject.projectRoot, target, status.credentialVersion);
      if (visitGen !== visitGenRef.current || request !== exportRequest.current) return;
      const receipt = currentExport({ ...res, projectId: targetProject.id }, targetProject.id, target, statusRef.current);
      if (!receipt) throw new Error("项目状态已变化，请重新写入配置文件。");
      setExportedInfo(receipt);
      pushNotice("success", "已写入本地配置文件（权限 0600），复制下方 2B 命令在终端运行即可。");
    } catch (error) {
      if (visitGen === visitGenRef.current) {
        pushNotice("destructive", error instanceof Error ? error.message : "导出配置失败");
      }
    } finally {
      setBusyAction(null);
    }
  }

  function resetEmptyDraft() {
    setEmptyDraftRoot("");
    setEmptyManualPath("");
    setEmptyManualOpen(false);
    setEmptyError(null);
  }

  function cancelManualPath() {
    resetEmptyDraft();
    window.requestAnimationFrame(() => manualPathTriggerRef.current?.focus());
  }

  async function handleEmptyPickFolder() {
    if (!nativePickerSupported) {
      setEmptyManualOpen(true);
      setEmptyError(null);
      window.requestAnimationFrame(() => emptyManualInputRef.current?.focus());
      return;
    }
    setEmptyPicking(true);
    setEmptyError(null);
    try {
      const res = await pickDirectoryApi();
      if (res.path) {
        setEmptyDraftRoot(res.path);
      } else if (!res.supported && !res.cancelled) {
        setEmptyManualOpen(true);
        setEmptyError("当前环境不支持系统目录弹窗，请直接粘贴项目根目录的绝对路径。");
        window.requestAnimationFrame(() => emptyManualInputRef.current?.focus());
      }
    } catch (error) {
      setEmptyError(error instanceof Error ? error.message : "选择目录失败，请重试或手动输入路径。");
    } finally {
      setEmptyPicking(false);
    }
  }

  async function handleEmptyTrySample() {
    setEmptyCreatingSample(true);
    setEmptyError(null);
    try {
      const sample = await createSampleProjectApi();
      setEmptyDraftRoot(sample.projectRoot);
    } catch (error) {
      setEmptyError(error instanceof Error ? error.message : "创建隔离示例副本失败，请重试。");
    } finally {
      setEmptyCreatingSample(false);
    }
  }

  function handleEmptyManualSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const cleaned = emptyManualPath.trim();
    if (!cleaned) {
      setEmptyError("请先输入本地项目目录的绝对路径。");
      emptyManualInputRef.current?.focus();
      return;
    }
    setEmptyError(null);
    setEmptyDraftRoot(cleaned);
  }

  function handleRemoveProject(project: StudioProject) {
    setProjectToRemove(project);
  }

  async function confirmRemoveProject() {
    if (!projectToRemove || removingProject) return;
    const target = projectToRemove;
    setRemovingProject(true);
    try {
      await removeProjectApi(target.id, true);
      setProjectToRemove(null);
      pushNotice("info", `已从工作台移除项目「${target.name}」。`);
      await refreshProjects();
    } catch (error) {
      pushNotice("destructive", error instanceof Error ? error.message : "移除项目失败");
    } finally {
      setRemovingProject(false);
    }
  }

  async function handleSignOut() {
    await logoutStudio().catch(() => undefined);
    onSignedOut();
  }

  function handleProjectCreated(created: StudioProject, autoStarted: boolean) {
    void refreshProjects({ selectId: created.id });
    setActiveTab("connect");
    const message = autoStarted
      ? `「${created.name}」已启动，可接入客户端。`
      : created.clientPreset === "public" && !created.relayBaseUrl
        ? `已保存「${created.name}」。配置中继地址后即可启动。`
        : `已添加「${created.name}」。启动服务后即可连接客户端。`;
    pushNotice("success", message);
  }

  function focusTab(next: WorkspaceTab) {
    setActiveTab(next);
    tabRefs.current[next]?.focus();
  }

  function handleTabKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    const order = WORKSPACE_TABS.map((tab) => tab.id);
    const currentIndex = order.indexOf(activeTab);
    if (event.key === "ArrowRight") {
      event.preventDefault();
      focusTab(order[(currentIndex + 1) % order.length]);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      focusTab(order[(currentIndex - 1 + order.length) % order.length]);
    } else if (event.key === "Home") {
      event.preventDefault();
      focusTab(order[0]);
    } else if (event.key === "End") {
      event.preventDefault();
      focusTab(order[order.length - 1]);
    }
  }

  const isRunning = activeRunning;
  const isLegacyBridge = Boolean(isProjectReady && status?.legacyBridge);
  const hasStackControl = activeTab === "connect" && !isLegacyBridge;
  const isCliVisual = Boolean(selectedProject && isCliManagedProject(selectedProject));
  const cannotRestartSelectedInStudio = Boolean(
    selectedProject &&
      selectedProject.managedBy === "cli" &&
      selectedProject.cliMeta?.canRestartInStudio === false
  );
  const needsRelay = !isRunning && !isCliVisual && formValues?.clientPreset === "public" &&
    (!normalizeUrlOrigin(formValues.relayBaseUrl) || !formValues.relayUrlApproved);
  function openModeConfig() {
    focusTab("config");
    if (needsRelay) {
      window.requestAnimationFrame(() => {
        const input = document.getElementById("cfg-relay-url");
        input?.scrollIntoView({ block: "center" });
        input?.focus({ preventScroll: true });
      });
    }
  }
  const isSelectedOAuthRelay = Boolean(
    selectedProject &&
      isOAuthRelaySession({
        preset: isRunning
          ? (selectedProject.cliRuntimeOverride ? (status?.clientPreset ?? "local-cli") : (status?.clientPreset ?? selectedProject.clientPreset))
          : selectedProject.clientPreset,
        snippetsAuthMode: isRunning ? snippets?.authMode : undefined,
        statusAuthMode: isRunning ? status?.configSummary?.authMode : undefined,
        statusRelayAuthMode: isRunning ? status?.relayAuthMode : undefined,
        projectTunnel: isRunning ? (status?.tunnelMode ?? selectedProject.tunnel) : selectedProject.tunnel,
        projectRelayAuthMode: isRunning
          ? (status?.relayAuthMode ?? status?.configSummary?.relayAuthMode)
          : selectedProject.relayAuthMode
      })
  );

  return (
    <div className={cn(
      "studio-app-shell relative min-h-dvh bg-background text-foreground lg:h-dvh lg:min-h-0 lg:overflow-hidden",
      projects.length
        ? "lg:grid lg:grid-cols-[268px_minmax(0,1fr)] lg:grid-rows-[minmax(0,1fr)]"
        : "flex flex-col"
    )}>
      <ProjectSidebar
        notifications={<NoticeToasts toasts={toasts} onDismiss={dismissToast} />}
        projects={projects}
        pendingCounts={approvalNotifications.pendingCounts ?? (selectedProjectId ? { [selectedProjectId]: pendingApprovals.length } : {})}
        selectedId={selectedProjectId}
        studioPort={session.studioPort}
        version={session.version}
        resolvedTheme={resolvedTheme}
        onSelect={(id) => {
          setSelectedProjectId(id);
          if (approvalNotifications.pendingCounts?.[id]) setActiveTab("approvals");
        }}
        onOpenAddWizard={() => setAddWizardOpen(true)}
        onOpenMultiExport={() => setMultiExportOpen(true)}
        onRemoveProject={(project) => void handleRemoveProject(project)}
        onToggleTheme={toggleTheme}
        onSignOut={() => void handleSignOut()}
      />

      <main className="relative flex min-w-0 flex-1 flex-col lg:min-h-0 lg:overflow-hidden">
        {loadingProjects ? (
          <div className="flex flex-1 items-center justify-center gap-2 p-10 text-sm text-muted-foreground">
            <RefreshCw className="size-4 animate-spin" aria-hidden="true" />
            正在加载项目工作台...
          </div>
        ) : !selectedProject ? (
          projectsLoadError ? (
            <div className="flex flex-1 items-center justify-center p-8">
              <div className="w-full max-w-md space-y-3 text-center">
                <Alert variant="destructive" role="alert">
                  {projectsLoadError}
                </Alert>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setLoadingProjects(true);
                    void refreshProjects();
                  }}
                >
                  <RefreshCw className="size-3.5" aria-hidden="true" />
                  重新加载项目列表
                </Button>
              </div>
            </div>
          ) : !emptyDraftRoot ? (
            <div className="scroll-area flex flex-1 flex-col overflow-x-hidden overflow-y-auto px-5 py-8 sm:px-8 sm:pb-20">
              <div className="mx-auto my-auto w-full max-w-3xl text-center">
                <WorkspaceIllustration />
                <h1 className="mt-7 text-[clamp(1.65rem,3vw,2.35rem)] font-semibold leading-snug tracking-tight text-balance">
                  <span className="sr-only">RepoSpace — </span><span className="inline-block">让网页 AI 接管</span><span className="inline-block">你的本地编程工作流</span>
                </h1>
                <p className="mx-auto mt-4 mb-8 max-w-[36rem] text-sm leading-7 text-balance text-muted-foreground sm:text-base">
                  让 Gemini、ChatGPT 直接读取本地项目，调用 Codex、Claude Code、Antigravity 编写代码、执行测试和完成任务。
                </p>

                {nativePickerSupported ? (
                  <div className="space-y-3 pt-1">
                    <div className="flex flex-wrap justify-center gap-3 max-[360px]:flex-col">
                      <Button
                        size="lg"
                        disabled={emptyPicking || emptyCreatingSample}
                        onClick={() => void handleEmptyPickFolder()}
                      >
                        <FolderOpen className="size-4" aria-hidden="true" />
                        {emptyPicking ? "正在选择..." : "选择文件夹"}
                      </Button>
                      <Button
                        variant="outline"
                        disabled={emptyPicking || emptyCreatingSample}
                        size="lg"
                        onClick={() => void handleEmptyTrySample()}
                      >
                        <FlaskConical className="size-4" aria-hidden="true" />
                        {emptyCreatingSample ? "正在创建副本..." : "试用隔离示例"}
                      </Button>
                    </div>

                    {!emptyManualOpen ? (
                      <div>
                        <button
                          ref={manualPathTriggerRef}
                          type="button"
                          onClick={() => {
                            setEmptyManualOpen(true);
                            setEmptyError(null);
                            window.requestAnimationFrame(() => emptyManualInputRef.current?.focus());
                          }}
                          className="cursor-pointer rounded px-1.5 py-0.5 text-xs text-muted-foreground underline decoration-border underline-offset-4 transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          或手动输入本地路径
                        </button>
                      </div>
                    ) : (
                      <form
                        onSubmit={handleEmptyManualSubmit}
                        onKeyDown={(event) => {
                          if (event.key === "Escape" && !event.nativeEvent.isComposing) {
                            event.preventDefault();
                            cancelManualPath();
                          }
                        }}
                        className="mx-auto max-w-lg space-y-2 pt-1 text-left"
                        noValidate
                      >
                        <div className="flex items-center gap-2">
                          <Input
                            ref={emptyManualInputRef}
                            id="empty-manual-project-root"
                            type="text"
                            value={emptyManualPath}
                            autoCorrect="off"
                            autoCapitalize="none"
                            spellCheck={false}
                            aria-label="项目根目录绝对路径"
                            placeholder={
                              session.platform === "win32"
                                ? "输入项目绝对路径，如 C:\\Users\\you\\projects\\my-app"
                                : "输入项目绝对路径，如 /Users/you/projects/my-app"
                            }
                            onChange={(e) => {
                              setEmptyManualPath(e.target.value);
                              if (emptyError) setEmptyError(null);
                            }}
                            className="flex-1 font-mono text-xs"
                          />
                          <Button type="submit" className="shrink-0">
                            继续
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            aria-label="取消手动输入"
                            onClick={cancelManualPath}
                          >
                            <X className="size-3.5" aria-hidden="true" />
                          </Button>
                        </div>
                      </form>
                    )}
                  </div>
                ) : (
                  <form onSubmit={handleEmptyManualSubmit} className="mx-auto max-w-lg space-y-4 pt-1 text-left" noValidate>
                    <div className="flex items-center gap-2">
                      <Input
                        ref={emptyManualInputRef}
                        id="empty-manual-project-root"
                        type="text"
                        value={emptyManualPath}
                        autoCorrect="off"
                        autoCapitalize="none"
                        spellCheck={false}
                        aria-label="项目根目录绝对路径"
                        placeholder={
                          session.platform === "win32"
                            ? "粘贴项目绝对路径，如 C:\\Users\\you\\projects\\my-app"
                            : "粘贴项目绝对路径，如 /Users/you/projects/my-app"
                        }
                        onChange={(e) => {
                          setEmptyManualPath(e.target.value);
                          if (emptyError) setEmptyError(null);
                        }}
                        className="flex-1 font-mono text-xs"
                      />
                    </div>
                    <div className="flex flex-wrap justify-center gap-3 max-[360px]:flex-col">
                      <Button type="submit" size="lg" disabled={emptyCreatingSample}>
                        <FolderOpen className="size-4" aria-hidden="true" />
                        选择文件夹
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={emptyCreatingSample}
                        size="lg"
                        onClick={() => void handleEmptyTrySample()}
                      >
                        <FlaskConical className="size-4" aria-hidden="true" />
                        {emptyCreatingSample ? "正在创建副本..." : "试用隔离示例"}
                      </Button>
                    </div>
                  </form>
                )}

                <div className="mt-8">
                  <details className="studio-disclosure mx-auto max-w-lg text-center">
                    <summary className="mx-auto inline-flex select-none items-center gap-2 rounded px-1.5 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                      <ShieldCheck className="size-4" aria-hidden="true" />
                      按项目授权，默认只读，关键操作可审批
                      <ChevronDown className="disclosure-chevron size-3.5" aria-hidden="true" />
                    </summary>
                    <ul className="mt-2 space-y-2 rounded-xl border border-border bg-card p-4 text-left text-xs leading-relaxed text-muted-foreground">
                      <li>
                        <strong className="font-medium text-foreground">极致只读（默认）：</strong>
                        仅检索所选目录并拦截 <code className="font-mono">.env</code> / <code className="font-mono">.ssh</code>，不可写入或执行命令。
                      </li>
                      <li>
                        <strong className="font-medium text-foreground">只读 + Docker 沙箱：</strong>
                        仅在过滤敏感文件的无网副本中运行测试，无法写回原目录。
                      </li>
                      <li>
                        <strong className="font-medium text-foreground">沙箱 + 本地 Agent Handoff：</strong>
                        需另行安装并配置 Codex / Claude Code / Antigravity；关键操作可本机审批（受项目策略与 Agent 自身规则约束）。
                      </li>
                      <li>
                        <strong className="font-medium text-foreground">工作区直改：</strong>
                        允许已授权客户端直接修改项目文件，无需逐次确认（支持撤销）。
                      </li>
                      <li>本地 Agent 需另行安装、配置并启用。RepoSpace 不提供宿主机 Shell 或桌面遥控。</li>
                    </ul>
                  </details>
                </div>
                {emptyError && (
                  <Alert variant="destructive" role="alert" className="text-left">
                    {emptyError}
                  </Alert>
                )}
              </div>
            </div>
          ) : (
            <div className="scroll-area flex-1 overflow-y-auto px-4 py-5 sm:px-8 sm:pt-4 sm:pb-8">
              <div className="mx-auto w-full max-w-[54rem] space-y-6">
                <header className="space-y-2">
                  <h1 className="text-2xl font-semibold tracking-tight">配置并启动项目</h1>
                  <p className="text-sm text-muted-foreground">选择 AI 如何访问这个目录。默认仅允许读取，你可以随时调整权限。</p>
                </header>

                <ProjectSetupComposer
                  mode="empty"
                  resetKey={emptyDraftRoot}
                  initialProjectRoot={emptyDraftRoot}
                  suggestedPort={suggestedNextPort}
                  nativePickerSupported={nativePickerSupported}
                  platform={session.platform}
                  trustedRelayBaseUrl={session.trustedRelayBaseUrl}
                  onCancel={resetEmptyDraft}
                  onCleared={resetEmptyDraft}
                  onCreated={(created, autoStarted) => {
                    resetEmptyDraft();
                    handleProjectCreated(created, autoStarted);
                  }}
                />
              </div>
            </div>
          )
        ) : !isProjectReady || !formValues ? (
          <>
            <header className={cn("shrink-0 border-b", isCliVisual ? "cli-header-bar" : "border-border bg-background")}>
              <div className="flex h-12 items-center gap-3 px-5">
                <h1 className="min-w-0 max-w-[50%] truncate text-sm font-semibold tracking-tight">
                  {selectedProject.name}
                </h1>
                {isCliVisual && <span className="cli-badge shrink-0">CLI</span>}
                <span className="inline-flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground" role="status">
                  <RefreshCw className="size-3 animate-spin" aria-hidden="true" />
                  正在读取项目状态...
                </span>
                <span
                  className="hidden min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground sm:block"
                  title={selectedProject.projectRoot}
                >
                  {selectedProject.projectRoot}
                </span>
              </div>
            </header>
            <div className="flex flex-1 flex-col items-center justify-center gap-3 px-5 py-16 text-xs text-muted-foreground">
              {banner ? (
                <div className="w-full max-w-lg space-y-3 text-center">
                  <Alert variant={banner.variant} role={banner.variant === "destructive" ? "alert" : "status"}>
                    {banner.text}
                  </Alert>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setBanner(null);
                      void loadProjectContext(selectedProject, false, true);
                    }}
                  >
                    <RefreshCw className="size-3.5" aria-hidden="true" />
                    重新加载项目状态
                  </Button>
                </div>
              ) : (
                <>
                  <RefreshCw className="size-5 animate-spin" aria-hidden="true" />
                  <span>正在检测项目环境、运行状态与审计记录...</span>
                </>
              )}
            </div>
          </>
        ) : (
          <>
            {/* Selected Project Top Bar */}
            <header className={cn("shrink-0 border-b", isCliVisual ? "cli-header-bar" : "border-border bg-background")}>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 pt-5 pb-3 sm:flex-nowrap sm:px-7">
                <div className={cn("flex min-w-0 flex-1 items-center gap-2.5", !hasStackControl && "max-sm:basis-full")}>
                  <h1 title={selectedProject.name} className="min-w-0 truncate text-xl font-semibold tracking-tight sm:max-w-[55%]">
                    {selectedProject.name}
                  </h1>
                  {isCliVisual && <span className="cli-badge shrink-0">CLI</span>}
                  <span title={isRunning && status?.runtimePid ? `PID ${status.runtimePid}` : undefined}
                    className="inline-flex shrink-0 items-center gap-1.5 text-xs">
                    <StatusDot
                      tone={isRunning ? "success" : "neutral"}
                      className={isRunning ? "ring-[3px] ring-status-success/20" : undefined}
                    />
                    <span className={isRunning ? "text-foreground" : "text-muted-foreground"}>
                      {isLegacyBridge ? (isRunning ? "旧版服务运行中" : "旧版 Relay 运行中") : isRunning ? "运行中" : "已停止"}
                    </span>
                    <span className={cn("font-mono tabular-nums text-muted-foreground", hasStackControl && isRunning && "max-[430px]:sr-only")}>
                      :{isRunning ? (status?.configSummary?.port ?? selectedProject.port) : (selectedProject.savedPort ?? selectedProject.port)}
                    </span>
                  </span>
                  <span className="hidden shrink-0 border-l pl-3 text-xs text-muted-foreground xl:inline">
                    {projectModeSummaryLabel(selectedProject, status)}
                    <span className="mx-1.5 text-border" aria-hidden="true">
                      /
                    </span>
                    {safetyShortLabel(activeMode)}
                  </span>
                </div>

                {/* Primary Lifecycle Actions */}
                <div className={cn("ml-auto flex shrink-0 items-center gap-2", !hasStackControl && "max-sm:w-full max-sm:[&>button+button]:flex-1")}>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label="刷新项目状态"
                    title="刷新状态"
                    disabled={inspecting}
                    onClick={() => {
                      void refreshProjects();
                      void loadProjectContext(selectedProject, revealSecrets, false);
                    }}
                  >
                    <RefreshCw className={cn("size-3.5", inspecting && "animate-spin")} aria-hidden="true" />
                  </Button>

                  {isRunning || isLegacyBridge ? (
                    <>
                      {!isLegacyBridge && (
                        <Button
                          variant="outline"
                          size="sm"
                          title={isSelectedOAuthRelay ? "轮换 Worker Relay 配对密钥并重启" : "轮换 Bearer Token 并重启"}
                          disabled={busyAction !== null}
                          onClick={() => void handleRotate()}
                        >
                          <KeyRound className="size-3.5" aria-hidden="true" />
                          <span className={hasStackControl ? "max-[379px]:sr-only" : "max-[340px]:sr-only"}>
                            {busyAction === "rotate" ? "轮换中..." : "轮换密钥"}
                          </span>
                        </Button>
                      )}
                      {!hasStackControl && (
                        <Button
                          variant="outline"
                          size="sm"
                          title="停止 MCP 服务"
                          disabled={busyAction !== null}
                          onClick={() => void handleStop()}
                        >
                          <Square className="size-3.5" aria-hidden="true" />
                          {busyAction === "stop" ? "停止中..." : "停止服务"}
                        </Button>
                      )}
                    </>
                  ) : hasStackControl ? null : cannotRestartSelectedInStudio ? (
                    <Button variant="outline" size="sm" onClick={() => focusTab("connect")}>
                      <Terminal className="size-3.5" aria-hidden="true" />
                      CLI 启动指引
                    </Button>
                  ) : needsRelay ? (
                    <Button size="sm" variant="outline" onClick={openModeConfig}>
                      <SlidersHorizontal className="size-4" aria-hidden="true" />
                      配置中继地址
                    </Button>
                  ) : (
                    <Button size="sm" disabled={busyAction !== null} onClick={() => void executeStart(false)}>
                      <Play className="size-3.5" aria-hidden="true" />
                      {busyAction === "start" ? "启动中..." : "启动服务"}
                    </Button>
                  )}
                </div>
              </div>

              {/* Accessible 4-Tab Strip */}
              <div
                role="tablist"
                aria-label="项目工作区视图"
                onKeyDown={handleTabKeyDown}
                className="studio-tablist flex h-11 items-stretch gap-1 px-2 sm:gap-3 sm:px-5"
              >
                {WORKSPACE_TABS.map((tab) => {
                  const selected = activeTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      ref={(el) => {
                        tabRefs.current[tab.id] = el;
                      }}
                      id={`tab-${tab.id}`}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      aria-controls={`panel-${tab.id}`}
                      tabIndex={selected ? 0 : -1}
                      onClick={() => setActiveTab(tab.id)}
                      className={cn(
                        "studio-tab inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-md px-2 text-sm font-medium max-sm:flex-1 max-[360px]:text-xs sm:gap-2 transition-colors",
                        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                        selected ? "text-foreground" : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      <span className="hidden sm:inline">{tab.icon}</span>
                      <span>{tab.label}</span>
                      {tab.id === "approvals" && pendingApprovals.length > 0 && (
                        <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-status-danger px-1 font-mono text-xs font-semibold tabular-nums text-white">
                          {pendingApprovals.length}
                          <span className="sr-only">项等待审批</span>
                        </span>
                      )}
                      {tab.id === "approvals" && pendingApprovals.length === 0 && activeHandoffTasks.length > 0 && (
                        <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-secondary px-1 font-mono text-xs font-semibold tabular-nums text-foreground">
                          {activeHandoffTasks.length}
                          <span className="sr-only">个任务进行中</span>
                        </span>
                      )}
                      {tab.id === "config" && isFormDirty && (
                        <>
                          <StatusDot tone="warning" />
                          <span className="sr-only">（有未保存的配置更改）</span>
                        </>
                      )}
                      {tab.id === "audit" && (
                        auditDisabled ? (
                          <span className="hidden text-xs font-normal text-muted-foreground sm:inline">未开启</span>
                        ) : (
                          <>
                            <span className="font-mono text-xs tabular-nums text-muted-foreground">{auditTotal}</span>
                            {hasUnseenDenied && (
                              <>
                                <StatusDot tone="danger" />
                                <span className="sr-only">（有新的策略拦截记录）</span>
                              </>
                            )}
                          </>
                        )
                      )}
                    </button>
                  );
                })}
              </div>
            </header>

            {isLegacyBridge && (
              <Alert variant="warning" role="status" className="shrink-0 rounded-none border-x-0 border-t-0 px-5 py-2">
                检测到升级前启动的服务。请先点击「停止服务」，再用当前配置启动。
                {formValues.tunnel === "worker-relay" && "保留原 Connector ID，并提供 Relay 管理员 Token，即可验证并复用原配对。"}
              </Alert>
            )}

            {pendingApprovals.length > 0 && activeTab !== "approvals" && (
              <Alert variant="warning" role="status" className="flex shrink-0 items-center gap-3 rounded-none border-x-0 border-t-0 px-5 py-2">
                <BellRing className="size-3.5 shrink-0" aria-hidden="true" />
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                  {providerLabel(pendingApprovals[0].providerId)} 正在等待你的审批：
                  {kindMeta(pendingApprovals[0].permission!.kind).label} · {pendingApprovals[0].permission!.title}
                  {pendingApprovals.length > 1 && "（共 " + pendingApprovals.length + " 项）"}
                </span>
                <Button size="xs" onClick={() => focusTab("approvals")}>去审批</Button>
              </Alert>
            )}

            {pendingApprovals.length === 0 && activeHandoffTasks.length > 0 && activeTab !== "approvals" && (
              <Alert variant="info" role="status" className="flex shrink-0 items-center gap-3 rounded-none border-x-0 border-t-0 px-5 py-2">
                <Bot className="size-3.5 shrink-0" aria-hidden="true" />
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                  {providerLabel(activeHandoffTasks[0].providerId)} 正在执行委派任务：{activeHandoffTasks[0].title}
                  {activeHandoffTasks.length > 1 && `（共 ${activeHandoffTasks.length} 个进行中）`}
                </span>
                <Button size="xs" variant="outline" onClick={() => focusTab("approvals")}>查看进度</Button>
              </Alert>
            )}

            {banner && (
              <Alert
                variant={banner.variant}
                role={banner.variant === "destructive" ? "alert" : "status"}
                className="flex shrink-0 items-start gap-3 rounded-none border-x-0 border-t-0 px-5 py-2"
              >
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{banner.text}</span>
                <button
                  type="button"
                  aria-label="关闭提示"
                  onClick={() => setBanner(null)}
                  className="-my-0.5 shrink-0 cursor-pointer rounded p-0.5 opacity-70 transition-opacity hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <X className="size-3.5" aria-hidden="true" />
                </button>
              </Alert>
            )}

            {/* Active Tab Body */}
            {WORKSPACE_TABS.map((tab) => {
              const selected = activeTab === tab.id;
              return (
                <div
                  key={selected ? `${tab.id}-active` : tab.id}
                  id={`panel-${tab.id}`}
                  role="tabpanel"
                  aria-labelledby={`tab-${tab.id}`}
                  hidden={!selected}
                  className={
                    !selected
                      ? undefined
                      : tab.id === "audit" || tab.id === "config"
                        ? "relative lg:flex lg:min-h-0 lg:flex-1 lg:flex-col lg:overflow-hidden"
                        : "scroll-area lg:min-h-0 lg:flex-1 lg:overflow-y-auto lg:[scrollbar-gutter:stable_both-edges]"
                  }
                >
                  {selected && (
                  <PanelErrorBoundary resetKey={selectedProject.id + ":" + tab.id}>
                  {tab.id === "connect" && !isLegacyBridge && (
                    <div className="studio-width studio-page">
                      <ConnectTab
                        project={selectedProject}
                        status={status}
                        snippets={snippets}
                        revealSecrets={revealSecrets}
                        busyAction={busyAction}
                        exportedInfo={currentExport(exportedInfo, selectedProject.id, target, status)}
                        saTransport={transport}
                        setSaTransport={(next) => {
                          if (next === transport) return;
                          exportRequest.current += 1;
                          setExportedInfo(null);
                          setTransport(next);
                        }}
                        relayBaseUrl={formValues.relayBaseUrl}
                        relayProxyUrl={formValues.relayProxyUrl}
                        relayConnectorId={formValues.relayConnectorId}
                        relayUrlApproved={formValues.relayUrlApproved}
                        platform={session.platform}
                        auditDisabled={auditDisabled}
                        auditEntries={auditEntries}
                        auditStats={auditStats}
                        handoffConfigured={handoffConfigured}
                        handoff={handoff}
                        serviceAction={serviceProject.current === selectedProject.id &&
                          (busyAction === "start" || busyAction === "stop" || busyAction === "rotate") ? busyAction : null}
                        onStart={() => void executeStart(false)}
                        onStop={() => void handleStop()}
                        onToggleSecrets={() => void handleToggleSecrets()}
                        onExportConfig={() => void handleExportConfig()}
                        onGoConfig={openModeConfig}
                        onGoApprovals={() => focusTab("approvals")}
                        onGoAudit={() => focusTab("audit")}
                        onRefreshAudit={() => void refreshAuditOnly(false)}
                      />
                    </div>
                  )}

                  {selected && tab.id === "approvals" && (
                    <ApprovalCenter
                      handoff={handoff}
                      clientPreset={selectedProject.clientPreset}
                      configured={handoffConfigured}
                      running={isRunning}
                      notifications={approvalNotifications}
                      onGoConfig={openModeConfig}
                    />
                  )}

                  {selected && tab.id === "config" && (
                    <ConfigTab
                      project={selectedProject}
                      values={formValues}
                      inspection={inspection}
                      status={status}
                      inspecting={inspecting}
                      busyAction={busyAction}
                      dirty={isFormDirty}
                      nativePickerSupported={nativePickerSupported}
                      platform={session.platform}
                      onChange={handleFormPatch}
                      onPresetChange={handlePresetChange}
                      onConvertMode={(mode) => void handleConvertMode(mode)}
                      onInspect={() => void loadProjectContext(selectedProject, revealSecrets, false)}
                      onSaveOnly={() => void handleSaveConfigOnly()}
                      onApplyAndStart={(event) => {
                        event.preventDefault();
                        void executeStart(isRunning);
                      }}
                      onOpenApprovals={() => focusTab("approvals")}
                      onRemoveProject={() => handleRemoveProject(selectedProject)}
                    />
                  )}

                  {selected && tab.id === "audit" && (
                    auditDisabled ? (
                      <div className="scroll-area flex-1 overflow-y-auto">
                        <div className="studio-width studio-page">
                          <EmptyState
                            icon={ShieldCheck}
                            title="此项目未开启安全审计"
                            action={
                              <Button variant="outline" onClick={() => focusTab("config")}>
                                <SlidersHorizontal className="size-4" aria-hidden="true" />
                                查看权限设置
                              </Button>
                            }
                          >
                            {auditHint(activeMode, status?.configSummary?.auditEnabled)}
                          </EmptyState>
                        </div>
                      </div>
                    ) : (
                      <AuditTab
                        entries={auditEntries}
                        stats={auditStats}
                        loading={loadingAudit}
                        livePolling={liveAuditPolling}
                        onTogglePolling={() => setLiveAuditPolling((prev) => !prev)}
                        onRefresh={() => void refreshAuditOnly(false)}
                      />
                    )
                  )}
                  </PanelErrorBoundary>
                  )}
                </div>
              );
            })}
          </>
        )}
      </main>

      {/* Modals */}
      <AddProjectWizardModal
        open={addWizardOpen}
        suggestedPort={suggestedNextPort}
        nativePickerSupported={nativePickerSupported}
        platform={session.platform}
        trustedRelayBaseUrl={session.trustedRelayBaseUrl}
        onClose={() => setAddWizardOpen(false)}
        onCreated={handleProjectCreated}
      />

      <MultiExportModal
        open={multiExportOpen}
        projects={projects}
        onClose={() => setMultiExportOpen(false)}
      />

      <ModalDialog
        open={projectToRemove !== null}
        onClose={() => {
          if (!removingProject) setProjectToRemove(null);
        }}
        preventDismiss={removingProject}
        maxWidthClass="max-w-md"
        title={projectToRemove ? `移除项目「${projectToRemove.name}」` : "移除项目"}
        description="仅停止该项目的本地桥接服务并从工作台列表中移除，绝不会删除你硬盘里的任何项目代码。"
        footer={
          <>
            <Button
              variant="outline"
              size="sm"
              disabled={removingProject}
              onClick={() => setProjectToRemove(null)}
            >
              取消
            </Button>
            <Button
              variant="destructive"
              size="sm"
              disabled={removingProject}
              onClick={() => void confirmRemoveProject()}
            >
              <Trash2 className="size-3.5" aria-hidden="true" />
              {removingProject ? "正在移除..." : "确认移除"}
            </Button>
          </>
        }
      >
        {projectToRemove && (
          <div className="space-y-3 text-xs">
            <div className="space-y-2 rounded-md border border-border bg-secondary/40 p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground">当前状态</span>
                <Badge variant={projectToRemove.status.running ? "warning" : "outline"}>
                  {projectToRemove.status.running ? "运行中 · 将自动停止服务" : "已停止"}
                </Badge>
              </div>
              <div className="space-y-1">
                <div className="text-muted-foreground">本地目录（不会被删除）</div>
                <div className="break-all rounded bg-background px-2 py-1 font-mono text-xs text-foreground">
                  {projectToRemove.projectRoot}
                </div>
              </div>
            </div>
            {projectToRemove.tunnel === "worker-relay" && projectToRemove.relayConnectorId && (
              <p className="leading-relaxed text-muted-foreground">
                提示：此项目已绑定 Worker Relay 连接器（<code className="font-mono">{projectToRemove.relayConnectorId}</code>）。从本机移除会立即断开本机转发；如需彻底清理云端记录，可按需在 Relay 撤销该连接器。
              </p>
            )}
          </div>
        )}
      </ModalDialog>
    </div>
  );
}

function NoticeToasts({ toasts, onDismiss }: { toasts: ToastNotice[]; onDismiss: (id: number) => void }) {
  return (
    <div
      aria-live="polite"
      aria-relevant="additions"
      className="scroll-area flex max-h-[25dvh] shrink-0 flex-col gap-2 overflow-y-auto p-3 empty:hidden"
    >
      {toasts.map((toast) => (
        <div
          key={toast.id}
          className="studio-toast mx-auto flex w-full max-w-lg shrink-0 items-start gap-2.5 rounded-xl border bg-surface-elevated px-3.5 py-3 text-sm shadow-xs"
        >
          <StatusDot tone={toast.variant === "success" ? "success" : "neutral"} className="mt-1.5" />
          <p className="min-w-0 flex-1 leading-relaxed text-foreground [overflow-wrap:anywhere]">{toast.text}</p>
          <button
            type="button"
            aria-label="关闭通知"
            onClick={() => onDismiss(toast.id)}
            className="-mr-1 shrink-0 cursor-pointer rounded p-0.5 text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="size-3.5" aria-hidden="true" />
          </button>
        </div>
      ))}
    </div>
  );
}
