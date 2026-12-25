import * as React from "react";
import {
  ChevronDown,
  FilePenLine,
  FolderOpen,
  History,
  RefreshCw,
  Search,
  ShieldCheck,
  X
} from "lucide-react";
import {
  fetchAuditTail,
  type AuditLogEntry,
  type AuditStats,
  type StudioProject
} from "@/lib/api";
import type { WorkspaceMember, WorkspaceSettings } from "@/lib/workspace";
import { formatBytes } from "@/lib/presets";
import { cn } from "@/lib/utils";
import { EmptyState } from "@/components/Brand";
import { CopyButton } from "@/components/CopyButton";
import { WorkspaceEditHistory } from "@/components/WorkspaceEditHistory";
import {
  Alert,
  Badge,
  Button,
  Input,
  SegmentedControl,
  Select,
  Skeleton,
  StatusDot,
  type SegmentedOption
} from "@/components/ui";

export type WorkspaceAuditProps = {
  projects: StudioProject[];
  settings: WorkspaceSettings;
  running: boolean;
};

type ActionFilter = "all" | "allow" | "deny";
type DetailView = "overview" | "raw";

type ProjectAuditResult = {
  entries: AuditLogEntry[];
  stats?: AuditStats;
  error?: string;
};

type AggregatedAuditItem = {
  key: string;
  projectId: string;
  projectName: string;
  projectRoot: string;
  entry: AuditLogEntry;
  timestampMs: number;
};

const DETAIL_VIEW_OPTIONS: ReadonlyArray<SegmentedOption<DetailView>> = [
  { value: "overview", label: "概览" },
  { value: "raw", label: "原始 JSON" }
];

function entryFingerprint(projectId: string, entry: AuditLogEntry): string {
  return [
    projectId,
    entry.timestamp,
    entry.tool,
    entry.action,
    entry.durationMs ?? "",
    entry.exitCode ?? "",
    entry.stdoutBytes ?? "",
    entry.stderrBytes ?? "",
    JSON.stringify(entry.summary ?? null),
    JSON.stringify(entry.resultSummary ?? null)
  ].join("::");
}

function summarizeRow(entry: AuditLogEntry): string {
  const s = entry.summary ?? {};
  if (typeof s.reason === "string") return s.reason;
  if (typeof s.path === "string") {
    if (typeof s.pattern === "string") return `${s.path} · /${s.pattern}/`;
    return s.path;
  }
  if (Array.isArray(s.paths) && s.paths.length > 0) {
    return `${s.paths.length} 文件: ${s.paths.slice(0, 3).join(", ")}`;
  }
  if (typeof s.command === "string") return s.command;
  if (typeof s.upstreamTool === "string") return `${String(s.server ?? "mcp")}.${s.upstreamTool}`;
  if (typeof s.name === "string") return s.name;
  const keys = Object.keys(s);
  return keys.length === 0 ? "（无参数）" : JSON.stringify(s);
}

function formatShortTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleTimeString([], { hour12: false });
}

function formatFullTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString([], {
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  });
}

function formatDetailValue(value: unknown): string {
  if (value === null) return "null";
  if (value === undefined) return "—";
  if (typeof value === "boolean") return value ? "是 (true)" : "否 (false)";
  if (typeof value === "string" || typeof value === "number") return String(value);
  return JSON.stringify(value);
}

function FilterCountLabel({ text, count, danger = false }: { text: string; count: number; danger?: boolean }) {
  return (
    <>
      {text}
      <span className={cn("font-mono text-xs tabular-nums", danger ? "text-status-danger" : "text-muted-foreground")}>
        {count}
      </span>
    </>
  );
}

