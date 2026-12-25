import * as React from "react";
import {
  Check,
  Copy,
  FolderOutput,
  Inbox,
  KeyRound,
  LogOut,
  Moon,
  Play,
  Plus,
  Rocket,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Square,
  Sun
} from "lucide-react";
import type { StudioProject } from "@/lib/api";
import { isCliManagedProject } from "@/lib/presets";
import type { ResolvedTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { StatusDot } from "./ui";

export type CommandTab = "connect" | "approvals" | "config" | "audit";

type CommandItem = {
  id: string;
  group: "项目" | "视图" | "操作";
  label: string;
  subtitle?: string;
  keywords: string;
  icon: React.ReactNode;
  trailing?: React.ReactNode;
  active?: boolean;
  onSelect: () => void;
};

export function CommandPalette({
  open,
  onClose,
  projects,
  selectedProject,
  activeTab,
  isRunning,
  canStart,
  canStop,
  canRotate,
  quickCopyUrl,
  resolvedTheme,
  onSelectProject,
  onSelectTab,
  onStartProject,
  onStopProject,
  onRotateKey,
  onOpenAddWizard,
  onOpenMultiExport,
  onToggleTheme,
  onSignOut
}: {
  open: boolean;
  onClose: () => void;
  projects: StudioProject[];
  selectedProject: StudioProject | null;
  activeTab: CommandTab;
  isRunning: boolean;
  canStart: boolean;
  canStop: boolean;
  canRotate: boolean;
  quickCopyUrl: string | null;
  resolvedTheme: ResolvedTheme;
  onSelectProject: (id: string) => void;
  onSelectTab: (tab: CommandTab) => void;
  onStartProject: () => void;
  onStopProject: () => void;
  onRotateKey: () => void;
  onOpenAddWizard: () => void;
  onOpenMultiExport: () => void;
  onToggleTheme: () => void;
  onSignOut: () => void;
}) {
  const dialogRef = React.useRef<HTMLDialogElement>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const listRef = React.useRef<HTMLDivElement>(null);
  const [query, setQuery] = React.useState("");
  const [highlightIndex, setHighlightIndex] = React.useState(0);

  React.useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      setQuery("");
      setHighlightIndex(0);
      dialog.showModal();
      window.requestAnimationFrame(() => inputRef.current?.focus());
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  const items = React.useMemo<CommandItem[]>(() => {
    const list: CommandItem[] = [];

    for (const project of projects) {
      const running = Boolean(project.status.running);
      const isSelected = project.id === selectedProject?.id;
      const isCli = isCliManagedProject(project);
      list.push({
        id: `project:${project.id}`,
        group: "项目",
        label: project.name,
        subtitle: project.projectRoot,
        keywords: `${project.name} ${project.projectRoot} ${project.port} project 项目`,
        icon: <StatusDot tone={running ? "success" : "neutral"} pulse={running} />,
        active: isSelected,
        trailing: (
          <span className="flex shrink-0 items-center gap-1.5">
            {isCli && <span className="cli-badge">CLI</span>}
            <span className="font-mono text-xs tabular-nums text-muted-foreground">:{project.port}</span>
            {isSelected && <Check className="size-3.5 text-brand" aria-hidden="true" />}
          </span>
        ),
        onSelect: () => onSelectProject(project.id)
      });
    }

    if (selectedProject) {
      const tabs: Array<{ id: CommandTab; label: string; keywords: string; icon: React.ReactNode }> = [
        { id: "connect", label: "快速接入", keywords: "connect 接入 mcp url", icon: <Rocket className="size-3.5" /> },
        { id: "approvals", label: "任务审批", keywords: "approvals 审批 handoff agent", icon: <Inbox className="size-3.5" /> },
        { id: "config", label: "模式配置", keywords: "config settings 配置 权限 端口 relay", icon: <SlidersHorizontal className="size-3.5" /> },
        { id: "audit", label: "安全审计", keywords: "audit log 审计 日志 拦截", icon: <ShieldCheck className="size-3.5" /> }
      ];
      for (const tab of tabs) {
        list.push({
          id: `tab:${tab.id}`,
          group: "视图",
          label: `切换到「${tab.label}」`,
          subtitle: selectedProject.name,
          keywords: `${tab.label} ${tab.keywords}`,
          icon: <span className="text-muted-foreground">{tab.icon}</span>,
          active: activeTab === tab.id,
          trailing: activeTab === tab.id ? <Check className="size-3.5 text-brand" aria-hidden="true" /> : undefined,
          onSelect: () => onSelectTab(tab.id)
        });
      }

      if (quickCopyUrl) {
        list.push({
          id: "action:copy-url",
          group: "操作",
          label: "复制当前 MCP 地址",
          subtitle: quickCopyUrl,
          keywords: "copy url endpoint 复制 地址 mcp",
          icon: <Copy className="size-3.5 text-muted-foreground" />,
          onSelect: () => {
            void navigator.clipboard?.writeText(quickCopyUrl).catch(() => undefined);
          }
        });
      }

      if (!isRunning && canStart) {
        list.push({
          id: "action:start",
          group: "操作",
          label: `启动「${selectedProject.name}」服务`,
          keywords: "start run 启动 服务",
          icon: <Play className="size-3.5 text-status-success" />,
          onSelect: onStartProject
        });
      }

      if (isRunning && canStop) {
        list.push({
          id: "action:stop",
          group: "操作",
          label: `停止「${selectedProject.name}」服务`,
          keywords: "stop 停止 服务",
          icon: <Square className="size-3.5 text-status-danger" />,
          onSelect: onStopProject
        });
      }

      if (isRunning && canRotate) {
        list.push({
          id: "action:rotate",
          group: "操作",
          label: "轮换当前项目密钥并重启",
          keywords: "rotate token key 轮换 密钥",
          icon: <KeyRound className="size-3.5 text-muted-foreground" />,
          onSelect: onRotateKey
        });
      }
    }

    list.push({
      id: "action:add-project",
      group: "操作",
      label: "新增授权项目",
      keywords: "add new project 新增 添加 项目",
      icon: <Plus className="size-3.5 text-muted-foreground" />,
      onSelect: onOpenAddWizard
    });

    if (projects.length > 0) {
      list.push({
        id: "action:multi-export",
        group: "操作",
        label: "多项目联合导出",
        keywords: "export multi superassistant 联合 导出",
        icon: <FolderOutput className="size-3.5 text-muted-foreground" />,
        onSelect: onOpenMultiExport
      });
    }

    list.push({
      id: "action:theme",
      group: "操作",
      label: resolvedTheme === "dark" ? "切换为浅色主题" : "切换为深色主题",
      keywords: "theme dark light 主题 浅色 深色",
      icon:
        resolvedTheme === "dark" ? (
          <Sun className="size-3.5 text-muted-foreground" />
        ) : (
          <Moon className="size-3.5 text-muted-foreground" />
        ),
      onSelect: onToggleTheme
    });

    list.push({
      id: "action:lock",
      group: "操作",
      label: "锁定控制面板",
      keywords: "lock logout signout 锁定 退出",
      icon: <LogOut className="size-3.5 text-muted-foreground" />,
      onSelect: onSignOut
    });

    return list;
  }, [
    projects,
    selectedProject,
    activeTab,
    isRunning,
    canStart,
    canStop,
    canRotate,
    quickCopyUrl,
    resolvedTheme,
    onSelectProject,
    onSelectTab,
    onStartProject,
    onStopProject,
    onRotateKey,
    onOpenAddWizard,
    onOpenMultiExport,
    onToggleTheme,
    onSignOut
  ]);

  const filtered = React.useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return items;
    return items.filter(
      (item) =>
        item.label.toLowerCase().includes(needle) ||
        (item.subtitle?.toLowerCase().includes(needle) ?? false) ||
        item.keywords.toLowerCase().includes(needle)
    );
  }, [items, query]);

  React.useEffect(() => {
    setHighlightIndex(0);
  }, [query]);

  function runItem(item: CommandItem) {
    dialogRef.current?.close();
    item.onSelect();
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setHighlightIndex((prev) => (filtered.length ? (prev + 1) % filtered.length : 0));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setHighlightIndex((prev) => (filtered.length ? (prev - 1 + filtered.length) % filtered.length : 0));
    } else if (event.key === "Home") {
      event.preventDefault();
      setHighlightIndex(0);
    } else if (event.key === "End") {
      event.preventDefault();
      setHighlightIndex(Math.max(0, filtered.length - 1));
    } else if (event.key === "Enter" && filtered[highlightIndex]) {
      event.preventDefault();
      runItem(filtered[highlightIndex]);
    }
  }

  React.useEffect(() => {
    const activeEl = listRef.current?.querySelector<HTMLElement>(`[data-cmd-index="${highlightIndex}"]`);
    activeEl?.scrollIntoView({ block: "nearest" });
  }, [highlightIndex]);

  const groups: Array<{ name: CommandItem["group"]; entries: Array<{ item: CommandItem; flatIndex: number }> }> = [];
  filtered.forEach((item, flatIndex) => {
    const existing = groups.find((g) => g.name === item.group);
    if (existing) existing.entries.push({ item, flatIndex });
    else groups.push({ name: item.group, entries: [{ item, flatIndex }] });
  });

  return (
    <dialog
      ref={dialogRef}
      aria-label="快速跳转与命令面板"
      onClose={onClose}
      onClick={(event) => {
        if (event.target === dialogRef.current) {
          dialogRef.current.close();
        }
      }}
      className="studio-command"
    >
      <div className="flex items-center gap-2.5 border-b border-border px-4 py-3">
        <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="搜索项目、切换视图或执行快捷操作…"
          aria-label="搜索命令或项目"
          className="min-w-0 flex-1 bg-transparent text-sm text-foreground placeholder:text-muted-foreground/75 focus:outline-none"
        />
        <kbd className="hidden rounded border border-border bg-secondary px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground sm:inline-block">
          ESC
        </kbd>
      </div>

      <div ref={listRef} role="listbox" aria-label="快捷选项" className="scroll-area min-h-0 flex-1 overflow-y-auto p-2">
        {filtered.length === 0 ? (
          <div className="px-3 py-8 text-center text-xs text-muted-foreground">
            没有匹配「{query}」的项目或命令
          </div>
        ) : (
          <div className="space-y-3">
            {groups.map((group) => (
              <div key={group.name} className="space-y-0.5">
                <div className="px-2.5 py-1 text-[11px] font-medium text-muted-foreground">{group.name}</div>
                {group.entries.map(({ item, flatIndex }) => {
                  const highlighted = flatIndex === highlightIndex;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="option"
                      aria-selected={highlighted}
                      data-cmd-index={flatIndex}
                      onMouseEnter={() => setHighlightIndex(flatIndex)}
                      onClick={() => runItem(item)}
                      className={cn(
                        "flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm transition-colors duration-[var(--dur-instant)]",
                        highlighted ? "bg-selected text-foreground" : "text-foreground/90"
                      )}
                    >
                      <span className="flex size-5 shrink-0 items-center justify-center">{item.icon}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">{item.label}</span>
                        {item.subtitle && (
                          <span className="block truncate font-mono text-xs text-muted-foreground">
                            {item.subtitle}
                          </span>
                        )}
                      </span>
                      {item.trailing}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="flex items-center justify-between border-t border-border bg-muted/40 px-4 py-2 text-[11px] text-muted-foreground">
        <span>↑↓ 选择 · Enter 执行</span>
        <span className="font-mono">⌘K / Ctrl+K</span>
      </div>
    </dialog>
  );
}
