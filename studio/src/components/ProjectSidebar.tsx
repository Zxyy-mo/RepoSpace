import * as React from "react";
import { FolderOutput, Lock, LogOut, Moon, PanelLeft, Plus, Search, Sun, Trash2, X } from "lucide-react";
import type { StudioProject } from "@/lib/api";
import { isCliManagedProject, projectModeSummaryLabel, safetyShortLabel } from "@/lib/presets";
import type { ResolvedTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { Brand } from "./Brand";
import { Button, StatusDot } from "./ui";

export function ProjectSidebar({
  projects,
  pendingCounts,
  selectedId,
  studioPort,
  version,
  resolvedTheme,
  onSelect,
  onOpenAddWizard,
  onOpenMultiExport,
  onOpenCommandPalette,
  onRemoveProject,
  onToggleTheme,
  onSignOut
}: {
  projects: StudioProject[];
  pendingCounts: Record<string, number>;
  selectedId: string | null;
  studioPort: number;
  version: string;
  resolvedTheme: ResolvedTheme;
  onSelect: (id: string) => void;
  onOpenAddWizard: () => void;
  onOpenMultiExport: () => void;
  onOpenCommandPalette: () => void;
  onRemoveProject: (project: StudioProject) => void;
  onToggleTheme: () => void;
  onSignOut: () => void;
}) {
  const runningCount = projects.filter((item) => item.status.running).length;
  const pendingCount = projects.reduce((sum, p) => sum + (p.status.running ? (pendingCounts[p.id] ?? 0) : 0), 0);
  const firstPendingProject = projects.find((p) => p.status.running && (pendingCounts[p.id] ?? 0) > 0);
  const themeToggleLabel = resolvedTheme === "dark" ? "切换为浅色主题" : "切换为深色主题";

  const [drawerOpen, setDrawerOpen] = React.useState(false);
  const [filter, setFilter] = React.useState("");
  const drawerRef = React.useRef<HTMLDialogElement>(null);

  React.useEffect(() => {
    const dialog = drawerRef.current;
    if (!dialog) return;
    if (drawerOpen && !dialog.open) {
      dialog.showModal();
    } else if (!drawerOpen && dialog.open) {
      dialog.close();
    }
  }, [drawerOpen]);

  // Close mobile drawer automatically when resizing into desktop layout.
  React.useEffect(() => {
    const media = window.matchMedia("(min-width: 64rem)");
    const onChange = (event: MediaQueryListEvent) => {
      if (event.matches) setDrawerOpen(false);
    };
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);

  const filteredProjects = React.useMemo(() => {
    const needle = filter.trim().toLowerCase();
    if (!needle) return projects;
    return projects.filter(
      (project) =>
        project.name.toLowerCase().includes(needle) ||
        project.projectRoot.toLowerCase().includes(needle) ||
        String(project.port).includes(needle)
    );
  }, [projects, filter]);

  const controls = (
    <div className="flex items-center gap-0.5">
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
      className="inline-flex min-w-0 items-center gap-1.5 font-mono text-xs text-muted-foreground"
      title="Studio 仅监听本机回环地址"
    >
      <Lock className="size-3.5 shrink-0 text-brand" aria-hidden="true" />
      <span className="truncate">127.0.0.1:{studioPort}</span>
    </span>
  );

  if (!projects.length) {
    return (
      <header className="flex h-16 shrink-0 items-center justify-between px-5 sm:h-18 sm:px-8">
        <div className="flex items-center gap-2.5">
          <Brand />
          <span className="hidden rounded-sm bg-secondary px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground sm:inline">
            v{version}
          </span>
        </div>
        <div className="flex items-center gap-3 sm:gap-4">
          <div className="hidden border-r border-border pr-4 sm:flex">{address}</div>
          {controls}
        </div>
      </header>
    );
  }

  function renderProjectList(onAfterSelect?: () => void) {
    return (
      <>
        <div className="shrink-0 space-y-2 px-3 pb-2">
          <div className="flex items-center gap-1.5">
            <Button
              variant="outline"
              size="sm"
              aria-label="新增授权项目"
              onClick={() => {
                onAfterSelect?.();
                onOpenAddWizard();
              }}
              className="flex-1 justify-center"
            >
              <Plus className="size-4" aria-hidden="true" />
              新增项目
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="快速跳转与命令面板（⌘K / Ctrl+K）"
              title="快速跳转（⌘K / Ctrl+K）"
              onClick={() => {
                onAfterSelect?.();
                onOpenCommandPalette();
              }}
              className="h-9 w-9 shrink-0 border border-border bg-card/70 text-muted-foreground hover:text-foreground"
            >
              <Search className="size-3.5" aria-hidden="true" />
            </Button>
          </div>

          {projects.length >= 4 && (
            <div className="relative flex items-center">
              <Search
                className="pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground"
                aria-hidden="true"
              />
              <input
                type="search"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="筛选项目…"
                aria-label="筛选本地项目"
                className="h-8 w-full rounded-md border border-border bg-card/85 pl-8 pr-7 text-xs text-foreground placeholder:text-muted-foreground/75 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
              {filter && (
                <button
                  type="button"
                  aria-label="清空项目筛选"
                  onClick={() => setFilter("")}
                  className="absolute right-1.5 inline-flex size-5 cursor-pointer items-center justify-center rounded text-muted-foreground hover:text-foreground"
                >
                  <X className="size-3" aria-hidden="true" />
                </button>
              )}
            </div>
          )}
        </div>

        <div className="flex h-9 shrink-0 items-center justify-between px-4">
          <h2 className="flex min-w-0 items-center gap-2 text-xs font-medium text-muted-foreground">
            <span>
              我的项目 <span className="font-mono tabular-nums">{projects.length}</span>
            </span>
            {pendingCount > 0 && firstPendingProject && (
              <button
                type="button"
                onClick={() => {
                  onAfterSelect?.();
                  onSelect(firstPendingProject.id);
                }}
                className="cursor-pointer rounded px-1 font-medium text-status-danger underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {pendingCount} 项待审批
              </button>
            )}
          </h2>
          {runningCount > 0 && (
            <span className="inline-flex items-center gap-1 font-mono text-[11px] tabular-nums text-muted-foreground">
              <StatusDot tone="success" />
              {runningCount}
            </span>
          )}
        </div>

        <nav
          aria-label="已配置的本地项目"
          className="scroll-area min-h-0 flex-1 overflow-y-auto px-3 pb-3"
        >
          {filteredProjects.length === 0 ? (
            <p className="px-2 py-6 text-center text-xs text-muted-foreground">未找到匹配的项目</p>
          ) : (
            <ul className="space-y-1">
              {filteredProjects.map((project) => {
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
                        onAfterSelect?.();
                        onSelect(project.id);
                      }}
                      aria-current={active ? "page" : undefined}
                      title={project.projectRoot}
                      className={cn(
                        "relative flex w-full min-w-0 cursor-pointer flex-col gap-1 rounded-xl px-3 py-2.5 text-left transition-colors duration-[var(--dur-fast)]",
                        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        isCliVisual
                          ? "cli-sidebar-item"
                          : active
                            ? "border border-border bg-card shadow-xs before:absolute before:inset-y-2.5 before:left-0 before:w-[3px] before:rounded-r-full before:bg-brand"
                            : "border border-transparent [@media(hover:hover)]:hover:bg-hover"
                      )}
                    >
                      <span className="flex w-full min-w-0 items-center gap-2 [@media(hover:none)]:pr-7">
                        <StatusDot
                          tone={projectPending > 0 ? "danger" : running ? "success" : "neutral"}
                          pulse={running && projectPending === 0}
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
                          <span className="rounded-full bg-status-danger px-1.5 font-mono text-[11px] font-semibold text-white">
                            {projectPending}
                            <span className="sr-only"> 项待审批</span>
                          </span>
                        )}
                        <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground transition-opacity duration-[var(--dur-instant)] [@media(hover:hover)]:group-hover:opacity-0 [@media(hover:hover)]:group-focus-within:opacity-0">
                          :{project.port}
                        </span>
                      </span>
                      <span className="flex w-full min-w-0 items-center gap-2 pl-3.5 text-xs text-muted-foreground">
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

                    {/* Clean top-right remove button — never overlaps the second text row */}
                    <button
                      type="button"
                      aria-label={`从工作台移除 ${project.name}`}
                      title="从工作台移除（不删除项目文件）"
                      onClick={(event) => {
                        event.stopPropagation();
                        onAfterSelect?.();
                        onRemoveProject(project);
                      }}
                      className={cn(
                        "touch-target absolute right-2 top-2 inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-[opacity,background-color,color] duration-[var(--dur-instant)]",
                        "[@media(hover:hover)]:hover:bg-hover [@media(hover:hover)]:hover:text-destructive",
                        "focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        "[@media(hover:none)]:opacity-75 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:group-focus-within:opacity-100"
                      )}
                    >
                      <Trash2 className="size-3.5" aria-hidden="true" />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </nav>

        <div className="shrink-0 space-y-2 border-t border-border p-3">
          <Button
            variant="ghost"
            size="sm"
            className="w-full justify-between px-2 text-muted-foreground hover:text-foreground"
            onClick={() => {
              onAfterSelect?.();
              onOpenMultiExport();
            }}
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
      </>
    );
  }

  return (
    <>
      {/* Mobile compact sticky top navigation bar (zero layout push; keeps theme & lock accessible) */}
      <div className="flex h-14 shrink-0 items-center gap-2 border-b border-border bg-sidebar px-3 lg:hidden">
        <Button
          variant="ghost"
          size="icon-sm"
          className="relative"
          aria-label={`打开项目列表，共 ${projects.length} 个项目`}
          aria-expanded={drawerOpen}
          onClick={() => setDrawerOpen(true)}
        >
          <PanelLeft className="size-5" aria-hidden="true" />
          {pendingCount > 0 && (
            <span
              aria-hidden="true"
              className="absolute right-1 top-1 size-2 rounded-full bg-status-danger ring-2 ring-sidebar"
            />
          )}
        </Button>

        <Brand size="sm" />

        <div className="ml-auto flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon-sm"
            className="text-muted-foreground hover:text-foreground"
            onClick={onOpenCommandPalette}
            aria-label="快速跳转"
          >
            <Search className="size-4" aria-hidden="true" />
          </Button>
          <Button
            variant="outline"
            size="icon-sm"
            onClick={onOpenAddWizard}
            aria-label="新增授权项目"
          >
            <Plus className="size-4" aria-hidden="true" />
          </Button>
          {controls}
        </div>
      </div>

      {/* Mobile slide-over native <dialog> drawer */}
      <dialog
        ref={drawerRef}
        aria-label="项目工作台导航抽屉"
        onClose={() => setDrawerOpen(false)}
        onClick={(event) => {
          if (event.target === drawerRef.current) {
            drawerRef.current.close();
          }
        }}
        className="studio-drawer lg:hidden"
      >
        <div className="flex h-14 shrink-0 items-center justify-between border-b border-border px-4">
          <div className="flex items-center gap-2">
            <Brand size="sm" />
            <span className="font-mono text-xs text-muted-foreground">v{version}</span>
          </div>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="关闭项目导航"
            onClick={() => setDrawerOpen(false)}
          >
            <X className="size-4" aria-hidden="true" />
          </Button>
        </div>
        <div className="flex min-h-0 flex-1 flex-col pt-3">
          {renderProjectList(() => setDrawerOpen(false))}
        </div>
      </dialog>

      {/* Desktop persistent recessed sidebar rail */}
      <aside
        aria-label="项目工作台导航"
        className="hidden h-full min-h-0 w-full min-w-0 flex-col border-r border-border bg-sidebar lg:flex"
      >
        <div className="flex h-15 shrink-0 items-center justify-between gap-2 px-4">
          <Brand size="sm" />
          <span className="rounded-sm bg-card/80 px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground ring-1 ring-border">
            v{version}
          </span>
        </div>
        {renderProjectList()}
      </aside>
    </>
  );
}
