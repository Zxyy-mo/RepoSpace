import type { BridgeStatusSnapshot, ExportReceipt, ExportTarget, SafetyMode } from "./api";

export function canCopyValue(value: string, disabled = false): boolean {
  const placeholder = /••••••|<[^<>\s]*(?:TOKEN|OAUTH|SECRET)[^<>\s]*>/i;
  return !disabled && Boolean(value.trim()) && !placeholder.test(value);
}

export type ProjectExport = ExportReceipt & { projectId: string };

export function currentExport(
  receipt: ProjectExport | null,
  projectId: string,
  target: ExportTarget,
  status: BridgeStatusSnapshot | null
): ProjectExport | null {
  if (!receipt || !status?.running || !status.credentialVersion || !status.runtimePid) return null;
  return receipt.projectId === projectId && receipt.target === target &&
    receipt.runtimePid === status.runtimePid && receipt.credentialVersion === status.credentialVersion
    ? receipt : null;
}

export function auditHint(mode: SafetyMode, enabled?: boolean): string {
  if (mode === "read-only-strict") {
    return "极致只读已关闭 Studio 审计日志，可在客户端工具卡片查看每次读取与路径。";
  }
  return enabled
    ? "可在「安全审计」标签页查看工具调用记录与拦截原因。"
    : "当前未启用 Studio 审计日志，可在客户端工具卡片查看调用详情。";
}
