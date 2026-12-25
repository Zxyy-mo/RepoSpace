import * as React from "react";
import { Bot, Inbox, SlidersHorizontal } from "lucide-react";
import type {
  HandoffDecision,
  HandoffStatus,
  HandoffTask,
  StudioNotice,
  StudioProject,
  UnmanagedQueuedTask
} from "@/lib/api";
import type { WorkspaceSettings } from "@/lib/workspace";
import { useApprovalAlerts, useHandoff, type HandoffController } from "@/lib/handoff";
import { ApprovalCenter, kindMeta, providerLabel } from "@/components/ApprovalCenter";
import { EmptyState } from "@/components/Brand";
import { cn } from "@/lib/utils";
import { Alert, Badge, Button, Select, StatusDot } from "@/components/ui";

export type WorkspaceTasksProps = {
  projects: StudioProject[];
  settings: WorkspaceSettings;
  running: boolean;
  onProjects: () => void;
};

function ProjectHandoffSync({
  projectId,
  enabled,
  onSync,
  onRemove
}: {
  projectId: string;
  enabled: boolean;
  onSync: (projectId: string, controller: HandoffController) => void;
  onRemove: (projectId: string) => void;
}) {
  const controller = useHandoff(projectId, enabled);
  const controllerRef = React.useRef(controller);
  controllerRef.current = controller;
  const onSyncRef = React.useRef(onSync);
  onSyncRef.current = onSync;
  const onRemoveRef = React.useRef(onRemove);
  onRemoveRef.current = onRemove;

  React.useEffect(() => {
    onSyncRef.current(projectId, {
      state: controller.state,
      error: controller.error,
      busy: controller.busy,
      decide: (taskId, id, decision) => controllerRef.current.decide(taskId, id, decision),
      cancel: (taskId) => controllerRef.current.cancel(taskId),
      setPolicy: (policy) => controllerRef.current.setPolicy(policy)
    });
  }, [projectId, controller.state, controller.error, controller.busy]);

  React.useEffect(() => {
    return () => {
      onRemoveRef.current(projectId);
    };
  }, [projectId]);

  return null;
}

const EMPTY_CONTROLLER: HandoffController = {
  state: undefined,
  error: "",
  busy: false,
  decide: () => Promise.resolve(false),
  cancel: () => Promise.resolve(false),
  setPolicy: () => Promise.resolve(false)
};

function sortByTimestamp(a?: string, b?: string): number {
  const ta = a ? Date.parse(a) : 0;
  const tb = b ? Date.parse(b) : 0;
  return (Number.isFinite(ta) ? ta : 0) - (Number.isFinite(tb) ? tb : 0);
}

