import * as React from "react";
import {
  AlertTriangle,
  Bot,
  Box,
  Check,
  ChevronDown,
  Eye,
  FilePenLine,
  FolderGit2,
  FolderOpen,
  Globe,
  Plus,
  Puzzle,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Terminal,
  X,
  type LucideIcon
} from "lucide-react";
import type { AgentId, StudioProject } from "@/lib/api";
import type { Channel, WorkspaceMember, WorkspaceSettings } from "@/lib/workspace";
import { PROVIDER_LABEL } from "@/lib/handoff";
import { cn } from "@/lib/utils";
import { EmptyState } from "@/components/Brand";
import { CopyButton } from "@/components/CopyButton";
import {
  Alert,
  Badge,
  Button,
  Input,
  SegmentedControl,
  StatusDot,
  Switch,
  type BadgeVariant,
  type SegmentedOption
} from "@/components/ui";

export type WorkspaceProjectsProps = {
  projects: StudioProject[];
  settings: WorkspaceSettings;
  onChange: (next: WorkspaceSettings) => void;
  onAdd: () => void;
  onAdvanced: (projectId: string) => void;
  onAgents: () => void;
  busy: boolean;
};

type PresetKind = "read-only" | "sandbox" | "direct" | "handoff" | "custom";
type BulkScope = "enabled" | "all";

const ALL_AGENTS: readonly AgentId[] = ["agy", "claude", "codex"];

const ALL_CHANNELS: ReadonlyArray<{
  id: Channel;
  label: string;
  shortLabel: string;
  hint: string;
  Icon: LucideIcon;
}> = [
  { id: "public", label: "公网 MCP", shortLabel: "公网", hint: "Cloudflare Worker Relay / OAuth 2.1", Icon: Globe },
  { id: "extension", label: "浏览器扩展", shortLabel: "扩展", hint: "MCP SuperAssistant 本机代理", Icon: Puzzle },
  { id: "local", label: "本地 MCP", shortLabel: "本地", hint: "127.0.0.1 本机客户端", Icon: Terminal }
];

const PRESET_META: Record<PresetKind, { label: string; variant: BadgeVariant }> = {
  "read-only": { label: "只读", variant: "success" },
  sandbox: { label: "沙箱", variant: "success" },
  direct: { label: "直改", variant: "warning" },
  handoff: { label: "委派", variant: "info" },
  custom: { label: "自定义", variant: "warning" }
};

function agentLabel(id: AgentId): string {
  return PROVIDER_LABEL[id] ?? id;
}

function resolveMember(projectId: string, settings: WorkspaceSettings): WorkspaceMember {
  const existing = settings.members.find((item) => item.id === projectId);
  if (existing) return existing;
  return {
    id: projectId,
    enabled: false,
    sandbox: false,
    directEdit: false,
    agents: [],
    channels: ALL_CHANNELS.map(({ id }) => id)
  };
}

function classifyPreset(member: WorkspaceMember, configuredSet: Set<AgentId>): PresetKind {
  const activeCount = member.agents.filter((id) => configuredSet.has(id)).length;
  if (!member.sandbox && !member.directEdit && activeCount === 0) return "read-only";
  if (member.sandbox && !member.directEdit && activeCount === 0) return "sandbox";
  if (!member.sandbox && member.directEdit && activeCount === 0) return "direct";
  if (!member.sandbox && !member.directEdit && activeCount > 0) return "handoff";
  return "custom";
}

function toggleListItem<T>(list: readonly T[], item: T, checked: boolean): T[] {
  if (checked) return list.includes(item) ? [...list] : [...list, item];
  return list.filter((entry) => entry !== item);
}

