import * as React from "react";
import {
  Inbox,
  KeyRound,
  Play,
  RefreshCw,
  Rocket,
  ShieldCheck,
  SlidersHorizontal,
  Square,
  Terminal
} from "lucide-react";
import type { BridgeStatusSnapshot, SafetyMode, StudioProject } from "@/lib/api";
import { projectModeSummaryLabel, safetyShortLabel } from "@/lib/presets";
import { cn } from "@/lib/utils";
import { CopyButton } from "./CopyButton";
import { Button, StatusDot } from "./ui";

export type WorkspaceTab = "connect" | "approvals" | "config" | "audit";

export const WORKSPACE_TABS: ReadonlyArray<{ id: WorkspaceTab; label: string; icon: React.ReactNode }> = [
  { id: "connect", label: "快速接入", icon: <Rocket className="size-3.5" aria-hidden="true" /> },
  { id: "approvals", label: "任务审批", icon: <Inbox className="size-3.5" aria-hidden="true" /> },
  { id: "config", label: "模式配置", icon: <SlidersHorizontal className="size-3.5" aria-hidden="true" /> },
  { id: "audit", label: "安全审计", icon: <ShieldCheck className="size-3.5" aria-hidden="true" /> }
];

export function WorkspaceHeader({
  project,
  status,
  activeMode,
  activeTab,
  isCliVisual,
  isRunning,
  isLegacyBridge,
  isSelectedOAuthRelay,
  cannotRestartInStudio,
  needsRelay,
  quickCopyUrl,
  inspecting,
  busyAction,
  pendingApprovalsCount,
  activeHandoffTasksCount,
  isFormDirty,
  auditDisabled,
  auditTotal,
  hasUnseenDenied,
  tabRefs,
  onTabSelect,
  onTabKeyDown,
  onRefresh,
  onRotate,
  onStop,
  onStart,
  onOpenCliGuide,
  onOpenRelayConfig
}: {
  project: StudioProject;
  status: BridgeStatusSnapshot | null;
  activeMode: SafetyMode;
  activeTab: WorkspaceTab;
  isCliVisual: boolean;
  isRunning: boolean;
  isLegacyBridge: boolean;
  isSelectedOAuthRelay: boolean;
  cannotRestartInStudio: boolean;
  needsRelay: boolean;
  quickCopyUrl: string | null;
  inspecting: boolean;
  busyAction: "start" | "stop" | "rotate" | "export" | "save" | "convert" | null;
  pendingApprovalsCount: number;
  activeHandoffTasksCount: number;
  isFormDirty: boolean;
  auditDisabled: boolean;
  auditTotal: number;
  hasUnseenDenied: boolean;
  tabRefs: React.MutableRefObject<Record<WorkspaceTab, HTMLButtonElement | null>>;
  onTabSelect: (tab: WorkspaceTab) => void;
  onTabKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => void;
  onRefresh: () => void;
  onRotate: () => void;
  onStop: () => void;
  onStart: () => void;
  onOpenCliGuide: () => void;
  onOpenRelayConfig: () => void;
}) {
  const displayPort = isRunning ? (status?.configSummary?.port ?? project.port) : (project.savedPort ?? project.port);

  return (
    <header className={cn("shrink-0 border-b", isCliVisual ? "cli-header-bar" : "border-border bg-card/70")}>
      {/* Stable single-row project bar across all 4 tabs (zero height/control jumps on desktop & mobile) */}
      <div className="flex h-14 items-center gap-2.5 px-4 sm:h-15 sm:gap-4 sm:px-7">
        <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-2.5">
          <h1
            title={project.name}
            className="min-w-0 truncate text-base font-semibold tracking-[-0.02em] text-foreground sm:max-w-[48%] sm:text-lg"
          >
            {project.name}
          </h1>
          {isCliVisual && <span className="cli-badge shrink-0">CLI</span>}

          <span
            title={isRunning && status?.runtimePid ? `PID ${status.runtimePid}` : undefined}
            className={cn(
              "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs",
              isRunning
                ? "border-status-success/25 bg-status-success/8 text-foreground"
                : "border-border bg-secondary/70 text-muted-foreground"
            )}
          >
            <StatusDot tone={isRunning ? "success" : "neutral"} pulse={isRunning} />
            <span className="max-[400px]:sr-only">
              {isLegacyBridge ? (isRunning ? "旧版运行中" : "旧版 Relay") : isRunning ? "运行中" : "已停止"}
            </span>
            <span className="font-mono tabular-nums text-muted-foreground">:{displayPort}</span>
          </span>

          <span className="hidden shrink-0 items-center gap-1.5 border-l border-border pl-3 text-xs text-muted-foreground xl:inline-flex">
            <span>{projectModeSummaryLabel(project, status)}</span>
            <span className="text-border" aria-hidden="true">/</span>
            <span>{safetyShortLabel(activeMode)}</span>
          </span>
        </div>

        {/* Consistent Lifecycle Controls across every tab */}
        <div className="ml-auto flex shrink-0 items-center gap-1.5 sm:gap-2">
          {isRunning && !isLegacyBridge && quickCopyUrl && (
            <CopyButton
              value={quickCopyUrl}
              label="复制地址"
              ariaLabel="复制 MCP 地址"
              size="xs"
              className="hidden md:inline-flex"
            />
          )}

          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="刷新项目状态"
            title="刷新状态"
            disabled={inspecting}
            onClick={onRefresh}
            className="text-muted-foreground hover:text-foreground"
          >
            <RefreshCw className={cn("size-3.5", inspecting && "animate-spin motion-reduce:animate-none")} aria-hidden="true" />
          </Button>

          {isRunning || isLegacyBridge ? (
            <>
              {!isLegacyBridge && (
                <Button
                  variant="outline"
                  size="xs"
                  title={isSelectedOAuthRelay ? "轮换 Worker Relay 配对密钥并重启" : "轮换 Bearer Token 并重启"}
                  aria-label="轮换密钥"
                  loading={busyAction === "rotate"}
                  disabled={busyAction !== null && busyAction !== "rotate"}
                  onClick={onRotate}
                  className="sm:h-8 sm:px-2.5 max-sm:size-8 max-sm:px-0"
                >
                  {busyAction !== "rotate" && <KeyRound className="size-3.5" aria-hidden="true" />}
                  <span className="hidden sm:inline">{busyAction === "rotate" ? "轮换中…" : "轮换密钥"}</span>
                </Button>
              )}
              <Button
                variant="danger-outline"
                size="xs"
                title="停止 MCP 服务"
                loading={busyAction === "stop"}
                disabled={busyAction !== null && busyAction !== "stop"}
                onClick={onStop}
                className="sm:h-8 sm:px-3"
              >
                {busyAction !== "stop" && <Square className="size-3" aria-hidden="true" />}
                <span>
                  {busyAction === "stop" ? "停止中…" : (
                    <>
                      <span className="sm:hidden">停止</span>
                      <span className="hidden sm:inline">停止服务</span>
                    </>
                  )}
                </span>
              </Button>
            </>
          ) : cannotRestartInStudio ? (
            <Button variant="outline" size="xs" onClick={onOpenCliGuide} className="sm:h-8 sm:px-3">
              <Terminal className="size-3.5" aria-hidden="true" />
              <span className="max-[420px]:hidden">CLI 指引</span>
            </Button>
          ) : needsRelay ? (
            <Button size="xs" variant="outline" onClick={onOpenRelayConfig} className="sm:h-8 sm:px-3">
              <SlidersHorizontal className="size-3.5" aria-hidden="true" />
              <span>配置中继</span>
            </Button>
          ) : (
            <Button
              size="xs"
              loading={busyAction === "start"}
              disabled={busyAction !== null && busyAction !== "start"}
              onClick={onStart}
              className="sm:h-8 sm:px-3"
            >
              {busyAction !== "start" && <Play className="size-3.5" aria-hidden="true" />}
              <span>
                {busyAction === "start" ? "启动中…" : (
                  <>
                    <span className="sm:hidden">启动</span>
                    <span className="hidden sm:inline">启动服务</span>
                  </>
                )}
              </span>
            </Button>
          )}
        </div>
      </div>

      {/* Accessible 4-Tab Strip */}
      <div
        role="tablist"
        aria-label="项目工作区视图"
        onKeyDown={onTabKeyDown}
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
              onClick={() => onTabSelect(tab.id)}
              className={cn(
                "studio-tab inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-md px-2.5 text-sm font-medium max-sm:flex-1 max-[360px]:px-1.5 max-[360px]:text-xs sm:gap-2 transition-colors",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                selected ? "text-foreground" : "text-muted-foreground [@media(hover:hover)]:hover:text-foreground"
              )}
            >
              <span className="hidden sm:inline">{tab.icon}</span>
              <span>{tab.label}</span>
              {tab.id === "approvals" && pendingApprovalsCount > 0 && (
                <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-status-danger px-1 font-mono text-[11px] font-semibold tabular-nums text-white">
                  {pendingApprovalsCount}
                  <span className="sr-only">项等待审批</span>
                </span>
              )}
              {tab.id === "approvals" && pendingApprovalsCount === 0 && activeHandoffTasksCount > 0 && (
                <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-secondary px-1 font-mono text-[11px] font-semibold tabular-nums text-foreground">
                  {activeHandoffTasksCount}
                  <span className="sr-only">个任务进行中</span>
                </span>
              )}
              {tab.id === "config" && isFormDirty && (
                <>
                  <StatusDot tone="warning" />
                  <span className="sr-only">（有未保存的配置更改）</span>
                </>
              )}
              {tab.id === "audit" &&
                (auditDisabled ? (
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
                ))}
            </button>
          );
        })}
      </div>
    </header>
  );
}