export function WorkspaceAudit({
  projects,
  settings,
  running
}: WorkspaceAuditProps) {
  const [projectFilter, setProjectFilter] = React.useState<"all" | string>("all");
  const [actionFilter, setActionFilter] = React.useState<ActionFilter>("all");
  const [toolFilter, setToolFilter] = React.useState<string>("all");
  const [query, setQuery] = React.useState("");
  const [livePolling, setLivePolling] = React.useState(false);
  const [loading, setLoading] = React.useState(false);
  const [resultsByProject, setResultsByProject] = React.useState<Record<string, ProjectAuditResult>>({});
  const [expandedKey, setExpandedKey] = React.useState<string | null>(null);
  const [detailView, setDetailView] = React.useState<DetailView>("overview");
  const [historyPickerId, setHistoryPickerId] = React.useState<string>("");

  const seqRef = React.useRef(0);
  const inFlightRef = React.useRef(false);

  const auditProjects = React.useMemo<Array<{ project: StudioProject; member: WorkspaceMember }>>(() => {
    const memberMap = new Map(settings.members.map((member) => [member.id, member]));
    const list: Array<{ project: StudioProject; member: WorkspaceMember }> = [];
    for (const project of projects) {
      const member = memberMap.get(project.id);
      if (member) list.push({ project, member: { ...member, directEdit: !!(running && member.enabled && member.directEdit && member.channels.some(ch => settings.channels.includes(ch))) } });
    }
    return list;
  }, [projects, settings, running]);

  const publishedKey = React.useMemo(
    () => auditProjects.map(({ project }) => `${project.id}:${project.projectRoot}`).join("|"),
    [auditProjects]
  );

  const publishedRef = React.useRef(auditProjects);
  publishedRef.current = auditProjects;

  React.useEffect(() => {
    if (
      projectFilter !== "all" &&
      !auditProjects.some(({ project }) => project.id === projectFilter)
    ) {
      setProjectFilter("all");
    }
  }, [auditProjects, projectFilter]);

  const directEnabledProjects = React.useMemo(
    () => auditProjects.filter(({ member }) => member.directEdit),
    [auditProjects]
  );
  const nonDirectProjects = React.useMemo(
    () => auditProjects.filter(({ member }) => !member.directEdit),
    [auditProjects]
  );

  React.useEffect(() => {
    if (nonDirectProjects.length === 0) {
      setHistoryPickerId("");
      return;
    }
    if (!historyPickerId || !nonDirectProjects.some(({ project }) => project.id === historyPickerId)) {
      setHistoryPickerId(nonDirectProjects[0].project.id);
    }
  }, [nonDirectProjects, historyPickerId]);

  const fetchAllAudit = React.useCallback(async (isPoll = false) => {
    const list = publishedRef.current;
    if (list.length === 0) {
      setResultsByProject({});
      setLoading(false);
      return;
    }
    if (isPoll && inFlightRef.current) return;
    const seq = ++seqRef.current;
    inFlightRef.current = true;
    setLoading(true);
    try {
      const settled = await Promise.allSettled(
        list.map(({ project }) => fetchAuditTail(project.projectRoot, 100, project.id))
      );
      if (seq !== seqRef.current) return;
      const next: Record<string, ProjectAuditResult> = {};
      settled.forEach((outcome, index) => {
        const project = list[index].project;
        if (outcome.status === "fulfilled") {
          next[project.id] = {
            entries: outcome.value.entries ?? [],
            stats: outcome.value.stats
          };
        } else {
          const reason = outcome.reason;
          next[project.id] = {
            entries: [],
            error: reason instanceof Error ? reason.message : "读取审计日志失败"
          };
        }
      });
      setResultsByProject(next);
    } finally {
      if (seq === seqRef.current) {
        inFlightRef.current = false;
        setLoading(false);
      }
    }
  }, []);

  React.useEffect(() => {
    void fetchAllAudit(false);
    return () => {
      seqRef.current += 1;
      inFlightRef.current = false;
    };
  }, [publishedKey, fetchAllAudit]);

  React.useEffect(() => {
    if (!livePolling || auditProjects.length === 0) return;
    const timer = window.setInterval(() => {
      void fetchAllAudit(true);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [livePolling, auditProjects.length, fetchAllAudit]);

  const allItems = React.useMemo<AggregatedAuditItem[]>(() => {
    const raw: Array<Omit<AggregatedAuditItem, "key"> & { fingerprint: string }> = [];
    for (const { project } of auditProjects) {
      const result = resultsByProject[project.id];
      if (!result) continue;
      for (const entry of result.entries) {
        const parsed = Date.parse(entry.timestamp);
        raw.push({
          projectId: project.id,
          projectName: project.name,
          projectRoot: project.projectRoot,
          entry,
          timestampMs: Number.isFinite(parsed) ? parsed : 0,
          fingerprint: entryFingerprint(project.id, entry)
        });
      }
    }
    raw.sort((a, b) => b.timestampMs - a.timestampMs);
    const counts = new Map<string, number>();
    return raw.map((item) => {
      const occurrence = counts.get(item.fingerprint) ?? 0;
      counts.set(item.fingerprint, occurrence + 1);
      return {
        key: `${item.fingerprint}#${occurrence}`,
        projectId: item.projectId,
        projectName: item.projectName,
        projectRoot: item.projectRoot,
        entry: item.entry,
        timestampMs: item.timestampMs
      };
    });
  }, [auditProjects, resultsByProject]);

  const projectScopedItems = React.useMemo(
    () =>
      projectFilter === "all"
        ? allItems
        : allItems.filter((item) => item.projectId === projectFilter),
    [allItems, projectFilter]
  );

  const uniqueTools = React.useMemo(() => {
    const set = new Set<string>();
    for (const item of projectScopedItems) set.add(item.entry.tool);
    return [...set].sort();
  }, [projectScopedItems]);

  React.useEffect(() => {
    if (toolFilter !== "all" && !uniqueTools.includes(toolFilter)) {
      setToolFilter("all");
    }
  }, [uniqueTools, toolFilter]);

  const scopedStats = React.useMemo<AuditStats>(() => {
    let allowed = 0;
    let denied = 0;
    let durationTotal = 0;
    let durationCount = 0;
    for (const { entry } of projectScopedItems) {
      if (entry.action === "allow") allowed += 1;
      else denied += 1;
      if (typeof entry.durationMs === "number") {
        durationTotal += entry.durationMs;
        durationCount += 1;
      }
    }
    return {
      total: projectScopedItems.length,
      allowed,
      denied,
      avgDurationMs: durationCount > 0 ? Math.round(durationTotal / durationCount) : undefined
    };
  }, [projectScopedItems]);

  const failedProjects = React.useMemo(() => {
    const relevant =
      projectFilter === "all"
        ? auditProjects
        : auditProjects.filter(({ project }) => project.id === projectFilter);
    return relevant
      .map(({ project }) => ({
        project,
        error: resultsByProject[project.id]?.error
      }))
      .filter((item): item is { project: StudioProject; error: string } => Boolean(item.error));
  }, [auditProjects, projectFilter, resultsByProject]);

  const filteredItems = React.useMemo(() => {
    const needle = query.trim().toLowerCase();
    return projectScopedItems.filter(({ projectName, entry }) => {
      if (actionFilter === "allow" && entry.action !== "allow") return false;
      if (actionFilter === "deny" && entry.action === "allow") return false;
      if (toolFilter !== "all" && entry.tool !== toolFilter) return false;
      if (!needle) return true;
      const haystack = `${projectName} ${entry.tool} ${entry.action} ${JSON.stringify(entry.summary ?? {})} ${JSON.stringify(entry.resultSummary ?? {})}`.toLowerCase();
      return haystack.includes(needle);
    });
  }, [projectScopedItems, actionFilter, toolFilter, query]);

  const hasActiveFilters = actionFilter !== "all" || toolFilter !== "all" || Boolean(query.trim());
  const actionOptions: ReadonlyArray<SegmentedOption<ActionFilter>> = [
    { value: "all", label: <FilterCountLabel text="全部" count={scopedStats.total} /> },
    { value: "allow", label: <FilterCountLabel text="允许" count={scopedStats.allowed} /> },
    {
      value: "deny",
      label: <FilterCountLabel text="拦截" count={scopedStats.denied} danger={scopedStats.denied > 0} />
    }
  ];

  const selectedAuditProject =
    projectFilter === "all"
      ? undefined
      : auditProjects.find(({ project }) => project.id === projectFilter);

  const hasAnyLoaded = Object.keys(resultsByProject).length > 0;
  const pickedNonDirect = nonDirectProjects.find(({ project }) => project.id === historyPickerId);

  return (
    <div className="space-y-5">
      {/* Header */}
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <h2 className="text-xl font-semibold tracking-tight text-foreground">安全审计与变更记录</h2>
          <p className="text-sm leading-relaxed text-muted-foreground">
            查看各项目的工具调用和直改记录。严格只读模式不记录新日志，关闭项目后仍可查看历史。
          </p>
          {auditProjects.length > 0 && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-0.5 text-xs text-muted-foreground tabular-nums">
              <span>共 {auditProjects.length} 个项目</span>
              <span aria-hidden="true">·</span>
              <span>当前范围 {scopedStats.total} 条记录</span>
              <span aria-hidden="true">·</span>
              <span className={scopedStats.denied > 0 ? "font-medium text-status-danger" : undefined}>
                拦截 {scopedStats.denied} 条
              </span>
              {scopedStats.avgDurationMs !== undefined && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono">平均耗时 {scopedStats.avgDurationMs}ms</span>
                </>
              )}
            </div>
          )}
        </div>
        <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-border bg-card px-2.5 py-1 text-xs font-medium text-foreground">
          <StatusDot tone={running ? "success" : "neutral"} pulse={running} />
          {running ? "工作区运行中" : "服务未启动 · 可查看历史日志"}
        </span>
      </header>

      {auditProjects.length === 0 ? (
        <EmptyState icon={ShieldCheck} headingLevel="h3" title="暂无项目">
          添加项目后即可在此查看审计和直改记录。
        </EmptyState>
      ) : (
        <>
          {/* Section 1: Aggregated audit log */}
          <section aria-label="聚合审计日志" className="studio-panel overflow-hidden">
            {/* Toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-border bg-secondary/20 px-4 py-3 sm:px-5">
              <div className="flex flex-wrap items-center gap-2">
                <Select
                  aria-label="按项目筛选审计记录"
                  controlSize="sm"
                  wrapperClassName="w-auto min-w-[164px] max-w-60"
                  value={projectFilter}
                  onChange={(event) => {
                    setProjectFilter(event.target.value);
                    setExpandedKey(null);
                  }}
                >
                  <option value="all">全部项目（{allItems.length}）</option>
                  {auditProjects.map(({ project }) => (
                    <option key={project.id} value={project.id}>
                      {project.name}（{resultsByProject[project.id]?.entries.length ?? 0}）
                    </option>
                  ))}
                </Select>
                <SegmentedControl
                  ariaLabel="按决策筛选审计记录"
                  value={actionFilter}
                  onChange={setActionFilter}
                  options={actionOptions}
                />
              </div>

              <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-2">
                <div className="relative min-w-[170px] flex-1 sm:max-w-xs">
                  <Search
                    className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
                    aria-hidden="true"
                  />
                  <Input
                    type="text"
                    controlSize="sm"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="搜索项目、路径、工具或拦截原因…"
                    aria-label="搜索聚合审计记录"
                    className="pl-8 pr-8"
                  />
                  {query && (
                    <button
                      type="button"
                      aria-label="清空搜索"
                      onClick={() => setQuery("")}
                      className="touch-target absolute right-1.5 top-1/2 inline-flex size-6 -translate-y-1/2 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <X className="size-3.5" aria-hidden="true" />
                    </button>
                  )}
                </div>

                <Select
                  aria-label="按工具筛选审计记录"
                  controlSize="sm"
                  wrapperClassName="w-auto max-w-44"
                  value={toolFilter}
                  onChange={(event) => setToolFilter(event.target.value)}
                >
                  <option value="all">全部工具</option>
                  {uniqueTools.map((tool) => (
                    <option key={tool} value={tool}>
                      {tool}
                    </option>
                  ))}
                </Select>

                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    variant={livePolling ? "secondary" : "ghost"}
                    size="sm"
                    aria-pressed={livePolling}
                    title={livePolling ? "关闭 3 秒自动刷新" : "开启 3 秒自动刷新"}
                    onClick={() => setLivePolling((prev) => !prev)}
                  >
                    <StatusDot
                      tone={livePolling ? "success" : "neutral"}
                      pulse={livePolling}
                      className={livePolling ? "animate-pulse" : undefined}
                    />
                    <span className="tabular-nums">{livePolling ? "实时 · 3s" : "实时轮询"}</span>
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={loading}
                    onClick={() => void fetchAllAudit(false)}
                  >
                    <RefreshCw className={cn("size-3.5", loading && "animate-spin")} aria-hidden="true" />
                    刷新
                  </Button>
                </div>
              </div>
            </div>

            {failedProjects.length > 0 && (
              <div className="border-b border-border px-4 py-3 sm:px-5">
                <Alert variant="warning" className="flex flex-wrap items-center justify-between gap-2">
                  <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                    部分项目审计读取失败：
                    {failedProjects.map((item) => `${item.project.name}（${item.error}）`).join("；")}
                  </span>
                  <Button
                    variant="outline"
                    size="xs"
                    disabled={loading}
                    onClick={() => void fetchAllAudit(false)}
                  >
                    重试
                  </Button>
                </Alert>
              </div>
            )}

            {loading && !hasAnyLoaded ? (
              <div className="space-y-2.5 p-4 sm:p-5" aria-busy="true" aria-label="正在加载审计记录">
                <Skeleton className="h-10 w-full rounded-lg" />
                <Skeleton className="h-10 w-full rounded-lg" />
                <Skeleton className="h-10 w-full rounded-lg" />
                <Skeleton className="h-10 w-4/5 rounded-lg" />
              </div>
            ) : filteredItems.length === 0 ? (
              <div className="px-4 py-10 text-center sm:px-5">
                <ShieldCheck className="mx-auto mb-2.5 size-7 text-muted-foreground/70" aria-hidden="true" />
                <h3 className="text-sm font-semibold text-foreground">
                  {projectScopedItems.length > 0 ? "暂无匹配的审计记录" : "暂无审计记录"}
                </h3>
                <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-muted-foreground">
                  {projectScopedItems.length === 0
                    ? "启用审计的项目产生工具调用后，允许和拦截记录会按时间显示在这里。"
                    : "尝试清空搜索词或重置上方项目/决策/工具筛选条件。"}
                </p>
                {projectScopedItems.length > 0 && hasActiveFilters && (
                  <Button
                    variant="outline"
                    size="xs"
                    className="mt-3"
                    onClick={() => {
                      setActionFilter("all");
                      setToolFilter("all");
                      setQuery("");
                    }}
                  >
                    清空筛选
                  </Button>
                )}
              </div>
            ) : (
              <ul
                aria-label="安全审计事件列表"
                className="scroll-area max-h-[520px] divide-y divide-border overflow-y-auto"
              >
                {filteredItems.map((item) => {
                  const isExpanded = expandedKey === item.key;
                  const isAllowed = item.entry.action === "allow";
                  const summary = summarizeRow(item.entry);
                  const reason =
                    typeof item.entry.summary?.reason === "string"
                      ? item.entry.summary.reason
                      : undefined;
                  const requestEntries = Object.entries(item.entry.summary ?? {}).filter(
                    ([k]) => k !== "reason"
                  );
                  const resultEntries = Object.entries(item.entry.resultSummary ?? {});
                  const formattedJson = JSON.stringify(
                    {
                      project: {
                        id: item.projectId,
                        name: item.projectName,
                        projectRoot: item.projectRoot
                      },
                      ...item.entry
                    },
                    null,
                    2
                  );

                  return (
                    <li key={item.key} className="bg-card">
                      <button
                        type="button"
                        aria-expanded={isExpanded}
                        onClick={() =>
                          setExpandedKey((current) => (current === item.key ? null : item.key))
                        }
                        className={cn(
                          "flex w-full cursor-pointer flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-2.5 text-left text-xs transition-colors sm:flex-nowrap sm:px-5",
                          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                          isExpanded
                            ? "bg-selected shadow-[inset_3px_0_0_var(--brand)]"
                            : "hover:bg-hover"
                        )}
                      >
                        <time
                          dateTime={item.entry.timestamp}
                          title={formatFullTime(item.entry.timestamp)}
                          className="w-16 shrink-0 font-mono tabular-nums text-muted-foreground"
                        >
                          {formatShortTime(item.entry.timestamp)}
                        </time>

                        <Badge
                          variant="outline"
                          className="max-w-36 shrink-0 truncate font-medium text-foreground"
                          title={item.projectRoot}
                        >
                          {item.projectName}
                        </Badge>

                        <span
                          className={cn(
                            "inline-flex w-12 shrink-0 items-center gap-1.5",
                            isAllowed ? "text-foreground" : "font-medium text-status-danger"
                          )}
                        >
                          <StatusDot tone={isAllowed ? "success" : "danger"} />
                          {isAllowed ? "允许" : "拦截"}
                        </span>

                        <span
                          className="max-w-44 shrink-0 truncate font-mono font-medium text-foreground"
                          title={item.entry.tool}
                        >
                          {item.entry.tool}
                        </span>

                        <span
                          className="min-w-0 flex-1 truncate text-muted-foreground"
                          title={summary}
                        >
                          {summary}
                        </span>

                        <span className="ml-auto shrink-0 font-mono tabular-nums text-muted-foreground">
                          {item.entry.durationMs !== undefined ? `${item.entry.durationMs}ms` : "—"}
                        </span>

                        <ChevronDown
                          aria-hidden="true"
                          className={cn(
                            "size-3.5 shrink-0 text-muted-foreground transition-transform duration-150",
                            isExpanded && "rotate-180"
                          )}
                        />
                      </button>

                      {isExpanded && (
                        <div className="space-y-3 border-t border-border bg-secondary/20 px-4 py-3.5 text-xs sm:px-5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex min-w-0 flex-wrap items-center gap-2 text-muted-foreground">
                              <span className="font-semibold text-foreground">{item.projectName}</span>
                              <span className="inline-flex min-w-0 items-center gap-1 font-mono text-[11px]">
                                <FolderOpen className="size-3 shrink-0" aria-hidden="true" />
                                <span className="truncate">{item.projectRoot}</span>
                              </span>
                              <span aria-hidden="true">·</span>
                              <time dateTime={item.entry.timestamp} className="font-mono tabular-nums">
                                {formatFullTime(item.entry.timestamp)}
                              </time>
                            </div>
                            <div className="flex shrink-0 items-center gap-2">
                              <SegmentedControl
                                ariaLabel="审计详情视图"
                                value={detailView}
                                onChange={setDetailView}
                                options={DETAIL_VIEW_OPTIONS}
                              />
                              <CopyButton value={formattedJson} label="复制 JSON" size="xs" />
                            </div>
                          </div>

                          {detailView === "raw" ? (
                            <pre className="code-surface scroll-area max-h-64 overflow-auto rounded-xl border p-3 font-mono text-xs leading-5 whitespace-pre-wrap [overflow-wrap:anywhere]">
                              <code>{formattedJson}</code>
                            </pre>
                          ) : (
                            <div className="space-y-3">
                              {reason && (
                                <Alert variant="destructive" className="space-y-0.5">
                                  <div className="font-semibold">策略拦截原因</div>
                                  <div className="font-mono [overflow-wrap:anywhere]">{reason}</div>
                                </Alert>
                              )}

                              <dl className="grid grid-cols-3 gap-3 rounded-xl border border-border bg-card p-3">
                                <div>
                                  <dt className="text-[11px] text-muted-foreground">耗时</dt>
                                  <dd className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-foreground">
                                    {item.entry.durationMs !== undefined ? `${item.entry.durationMs} ms` : "—"}
                                  </dd>
                                </div>
                                <div>
                                  <dt className="text-[11px] text-muted-foreground">输出大小</dt>
                                  <dd className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-foreground">
                                    {formatBytes(item.entry.stdoutBytes)}
                                  </dd>
                                </div>
                                <div>
                                  <dt className="text-[11px] text-muted-foreground">退出码</dt>
                                  <dd className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-foreground">
                                    {item.entry.exitCode !== undefined && item.entry.exitCode !== null
                                      ? String(item.entry.exitCode)
                                      : "—"}
                                  </dd>
                                </div>
                              </dl>

                              <div className="grid gap-3 md:grid-cols-2">
                                <div className="space-y-1.5 rounded-xl border border-border bg-card p-3">
                                  <h4 className="font-medium text-muted-foreground">请求参数</h4>
                                  {requestEntries.length === 0 ? (
                                    <p className="text-muted-foreground">无显式输入参数</p>
                                  ) : (
                                    <dl className="divide-y divide-border">
                                      {requestEntries.map(([key, value]) => (
                                        <div key={key} className="grid grid-cols-[100px_minmax(0,1fr)] gap-2 py-1">
                                          <dt className="truncate font-mono text-muted-foreground" title={key}>
                                            {key}
                                          </dt>
                                          <dd className="whitespace-pre-wrap break-all font-mono text-foreground">
                                            {formatDetailValue(value)}
                                          </dd>
                                        </div>
                                      ))}
                                    </dl>
                                  )}
                                </div>

                                {resultEntries.length > 0 && (
                                  <div className="space-y-1.5 rounded-xl border border-border bg-card p-3">
                                    <h4 className="font-medium text-muted-foreground">返回摘要（已脱敏）</h4>
                                    <dl className="divide-y divide-border">
                                      {resultEntries.map(([key, value]) => (
                                        <div key={key} className="grid grid-cols-[100px_minmax(0,1fr)] gap-2 py-1">
                                          <dt className="truncate font-mono text-muted-foreground" title={key}>
                                            {key}
                                          </dt>
                                          <dd className="whitespace-pre-wrap break-all font-mono text-foreground">
                                            {formatDetailValue(value)}
                                          </dd>
                                        </div>
                                      ))}
                                    </dl>
                                  </div>
                                )}
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {/* Section 2: Per-project workspace direct edit history & undo */}
          <section aria-label="工作区直改记录与撤销" className="studio-panel space-y-4 p-4 sm:p-5">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="space-y-0.5">
                <h3 className="flex items-center gap-2 text-base font-semibold tracking-tight text-foreground">
                  <History className="size-4 text-brand" aria-hidden="true" />
                  工作区直改记录与撤销
                </h3>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  按项目检查通过「工作区直改」工具写入的文件批次并按需撤销。未开启直改的项目仅在存在历史批次时显示按钮。
                </p>
              </div>
            </div>

            {selectedAuditProject ? (
              <div className="rounded-xl border border-border bg-secondary/15 p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <FilePenLine className="size-3.5 text-muted-foreground" aria-hidden="true" />
                  <span className="text-sm font-semibold text-foreground">
                    {selectedAuditProject.project.name}
                  </span>
                  <Badge variant={selectedAuditProject.member.directEdit ? "warning" : "outline"}>
                    {selectedAuditProject.member.directEdit ? "直改已开启" : "当前未开启直改"}
                  </Badge>
                  <code className="min-w-0 truncate font-mono text-xs text-muted-foreground">
                    {selectedAuditProject.project.projectRoot}
                  </code>
                </div>
                {!selectedAuditProject.member.directEdit && (
                  <p className="mt-1.5 text-xs text-muted-foreground">
                    若该项目此前曾通过直改写入过文件，下方会自动出现「查看以往的直改记录」按钮；否则无历史批次。
                  </p>
                )}
                <WorkspaceEditHistory
                  key={selectedAuditProject.project.id}
                  projectId={selectedAuditProject.project.id}
                  directMode={selectedAuditProject.member.directEdit}
                />
              </div>
            ) : (
              <div className="space-y-3">
                {directEnabledProjects.map(({ project }) => (
                  <div
                    key={project.id}
                    className="rounded-xl border border-border bg-secondary/15 p-4"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <FilePenLine className="size-3.5 text-status-warning" aria-hidden="true" />
                      <span className="text-sm font-semibold text-foreground">{project.name}</span>
                      <Badge variant="warning">直改已开启</Badge>
                      <code className="min-w-0 truncate font-mono text-xs text-muted-foreground">
                        {project.projectRoot}
                      </code>
                    </div>
                    <WorkspaceEditHistory
                      key={project.id}
                      projectId={project.id}
                      directMode={true}
                    />
                  </div>
                ))}

                {nonDirectProjects.length > 0 && (
                  <div className="rounded-xl border border-border bg-secondary/15 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="space-y-0.5">
                        <div className="text-sm font-semibold text-foreground">
                          {directEnabledProjects.length > 0
                            ? "查看其他项目的历史直改记录"
                            : "按项目检查历史直改记录"}
                        </div>
                        <p className="text-xs text-muted-foreground">
                          切换项目后，若该项目存在以往的直改批次，会自动显示查看与撤销入口。
                        </p>
                      </div>
                      <Select
                        aria-label="选择要检查直改历史的项目"
                        controlSize="sm"
                        wrapperClassName="w-auto min-w-[180px] max-w-64"
                        value={historyPickerId}
                        onChange={(event) => setHistoryPickerId(event.target.value)}
                      >
                        {nonDirectProjects.map(({ project }) => (
                          <option key={project.id} value={project.id}>
                            {project.name}
                          </option>
                        ))}
                      </Select>
                    </div>
                    {pickedNonDirect && (
                      <WorkspaceEditHistory
                        key={pickedNonDirect.project.id}
                        projectId={pickedNonDirect.project.id}
                        directMode={false}
                      />
                    )}
                  </div>
                )}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
