import * as React from "react";
import {
  ArrowLeft,
  Bot,
  BookOpen,
  Check,
  FolderOpen,
  Folders,
  Inbox,
  LogOut,
  Moon,
  Play,
  Plus,
  Power,
  Rocket,
  Settings2,
  ShieldCheck,
  Sun
} from "lucide-react";
import {
  addProjectApi,
  createSampleProjectApi,
  listProjectsApi,
  logoutStudio,
  pickDirectoryApi,
  StudioApiError,
  notificationSummary,
  type SessionInfo,
  type StudioProject
} from "@/lib/api";
import {
  getWorkspace,
  updateWorkspace,
  type WorkspaceSettings,
  type WorkspaceState,
  type Channel
} from "@/lib/workspace";
import { normalizeUrlOrigin } from "@/lib/presets";
import { useColorScheme } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { Brand } from "@/components/Brand";
import { Alert, Button, Input, Label, ModalDialog, PanelErrorBoundary, StatusDot } from "@/components/ui";
import { HandoffWorker } from "@/components/HandoffWorker";
import {
  LocalMcpSettings,
  WorkspaceConnect,
  preferredChannel,
  relayRequirement,
  type QuickChannel
} from "@/components/workspace/WorkspaceConnect";
import { WorkspaceGuide, type GuideTarget } from "@/components/workspace/WorkspaceGuide";
import { rememberGuide, showGuideInitially, workspaceGuideStep } from "@/lib/workspaceGuide";
import { WorkspaceProjects } from "@/components/workspace/WorkspaceProjects";
import { WorkspaceAudit } from "@/components/workspace/WorkspaceAudit";
import { WorkspaceTasks } from "@/components/workspace/WorkspaceTasks";

const Advanced = React.lazy(() => import("./StudioDashboard").then((m) => ({ default: m.StudioDashboard })));
const tabs = [
  ["connect", "快速接入", Rocket],
  ["projects", "项目管理", Folders],
  ["tasks", "任务中心", Inbox],
  ["audit", "安全审计", ShieldCheck]
] as const;
type Tab = (typeof tabs)[number][0];

