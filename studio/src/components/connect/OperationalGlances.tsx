import { ArrowRight, BellRing, Bot, RefreshCw, ShieldCheck } from "lucide-react";
import type { AuditLogEntry, AuditStats } from "@/lib/api";
import { PROVIDER_LABEL, type HandoffController } from "@/lib/handoff";
import { cn } from "@/lib/utils";
import { Alert, Badge, Button, StatusDot } from "../ui";

const TASK_STATUS_LABEL: Record<string, string> = {
  queued: "排队中",
  running: "执行中",
  succeeded: "已完成",
  failed: "失败",
  canceled: "已取消"
};

function summarizeAuditEntry(entry: AuditLogEntry): string {
  const s = entry.summary ?? {};
  if (typeof s.reason === "string") return s.reason;
  if (typeof s.path === "string") return s.path;
  if (Array.isArray(s.paths) && s.paths.length > 0) return `${s.paths.length} 个文件`;
  if (typeof s.command === "string") return s.command;
  if (typeof s.pattern === "string") return `/${s.pattern}/`;
  return "无附加路径";
}

export function OperationalGlances({
  isRunning,
  handoffConfigured,
  configuredAgentNames,
  handoff,
  auditDisabled,
  auditEntries,
  auditStats,
  onGoConfig,
  onGoApprovals,
  onGoAudit,
  onRefreshAudit
}: {
  isRunning: boolean;
  handoffConfigured: boolean;
  configuredAgentNames: string[];
  handoff: HandoffController;
  auditDisabled: boolean;
  auditEntries: AuditLogEntry[];
  auditStats?: AuditStats;
  onGoConfig: () => void;
  onGoApprovals: () => void;
  onGoAudit: () => void;
  onRefreshAudit: () => void;
}) {
  if (!handoffConfigured && auditDisabled) return null;

  const handoffTasks = handoff.state?.tasks ?? [];
  const pendingApprovalCount = handoffTasks.filter((t) => Boolean(t.permission)).length;
  const activeHandoffCount = handoffTasks.filter((t) => t.status === "queued" || t.status === "running").length;
  const allowedCount = auditStats?.allowed ?? auditEntries.filter((e) => e.action === "allow").length;
  const deniedCount = auditStats?.denied ?? auditEntries.filter((e) => e.action !== "allow").length;

  return (
    <div className="grid grid-cols-1 gap-4 border-t border-border pt-5 sm:grid-cols-2">
      {handoffConfigured && (
        <section
          aria-label="本地 Agent 委派状态"
          className="flex flex-col justify-between gap-3 rounded-xl border border-border bg-card p-4"
        >
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                <Bot className="size-3.5 text-muted-foreground" aria-hidden="true" />
                <span>Agent 委派与审批</span>
              </div>
              {isRunning ? (
                <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                  <StatusDot tone={handoff.state?.online ? "success" : "warning"} />
                  {handoff.state?.online ? "本地执行服务在线" : configuredAgentNames.length ? "等待本地执行服务连接" : "未配置 Agent"}
                </span>
              ) : (
                <Badge variant="outline">服务未运行</Badge>
              )}
            </div>

            <p className="text-xs leading-relaxed text-muted-foreground">
              <strong className="font-medium text-foreground">
                {configuredAgentNames.length > 0 ? `已配置 ${configuredAgentNames.join("、")}` : "请先在「模式配置」中选择执行任务的 Agent。"}
              </strong>
            </p>

            {pendingApprovalCount > 0 ? (
              <Alert variant="warning" className="flex items-center justify-between gap-2 py-2">
                <span className="inline-flex items-center gap-1.5 font-medium">
                  <BellRing className="size-3.5 shrink-0" aria-hidden="true" />
                  {pendingApprovalCount} 项操作等待本机审批
                </span>
                <Button size="xs" onClick={onGoApprovals}>
                  立即审批
                </Button>
              </Alert>
            ) : handoffTasks.length > 0 ? (
              <ul className="divide-y divide-border rounded-lg border border-border bg-secondary/20 text-xs">
                {handoffTasks.slice(0, 3).map((task) => (
                  <li key={task.taskId} className="flex items-center justify-between gap-2 px-2.5 py-1.5">
                    <span className="min-w-0 truncate text-foreground">
                      <span className="font-medium">{PROVIDER_LABEL[task.providerId] ?? task.providerId}</span>
                      <span className="mx-1 text-muted-foreground">·</span>
                      {task.title}
                    </span>
                    <Badge
                      variant={
                        task.status === "failed"
                          ? "destructive"
                          : task.status === "succeeded"
                            ? "success"
                            : "info"
                      }
                    >
                      {TASK_STATUS_LABEL[task.status] ?? task.status}
                    </Badge>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-muted-foreground">
                {isRunning
                  ? activeHandoffCount > 0
                    ? `当前有 ${activeHandoffCount} 个任务执行中。`
                    : "当前暂无 Agent 任务；委派请求和待审批操作会实时显示在「任务审批」。"
                  : "启动服务后可查看本地 Agent 的任务和审批请求。"}
              </p>
            )}
          </div>

          <div className="flex items-center justify-between gap-2 border-t border-border pt-2.5">
            <Button variant="ghost" size="xs" onClick={onGoConfig}>
              配置 Agent
            </Button>
            <Button variant="outline" size="xs" onClick={onGoApprovals}>
              任务审批
              <ArrowRight className="size-3" aria-hidden="true" />
            </Button>
          </div>
        </section>
      )}

      {!auditDisabled && (
        <section
          aria-label="最近安全审计动态"
          className={cn(
            "flex flex-col justify-between gap-3 rounded-xl border border-border bg-card p-4",
            !handoffConfigured && "sm:col-span-2"
          )}
        >
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                <ShieldCheck className="size-3.5 text-muted-foreground" aria-hidden="true" />
                <span>最近调用审计</span>
              </div>
              <span className="font-mono text-xs tabular-nums text-muted-foreground">
                允许 {allowedCount} · 拦截{" "}
                <span className={cn(deniedCount > 0 && "font-semibold text-status-danger")}>{deniedCount}</span>
              </span>
            </div>

            {auditEntries.length > 0 ? (
              <ul className="divide-y divide-border rounded-lg border border-border bg-secondary/20 text-xs">
                {auditEntries.slice(0, 3).map((entry, idx) => (
                  <li key={`${entry.timestamp}-${entry.tool}-${idx}`} className="flex items-center gap-2 px-2.5 py-1.5">
                    <StatusDot tone={entry.action === "allow" ? "success" : "danger"} />
                    <span className="shrink-0 font-mono text-xs font-medium text-foreground">{entry.tool}</span>
                    <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                      {summarizeAuditEntry(entry)}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-muted-foreground">
                审计日志已开启，目前尚未记录到工具调用。发送首问后可点击下方按钮核查。
              </p>
            )}
          </div>

          <div className="flex items-center justify-between gap-2 border-t border-border pt-2.5">
            <Button variant="ghost" size="xs" onClick={onRefreshAudit}>
              <RefreshCw className="size-3" aria-hidden="true" />
              刷新记录
            </Button>
            <Button variant="outline" size="xs" onClick={onGoAudit}>
              全部审计
              <ArrowRight className="size-3" aria-hidden="true" />
            </Button>
          </div>
        </section>
      )}
    </div>
  );
}
