import * as React from "react";
import { ArrowRight, Check, X } from "lucide-react";
import { guideSteps, type GuideStep } from "@/lib/workspaceGuide";
import type { Channel, WorkspaceSettings } from "@/lib/workspace";
import { cn } from "@/lib/utils";
import { Button } from "../ui";

export type GuideTarget = "add" | "projects" | "channels" | "relay" | "connection" | "settings";

type GuideProps = {
  current: GuideStep;
  draft: WorkspaceSettings;
  running: boolean;
  busy: boolean;
  needsRelay: boolean;
  relayAttached: boolean;
  view: "public" | "extension";
  onGo: (target: GuideTarget) => void;
  onStart: () => void;
  onClose: () => void;
};

const channelNames = { public: "公网 MCP", extension: "浏览器扩展", local: "本地 MCP" };

export function WorkspaceGuide({
  current,
  draft,
  running,
  busy,
  needsRelay,
  relayAttached,
  view,
  onGo,
  onStart,
  onClose
}: GuideProps) {
  const [preview, setPreview] = React.useState<GuideStep>();
  const step = preview ?? current;
  const currentIndex = guideSteps.findIndex(([id]) => id === current);
  const enabled = draft.members.filter((m) => m.enabled);
  const reachable = (channel: Channel) =>
    draft.channels.includes(channel) && enabled.some((m) => m.channels.includes(channel));
  const selected = reachable(view)
    ? view
    : reachable("public")
      ? "public"
      : reachable("extension")
        ? "extension"
        : "local";
  const jump = (target: GuideTarget) => () => {
    setPreview(undefined);
    onGo(target);
  };

  function content() {
    switch (step) {
      case "add":
        return {
          title: draft.members.length ? "多个项目，共用一个 MCP 地址" : "先选一个项目，试试 RepoSpace",
          detail:
            "选择本地文件夹，或在添加窗口点击「试用隔离示例」。新项目默认关闭，开启项目并启动工作区后，授权的 AI 客户端才能访问。",
          action: "添加项目",
          run: jump("add")
        };
      case "access":
        return {
          title: current === "access" && enabled.length ? "项目和工作区要启用同一个渠道" : "决定 AI 能访问哪些项目",
          detail:
            current === "access" && enabled.length
              ? "展开项目的「配置」，勾选已启用的接入渠道，或回到「快速接入」启用项目允许的渠道。"
              : "打开项目名称旁的开关，初次使用建议保留只读。点「配置」可开放沙箱、直改或本地 Agent 委派。直改会直接写入本机文件。",
          action: draft.members.length ? "查看项目列表" : "添加项目",
          run: jump(draft.members.length ? "projects" : "add")
        };
      case "channel":
        return needsRelay
          ? {
              title: "确认自己的 Cloudflare Worker",
              detail:
                "没有中继时可展开部署步骤。已有中继就选用或填写它的 HTTPS 地址，确认归属后配对。只给自己的 Worker 提供管理令牌。",
              action: "配置中继",
              run: jump("relay")
            }
          : {
              title: "选择客户端的接入方式",
              detail:
                "使用 Gemini、ChatGPT 的 MCP 连接时，打开「公网 MCP」开关。使用 MCP SuperAssistant 时选「浏览器扩展」，无需 Cloudflare。本地 MCP 在「设置 → 高级设置」里。",
              action: "查看接入渠道",
              run: jump("channels")
            };
      case "start":
        return current === "start"
          ? {
              title: running ? "检查变更并应用到运行中的工作区" : "确认开放范围，再启动工作区",
              detail:
                draft.channels
                  .filter(reachable)
                  .map((channel) => {
                    const count = enabled.filter((m) => m.channels.includes(channel)).length;
                    return channelNames[channel] + "可访问 " + count + " 个项目";
                  })
                  .join("，") + "。同一渠道的客户端共享项目和权限。启动后请保持 Studio 服务运行。",
              action: running ? "保存并应用" : "启动工作区",
              run: onStart
            }
          : {
              title: "在页面底部管理工作区",
              detail:
                "检查各项目和接入渠道后再启动。修改运行中的配置后，点击「保存并应用」。扩大公网访问范围时，客户端需要重新授权。",
              action: "检查项目权限",
              run: jump("projects")
            };
      case "verify":
        if (current !== "verify")
          return {
            title: "用一次只读操作验证连接",
            detail:
              "启动后，在「快速接入」按客户端说明连接。让 AI 调用 list_projects，检查返回的项目和权限是否符合预期。",
            action: "查看接入说明",
            run: jump("connection")
          };
        if (selected === "public" && !relayAttached)
          return {
            title: "等待 Worker 连接",
            detail: "Studio 已启动。中继连通后再添加客户端。如果一直无法连接，请检查 Worker 地址、网络和出站代理。",
            action: "检查中继",
            run: jump("relay")
          };
        return {
          title: "在客户端核对可访问的项目",
          detail:
            (selected === "public"
              ? "把工作区的完整 MCP 地址添加到客户端，在自己的 Worker 页面批准授权。"
              : selected === "extension"
                ? "导出代理配置，在本机终端运行生成的命令，再连接浏览器扩展。"
                : "在「工作区设置 → 高级设置」复制地址和令牌，配置本机客户端。") +
            "让 AI 调用 list_projects 核对项目和权限，再指定项目 ID 开始工作。",
          action: selected === "local" ? "打开本地设置" : "查看接入说明",
          run: jump(selected === "local" ? "settings" : "connection")
        };
    }
  }

  const info = content();
  const canFinish = current === "verify" && (selected !== "public" || relayAttached);
  return (
    <section aria-label="使用引导" className="rounded-2xl border border-brand-border bg-card p-4 sm:px-5">
      <div className="flex items-center justify-between gap-2">
        <ol className="flex min-w-0 items-center gap-1 sm:gap-2">
          {guideSteps.map(([id, title], index) => (
            <li key={id} className="flex items-center gap-1 sm:gap-2">
              {index > 0 && <span className="hidden h-px w-2 bg-border sm:block lg:w-5" />}
              <button
                type="button"
                aria-label={"第 " + (index + 1) + " 步，" + title}
                aria-pressed={step === id}
                aria-current={current === id ? "step" : undefined}
                onClick={() => setPreview(id === current ? undefined : id)}
                className={cn(
                  "flex items-center gap-1.5 rounded-lg px-1 py-1 text-xs font-medium focus-visible:ring-2 focus-visible:ring-ring sm:px-1.5",
                  step === id ? "bg-brand-soft text-foreground" : "text-muted-foreground hover:bg-hover"
                )}
              >
                <span
                  className={cn(
                    "grid size-5 place-items-center rounded-full text-[11px] tabular-nums",
                    id === current
                      ? "bg-brand text-brand-foreground"
                      : index < currentIndex
                        ? "bg-brand-soft text-brand"
                        : "bg-secondary"
                  )}
                >
                  {index < currentIndex ? <Check className="size-3.5" /> : index + 1}
                </span>
                <span className={cn("whitespace-nowrap", step !== id && "hidden md:inline")}>{title}</span>
              </button>
            </li>
          ))}
        </ol>
        <Button
          variant="ghost"
          size="xs"
          aria-label="关闭使用引导"
          onClick={onClose}
          className="shrink-0 text-muted-foreground"
        >
          <span className="hidden sm:inline">{current === "verify" ? "关闭引导" : "跳过引导"}</span>
          <X className="size-3.5" />
        </Button>
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1 basis-80" aria-live="polite">
          <h2 className="font-semibold">{info.title}</h2>
          <p className="mt-1 max-w-3xl text-sm leading-relaxed text-muted-foreground">{info.detail}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {step !== current ? (
            <Button variant="ghost" size="sm" onClick={() => setPreview(undefined)}>
              回到当前步骤
            </Button>
          ) : (
            canFinish && (
              <Button size="sm" variant="outline" onClick={onClose}>
                <Check className="size-4" />
                已验证
              </Button>
            )
          )}
          <Button size="sm" onClick={info.run} disabled={busy}>
            {info.action}
            {step === "start" && current === "start" ? <Check className="size-4" /> : <ArrowRight className="size-4" />}
          </Button>
        </div>
      </div>
    </section>
  );
}
