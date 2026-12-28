import type { WorkspaceSettings } from "./workspace";

export const guideSteps = [
  ["add", "添加项目"],
  ["access", "项目权限"],
  ["channel", "接入渠道"],
  ["start", "启动服务"],
  ["verify", "连接验证"]
] as const;

export type GuideStep = (typeof guideSteps)[number][0];

export function workspaceGuideStep(
  draft: WorkspaceSettings,
  running: boolean,
  dirty: boolean,
  needsRelay: boolean
): GuideStep {
  if (!draft.members.length) return "add";
  const enabled = draft.members.filter((m) => m.enabled);
  if (!enabled.length) return "access";
  if (!draft.channels.length) return "channel";
  if (!enabled.some((m) => m.channels.some((c) => draft.channels.includes(c)))) return "access";
  if (needsRelay) return "channel";
  return running && !dirty ? "verify" : "start";
}

const storageKey = "repospace.workspace.guide";

export function showGuideInitially(settings: WorkspaceSettings) {
  try {
    const preference = localStorage.getItem(storageKey);
    if (preference !== null) return preference === "open";
  } catch {
    // The guide still works in memory if browser storage is disabled.
  }
  return !settings.members.length && !settings.channels.length;
}

export function rememberGuide(open: boolean) {
  try {
    localStorage.setItem(storageKey, open ? "open" : "closed");
  } catch {
    // Never block workspace setup on a browser storage error.
  }
}
