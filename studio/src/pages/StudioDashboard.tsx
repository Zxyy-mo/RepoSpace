import * as React from "react";
import {
  BellRing,
  Bot,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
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
  presetShortLabel
} from "@/lib/presets";
import { auditHint, currentExport, directEditUnavailableReason, isOAuthRelaySession, publicRelayAccess, type ProjectExport } from "@/lib/connection";
import { useColorScheme } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { PROVIDER_LABEL, useApprovalAlerts, useHandoff } from "@/lib/handoff";
import { EmptyState } from "@/components/Brand";
import { CommandPalette } from "@/components/CommandPalette";
import type { ConfigFormValues } from "@/components/ConfigTab";
import { ConnectTab } from "@/components/ConnectTab";
import { EmptyWorkspaceView } from "@/components/EmptyWorkspaceView";
import { ProjectSidebar } from "@/components/ProjectSidebar";
import { ToastViewport, type ToastNotice } from "@/components/ToastViewport";
import { WORKSPACE_TABS, WorkspaceHeader, type WorkspaceTab } from "@/components/WorkspaceHeader";
import { Alert, Badge, Button, ModalDialog, PanelErrorBoundary, Skeleton } from "@/components/ui";

const LazyApprovalCenter = React.lazy(() =>
  import("@/components/ApprovalCenter").then((mod) => ({ default: mod.ApprovalCenter }))
);
const LazyConfigTab = React.lazy(() =>
  import("@/components/ConfigTab").then((mod) => ({ default: mod.ConfigTab }))
);
const LazyAuditTab = React.lazy(() =>
  import("@/components/AuditTab").then((mod) => ({ default: mod.AuditTab }))
);
const LazyAddProjectWizardModal = React.lazy(() =>
  import("@/components/AddProjectWizardModal").then((mod) => ({ default: mod.AddProjectWizardModal }))
);
const LazyMultiExportModal = React.lazy(() =>
  import("@/components/MultiExportModal").then((mod) => ({ default: mod.MultiExportModal }))
);

type NoticeVariant = "success" | "destructive" | "warning" | "info";
type Notice = { variant: NoticeVariant; text: string };

const TOAST_DURATION_MS = 3800;
const MAX_VISIBLE_TOASTS = 2;

const PERMISSION_KIND_LABELS: Record<string, string> = {
  execute: "执行命令",
  fetch: "访问网络",
  delete: "删除文件",
  edit: "修改文件",
  move: "移动文件",
  read: "读取文件",
  search: "搜索"
};

function permissionKindLabel(kind?: string): string {
  return kind && Object.hasOwn(PERMISSION_KIND_LABELS, kind) ? PERMISSION_KIND_LABELS[kind] : "其他操作";
}

function providerDisplayName(providerId: string): string {
  return PROVIDER_LABEL[providerId] ?? providerId;
}

