import * as React from "react";
import { ArrowLeft, ChevronDown, FlaskConical, FolderLock, FolderOpen, Layers, RefreshCw, ShieldCheck, X } from "lucide-react";
import type { StudioProject } from "@/lib/api";
import { WorkspaceIllustration } from "./Brand";
import { ProjectSetupComposer } from "./ProjectSetupComposer";
import { Alert, Button, Input } from "./ui";

export function EmptyWorkspaceView({
  projectsLoadError,
  onRetryLoadProjects,
  draftRoot,
  manualOpen,
  manualPath,
  picking,
  creatingSample,
  error,
  nativePickerSupported,
  platform,
  suggestedNextPort,
  trustedRelayBaseUrl,
  manualInputRef,
  manualTriggerRef,
  onManualOpen,
  onManualPathChange,
  onManualSubmit,
  onCancelManualPath,
  onPickFolder,
  onTrySample,
  onResetDraft,
  onCreated
}: {
  projectsLoadError: string | null;
  onRetryLoadProjects: () => void;
  draftRoot: string;
  manualOpen: boolean;
  manualPath: string;
  picking: boolean;
  creatingSample: boolean;
  error: string | null;
  nativePickerSupported: boolean;
  platform?: string;
  suggestedNextPort: number;
  trustedRelayBaseUrl?: string;
  manualInputRef: React.RefObject<HTMLInputElement | null>;
  manualTriggerRef: React.RefObject<HTMLButtonElement | null>;
  onManualOpen: () => void;
  onManualPathChange: (next: string) => void;
  onManualSubmit: (event: React.FormEvent<HTMLFormElement>) => void;
  onCancelManualPath: () => void;
  onPickFolder: () => void;
  onTrySample: () => void;
  onResetDraft: () => void;
  onCreated: (created: StudioProject, autoStarted: boolean) => void;
}) {
  if (projectsLoadError) {
    return (
      <div className="flex flex-1 items-center justify-center p-8">
        <div className="w-full max-w-md space-y-3 text-center">
          <Alert variant="destructive" role="alert">
            {projectsLoadError}
          </Alert>
          <Button variant="outline" size="sm" onClick={onRetryLoadProjects}>
            <RefreshCw className="size-3.5" aria-hidden="true" />
            重新加载项目列表
          </Button>
        </div>
      </div>
    );
  }

  if (draftRoot) {
    return (
      <div className="scroll-area flex-1 overflow-y-auto px-4 py-5 sm:px-8 sm:pb-10 sm:pt-5">
        <div className="mx-auto w-full max-w-[54rem] space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={onResetDraft}
              className="-ml-2 text-muted-foreground hover:text-foreground"
            >
              <ArrowLeft className="size-3.5" aria-hidden="true" />
              返回欢迎页
            </Button>
            <span className="rounded-full border border-border bg-card px-2.5 py-0.5 font-mono text-xs text-muted-foreground">
              首次配置 · 默认只读
            </span>
          </div>

          <header className="space-y-1.5">
            <h1 className="text-2xl font-semibold tracking-[-0.025em] text-foreground">配置并启动项目</h1>
            <p className="text-sm text-muted-foreground">
              选择 AI 如何访问这个目录。默认仅允许读取，你可以随时在工作台调整权限。
            </p>
          </header>

          <ProjectSetupComposer
            mode="empty"
            resetKey={draftRoot}
            initialProjectRoot={draftRoot}
            suggestedPort={suggestedNextPort}
            nativePickerSupported={nativePickerSupported}
            platform={platform}
            trustedRelayBaseUrl={trustedRelayBaseUrl}
            onCancel={onResetDraft}
            onCleared={onResetDraft}
            onCreated={onCreated}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="scroll-area flex flex-1 flex-col overflow-x-hidden overflow-y-auto px-5 py-6 sm:px-8 sm:pb-16">
      <div className="mx-auto my-auto w-full max-w-3xl text-center">
        <WorkspaceIllustration />

        <h1 className="mt-6 text-[clamp(1.6rem,3vw,2.25rem)] font-semibold leading-snug tracking-[-0.03em] text-balance text-foreground">
          <span className="sr-only">RepoSpace — </span>让网页 AI 接管你的本地编程工作流
        </h1>
        <p className="mx-auto mt-3.5 max-w-[36rem] text-sm leading-7 text-balance text-muted-foreground sm:text-base">
          让 Gemini、ChatGPT 直接读取本地项目，调用 Codex、Claude Code、Antigravity 编写代码、执行测试和完成任务。
        </p>

        <ul
          aria-label="核心安全与接入特性"
          className="mx-auto mt-5 mb-7 flex flex-wrap items-center justify-center gap-2 text-xs text-muted-foreground"
        >
          <li className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1 shadow-xs">
            <FolderLock className="size-3.5 text-brand" aria-hidden="true" />
            <span>目录级隔离</span>
          </li>
          <li className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1 shadow-xs">
            <Layers className="size-3.5 text-brand" aria-hidden="true" />
            <span>Local / Public / Extension</span>
          </li>
          <li className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1 shadow-xs">
            <ShieldCheck className="size-3.5 text-brand" aria-hidden="true" />
            <span>默认只读 · 关键操作可审批</span>
          </li>
        </ul>

        {nativePickerSupported ? (
          <div className="space-y-3">
            <div className="flex flex-wrap justify-center gap-3 max-[360px]:flex-col">
              <Button
                size="lg"
                loading={picking}
                disabled={creatingSample}
                onClick={onPickFolder}
              >
                {!picking && <FolderOpen className="size-4" aria-hidden="true" />}
                {picking ? "正在选择…" : "选择文件夹"}
              </Button>
              <Button
                variant="outline"
                size="lg"
                loading={creatingSample}
                disabled={picking}
                onClick={onTrySample}
              >
                {!creatingSample && <FlaskConical className="size-4" aria-hidden="true" />}
                {creatingSample ? "正在创建副本…" : "试用隔离示例"}
              </Button>
            </div>

            {!manualOpen ? (
              <div>
                <button
                  ref={manualTriggerRef}
                  type="button"
                  onClick={onManualOpen}
                  className="cursor-pointer rounded px-1.5 py-0.5 text-xs text-muted-foreground underline decoration-border underline-offset-4 transition-colors [@media(hover:hover)]:hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  或手动输入本地路径
                </button>
              </div>
            ) : (
              <form
                onSubmit={onManualSubmit}
                onKeyDown={(event) => {
                  if (event.key === "Escape" && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    onCancelManualPath();
                  }
                }}
                className="mx-auto max-w-lg space-y-2 pt-1 text-left"
                noValidate
              >
                <div className="flex items-center gap-2">
                  <Input
                    ref={manualInputRef}
                    id="empty-manual-project-root"
                    type="text"
                    value={manualPath}
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    aria-label="项目根目录绝对路径"
                    placeholder={
                      platform === "win32"
                        ? "输入项目绝对路径，如 C:\\Users\\you\\projects\\my-app"
                        : "输入项目绝对路径，如 /Users/you/projects/my-app"
                    }
                    onChange={(e) => onManualPathChange(e.target.value)}
                    className="flex-1 font-mono text-xs"
                  />
                  <Button type="submit" className="shrink-0">
                    继续
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label="取消手动输入"
                    onClick={onCancelManualPath}
                  >
                    <X className="size-3.5" aria-hidden="true" />
                  </Button>
                </div>
              </form>
            )}
          </div>
        ) : (
          <form onSubmit={onManualSubmit} className="mx-auto max-w-lg space-y-4 text-left" noValidate>
            <div className="flex items-center gap-2">
              <Input
                ref={manualInputRef}
                id="empty-manual-project-root"
                type="text"
                value={manualPath}
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                aria-label="项目根目录绝对路径"
                placeholder={
                  platform === "win32"
                    ? "粘贴项目绝对路径，如 C:\\Users\\you\\projects\\my-app"
                    : "粘贴项目绝对路径，如 /Users/you/projects/my-app"
                }
                onChange={(e) => onManualPathChange(e.target.value)}
                className="flex-1 font-mono text-xs"
              />
            </div>
            <div className="flex flex-wrap justify-center gap-3 max-[360px]:flex-col">
              <Button type="submit" size="lg" disabled={creatingSample}>
                <FolderOpen className="size-4" aria-hidden="true" />
                选择文件夹
              </Button>
              <Button
                type="button"
                variant="outline"
                size="lg"
                loading={creatingSample}
                onClick={onTrySample}
              >
                {!creatingSample && <FlaskConical className="size-4" aria-hidden="true" />}
                {creatingSample ? "正在创建副本…" : "试用隔离示例"}
              </Button>
            </div>
          </form>
        )}

        <div className="mt-7">
          <details className="studio-disclosure mx-auto max-w-lg text-center">
            <summary className="mx-auto inline-flex select-none items-center gap-2 rounded px-1.5 py-1 text-xs text-muted-foreground transition-colors [@media(hover:hover)]:hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <ShieldCheck className="size-4" aria-hidden="true" />
              了解四种项目权限边界
              <ChevronDown className="disclosure-chevron size-3.5" aria-hidden="true" />
            </summary>
            <ul className="mt-2 space-y-2 rounded-xl border border-border bg-card p-4 text-left text-xs leading-relaxed text-muted-foreground shadow-xs">
              <li>
                <strong className="font-medium text-foreground">极致只读（默认）：</strong>
                仅检索所选目录并拦截 <code className="font-mono">.env</code> / <code className="font-mono">.ssh</code>，不可写入或执行命令。
              </li>
              <li>
                <strong className="font-medium text-foreground">只读 + Docker 沙箱：</strong>
                仅在过滤敏感文件的无网副本中运行测试，无法写回原目录。
              </li>
              <li>
                <strong className="font-medium text-foreground">委派给本地 Agent</strong> ·
                由选定的 Codex、Claude Code 或 Antigravity 在本机改代码，按项目和 Agent 的策略审批。
              </li>
              <li>
                <strong className="font-medium text-foreground">工作区直改</strong> ·
                已授权的 MCP 客户端可直接修改或删除项目文件，Studio 不逐次询问。Windows 需本机 NTFS 目录，macOS 和 Linux 需 Python 3。
              </li>
              <li>本地 Agent 需另行安装、配置并启用。RepoSpace 不提供宿主机 Shell 或桌面遥控。</li>
            </ul>
          </details>
        </div>

        {error && (
          <Alert variant="destructive" role="alert" className="mx-auto mt-4 max-w-lg text-left">
            {error}
          </Alert>
        )}
      </div>
    </div>
  );
}
