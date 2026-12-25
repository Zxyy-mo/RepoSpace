import * as React from "react";
import { FolderOutput, Lock, LogOut, Moon, Plus, PanelLeft, Sun, Trash2 } from "lucide-react";
import type { StudioProject } from "@/lib/api";
import { isCliManagedProject, projectModeSummaryLabel, safetyShortLabel } from "@/lib/presets";
import type { ResolvedTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { Brand } from "./Brand";
import { Button, StatusDot } from "./ui";

export function ProjectSidebar({
  projects,
  notifications,
  pendingCounts,
  selectedId,
  studioPort,
  version,
  resolvedTheme,
  onSelect,
  onOpenAddWizard,
  onOpenMultiExport,
  onRemoveProject,
  onToggleTheme,
  onSignOut
}: {
  projects: StudioProject[];
  notifications: React.ReactNode;
  pendingCounts: Record<string, number>;
  selectedId: string | null;
  studioPort: number;
  version: string;
  resolvedTheme: ResolvedTheme;
  onSelect: (id: string) => void;
  onOpenAddWizard: () => void;
  onOpenMultiExport: () => void;
  onRemoveProject: (project: StudioProject) => void;
  onToggleTheme: () => void;
  onSignOut: () => void;
}) {
  const runningCount = projects.filter((item) => item.status.running).length;
  const pendingCount = projects.reduce((sum, p) => sum + (p.status.running ? (pendingCounts[p.id] ?? 0) : 0), 0);
  const firstPendingProject = projects.find((p) => p.status.running && (pendingCounts[p.id] ?? 0) > 0);
  const themeToggleLabel = resolvedTheme === "dark" ? "切换为浅色主题" : "切换为深色主题";

  const [expanded, setExpanded] = React.useState(false);
  const controls = (
    <div className="flex items-center gap-1">
      <Button
        variant="ghost"
        size="icon-sm"
        className="text-muted-foreground hover:text-foreground"
        onClick={onToggleTheme}
        aria-label={themeToggleLabel}
        title={themeToggleLabel}
      >
        {resolvedTheme === "dark" ? (
          <Sun className="size-4" aria-hidden="true" />
        ) : (
          <Moon className="size-4" aria-hidden="true" />
        )}
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        className="text-muted-foreground hover:text-foreground"
        onClick={onSignOut}
        aria-label="锁定控制面板"
        title="锁定控制面板"
      >
        <LogOut className="size-4" aria-hidden="true" />
      </Button>
    </div>
  );
  const address = (
    <span
      className="inline-flex min-w-0 items-center gap-2 font-mono text-xs text-muted-foreground"
      title="Studio 仅监听本机回环地址"
    >
      <Lock className="size-4 shrink-0" aria-hidden="true" />
      <span className="truncate">127.0.0.1:{studioPort}</span>
    </span>
  );
  const brand = (
    <div className="flex items-center gap-3">
      <Brand />
      <span className="hidden font-mono text-xs text-muted-foreground sm:inline">v{version}</span>
    </div>
  );

  if (!projects.length) {
    return (
      <>
        <header className="flex h-16 shrink-0 items-center justify-between px-5 sm:h-20 sm:px-9">
          {brand}
          <div className="flex items-center gap-4">
            <div className="hidden border-r pr-5 sm:flex">{address}</div>
            {controls}
          </div>
        </header>
        {notifications}
      </>
    );
  }

  return (
    <aside
      aria-label="项目工作台导航"
      className="flex w-full min-w-0 flex-col border-b border-border bg-sidebar lg:h-full lg:min-h-0 lg:border-b-0 lg:border-r"
    >
      <div className="flex h-15 shrink-0 items-center gap-3 px-4 lg:h-19 lg:px-5">
        <Button
          variant="ghost"
          size="icon"
          className="lg:hidden"
          aria-label={`项目列表，共 ${projects.length} 个项目`}
          aria-expanded={expanded}
          aria-controls="studio-project-navigation"
          onClick={() => setExpanded(!expanded)}
        >
          <PanelLeft className="size-5" aria-hidden="true" />
        </Button>
        {brand}
        <div className="ml-auto lg:hidden">
          <Button size="icon" variant="outline" onClick={onOpenAddWizard} aria-label="新增授权项目">
            <Plus className="size-4" aria-hidden="true" />
          </Button>
        </div>
      </div>
      <div
        id="studio-project-navigation"
        className={cn("min-h-0 flex-1 flex-col lg:flex", expanded ? "flex" : "hidden")}
      >
        <div className="hidden shrink-0 px-3 pb-2 lg:block">
          <Button variant="outline" size="sm" aria-label="新增授权项目" onClick={onOpenAddWizard} className="w-full">
            <Plus className="size-4" aria-hidden="true" />
            新增项目
          </Button>
        </div>
        <div className="flex h-11 shrink-0 items-center justify-between pl-5 pr-3">
          <h2 className="flex min-w-0 items-center gap-2 text-xs font-medium text-muted-foreground">
            <span>
              我的项目 <span className="font-mono tabular-nums">{projects.length}</span>
            </span>
            {pendingCount > 0 && firstPendingProject && (
              <button
                type="button"
                onClick={() => {
                  setExpanded(false);
                  onSelect(firstPendingProject.id);
                }}
                className="cursor-pointer rounded px-1 text-status-danger underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {pendingCount} 项待审批
              </button>
            )}
          </h2>
        </div>

        <nav
          aria-label="已配置的本地项目"
          className="scroll-area min-h-0 flex-1 overflow-y-auto px-3 pb-3 max-lg:max-h-60"
        >
          <ul className="space-y-1">
            {projects.map((project) => {
              const active = project.id === selectedId;
              const running = Boolean(project.status.running);
              const projectPending = running ? (pendingCounts[project.id] ?? 0) : 0;
              const isCliVisual = isCliManagedProject(project);
              const displaySafety = running ? (project.status.safetyMode ?? project.safetyMode) : project.safetyMode;
              const displayMode = projectModeSummaryLabel(project, project.status);
              return (
                <li key={project.id} className="group relative">
                  <button
                    type="button"
                    onClick={() => {
                      setExpanded(false);
                      onSelect(project.id);
                    }}
                    aria-current={active ? "page" : undefined}
                    title={project.projectRoot}
                    className={cn(
                      "relative flex w-full min-w-0 cursor-pointer flex-col gap-1.5 rounded-xl px-3 py-3 text-left transition-colors",
                      "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      isCliVisual
                        ? "cli-sidebar-item"
                        : active
                          ? "border border-border bg-card shadow-xs before:absolute before:inset-y-3 before:left-0 before:w-[3px] before:rounded-r-full before:bg-brand"
                          : "border border-transparent hover:bg-hover"
                    )}
                  >
                    <span className="flex w-full min-w-0 items-center gap-2.5">
                      <StatusDot
                        tone={projectPending > 0 ? "danger" : running ? "success" : "neutral"}
                        className={running && projectPending === 0 ? "ring-[3px] ring-status-success/20" : undefined}
                      />
                      <span
                        className={cn(
                          "min-w-0 flex-1 truncate text-sm text-foreground",
                          active ? "font-semibold" : "font-medium"
                        )}
                      >
                        {project.name}
                      </span>
                      {isCliVisual && (
                        <span
                          className="cli-badge shrink-0"
                          title={
                            project.cliRuntimeOverride ? "当前由 CLI 临时运行（原 Studio 配置未改动）" : "由 CLI 管理"
                          }
                        >
                          CLI
                        </span>
                      )}
                      {projectPending > 0 && (
                        <span className="rounded-full bg-status-danger px-1.5 text-xs font-semibold text-white">
                          {projectPending}
                          <span className="sr-only"> 项待审批</span>
                        </span>
                      )}
                      <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
                        :{project.port}
                      </span>
                    </span>
                    <span className="flex w-full min-w-0 items-center gap-2 pl-4 pr-5 text-xs text-muted-foreground">
                      <span className="min-w-0 flex-1 truncate">
                        {safetyShortLabel(displaySafety)} · {displayMode}
                      </span>
                      {project.auditSummary.denied > 0 && (
                        <span
                          className="shrink-0 tabular-nums text-status-danger"
                          title={
                            "安全审计中有 " +
                            project.auditSummary.denied +
                            " 次工具调用被安全策略拦截，与服务是否运行无关"
                          }
                        >
                          拦截 {project.auditSummary.denied}
                        </span>
                      )}
                    </span>
                    <span className="sr-only">
                      {isCliVisual ? "，CLI 管理" : ""}
                      {running ? "，运行中" : "，已停止"}
                    </span>
                  </button>

                  <button
                    type="button"
                    aria-label={`从工作台移除 ${project.name}`}
                    title="从工作台移除（不删除项目文件）"
                    onClick={(event) => {
                      event.stopPropagation();
                      onRemoveProject(project);
                    }}
                    className={cn(
                      "absolute bottom-1.5 right-2 cursor-pointer rounded p-1 text-muted-foreground transition-opacity hover:bg-hover hover:text-destructive focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(hover:none)]:opacity-100",
                      active ? "opacity-55 hover:opacity-100" : "opacity-0 group-hover:opacity-100"
                    )}
                  >
                    <Trash2 className="size-3" aria-hidden="true" />
                  </button>
                </li>
              );
            })}
          </ul>
        </nav>
      </div>
      {notifications}
      <div className={cn("shrink-0 space-y-2 border-t border-border p-3 lg:block", !expanded && "hidden")}>
        <Button
          variant="ghost"
          size="sm"
          className="w-full justify-between px-2 text-muted-foreground hover:text-foreground"
          onClick={onOpenMultiExport}
        >
          <span className="inline-flex items-center gap-2">
            <FolderOutput className="size-4" aria-hidden="true" />
            多项目联合导出
          </span>
          <span className="inline-flex items-center gap-1.5 font-mono text-xs tabular-nums">
            <StatusDot tone={runningCount > 0 ? "success" : "neutral"} />
            {runningCount} 运行中
          </span>
        </Button>

        <div className="flex items-center justify-between pl-2">
          {address}
          {controls}
        </div>
      </div>
    </aside>
  );
}