export function WorkspaceProjects({
  projects,
  settings,
  onChange,
  onAdd,
  onAdvanced,
  onAgents,
  busy
}: WorkspaceProjectsProps) {
  const [searchQuery, setSearchQuery] = React.useState("");
  const [expandedIds, setExpandedIds] = React.useState<string[]>([]);
  const [bulkScope, setBulkScope] = React.useState<BulkScope>(() =>
    projects.some((project) => resolveMember(project.id, settings).enabled) ? "enabled" : "all"
  );
  const [activeBulkPanel, setActiveBulkPanel] = React.useState<"handoff" | "custom" | null>(null);
  const [bulkHandoffAgents, setBulkHandoffAgents] = React.useState<AgentId[]>([]);
  const [bulkCustomSandbox, setBulkCustomSandbox] = React.useState(false);
  const [bulkCustomDirect, setBulkCustomDirect] = React.useState(false);
  const [bulkCustomAgents, setBulkCustomAgents] = React.useState<AgentId[]>([]);

  const configuredAgents = React.useMemo(
    () => ALL_AGENTS.filter((id) => Boolean(settings.agentPaths[id]?.trim())),
    [settings.agentPaths]
  );
  const configuredSet = React.useMemo(() => new Set<AgentId>(configuredAgents), [configuredAgents]);
  const globalChannelSet = React.useMemo(() => new Set<Channel>(settings.channels), [settings.channels]);

  const visibleChannels = ALL_CHANNELS.filter(({ id }) => id !== "local" || globalChannelSet.has(id));

  const rows = React.useMemo(
    () => projects.map((project) => ({ project, member: resolveMember(project.id, settings) })),
    [projects, settings]
  );

  const summary = React.useMemo(() => {
    let enabled = 0;
    let direct = 0;
    let handoff = 0;
    for (const { member } of rows) {
      if (!member.enabled) continue;
      enabled += 1;
      if (member.directEdit) direct += 1;
      if (member.agents.some((id) => configuredSet.has(id))) handoff += 1;
    }
    return { total: rows.length, enabled, direct, handoff };
  }, [rows, configuredSet]);

  React.useEffect(() => {
    if (bulkScope === "enabled" && summary.enabled === 0 && summary.total > 0) {
      setBulkScope("all");
    }
  }, [bulkScope, summary.enabled, summary.total]);

  const filteredRows = React.useMemo(() => {
    const needle = searchQuery.trim().toLowerCase();
    if (!needle) return rows;
    return rows.filter(
      ({ project }) =>
        project.name.toLowerCase().includes(needle) ||
        project.projectRoot.toLowerCase().includes(needle)
    );
  }, [rows, searchQuery]);

  const targetCount = bulkScope === "enabled" ? summary.enabled : summary.total;

  const validBulkHandoffAgents = React.useMemo(
    () => bulkHandoffAgents.filter((id) => configuredSet.has(id)),
    [bulkHandoffAgents, configuredSet]
  );
  const validBulkCustomAgents = React.useMemo(
    () => bulkCustomAgents.filter((id) => configuredSet.has(id)),
    [bulkCustomAgents, configuredSet]
  );

  function updateMembers(updater: (member: WorkspaceMember, project: StudioProject) => WorkspaceMember) {
    const projectIds = new Set(projects.map((project) => project.id));
    const nextProjectMembers = projects.map((project) =>
      updater(resolveMember(project.id, settings), project)
    );
    const preservedMembers = settings.members.filter((member) => !projectIds.has(member.id));
    onChange({
      ...settings,
      members: [...nextProjectMembers, ...preservedMembers]
    });
  }

  function updateSingleMember(projectId: string, updater: (member: WorkspaceMember) => WorkspaceMember) {
    updateMembers((member) => (member.id === projectId ? updater(member) : member));
  }

  function handleSetAllEnabled(enabled: boolean) {
    updateMembers(member => ({ ...member, enabled }));
    if (enabled) setBulkScope("enabled");
  }

  function applyBulkPatch(patch: Pick<WorkspaceMember, "sandbox" | "directEdit" | "agents">) {
    if (targetCount === 0) return;
    updateMembers((member) => {
      if (bulkScope === "enabled" && !member.enabled) return member;
      return {
        ...member,
        sandbox: patch.sandbox,
        directEdit: patch.directEdit,
        agents: [...patch.agents]
      };
    });
  }

  function toggleExpanded(projectId: string) {
    setExpandedIds((prev) =>
      prev.includes(projectId) ? prev.filter((id) => id !== projectId) : [...prev, projectId]
    );
  }

  const scopeOptions: ReadonlyArray<SegmentedOption<BulkScope>> = [
    {
      value: "enabled",
      label: (
        <>
          已开启
          <span className="font-mono text-xs tabular-nums text-muted-foreground">{summary.enabled}</span>
        </>
      )
    },
    {
      value: "all",
      label: (
        <>
          全部项目
          <span className="font-mono text-xs tabular-nums text-muted-foreground">{summary.total}</span>
        </>
      )
    }
  ];

  return (
    <div className="space-y-5">
      {/* Header */}
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <h2 className="text-xl font-semibold tracking-tight text-foreground">工作区项目</h2>
          <p className="text-sm leading-relaxed text-muted-foreground">
            选择要开放的项目，分别设置接入渠道和权限。启动工作区或保存并应用后生效。
          </p>
          {summary.total > 0 && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-0.5 text-xs text-muted-foreground tabular-nums">
              <span>共 {summary.total} 个项目</span>
              <span aria-hidden="true">·</span>
              <span className={summary.enabled > 0 ? "font-medium text-foreground" : undefined}>
                已勾选 {summary.enabled} 个
              </span>
              <span aria-hidden="true">·</span>
              <span>直改 {summary.direct} 个</span>
              <span aria-hidden="true">·</span>
              <span>Agent 委派 {summary.handoff} 个</span>
            </div>
          )}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" disabled={busy} onClick={onAgents}>
            <Bot className="size-3.5" aria-hidden="true" />
            Agent 路径
            {configuredAgents.length > 0 && (
              <span className="font-mono text-xs tabular-nums text-muted-foreground">
                {configuredAgents.length}/{ALL_AGENTS.length}
              </span>
            )}
          </Button>
          <Button variant="default" size="sm" disabled={busy} onClick={onAdd}>
            <Plus className="size-3.5" aria-hidden="true" />
            添加项目
          </Button>
        </div>
      </header>

      {projects.length === 0 ? (
        <EmptyState
          icon={FolderGit2}
          title="工作区尚未添加项目"
          action={
            <Button variant="default" size="sm" disabled={busy} onClick={onAdd}>
              <Plus className="size-4" aria-hidden="true" />
              添加项目
            </Button>
          }
        >
          添加本地文件夹后即可选择接入渠道和权限。新项目默认不开放。
        </EmptyState>
      ) : (
        <>
          {/* Quick publish & bulk permission presets */}
          <section
            aria-label="批量开关与权限预设"
            className="studio-panel space-y-3 p-4 sm:p-5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy || summary.enabled === summary.total}
                  onClick={() => handleSetAllEnabled(true)}
                >
                  全部开启
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy || summary.enabled === 0}
                  onClick={() => handleSetAllEnabled(false)}
                >
                  全部关闭
                </Button>
                <span aria-hidden="true" className="hidden h-5 w-px bg-border sm:inline-block" />
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs text-muted-foreground">批量作用于</span>
                  <SegmentedControl
                    ariaLabel="批量权限作用范围"
                    value={bulkScope}
                    onChange={setBulkScope}
                    options={scopeOptions}
                  />
                </div>
              </div>

              <div className="relative min-w-[180px] flex-1 sm:max-w-xs">
                <Search
                  className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
                  aria-hidden="true"
                />
                <Input
                  type="text"
                  controlSize="sm"
                  value={searchQuery}
                  onChange={(event) => setSearchQuery(event.target.value)}
                  placeholder="搜索项目名称或目录…"
                  aria-label="搜索项目名称或目录"
                  className="pl-8 pr-8"
                />
                {searchQuery && (
                  <button
                    type="button"
                    aria-label="清空搜索"
                    onClick={() => setSearchQuery("")}
                    className="touch-target absolute right-1.5 top-1/2 inline-flex size-6 -translate-y-1/2 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <X className="size-3.5" aria-hidden="true" />
                  </button>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
              <span className="mr-1 text-xs font-medium text-muted-foreground">批量权限预设</span>
              <Button
                variant="secondary"
                size="xs"
                disabled={busy || targetCount === 0}
                onClick={() => {
                  setActiveBulkPanel(null);
                  applyBulkPatch({ sandbox: false, directEdit: false, agents: [] });
                }}
              >
                <Eye className="size-3" aria-hidden="true" />
                只读
              </Button>
              <Button
                variant="secondary"
                size="xs"
                disabled={busy || targetCount === 0}
                onClick={() => {
                  setActiveBulkPanel(null);
                  applyBulkPatch({ sandbox: true, directEdit: false, agents: [] });
                }}
              >
                <Box className="size-3" aria-hidden="true" />
                沙箱
              </Button>
              <Button
                variant="secondary"
                size="xs"
                disabled={busy || targetCount === 0}
                onClick={() => {
                  setActiveBulkPanel(null);
                  applyBulkPatch({ sandbox: false, directEdit: true, agents: [] });
                }}
              >
                <FilePenLine className="size-3" aria-hidden="true" />
                直改
              </Button>
              <Button
                variant={activeBulkPanel === "handoff" ? "default" : "secondary"}
                size="xs"
                disabled={busy || targetCount === 0}
                aria-expanded={activeBulkPanel === "handoff"}
                onClick={() =>
                  setActiveBulkPanel((current) => (current === "handoff" ? null : "handoff"))
                }
              >
                <Bot className="size-3" aria-hidden="true" />
                委派
              </Button>
              <Button
                variant={activeBulkPanel === "custom" ? "default" : "secondary"}
                size="xs"
                disabled={busy || targetCount === 0}
                aria-expanded={activeBulkPanel === "custom"}
                onClick={() =>
                  setActiveBulkPanel((current) => (current === "custom" ? null : "custom"))
                }
              >
                <SlidersHorizontal className="size-3" aria-hidden="true" />
                自定义
              </Button>
              {targetCount === 0 && (
                <span className="ml-1 text-xs text-muted-foreground">当前范围无项目</span>
              )}
            </div>

            {activeBulkPanel === "handoff" && (
              <div className="space-y-3 rounded-xl border border-brand-border bg-brand-soft/40 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="space-y-0.5">
                    <div className="text-xs font-semibold text-foreground">
                      批量委派给本地 Agent（仅应用你显式勾选的提供方）
                    </div>
                    <p className="text-xs text-muted-foreground">
                      将把{bulkScope === "enabled" ? `已开启的 ${targetCount} 个项目` : `全部 ${targetCount} 个项目`}设为仅开启所选 Agent 委派（关闭沙箱与直改）。
                    </p>
                  </div>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label="收起批量委派面板"
                    onClick={() => setActiveBulkPanel(null)}
                  >
                    <X className="size-3.5" aria-hidden="true" />
                  </Button>
                </div>

                {configuredAgents.length === 0 ? (
                  <Alert variant="info" className="flex flex-wrap items-center justify-between gap-2">
                    <span>尚未在全局配置任何本地 Agent 路径，无法批量授权委派。</span>
                    <Button variant="outline" size="xs" onClick={onAgents}>
                      配置 Agent 路径
                    </Button>
                  </Alert>
                ) : (
                  <>
                    <div className="flex flex-wrap gap-2">
                      {configuredAgents.map((id) => {
                        const checked = bulkHandoffAgents.includes(id);
                        return (
                          <label
                            key={id}
                            className={cn(
                              "inline-flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors",
                              "has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
                              checked
                                ? "border-brand bg-card text-foreground"
                                : "border-border bg-card/70 text-muted-foreground hover:text-foreground"
                            )}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={busy}
                              onChange={(event) =>
                                setBulkHandoffAgents((prev) =>
                                  toggleListItem(prev, id, event.target.checked)
                                )
                              }
                              className="sr-only"
                            />
                            <span
                              aria-hidden="true"
                              className={cn(
                                "grid size-4 place-items-center rounded border",
                                checked
                                  ? "border-brand bg-brand text-brand-foreground"
                                  : "border-input bg-card"
                              )}
                            >
                              {checked && <Check className="size-3" strokeWidth={3} />}
                            </span>
                            <span>{agentLabel(id)}</span>
                            <code className="font-mono text-[11px] text-muted-foreground">{id}</code>
                          </label>
                        );
                      })}
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                      <span className="text-xs text-muted-foreground">
                        {validBulkHandoffAgents.length === 0
                          ? "请至少勾选一个已配置的 Agent。"
                          : `已选：${validBulkHandoffAgents.map(agentLabel).join("、")}`}
                      </span>
                      <div className="flex items-center gap-2">
                        <Button
                          variant="ghost"
                          size="xs"
                          onClick={() => setActiveBulkPanel(null)}
                        >
                          取消
                        </Button>
                        <Button
                          variant="default"
                          size="xs"
                          disabled={busy || targetCount === 0 || validBulkHandoffAgents.length === 0}
                          onClick={() => {
                            applyBulkPatch({
                              sandbox: false,
                              directEdit: false,
                              agents: validBulkHandoffAgents
                            });
                            setActiveBulkPanel(null);
                          }}
                        >
                          应用委派预设
                        </Button>
                      </div>
                    </div>
                  </>
                )}
              </div>
            )}

            {activeBulkPanel === "custom" && (
              <div className="space-y-3 rounded-xl border border-border bg-secondary/35 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="space-y-0.5">
                    <div className="text-xs font-semibold text-foreground">
                      批量自定义权限组合
                    </div>
                    <p className="text-xs text-muted-foreground">
                      可自由组合沙箱、直改与显式选择的本地 Agent，应用于{bulkScope === "enabled" ? `已开启的 ${targetCount} 个项目` : `全部 ${targetCount} 个项目`}。
                    </p>
                  </div>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label="收起批量自定义面板"
                    onClick={() => setActiveBulkPanel(null)}
                  >
                    <X className="size-3.5" aria-hidden="true" />
                  </Button>
                </div>

                <div className="grid gap-2.5 sm:grid-cols-2">
                  <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-card px-3 py-2.5">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-foreground">Docker 沙箱</div>
                      <p className="text-[11px] text-muted-foreground">独立于直改与委派，在断网副本中执行验证命令。</p>
                    </div>
                    <Switch
                      checked={bulkCustomSandbox}
                      disabled={busy}
                      aria-label="批量开启 Docker 沙箱"
                      onCheckedChange={setBulkCustomSandbox}
                    />
                  </div>
                  <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-card px-3 py-2.5">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-foreground">工作区直改</div>
                      <p className="text-[11px] text-muted-foreground">客户端可直接改写或删除文件，无需逐次审批。</p>
                    </div>
                    <Switch
                      checked={bulkCustomDirect}
                      disabled={busy}
                      aria-label="批量开启工作区直改"
                      onCheckedChange={setBulkCustomDirect}
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-medium text-foreground">委派本地 Agent（可选）</span>
                    {configuredAgents.length === 0 && (
                      <Button variant="outline" size="xs" onClick={onAgents}>
                        配置全局 Agent 路径
                      </Button>
                    )}
                  </div>
                  {configuredAgents.length === 0 ? (
                    <p className="text-xs text-muted-foreground">当前未配置任何全局 Agent 路径。</p>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      {configuredAgents.map((id) => {
                        const checked = bulkCustomAgents.includes(id);
                        return (
                          <label
                            key={id}
                            className={cn(
                              "inline-flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors",
                              "has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
                              checked
                                ? "border-brand bg-card text-foreground"
                                : "border-border bg-card/70 text-muted-foreground hover:text-foreground"
                            )}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={busy}
                              onChange={(event) =>
                                setBulkCustomAgents((prev) =>
                                  toggleListItem(prev, id, event.target.checked)
                                )
                              }
                              className="sr-only"
                            />
                            <span
                              aria-hidden="true"
                              className={cn(
                                "grid size-4 place-items-center rounded border",
                                checked
                                  ? "border-brand bg-brand text-brand-foreground"
                                  : "border-input bg-card"
                              )}
                            >
                              {checked && <Check className="size-3" strokeWidth={3} />}
                            </span>
                            <span>{agentLabel(id)}</span>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>

                {bulkCustomDirect && validBulkCustomAgents.length > 0 && (
                  <Alert variant="warning" className="flex items-start gap-2">
                    <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                    <span>
                      直改无需逐次审批。Agent 的改动无法通过直改记录撤销，建议用 Git 检查和恢复。
                    </span>
                  </Alert>
                )}

                <div className="flex items-center justify-end gap-2 pt-0.5">
                  <Button variant="ghost" size="xs" onClick={() => setActiveBulkPanel(null)}>
                    取消
                  </Button>
                  <Button
                    variant="default"
                    size="xs"
                    disabled={busy || targetCount === 0}
                    onClick={() => {
                      applyBulkPatch({
                        sandbox: bulkCustomSandbox,
                        directEdit: bulkCustomDirect,
                        agents: validBulkCustomAgents
                      });
                      setActiveBulkPanel(null);
                    }}
                  >
                    应用自定义权限
                  </Button>
                </div>
              </div>
            )}
          </section>

          {/* Project list */}
          {filteredRows.length === 0 ? (
            <EmptyState
              icon={Search}
              headingLevel="h3"
              title="没有匹配的项目"
              action={
                <Button variant="outline" size="sm" onClick={() => setSearchQuery("")}>
                  清空搜索
                </Button>
              }
            >
              请尝试更换项目名称或目录关键词。
            </EmptyState>
          ) : (
            <ul id="workspace-project-list" tabIndex={-1} className="scroll-mt-4 space-y-2.5" aria-label="已注册项目列表">
              {filteredRows.map(({ project, member }) => {
                const expanded = expandedIds.includes(project.id);
                const panelId = `workspace-project-panel-${project.id}`;
                const activeAgents = member.agents.filter((id) => configuredSet.has(id));
                const unconfiguredSelectedAgents = member.agents.filter((id) => !configuredSet.has(id));
                const effectiveChannels = member.channels.filter((ch) => globalChannelSet.has(ch));
                const preset = classifyPreset(member, configuredSet);
                const hasCombinedWrite = member.directEdit && activeAgents.length > 0;
                const noUsableChannel = member.enabled && effectiveChannels.length === 0;
                const statusTone = !member.enabled
                  ? "neutral"
                  : noUsableChannel || hasCombinedWrite
                    ? "warning"
                    : "success";

                return (
                  <li
                    key={project.id}
                    className={cn(
                      "studio-panel overflow-hidden transition-colors",
                      expanded && "border-brand-border"
                    )}
                  >
                    {/* Summary row */}
                    <div className="flex flex-wrap items-center gap-3 px-4 py-3.5 sm:flex-nowrap">
                      <div className="flex min-w-0 flex-1 items-start gap-3 sm:items-center">
                        <Switch
                          checked={member.enabled}
                          disabled={busy}
                          aria-label={`${member.enabled ? "关闭" : "开启"}项目 ${project.name}`}
                          onCheckedChange={(checked) =>
                            updateSingleMember(project.id, current => ({ ...current, enabled: checked }))
                          }
                          className="mt-0.5 shrink-0 sm:mt-0"
                        />

                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <StatusDot tone={statusTone} />
                            <span
                              className={cn(
                                "truncate text-sm font-semibold",
                                member.enabled ? "text-foreground" : "text-muted-foreground"
                              )}
                              title={project.name}
                            >
                              {project.name}
                            </span>
                            {project.managedBy === "cli" && <span className="cli-badge">CLI</span>}
                            {!member.enabled && <Badge variant="outline">未开启</Badge>}
                            {preset === "read-only" && <Badge variant="success">只读</Badge>}
                            {member.sandbox && <Badge variant="success">沙箱</Badge>}
                            {member.directEdit && <Badge variant="warning">工作区直改</Badge>}
                            {activeAgents.length > 0 && (
                              <Badge variant="info">
                                委派 · {activeAgents.map(agentLabel).join("/")}
                              </Badge>
                            )}
                            {unconfiguredSelectedAgents.length > 0 && (
                              <Badge variant="warning">含未配置 Agent</Badge>
                            )}
                            {noUsableChannel && (
                              <Badge variant="warning">无可用入口</Badge>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                            <span
                              className="inline-flex min-w-0 max-w-full items-center gap-1.5 font-mono"
                              title={project.projectRoot}
                            >
                              <FolderOpen className="size-3 shrink-0 opacity-75" aria-hidden="true" />
                              <span className="truncate">{project.projectRoot}</span>
                            </span>
                            {effectiveChannels.length > 0 && (
                              <span className="inline-flex shrink-0 items-center gap-1">
                                {ALL_CHANNELS.filter((ch) => effectiveChannels.includes(ch.id)).map((ch) => (
                                  <span
                                    key={ch.id}
                                    className="rounded border border-border bg-secondary/70 px-1.5 py-px text-[11px] text-secondary-foreground"
                                  >
                                    {ch.shortLabel}
                                  </span>
                                ))}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="ml-auto flex shrink-0 items-center gap-1.5">
                        <Button
                          variant="ghost"
                          size="xs"
                          disabled={busy}
                          onClick={() => onAdvanced(project.id)}
                          title="打开现有单项目高级控制"
                        >
                          <SlidersHorizontal className="size-3" aria-hidden="true" />
                          高级
                        </Button>
                        <Button
                          variant={expanded ? "secondary" : "outline"}
                          size="xs"
                          aria-expanded={expanded}
                          aria-controls={panelId}
                          onClick={() => toggleExpanded(project.id)}
                        >
                          <span>{expanded ? "收起" : "配置"}</span>
                          <ChevronDown
                            className={cn(
                              "size-3 transition-transform duration-150",
                              expanded && "rotate-180"
                            )}
                            aria-hidden="true"
                          />
                        </Button>
                      </div>
                    </div>

                    {/* Expandable per-project settings */}
                    {expanded && (
                      <div
                        id={panelId}
                        className="space-y-4 border-t border-border bg-secondary/20 px-4 py-4 sm:px-5"
                      >
                        {/* Directory & advanced shortcut */}
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2 text-xs">
                          <div className="flex min-w-0 flex-1 items-center gap-2">
                            <FolderOpen className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                            <code className="min-w-0 break-all font-mono text-foreground">
                              {project.projectRoot}
                            </code>
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <CopyButton value={project.projectRoot} size="xs" label="复制路径" />
                            <Button
                              variant="outline"
                              size="xs"
                              disabled={busy}
                              onClick={() => onAdvanced(project.id)}
                            >
                              <SlidersHorizontal className="size-3" aria-hidden="true" />
                              打开单项目高级设置
                            </Button>
                          </div>
                        </div>

                        {/* Quick per-project preset strip */}
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-xs font-medium text-muted-foreground">项目权限</span>
                          <Badge variant={PRESET_META[preset].variant}>
                            {PRESET_META[preset].label}
                          </Badge>
                          <span aria-hidden="true" className="mx-0.5 text-muted-foreground">·</span>
                          <span className="text-xs text-muted-foreground">快速切换：</span>
                          <Button
                            variant={preset === "read-only" ? "secondary" : "ghost"}
                            size="xs"
                            disabled={busy}
                            onClick={() =>
                              updateSingleMember(project.id, (current) => ({
                                ...current,
                                sandbox: false,
                                directEdit: false,
                                agents: []
                              }))
                            }
                          >
                            只读
                          </Button>
                          <Button
                            variant={preset === "sandbox" ? "secondary" : "ghost"}
                            size="xs"
                            disabled={busy}
                            onClick={() =>
                              updateSingleMember(project.id, (current) => ({
                                ...current,
                                sandbox: true,
                                directEdit: false,
                                agents: []
                              }))
                            }
                          >
                            沙箱
                          </Button>
                          <Button
                            variant={preset === "direct" ? "secondary" : "ghost"}
                            size="xs"
                            disabled={busy}
                            onClick={() =>
                              updateSingleMember(project.id, (current) => ({
                                ...current,
                                sandbox: false,
                                directEdit: true,
                                agents: []
                              }))
                            }
                          >
                            直改
                          </Button>
                        </div>

                        {/* Independent capability switches */}
                        <div className="grid gap-3 sm:grid-cols-2">
                          <div className="flex items-start justify-between gap-3 rounded-xl border border-border bg-card p-3.5">
                            <div className="min-w-0 space-y-1">
                              <div className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
                                <Box className="size-3.5 text-brand" aria-hidden="true" />
                                <span>Docker 沙箱</span>
                              </div>
                              <p className="text-xs leading-relaxed text-muted-foreground">
                                独立开关。在断网副本中运行验证命令，不可写回原项目目录，可与其他能力任意组合。
                              </p>
                            </div>
                            <Switch
                              checked={member.sandbox}
                              disabled={busy}
                              aria-label={`${project.name} 开启 Docker 沙箱`}
                              onCheckedChange={(checked) =>
                                updateSingleMember(project.id, (current) => ({
                                  ...current,
                                  sandbox: checked
                                }))
                              }
                              className="mt-0.5 shrink-0"
                            />
                          </div>

                          <div className="flex items-start justify-between gap-3 rounded-xl border border-border bg-card p-3.5">
                            <div className="min-w-0 space-y-1">
                              <div className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
                                <FilePenLine className="size-3.5 text-status-warning" aria-hidden="true" />
                                <span>工作区直改</span>
                              </div>
                              <p className="text-xs leading-relaxed text-muted-foreground">
                                已授权客户端可直接新增、修改或删除项目文件（跳过 .env / .git），无需逐次审批，可在「审计」按批次撤销。
                              </p>
                            </div>
                            <Switch
                              checked={member.directEdit}
                              disabled={busy}
                              aria-label={`${project.name} 开启工作区直改`}
                              onCheckedChange={(checked) =>
                                updateSingleMember(project.id, (current) => ({
                                  ...current,
                                  directEdit: checked
                                }))
                              }
                              className="mt-0.5 shrink-0"
                            />
                          </div>
                        </div>

                        {/* Per-project Agent choices */}
                        <div className="space-y-2.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <Bot className="size-3.5 text-foreground" aria-hidden="true" />
                              <span className="text-xs font-semibold text-foreground">
                                允许委派的本地 Agent
                              </span>
                              <span className="text-xs text-muted-foreground">
                                仅限全局已配置路径的提供方，不会自动全选
                              </span>
                            </div>
                            <Button variant="ghost" size="xs" disabled={busy} onClick={onAgents}>
                              配置全局 Agent 路径
                            </Button>
                          </div>

                          {configuredAgents.length === 0 && (
                            <Alert variant="info" className="flex flex-wrap items-center justify-between gap-2">
                              <span>全局尚未配置任何 Agent 可执行文件路径。配置后可在此按项目显式勾选授权。</span>
                              <Button variant="outline" size="xs" onClick={onAgents}>
                                前往配置
                              </Button>
                            </Alert>
                          )}

                          <div className="grid gap-2 sm:grid-cols-3">
                            {ALL_AGENTS.map((agentId) => {
                              const globalPath = settings.agentPaths[agentId]?.trim() ?? "";
                              const available = Boolean(globalPath);
                              const checked = member.agents.includes(agentId);
                              const disabled = busy || (!available && !checked);
                              return (
                                <label
                                  key={agentId}
                                  className={cn(
                                    "flex flex-col gap-1 rounded-xl border p-3 text-xs transition-colors",
                                    "has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
                                    disabled
                                      ? "cursor-not-allowed border-border bg-secondary/40 opacity-65"
                                      : checked && available
                                        ? "cursor-pointer border-brand bg-brand-soft/45"
                                        : checked && !available
                                          ? "cursor-pointer border-status-warning/50 bg-card"
                                          : "cursor-pointer border-border bg-card hover:bg-hover"
                                  )}
                                >
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    disabled={disabled}
                                    onChange={(event) =>
                                      updateSingleMember(project.id, (current) => ({
                                        ...current,
                                        agents: toggleListItem(
                                          current.agents,
                                          agentId,
                                          event.target.checked
                                        )
                                      }))
                                    }
                                    className="sr-only"
                                  />
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="inline-flex items-center gap-1.5 font-semibold text-foreground">
                                      <span
                                        aria-hidden="true"
                                        className={cn(
                                          "grid size-4 shrink-0 place-items-center rounded border",
                                          checked
                                            ? available
                                              ? "border-brand bg-brand text-brand-foreground"
                                              : "border-status-warning bg-status-warning/15 text-status-warning"
                                            : "border-input bg-card"
                                        )}
                                      >
                                        {checked && <Check className="size-3" strokeWidth={3} />}
                                      </span>
                                      {agentLabel(agentId)}
                                    </span>
                                    {!available && (
                                      <Badge variant={checked ? "warning" : "outline"} className="px-1.5 text-[11px]">
                                        {checked ? "已失效 · 点击取消" : "全局未配置"}
                                      </Badge>
                                    )}
                                  </div>
                                  <code
                                    className="truncate font-mono text-[11px] text-muted-foreground"
                                    title={available ? globalPath : undefined}
                                  >
                                    {available ? globalPath : `${agentId} 未设置路径`}
                                  </code>
                                </label>
                              );
                            })}
                          </div>
                        </div>

                        {/* Risk clarification alerts */}
                        {hasCombinedWrite ? (
                          <Alert variant="warning" className="flex items-start gap-2">
                            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                            <div className="space-y-0.5">
                              <div className="font-semibold">风险提示：已同时开启「工作区直改」与「本地 Agent 委派」</div>
                              <p>
                                直改无需逐次审批。Agent 任务可以执行命令和修改文件，改动无法通过直改记录撤销。建议用 Git 检查改动。
                              </p>
                            </div>
                          </Alert>
                        ) : member.directEdit ? (
                          <Alert variant="warning" className="flex items-start gap-2">
                            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                            <span>
                              直改模式下，已授权客户端修改或删除文件不会逐次弹出审批；完成后可在「安全审计」标签页按批次撤销直改记录。
                            </span>
                          </Alert>
                        ) : activeAgents.length > 0 ? (
                          <Alert variant="info" className="flex items-start gap-2">
                            <ShieldCheck className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                            <span>
                              已授权本地 Agent（{activeAgents.map(agentLabel).join("、")}）。涉及受限操作时可在「任务审批」中处理，若本机 Agent 自身配置已放行编辑则会遵循本机策略。
                            </span>
                          </Alert>
                        ) : null}

                        {/* Per-project channels */}
                        <div className="space-y-2 border-t border-border pt-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-foreground">允许访问此项目的渠道</span>
                            <span className="text-xs text-muted-foreground">
                              仅已启用的渠道可访问项目
                            </span>
                          </div>
                          <div className={cn("grid gap-2", visibleChannels.length === 2 ? "sm:grid-cols-2" : "sm:grid-cols-3")}>
                            {visibleChannels.map(({ id, label, hint, Icon }) => {
                              const globallyEnabled = globalChannelSet.has(id);
                              const checked = member.channels.includes(id);
                              const disabled = busy;
                              return (
                                <label
                                  key={id}
                                  className={cn(
                                    "flex items-start gap-2.5 rounded-xl border p-3 text-xs transition-colors",
                                    "has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
                                    disabled
                                      ? "cursor-not-allowed border-border bg-secondary/40 opacity-65"
                                      : checked && globallyEnabled
                                        ? "cursor-pointer border-brand bg-brand-soft/45"
                                        : checked && !globallyEnabled
                                          ? "cursor-pointer border-status-warning/50 bg-card"
                                          : "cursor-pointer border-border bg-card hover:bg-hover"
                                  )}
                                >
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    disabled={disabled}
                                    onChange={(event) =>
                                      updateSingleMember(project.id, (current) => ({
                                        ...current,
                                        channels: toggleListItem(
                                          current.channels,
                                          id,
                                          event.target.checked
                                        )
                                      }))
                                    }
                                    className="sr-only"
                                  />
                                  <span
                                    aria-hidden="true"
                                    className={cn(
                                      "mt-0.5 grid size-4 shrink-0 place-items-center rounded border",
                                      checked
                                        ? globallyEnabled
                                          ? "border-brand bg-brand text-brand-foreground"
                                          : "border-status-warning bg-status-warning/15 text-status-warning"
                                        : "border-input bg-card"
                                    )}
                                  >
                                    {checked && <Check className="size-3" strokeWidth={3} />}
                                  </span>
                                  <div className="min-w-0 flex-1 space-y-0.5">
                                    <div className="flex flex-wrap items-center gap-1.5 font-semibold text-foreground">
                                      <Icon className="size-3 text-muted-foreground" aria-hidden="true" />
                                      <span>{label}</span>
                                      {!globallyEnabled && (
                                        <Badge variant={checked ? "warning" : "outline"} className="px-1.5 text-[11px]">
                                          {checked ? "尚未启用" : "工作区未开启"}
                                        </Badge>
                                      )}
                                    </div>
                                    <p className="text-[11px] leading-snug text-muted-foreground">{hint}</p>
                                  </div>
                                </label>
                              );
                            })}
                          </div>

                          {noUsableChannel && (
                            <Alert variant="warning" className="flex items-start gap-2">
                              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                              <span>此项目没有可用渠道。请勾选已启用的渠道，或在快速接入中启用对应渠道。</span>
                            </Alert>
                          )}

                          {effectiveChannels.includes("public") &&
                            (member.directEdit || activeAgents.length > 0) && (
                              <Alert variant="info">
                                已同时勾选「公网中继」与写入/委派能力，通过 Worker Relay OAuth 2.1 授权的远程客户端均可触发相应能力。
                              </Alert>
                            )}
                        </div>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