function TabLoadingSkeleton() {
  return (
    <div className="studio-width studio-page space-y-5" aria-busy="true" aria-label="正在加载视图">
      <div className="studio-panel space-y-4 p-6">
        <div className="flex items-center justify-between gap-4">
          <Skeleton className="h-5 w-44" />
          <Skeleton className="h-8 w-24" />
        </div>
        <Skeleton className="h-4 w-3/4" />
        <div className="grid grid-cols-1 gap-3 pt-2 sm:grid-cols-3">
          <Skeleton className="h-20 rounded-xl" />
          <Skeleton className="h-20 rounded-xl" />
          <Skeleton className="h-20 rounded-xl" />
        </div>
      </div>
      <div className="studio-panel space-y-3 p-6">
        <Skeleton className="h-5 w-36" />
        <Skeleton className="h-12 w-full rounded-xl" />
        <Skeleton className="h-12 w-full rounded-xl" />
      </div>
    </div>
  );
}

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
  initialProjectId,
  onSignedOut
}: {
  session: SessionInfo;
  initialProjectId?: string;
  onSignedOut: () => void;
}) {
  const { resolved: resolvedTheme, toggle: toggleTheme } = useColorScheme();

  const [projects, setProjects] = React.useState<StudioProject[]>([]);
  const [suggestedNextPort, setSuggestedNextPort] = React.useState(session.mcpDefaultPort);
  const [nativePickerSupported, setNativePickerSupported] = React.useState(false);
  const [selectedProjectId, setSelectedProjectId] = React.useState<string | null>(initialProjectId ?? null);
  const [loadingProjects, setLoadingProjects] = React.useState(true);
  const [projectsLoadError, setProjectsLoadError] = React.useState<string | null>(null);

  const [activeTab, setActiveTab] = React.useState<WorkspaceTab>("connect");
  const relayTokenInput = React.useRef<HTMLInputElement | null>(null);
  const focusTokenOnMount = React.useRef(false);
  const [emptyDraftRoot, setEmptyDraftRoot] = React.useState("");
  const [emptyManualOpen, setEmptyManualOpen] = React.useState(false);
  const [emptyManualPath, setEmptyManualPath] = React.useState("");
  const [emptyPicking, setEmptyPicking] = React.useState(false);
  const [emptyCreatingSample, setEmptyCreatingSample] = React.useState(false);
  const [emptyError, setEmptyError] = React.useState<string | null>(null);
  const [addWizardOpen, setAddWizardOpen] = React.useState(false);
  const [multiExportOpen, setMultiExportOpen] = React.useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = React.useState(false);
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
          body: providerDisplayName(task.providerId) + " 等待批准" + permissionKindLabel(task.permission!.kind)
        })),
      [pendingApprovals, selectedProjectId]
    ),
    (id) => {
      setSelectedProjectId(id);
      setActiveTab("approvals");
    }
  );

  const dismissToast = React.useCallback((id: number) => {
    const timer = toastTimersRef.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      toastTimersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const pauseToast = React.useCallback((id: number) => {
    const timer = toastTimersRef.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      toastTimersRef.current.delete(id);
    }
  }, []);

  const resumeToast = React.useCallback(
    (id: number) => {
      if (toastTimersRef.current.has(id)) return;
      toastTimersRef.current.set(
        id,
        window.setTimeout(() => dismissToast(id), 2000)
      );
    },
    [dismissToast]
  );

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

  // Global ⌘K / Ctrl+K shortcut for Command Palette
  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k" && !event.altKey) {
        if (addWizardOpen || multiExportOpen || projectToRemove !== null) return;
        event.preventDefault();
        setCommandPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [addWizardOpen, multiExportOpen, projectToRemove]);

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

  function handleDiscardConfig() {
    if (!formBaseline) return;
    setFormValues(formBaseline);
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

  function focusRelayToken(input: HTMLInputElement) {
    input.scrollIntoView({ block: "center" });
    input.focus({ preventScroll: true });
  }

  function requestRelayToken() {
    focusTab("config");
    // The configuration panel is lazy-loaded when starting from another tab.
    if (relayTokenInput.current) focusRelayToken(relayTokenInput.current);
    else focusTokenOnMount.current = true;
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
    const submittedForm = isAsIsMode ? formFromProject(targetProject) : formValues;
    const reason = directEditUnavailableReason(session.platform, inspection?.directEditAvailable);
    if (submittedForm.safetyMode === "workspace-direct-edit" && reason) {
      focusTab("config");
      pushNotice("warning", reason);
      return;
    }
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
      if (!isAsIsMode && publicRelayAccess(inspection, submittedForm).needsToken) {
        setBanner(null);
        requestRelayToken();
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
      if (restartIfRunning) {
        pushNotice(
          "success",
          `已应用配置并重启「${appliedForm.name || targetProject.name}」（:${result.status.configSummary?.port ?? appliedForm.port}）。`
        );
      }
      await refreshProjects();
      if (visitGen !== visitGenRef.current) return;
      await loadProjectContext(targetProject, false, false);
    } catch (error) {
      if (error instanceof StudioApiError && error.status === 401) {
        onSignedOut();
        return;
      }
      if (visitGen === visitGenRef.current) {
        if (error instanceof StudioApiError && error.code === "RELAY_ADMIN_TOKEN_REQUIRED" && !isAsIsMode) {
          requestRelayToken();
          pushNotice("warning", error.message);
          return;
        }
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
    const targetProject = projectToRemove;
    setRemovingProject(true);
    try {
      await removeProjectApi(targetProject.id, true);
      setProjectToRemove(null);
      pushNotice("info", `已从工作台移除项目「${targetProject.name}」。`);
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
  const isCliVisual = Boolean(selectedProject && isCliManagedProject(selectedProject));
  const cannotRestartSelectedInStudio = Boolean(
    selectedProject &&
      selectedProject.managedBy === "cli" &&
      selectedProject.cliMeta?.canRestartInStudio === false
  );
  const needsRelay =
    !isRunning &&
    !isCliVisual &&
    formValues?.clientPreset === "public" &&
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
          ? selectedProject.cliRuntimeOverride
            ? (status?.clientPreset ?? "local-cli")
            : (status?.clientPreset ?? selectedProject.clientPreset)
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

  const quickCopyUrl = React.useMemo<string | null>(() => {
    if (!isRunning || isLegacyBridge || !selectedProject) return null;
    const port = status?.configSummary?.port ?? selectedProject.port;
    const loopback = `http://127.0.0.1:${port}/mcp`;
    if (isSelectedOAuthRelay) {
      if (status?.publicMcpUrl && /^https:\/\//i.test(status.publicMcpUrl.trim())) {
        return status.publicMcpUrl.trim();
      }
      if (snippets?.remoteHttpEndpoint && /^https:\/\//i.test(snippets.remoteHttpEndpoint.trim())) {
        return snippets.remoteHttpEndpoint.trim();
      }
      return null;
    }
    return snippets?.localClients?.url ?? snippets?.remoteHttpEndpoint ?? loopback;
  }, [isRunning, isLegacyBridge, selectedProject, status, snippets, isSelectedOAuthRelay]);

  return (
    <div
      className={cn(
        "studio-app-shell relative min-h-dvh bg-background text-foreground lg:h-dvh lg:min-h-0 lg:overflow-hidden",
        projects.length
          ? "lg:grid lg:grid-cols-[268px_minmax(0,1fr)] lg:grid-rows-[minmax(0,1fr)]"
          : "flex flex-col"
      )}
    >
      <ProjectSidebar
        projects={projects}
        pendingCounts={
          approvalNotifications.pendingCounts ??
          (selectedProjectId ? { [selectedProjectId]: pendingApprovals.length } : {})
        }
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
        onOpenCommandPalette={() => setCommandPaletteOpen(true)}
        onRemoveProject={(project) => void handleRemoveProject(project)}
        onToggleTheme={toggleTheme}
        onSignOut={() => void handleSignOut()}
      />

      <main className="relative flex min-w-0 flex-1 flex-col lg:min-h-0 lg:overflow-hidden">
        {loadingProjects ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-10 text-sm text-muted-foreground">
            <RefreshCw className="size-4 animate-spin text-brand motion-reduce:animate-none" aria-hidden="true" />
            <span>正在加载项目工作台…</span>
          </div>
        ) : !selectedProject ? (
          <EmptyWorkspaceView
            projectsLoadError={projectsLoadError}
            onRetryLoadProjects={() => {
              setLoadingProjects(true);
              void refreshProjects();
            }}
            draftRoot={emptyDraftRoot}
            manualOpen={emptyManualOpen}
            manualPath={emptyManualPath}
            picking={emptyPicking}
            creatingSample={emptyCreatingSample}
            error={emptyError}
            nativePickerSupported={nativePickerSupported}
            platform={session.platform}
            suggestedNextPort={suggestedNextPort}
            trustedRelayBaseUrl={session.trustedRelayBaseUrl}
            manualInputRef={emptyManualInputRef}
            manualTriggerRef={manualPathTriggerRef}
            onManualOpen={() => {
              setEmptyManualOpen(true);
              setEmptyError(null);
              window.requestAnimationFrame(() => emptyManualInputRef.current?.focus());
            }}
            onManualPathChange={(next) => {
              setEmptyManualPath(next);
              if (emptyError) setEmptyError(null);
            }}
            onManualSubmit={handleEmptyManualSubmit}
            onCancelManualPath={cancelManualPath}
            onPickFolder={() => void handleEmptyPickFolder()}
            onTrySample={() => void handleEmptyTrySample()}
            onResetDraft={resetEmptyDraft}
            onCreated={(created, autoStarted) => {
              resetEmptyDraft();
              handleProjectCreated(created, autoStarted);
            }}
          />
        ) : !isProjectReady || !formValues ? (
          <>
            <header className={cn("shrink-0 border-b", isCliVisual ? "cli-header-bar" : "border-border bg-card/70")}>
              <div className="flex h-14 items-center gap-3 px-4 sm:h-15 sm:px-7">
                <h1 className="min-w-0 max-w-[50%] truncate text-base font-semibold tracking-tight sm:text-lg">
                  {selectedProject.name}
                </h1>
                {isCliVisual && <span className="cli-badge shrink-0">CLI</span>}
                <span className="inline-flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground" role="status">
                  <RefreshCw className="size-3 animate-spin text-brand motion-reduce:animate-none" aria-hidden="true" />
                  正在读取项目状态…
                </span>
              </div>
              <div className="flex h-11 items-center gap-4 px-5">
                <Skeleton className="h-4 w-16" />
                <Skeleton className="h-4 w-16" />
                <Skeleton className="h-4 w-16" />
                <Skeleton className="h-4 w-16" />
              </div>
            </header>
            <div className="scroll-area flex-1 overflow-y-auto">
              {banner ? (
                <div className="flex flex-1 flex-col items-center justify-center px-5 py-16">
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
                </div>
              ) : (
                <TabLoadingSkeleton />
              )}
            </div>
          </>
        ) : (
          <>
            <WorkspaceHeader
              project={selectedProject}
              status={status}
              activeMode={activeMode}
              activeTab={activeTab}
              isCliVisual={isCliVisual}
              isRunning={isRunning}
              isLegacyBridge={isLegacyBridge}
              isSelectedOAuthRelay={isSelectedOAuthRelay}
              cannotRestartInStudio={cannotRestartSelectedInStudio}
              needsRelay={needsRelay}
              quickCopyUrl={quickCopyUrl}
              inspecting={inspecting}
              busyAction={busyAction}
              pendingApprovalsCount={pendingApprovals.length}
              activeHandoffTasksCount={activeHandoffTasks.length}
              isFormDirty={isFormDirty}
              auditDisabled={auditDisabled}
              auditTotal={auditTotal}
              hasUnseenDenied={hasUnseenDenied}
              tabRefs={tabRefs}
              onTabSelect={setActiveTab}
              onTabKeyDown={handleTabKeyDown}
              onRefresh={() => {
                void refreshProjects();
                void loadProjectContext(selectedProject, revealSecrets, false);
              }}
              onRotate={() => void handleRotate()}
              onStop={() => void handleStop()}
              onStart={() => void executeStart(false)}
              onOpenCliGuide={() => focusTab("connect")}
              onOpenRelayConfig={openModeConfig}
            />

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
                  {providerDisplayName(pendingApprovals[0].providerId)} 正在等待你的审批：
                  {permissionKindLabel(pendingApprovals[0].permission!.kind)} · {pendingApprovals[0].permission!.title}
                  {pendingApprovals.length > 1 && "（共 " + pendingApprovals.length + " 项）"}
                </span>
                <Button size="xs" onClick={() => focusTab("approvals")}>去审批</Button>
              </Alert>
            )}

            {pendingApprovals.length === 0 && activeHandoffTasks.length > 0 && activeTab !== "approvals" && (
              <Alert variant="info" role="status" className="flex shrink-0 items-center gap-3 rounded-none border-x-0 border-t-0 px-5 py-2">
                <Bot className="size-3.5 shrink-0" aria-hidden="true" />
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                  {providerDisplayName(activeHandoffTasks[0].providerId)} 正在执行委派任务：{activeHandoffTasks[0].title}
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
                  className="touch-target -my-0.5 shrink-0 cursor-pointer rounded p-0.5 opacity-70 transition-opacity hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
                            serviceAction={
                              serviceProject.current === selectedProject.id &&
                              (busyAction === "start" || busyAction === "stop" || busyAction === "rotate")
                                ? busyAction
                                : null
                            }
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

                      {tab.id === "approvals" && (
                        <React.Suspense fallback={<TabLoadingSkeleton />}>
                          <LazyApprovalCenter
                            handoff={handoff}
                            clientPreset={selectedProject.clientPreset}
                            configured={handoffConfigured}
                            running={isRunning}
                            notifications={approvalNotifications}
                            onGoConfig={openModeConfig}
                          />
                        </React.Suspense>
                      )}

                      {tab.id === "config" && (
                        <React.Suspense fallback={<TabLoadingSkeleton />}>
                          <LazyConfigTab
                            project={selectedProject}
                            values={formValues}
                            inspection={inspection}
                            status={status}
                            inspecting={inspecting}
                            busyAction={busyAction}
                            dirty={isFormDirty}
                            relayTokenRef={(input) => {
                              relayTokenInput.current = input;
                              if (input && focusTokenOnMount.current) {
                                focusTokenOnMount.current = false;
                                focusRelayToken(input);
                              }
                            }}
                            nativePickerSupported={nativePickerSupported}
                            platform={session.platform}
                            onChange={handleFormPatch}
                            onPresetChange={handlePresetChange}
                            onConvertMode={(mode) => void handleConvertMode(mode)}
                            onInspect={() => void loadProjectContext(selectedProject, revealSecrets, false)}
                            onSaveOnly={() => void handleSaveConfigOnly()}
                            onDiscard={handleDiscardConfig}
                            onApplyAndStart={(event) => {
                              event.preventDefault();
                              void executeStart(isRunning);
                            }}
                            onOpenApprovals={() => focusTab("approvals")}
                            onRemoveProject={() => handleRemoveProject(selectedProject)}
                          />
                        </React.Suspense>
                      )}

                      {tab.id === "audit" &&
                        (auditDisabled ? (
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
                          <React.Suspense fallback={<TabLoadingSkeleton />}>
                            <LazyAuditTab
                              entries={auditEntries}
                              stats={auditStats}
                              loading={loadingAudit}
                              livePolling={liveAuditPolling}
                              onTogglePolling={() => setLiveAuditPolling((prev) => !prev)}
                              onRefresh={() => void refreshAuditOnly(false)}
                            />
                          </React.Suspense>
                        ))}
                    </PanelErrorBoundary>
                  )}
                </div>
              );
            })}
          </>
        )}
      </main>

      {/* Fixed viewport floating toast stack (never shifts sidebar or page layout) */}
      <ToastViewport
        toasts={toasts}
        onDismiss={dismissToast}
        onPause={pauseToast}
        onResume={resumeToast}
      />

      {/* Native <dialog> Command Palette (⌘K / Ctrl+K) */}
      <CommandPalette
        open={commandPaletteOpen}
        onClose={() => setCommandPaletteOpen(false)}
        projects={projects}
        selectedProject={selectedProject}
        activeTab={activeTab}
        isRunning={isRunning}
        canStart={Boolean(isProjectReady && !isRunning && !isLegacyBridge && !cannotRestartSelectedInStudio && !needsRelay && busyAction === null)}
        canStop={Boolean(isProjectReady && (isRunning || isLegacyBridge) && busyAction === null)}
        canRotate={Boolean(isProjectReady && isRunning && !isLegacyBridge && busyAction === null)}
        quickCopyUrl={quickCopyUrl}
        resolvedTheme={resolvedTheme}
        onSelectProject={(id) => {
          setSelectedProjectId(id);
          if (approvalNotifications.pendingCounts?.[id]) setActiveTab("approvals");
        }}
        onSelectTab={setActiveTab}
        onStartProject={() => void executeStart(false)}
        onStopProject={() => void handleStop()}
        onRotateKey={() => void handleRotate()}
        onOpenAddWizard={() => setAddWizardOpen(true)}
        onOpenMultiExport={() => setMultiExportOpen(true)}
        onToggleTheme={toggleTheme}
        onSignOut={() => void handleSignOut()}
      />

      {/* Lazy-loaded Modals */}
      {addWizardOpen && (
        <React.Suspense fallback={null}>
          <LazyAddProjectWizardModal
            open={addWizardOpen}
            suggestedPort={suggestedNextPort}
            nativePickerSupported={nativePickerSupported}
            platform={session.platform}
            trustedRelayBaseUrl={session.trustedRelayBaseUrl}
            onClose={() => setAddWizardOpen(false)}
            onCreated={handleProjectCreated}
          />
        </React.Suspense>
      )}

      {multiExportOpen && (
        <React.Suspense fallback={null}>
          <LazyMultiExportModal
            open={multiExportOpen}
            projects={projects}
            onClose={() => setMultiExportOpen(false)}
          />
        </React.Suspense>
      )}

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
              loading={removingProject}
              onClick={() => void confirmRemoveProject()}
            >
              {!removingProject && <Trash2 className="size-3.5" aria-hidden="true" />}
              {removingProject ? "正在移除…" : "确认移除"}
            </Button>
          </>
        }
      >
        {projectToRemove && (
          <div className="space-y-3 text-xs">
            <div className="space-y-2 rounded-lg border border-border bg-secondary/40 p-3">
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