export function WorkspaceTasks({
  projects,
  settings,
  running,
  onProjects
}: WorkspaceTasksProps) {
  const [selectedProjectId, setSelectedProjectId] = React.useState<"all" | string>("all");
  const [controllers, setControllers] = React.useState<Record<string, HandoffController>>({});

  const handoffProjects = React.useMemo(() => {
    const memberMap = new Map(settings.members.map((member) => [member.id, member]));
    return projects.filter((project) => {
      const member = memberMap.get(project.id);
      if (!member?.enabled || !member.channels.some(c => settings.channels.includes(c))) return false;
      return member.agents.some((agentId) => Boolean(settings.agentPaths[agentId]?.trim()));
    });
  }, [projects, settings]);

  React.useEffect(() => {
    if (
      selectedProjectId !== "all" &&
      !handoffProjects.some((project) => project.id === selectedProjectId)
    ) {
      setSelectedProjectId("all");
    }
  }, [handoffProjects, selectedProjectId]);

  const handleSync = React.useCallback((projectId: string, controller: HandoffController) => {
    setControllers((prev) => {
      const current = prev[projectId];
      if (
        current &&
        current.state === controller.state &&
        current.error === controller.error &&
        current.busy === controller.busy
      ) {
        return prev;
      }
      return { ...prev, [projectId]: controller };
    });
  }, []);

  const handleRemove = React.useCallback((projectId: string) => {
    setControllers((prev) => {
      if (!(projectId in prev)) return prev;
      const next = { ...prev };
      delete next[projectId];
      return next;
    });
  }, []);

  const controllersRef = React.useRef(controllers);
  controllersRef.current = controllers;

  const projectStats = React.useMemo(() => {
    let totalPending = 0;
    let totalActive = 0;
    let onlineCount = 0;
    const byId: Record<string, { pending: number; active: number; online: boolean; hasError: boolean }> = {};

    for (const project of handoffProjects) {
      const ctrl = controllers[project.id];
      const tasks = ctrl?.state?.tasks ?? [];
      const pending = tasks.filter((task) => Boolean(task.permission)).length;
      const active = tasks.filter(
        (task) => !task.permission && (task.status === "queued" || task.status === "running")
      ).length;
      const online = Boolean(ctrl?.state?.online);
      totalPending += pending;
      totalActive += active;
      if (online) onlineCount += 1;
      byId[project.id] = { pending, active, online, hasError: Boolean(ctrl?.error) };
    }

    return { totalPending, totalActive, onlineCount, byId };
  }, [handoffProjects, controllers]);

  // Single alert feed across all handoff-enabled projects to prevent duplicate OS prompts.
  const allPendingNotices = React.useMemo<StudioNotice[]>(() => {
    const notices: StudioNotice[] = [];
    for (const project of handoffProjects) {
      const tasks = controllers[project.id]?.state?.tasks ?? [];
      for (const task of tasks) {
        if (!task.permission) continue;
        notices.push({
          key: `${project.id}:${task.permission.id}`,
          projectId: project.id,
          body: `${project.name} · ${providerLabel(task.providerId)} 等待批准${kindMeta(task.permission.kind).label}`
        });
      }
    }
    return notices;
  }, [handoffProjects, controllers]);

  const notifications = useApprovalAlerts(allPendingNotices, (projectId) => {
    if (handoffProjects.some((project) => project.id === projectId)) {
      setSelectedProjectId(projectId);
    }
  });

  const aggregated = React.useMemo(() => {
    const prefixProject = handoffProjects.length > 1;
    const loadedStates: HandoffStatus[] = [];
    const pendingTasks: HandoffTask[] = [];
    const otherTasks: HandoffTask[] = [];
    const unmanagedQueued: UnmanagedQueuedTask[] = [];
    const errors: string[] = [];
    const permissionOwner = new Map<string, string>();
    const taskOwner = new Map<string, string>();
    let busy = false;

    for (const project of handoffProjects) {
      const ctrl = controllers[project.id];
      if (!ctrl) continue;
      if (ctrl.busy) busy = true;
      if (ctrl.error) errors.push(`${project.name}：${ctrl.error}`);
      const st = ctrl.state;
      if (!st) continue;
      loadedStates.push(st);

      for (const task of st.tasks) {
        taskOwner.set(task.taskId, project.id);
        if (task.permission) permissionOwner.set(`${task.taskId}::${task.permission.id}`, project.id);
        if (task.grantId) permissionOwner.set(`${task.taskId}::${task.grantId}`, project.id);
        const labeledTask: HandoffTask = prefixProject
          ? { ...task, title: `[${project.name}] ${task.title}` }
          : task;
        if (task.permission) pendingTasks.push(labeledTask);
        else otherTasks.push(labeledTask);
      }

      for (const item of st.unmanagedQueued ?? []) {
        taskOwner.set(item.taskId, project.id);
        unmanagedQueued.push(
          prefixProject ? { ...item, title: `[${project.name}] ${item.title}` } : item
        );
      }
    }

    pendingTasks.sort((a, b) =>
      sortByTimestamp(a.permission?.requestedAt ?? a.createdAt, b.permission?.requestedAt ?? b.createdAt)
    );
    otherTasks.sort((a, b) => sortByTimestamp(b.createdAt, a.createdAt));

    const allAutoAllow =
      loadedStates.length > 0 && loadedStates.every((st) => st.policy.autoAllowWorkspaceEdits);

    const state: HandoffStatus | undefined =
      loadedStates.length === 0
        ? undefined
        : {
            online: loadedStates.some((st) => st.online),
            legacyBackend: loadedStates.every((st) => Boolean(st.legacyBackend)),
            policy: { autoAllowWorkspaceEdits: allAutoAllow },
            tasks: [...pendingTasks, ...otherTasks],
            unmanagedQueued
          };

    return {
      state,
      error: errors.join("；"),
      busy,
      permissionOwner,
      taskOwner
    };
  }, [handoffProjects, controllers]);

  const ownerMapsRef = React.useRef({
    permissionOwner: aggregated.permissionOwner,
    taskOwner: aggregated.taskOwner
  });
  ownerMapsRef.current = {
    permissionOwner: aggregated.permissionOwner,
    taskOwner: aggregated.taskOwner
  };


  const aggregatedController = React.useMemo<HandoffController>(
    () => ({
      state: aggregated.state,
      error: aggregated.error,
      busy: aggregated.busy,
      decide: async (taskId: string, id: string, decision: HandoffDecision) => {
        const ownerId =
          ownerMapsRef.current.permissionOwner.get(`${taskId}::${id}`) ??
          ownerMapsRef.current.taskOwner.get(taskId);
        if (!ownerId) return false;
        const target = controllersRef.current[ownerId];
        return target ? target.decide(taskId, id, decision) : false;
      },
      cancel: async (taskId: string) => {
        const ownerId = ownerMapsRef.current.taskOwner.get(taskId);
        if (!ownerId) return false;
        const target = controllersRef.current[ownerId];
        return target ? target.cancel(taskId) : false;
      },
      setPolicy: () => Promise.resolve(false)
    }),
    [aggregated.state, aggregated.error, aggregated.busy]
  );

  const selectedProject =
    selectedProjectId === "all"
      ? undefined
      : handoffProjects.find((project) => project.id === selectedProjectId);

  const activeController =
    selectedProjectId === "all"
      ? aggregatedController
      : (controllers[selectedProjectId] ?? EMPTY_CONTROLLER);

  return (
    <div className="space-y-5">
      {/* Headless per-project polling bridges */}
      {handoffProjects.map((project) => (
        <ProjectHandoffSync
          key={project.id}
          projectId={project.id}
          enabled={running}
          onSync={handleSync}
          onRemove={handleRemove}
        />
      ))}

      {/* Unified header & project filter bar */}
      <section className="studio-panel space-y-3 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-semibold tracking-tight text-foreground">任务中心</h2>
              {handoffProjects.length > 0 && (
                <>
                  <Badge variant={projectStats.totalPending > 0 ? "warning" : "outline"} className="tabular-nums">
                    {projectStats.totalPending} 待审批
                  </Badge>
                  <Badge variant={projectStats.totalActive > 0 ? "info" : "outline"} className="tabular-nums">
                    {projectStats.totalActive} 进行中
                  </Badge>
                  {running && (
                    <Badge variant={projectStats.onlineCount > 0 ? "success" : "outline"} className="tabular-nums">
                      <StatusDot
                        tone={projectStats.onlineCount > 0 ? "success" : "warning"}
                        pulse={projectStats.onlineCount > 0}
                      />
                      {projectStats.onlineCount}/{handoffProjects.length} 在线
                    </Badge>
                  )}
                </>
              )}
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              按项目查看本地 Agent 的任务和审批请求。
            </p>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {handoffProjects.length > 0 && (
              <Select
                aria-label="按项目筛选任务"
                controlSize="sm"
                wrapperClassName="w-auto min-w-[168px] max-w-64"
                value={selectedProjectId}
                onChange={(event) => setSelectedProjectId(event.target.value)}
              >
                <option value="all">
                  全部项目（{projectStats.totalPending} 待审批）
                </option>
                {handoffProjects.map((project) => {
                  const st = projectStats.byId[project.id];
                  const suffix =
                    st && st.pending > 0
                      ? ` · ${st.pending} 待审批`
                      : st && st.active > 0
                        ? ` · ${st.active} 进行中`
                        : "";
                  return (
                    <option key={project.id} value={project.id}>
                      {project.name}
                      {suffix}
                    </option>
                  );
                })}
              </Select>
            )}
            <Button variant="outline" size="sm" onClick={onProjects}>
              <SlidersHorizontal className="size-3.5" aria-hidden="true" />
              项目权限
            </Button>
          </div>
        </div>

        {handoffProjects.length > 1 && (
          <div
            role="group"
            aria-label="快速切换项目"
            className="flex flex-wrap items-center gap-1.5 border-t border-border pt-3"
          >
            <button
              type="button"
              aria-pressed={selectedProjectId === "all"}
              onClick={() => setSelectedProjectId("all")}
              className={cn(
                "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-colors",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                selectedProjectId === "all"
                  ? "border-brand bg-brand-soft text-foreground"
                  : "border-border bg-card text-muted-foreground hover:text-foreground"
              )}
            >
              全部项目
              <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                {projectStats.totalPending}
              </span>
            </button>
            {handoffProjects.map((project) => {
              const st = projectStats.byId[project.id];
              const active = selectedProjectId === project.id;
              return (
                <button
                  key={project.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setSelectedProjectId(project.id)}
                  className={cn(
                    "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-colors",
                    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    active
                      ? "border-brand bg-brand-soft text-foreground"
                      : "border-border bg-card text-muted-foreground hover:text-foreground"
                  )}
                >
                  <StatusDot
                    tone={
                      !running
                        ? "neutral"
                        : st?.hasError
                          ? "danger"
                          : st?.online
                            ? "success"
                            : "warning"
                    }
                  />
                  <span className="max-w-40 truncate">{project.name}</span>
                  {(st?.pending ?? 0) > 0 && (
                    <span className="rounded-full bg-status-warning/20 px-1.5 font-mono text-[11px] font-semibold tabular-nums text-status-warning">
                      {st.pending}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </section>

      {handoffProjects.length === 0 ? (
        <EmptyState
          icon={Inbox}
          headingLevel="h3"
          title="尚未启用本地 Agent"
          action={
            <Button variant="outline" size="sm" onClick={onProjects}>
              <Bot className="size-3.5" aria-hidden="true" />
              前往项目配置
            </Button>
          }
        >
          在项目管理中开启项目，选择允许委派的 Agent。应用设置后，任务会显示在这里。
        </EmptyState>
      ) : (
        <>
          {selectedProjectId === "all" && handoffProjects.length > 1 && running && (
            <Alert variant="info">
              自动审批按项目设置。请先选择一个项目，再调整该项目的自动编辑权限。
            </Alert>
          )}
          <div className="[&>.studio-width]:max-w-none [&>.studio-width]:px-0 [&>.studio-page]:py-0">
            <ApprovalCenter
              shared
              showPolicy={!!selectedProject || handoffProjects.length === 1}
              handoff={selectedProjectId === "all" && handoffProjects.length === 1 ? controllers[handoffProjects[0].id] ?? EMPTY_CONTROLLER : activeController}
              clientPreset={selectedProject?.clientPreset}
              configured={true}
              running={running}
              notifications={notifications}
              onGoConfig={onProjects}
            />
          </div>
        </>
      )}
    </div>
  );
}