export function WorkspaceDashboard({ session, onSignedOut }: { session: SessionInfo; onSignedOut: () => void }) {
  const [data, setData] = React.useState<WorkspaceState>();
  const [draft, setDraft] = React.useState<WorkspaceSettings>();
  const [projects, setProjects] = React.useState<StudioProject[]>([]);
  const [native, setNative] = React.useState(false);
  const [guideOpen, setGuideOpen] = React.useState<boolean>();
  const [tab, setTab] = React.useState<Tab>("connect");
  const [view, setView] = React.useState<QuickChannel>("public");
  const [dialog, setDialog] = React.useState<"add" | "settings" | null>(null);
  const [directory, setDirectory] = React.useState("");
  const [nickname, setNickname] = React.useState("");
  const [legacy, setLegacy] = React.useState<string>();
  const [pending, setPending] = React.useState(0);
  const [error, setError] = React.useState("");
  const [message, setMessage] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [token, setToken] = React.useState("");
  const [remember, setRemember] = React.useState(true);
  const [approved, setApproved] = React.useState(false);
  const settingsSnapshot = React.useRef<WorkspaceSettings | undefined>(undefined);
  const [port, setPort] = React.useState("");
  const theme = useColorScheme();
  const fail = React.useCallback(
    (err: unknown) => {
      if (err instanceof StudioApiError && err.status === 401) {
        onSignedOut();
        return;
      }
      if (
        err instanceof StudioApiError &&
        (err.code === "RELAY_ADMIN_TOKEN_REQUIRED" || err.code === "RELAY_ADMIN_TOKEN_REJECTED")
      ) {
        setTab("connect");
        setView("public");
      }
      setError(err instanceof Error ? err.message : "操作失败，请重试。");
    },
    [onSignedOut]
  );

  function adopt(result: WorkspaceState) {
    setData(result);
    setDraft(result.settings);
    setPort(String(result.settings.port));
    const origin = normalizeUrlOrigin(result.settings.relayBaseUrl);
    setRemember(true);
    setApproved(Boolean(origin && (origin === result.pairedOrigin || origin === result.relayAdminTokenOrigin)));
    setToken("");
  }
  const load = React.useCallback(async () => {
    try {
      const list = await listProjectsApi();
      const result = await getWorkspace();
      setProjects(list.projects);
      setNative(list.nativeFolderPickerSupported);
      adopt(result);
      setGuideOpen((prev) => prev ?? showGuideInitially(result.settings));
      setView(preferredChannel(result.settings.channels));
      setError("");
    } catch (e) {
      fail(e);
    }
  }, [fail]);
  React.useEffect(() => {
    void load();
  }, [load]);
  React.useEffect(() => {
    if (legacy || !data) return;
    let live = true;
    const poll = async () => {
      try {
        const [current, summary] = await Promise.all([getWorkspace(), notificationSummary()]);
        if (!live) return;
        setPending(Object.values(summary.pendingCounts).reduce((sum, count) => sum + count, 0));
        if (current.revision !== data.revision) {
          setError("工作区已在其他窗口更新。请刷新后再编辑。");
        } else if (
          current.relayAttached !== data.relayAttached ||
          JSON.stringify(current.workerCredentials) !== JSON.stringify(data.workerCredentials)
        )
          setData(current);
      } catch (e) {
        if (live) fail(e);
      }
    };
    const timer = window.setInterval(() => void poll(), 4000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [data, legacy, fail]);

  React.useEffect(() => {
    if (guideOpen !== undefined) rememberGuide(guideOpen);
  }, [guideOpen]);

  async function perform(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await fn();
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }
  function go(next: Tab) {
    setTab(next);
    window.scrollTo(0, 0);
  }
  function open(which: "add" | "settings") {
    settingsSnapshot.current = draft;
    setError("");
    setDirectory("");
    setNickname("");
    setDialog(which);
  }
  if (legacy)
    return (
      <div className="flex h-dvh min-h-0 flex-col">
        <div className="flex items-center gap-3 border-b bg-card px-4 py-2 text-xs text-muted-foreground">
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setLegacy(undefined);
              void load();
            }}
          >
            <ArrowLeft className="size-4" />
            返回工作区
          </Button>
          高级 · 独立连接
        </div>
        <div className="min-h-0 flex-1 overflow-auto lg:[&_.studio-app-shell]:h-full">
          <React.Suspense fallback={<p className="p-6">正在加载独立连接…</p>}>
            <Advanced session={session} initialProjectId={legacy} onSignedOut={onSignedOut} />
          </React.Suspense>
        </div>
      </div>
    );
  if (!data || !draft)
    return (
      <div className="mx-auto max-w-lg space-y-5 p-8">
        <Brand />
        {error ? (
          <>
            <Alert variant="destructive">{error}</Alert>
            <Button onClick={load}>重新加载</Button>
          </>
        ) : (
          <p>正在打开工作区…</p>
        )}
      </div>
    );

  const dirty = JSON.stringify(draft) !== JSON.stringify(data.settings);
  const accessible = (s: WorkspaceSettings) =>
    s.members.filter((m) => m.enabled && m.channels.some((c) => s.channels.includes(c)));
  const active = data.active;
  const count = accessible(draft).length;
  const needsChannel = draft.channels.length === 0 && draft.members.some((m) => m.enabled);
  const onlyLocal =
    active?.channels.includes("local") &&
    accessible(active).every((m) => !m.channels.some((c) => c !== "local" && active.channels.includes(c)));
  const relay = relayRequirement(data, draft);
  const needsRelay =
    draft.channels.includes("public") &&
    accessible(draft).some((m) => m.channels.includes("public")) &&
    (!relay.origin || !approved || (relay.needsToken && !token.trim()));
  const step = workspaceGuideStep(draft, data.running, dirty, needsRelay);
  const goFromGuide = (target: GuideTarget) => {
    if (target === "add" || target === "settings") return open(target);
    if (target === "projects") go("projects");
    else {
      go("connect");
      if (target === "relay") setView("public");
      if (target === "connection") {
        const channels = draft.channels.filter((c) => accessible(draft).some((m) => m.channels.includes(c)));
        if (!channels.includes(view)) setView(preferredChannel(channels));
      }
    }
    const ids = {
      projects: "workspace-project-list",
      channels: "workspace-channels",
      relay: approved && relay.needsToken ? "workspace-admin" : "workspace-origin",
      connection: "workspace-connection"
    };
    window.requestAnimationFrame(() => {
      const field = document.getElementById(ids[target]);
      field?.scrollIntoView({ block: target === "relay" ? "center" : "start" });
      field?.focus({ preventScroll: true });
    });
  };
  const actionText = needsRelay ? "完成中继配置" : data.running ? "保存并应用" : "启动工作区";
  function change(next: WorkspaceSettings) {
    setDraft(next);
    setMessage("");
    setError("");
  }
  const apply = (action: "start" | "stop" | "rotate" | "save", channel?: Channel) =>
    perform(async () => {
      if (action === "start" && needsRelay) {
        go("connect");
        setView("public");
        window.requestAnimationFrame(() => {
          const field = document.getElementById(approved ? "workspace-admin" : "workspace-origin");
          field?.scrollIntoView({ block: "center" });
          field?.focus({ preventScroll: true });
        });
        setMessage(!approved ? "请先填写并确认 Worker 地址。" : "首次配对或扩大权限需要管理令牌。");
        return;
      }
      const next = await updateWorkspace(
        action,
        data.revision,
        action === "stop" || action === "rotate" ? undefined : draft,
        {
          channel,
          relayAdminToken:
            action === "start" && approved && draft.channels.includes("public") ? token || undefined : undefined,
          rememberRelayToken:
            action === "start" && remember && approved && token.trim() && data.workerCredentials ? true : undefined,
          approveRelayBaseUrl: approved
        }
      );
      if (action === "stop" || action === "rotate") {
        setData(next);
        setToken("");
      } else adopt(next);
      if (next.credentialWarning) setError(next.credentialWarning);
      if (action === "start" && !next.settings.channels.includes(view))
        setView(preferredChannel(next.settings.channels));
      setMessage(
        action === "start" && !next.running
          ? "已关闭全部访问并保存配置。"
          : action === "stop"
            ? "工作区已停止。"
            : action === "save"
              ? "配置已保存，服务未启动。"
              : action === "rotate"
                ? "旧令牌已失效，请更新客户端。"
                : "工作区已启动。新增项目或权限后，请更新对应渠道的凭据或重新授权。"
      );
    });
  const add = () =>
    perform(async () => {
      const { project } = await addProjectApi({
        projectRoot: directory.trim(),
        name: nickname.trim() || undefined,
        autoStart: false,
        clientPreset: "local-cli",
        tunnel: "none",
        safetyMode: "read-only-strict"
      });
      const list = await listProjectsApi();
      const next = await getWorkspace();
      setProjects(list.projects);
      if (next.revision !== data.revision) {
        setDialog(null);
        throw new Error("项目已添加，工作区设置已在其他窗口更新。请刷新后再调整权限。");
      }
      setData(next);
      setDraft({
        ...draft,
        members: next.settings.members.map((m) => draft.members.find((prev) => prev.id === m.id) ?? m)
      });
      setDialog(null);
      go("projects");
      setMessage("已添加「" + project.name + "」。请开启项目并检查权限后再应用。");
    });
  const notice = error ? (
    <Alert variant="destructive" role="alert" className="flex items-center justify-between gap-2">
      <span className="min-w-0 break-words">{error}</span>
      <Button variant="ghost" size="xs" onClick={() => setError("")}>
        关闭
      </Button>
    </Alert>
  ) : message ? (
    <Alert variant="info" role="status">
      {message}
    </Alert>
  ) : null;
  return (
    <div className="flex min-h-dvh flex-col bg-background text-foreground">
      <header className="border-b bg-card">
        <div className="mx-auto max-w-[1120px] px-4 sm:px-7">
          <div className="flex items-center justify-between gap-3 py-4">
            <div className="flex min-w-0 items-center gap-3">
              <Brand />
              <span className="h-4 w-px bg-border" />
              <span className="truncate text-sm font-medium text-muted-foreground">{draft.name}</span>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <Button
                variant="ghost"
                size="sm"
                aria-label="使用引导"
                aria-expanded={guideOpen}
                className={cn(guideOpen && "bg-brand-soft")}
                onClick={() => {
                  setGuideOpen(!guideOpen);
                  if (!guideOpen) window.scrollTo(0, 0);
                }}
              >
                <BookOpen className="size-4" />
                <span className="hidden sm:inline">使用引导</span>
              </Button>
              <Button variant="ghost" size="sm" onClick={() => open("settings")} aria-label="工作区设置">
                <Settings2 className="size-4" />
                <span className="hidden sm:inline">设置</span>
              </Button>
              <Button variant="ghost" size="sm" aria-label="切换主题" onClick={theme.toggle}>
                {theme.resolved === "dark" ? <Sun className="size-4" /> : <Moon className="size-4" />}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                aria-label="退出登录"
                onClick={() =>
                  perform(async () => {
                    await logoutStudio();
                    onSignedOut();
                  })
                }
              >
                <LogOut className="size-4" />
              </Button>
            </div>
          </div>
          <nav className="flex gap-3 overflow-x-auto sm:gap-7" aria-label="工作区">
            {tabs.map(([id, title, Icon]) => (
              <button
                key={id}
                onClick={() => go(id)}
                aria-current={tab === id ? "page" : undefined}
                className={cn(
                  "flex shrink-0 items-center gap-2 border-b-2 py-3 text-[13px] font-medium sm:text-sm",
                  tab === id
                    ? "border-brand text-foreground"
                    : "border-transparent text-muted-foreground hover:text-foreground"
                )}
              >
                <Icon className="hidden size-4 sm:block" />
                {title}
                {id === "projects" && <span className="hidden text-xs tabular-nums sm:inline">{projects.length}</span>}
                {id === "tasks" && pending > 0 && <BadgeNumber value={pending} />}
              </button>
            ))}
          </nav>
        </div>
      </header>
      <main className="mx-auto w-full min-w-0 max-w-[1120px] flex-1 space-y-5 px-4 py-6 sm:px-7 sm:py-8">
        {guideOpen && (
          <WorkspaceGuide
            key={step}
            current={step}
            draft={draft}
            view={view}
            running={data.running}
            needsRelay={needsRelay}
            relayAttached={data.relayAttached}
            busy={busy}
            onGo={goFromGuide}
            onStart={() => void apply("start")}
            onClose={() => setGuideOpen(false)}
          />
        )}
        {!dialog && notice}
        <PanelErrorBoundary resetKey={tab}>
          {tab === "connect" && (
            <WorkspaceConnect
              settings={draft}
              data={data}
              onChange={change}
              view={view}
              setView={setView}
              onProjects={() => go("projects")}
              onRotate={(c) => void apply("rotate", c)}
              token={token}
              setToken={setToken}
              remember={remember}
              setRemember={setRemember}
              refreshCredentials={async () => {
                const current = await getWorkspace();
                setData((prev) => prev && { ...prev, workerCredentials: current.workerCredentials });
              }}
              approved={approved}
              setApproved={setApproved}
            />
          )}
          {tab === "projects" && (
            <WorkspaceProjects
              projects={projects}
              settings={draft}
              onChange={change}
              busy={busy}
              onAdd={() => open("add")}
              onAgents={() => open("settings")}
              onAdvanced={(id) => {
                if (dirty) {
                  setError("请先保存或放弃当前工作区更改。");
                  return;
                }
                setLegacy(id);
                setToken("");
              }}
            />
          )}
          {tab === "tasks" && (
            <WorkspaceTasks
              projects={projects}
              settings={active ?? data.settings}
              running={data.running}
              onProjects={() => go("projects")}
            />
          )}
          {tab === "audit" && (
            <WorkspaceAudit projects={projects} settings={active ?? data.settings} running={data.running} />
          )}
        </PanelErrorBoundary>
      </main>
      <footer className="sticky bottom-0 z-20 border-t bg-card">
        <div className="mx-auto flex max-w-[1120px] flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-7">
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <StatusDot tone={data.running ? "success" : "neutral"} />
            <span>
              {active ? "运行中 · " + accessible(active).length + " 个项目" : "已停止"}
              {onlyLocal && " · 仅本机"}
            </span>
            {dirty && <span className="text-status-warning">尚未应用</span>}
            {relay.renew && draft.channels.includes("public") && (
              <span className="text-status-warning">应用后公网客户端需重新授权</span>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {dirty && (
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => {
                  adopt(data);
                  setError("");
                  setMessage("");
                }}
              >
                放弃更改
              </Button>
            )}
            {data.running
              ? count > 0 && (
                  <Button variant="outline" size="sm" disabled={busy} onClick={() => apply("stop")}>
                    <Power className="size-4" />
                    停止服务
                  </Button>
                )
              : dirty && (
                  <Button variant="outline" size="sm" disabled={busy} onClick={() => apply("save")}>
                    仅保存配置
                  </Button>
                )}
            {!count ? (
              data.running ? (
                <Button size="sm" disabled={busy} onClick={() => apply("start")}>
                  <Power className="size-4" />
                  保存并停止全部访问
                </Button>
              ) : needsChannel ? (
                tab !== "connect" ? (
                  <Button size="sm" disabled={busy} onClick={() => go("connect")}>
                    <Rocket className="size-4" />
                    选择接入渠道
                  </Button>
                ) : (
                  <span className="self-center text-xs text-muted-foreground">请先启用接入渠道</span>
                )
              ) : (
                <Button size="sm" disabled={busy} onClick={() => (tab === "projects" ? open("add") : go("projects"))}>
                  <Folders className="size-4" />
                  {tab === "projects" ? "添加项目" : "选择项目"}
                </Button>
              )
            ) : (
              (!data.running || dirty) && (
                <Button size="sm" disabled={busy} onClick={() => apply("start")}>
                  {data.running ? <Check className="size-4" /> : <Play className="size-4" />}
                  {actionText}
                </Button>
              )
            )}
          </div>
        </div>
      </footer>
      {dialog === "add" && (
        <ModalDialog
          open
          onClose={() => setDialog(null)}
          title="添加项目"
          preventDismiss={busy}
          description="选择一个本地文件夹。新项目默认关闭，在项目管理中选择权限后开放。"
          footer={
            <>
              <Button variant="ghost" disabled={busy} onClick={() => setDialog(null)}>
                取消
              </Button>
              <Button disabled={!directory.trim() || busy} onClick={add}>
                <Plus className="size-4" />
                添加到工作区
              </Button>
            </>
          }
        >
          <div className="space-y-4">
            {error && notice}
            <div className="space-y-2">
              <Label htmlFor="new-root">项目目录</Label>
              <div className="flex gap-2">
                <Input
                  id="new-root"
                  value={directory}
                  onChange={(e) => setDirectory(e.target.value)}
                  placeholder="粘贴本地绝对路径"
                />
                {native && (
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      perform(async () => {
                        const r = await pickDirectoryApi();
                        if (r.path) setDirectory(r.path);
                      })
                    }
                  >
                    <FolderOpen className="size-4" />
                    浏览
                  </Button>
                )}
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="new-name">项目名称</Label>
              <Input
                id="new-name"
                value={nickname}
                maxLength={120}
                onChange={(e) => setNickname(e.target.value)}
                placeholder="默认使用文件夹名称"
              />
            </div>
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => perform(async () => setDirectory((await createSampleProjectApi()).projectRoot))}
            >
              试用隔离示例
            </Button>
          </div>
        </ModalDialog>
      )}
      {dialog === "settings" && (
        <ModalDialog
          open
          title="工作区设置"
          onClose={() => {
            setDialog(null);
            setDraft(settingsSnapshot.current ?? draft);
            setPort(String(draft.port));
          }}
          preventDismiss={busy}
          maxWidthClass="max-w-2xl"
          footer={
            <Button
              disabled={busy || !draft.name.trim() || !Number.isInteger(+port) || +port < 1 || +port > 65535}
              onClick={() => {
                change({ ...draft, port: Number(port) });
                setDialog(null);
              }}
            >
              完成设置
            </Button>
          }
        >
          <div className="space-y-4">
            {notice}
            <div className="space-y-2">
              <Label htmlFor="ws-name">工作区名称</Label>
              <Input
                id="ws-name"
                maxLength={100}
                value={draft.name}
                onChange={(e) => change({ ...draft, name: e.target.value })}
              />
            </div>
            <details
              className="studio-disclosure rounded-xl border p-4"
              open={data.settings.channels.includes("local")}
            >
              <summary className="cursor-pointer text-sm font-medium">
                高级设置 <span className="ml-2 text-xs font-normal text-muted-foreground">服务端口与本地 MCP</span>
              </summary>
              <div className="mt-4 space-y-4">
                <div className="flex items-center justify-between gap-3">
                  <Label htmlFor="ws-port">服务端口</Label>
                  <Input
                    id="ws-port"
                    className="w-28"
                    type="number"
                    min={1}
                    max={65535}
                    value={port}
                    onChange={(e) => setPort(e.target.value)}
                  />
                </div>
                <LocalMcpSettings
                  settings={draft}
                  data={data}
                  onChange={change}
                  busy={busy}
                  onRotate={() => void apply("rotate", "local")}
                />
              </div>
            </details>
            <p className="text-sm text-muted-foreground">
              <Bot className="mr-1 inline size-4" />
              配置一次可执行路径，再为每个项目单独授权。移除路径会同时取消对应的项目选择。
            </p>
            <HandoffWorker
              projectRoot=""
              nativePickerSupported={native}
              paths={draft.agentPaths}
              onChange={(agentPaths) => {
                change({
                  ...draft,
                  agentPaths,
                  members: draft.members.map((m) => ({ ...m, agents: m.agents.filter((id) => !!agentPaths[id]) }))
                });
              }}
            />
            <p className="text-xs text-muted-foreground">
              RepoSpace {session.version} · 关闭 Studio 服务将停止共享工作区。独立连接按各自的配置运行。
            </p>
          </div>
        </ModalDialog>
      )}
    </div>
  );
}

function BadgeNumber({ value }: { value: number }) {
  return <span className="rounded-full bg-brand px-1.5 text-xs text-white">{value}</span>;
}
