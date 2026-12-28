import * as React from "react";
import { ArrowRight, Globe, Laptop, Plug, RefreshCw, ShieldCheck } from "lucide-react";
import { detectLocalProxyApi, type RelayOAuthStatus } from "@/lib/api";
import { normalizeUrlOrigin } from "@/lib/presets";
import { cn } from "@/lib/utils";
import {
  exportWorkspaceExtension,
  revealWorkspaceToken,
  workspaceExpansion,
  type Channel,
  type WorkspaceSettings,
  type WorkspaceState
} from "@/lib/workspace";
import { Alert, Badge, Button, CodeBlock, Input, Label, StatusDot, Switch } from "../ui";
import { CopyButton } from "../CopyButton";
import { PublicClientGuides, type PublicClientGuideId } from "../connect/PublicClientGuides";
import { WorkerCredentialsPanel } from "./WorkerCredentialsPanel";
import { WorkerRelayDeployGuide } from "../WorkerRelayDeployGuide";

const cards = [
  { id: "public", title: "公网 MCP", icon: Globe, detail: "通过 Cloudflare 中继连接 Gemini、ChatGPT 等客户端" },
  { id: "extension", title: "浏览器扩展", icon: Plug, detail: "通过 MCP SuperAssistant 和本机代理连接，无需公网中继" }
] as const;

export type QuickChannel = (typeof cards)[number]["id"];

export function preferredChannel(channels: Channel[]): QuickChannel {
  return channels.includes("extension") && !channels.includes("public") ? "extension" : "public";
}

export function relayRequirement(data: WorkspaceState, settings: WorkspaceSettings) {
  const origin = normalizeUrlOrigin(settings.relayBaseUrl);
  const paired = !!origin && origin === data.pairedOrigin;
  const saved = data.workerCredentials?.find((entry) => entry.origin === origin);
  const renew = paired && workspaceExpansion(data.publicMembers, settings, data.publicAgentPaths);
  return {
    paired,
    renew,
    origin,
    saved,
    needsToken: !saved?.hasToken && (!paired || renew) && (!origin || data.relayAdminTokenOrigin !== origin)
  };
}

function PublicGuide({ data, approved }: { data: WorkspaceState; approved: boolean }) {
  const [guide, setGuide] = React.useState<PublicClientGuideId>("gemini");
  const [oauth, setOAuth] = React.useState<RelayOAuthStatus | null>(null);
  const [open, setOpen] = React.useState(false);
  const section = React.useRef<HTMLDetailsElement>(null);
  if (!data.pairedOrigin || !data.relayConnectorId || !data.active) return null;
  return (
    <PublicClientGuides
      project={{ id: "workspace", name: data.active.name, projectRoot: data.relayRoot }}
      status={null}
      safeEndpointUrl={data.publicUrl ?? null}
      effectiveRelayBaseUrl={data.pairedOrigin}
      effectiveConnectorId={data.relayConnectorId}
      relayProxyUrl={data.active.relayProxyUrl}
      relayUrlApproved={approved}
      hasSavedAdminToken={data.workerCredentials?.some((item) => item.origin === data.pairedOrigin && item.hasToken)}
      hasRelayOriginMismatch={false}
      publicClientGuide={guide}
      onPublicClientGuideChange={setGuide}
      oauthStatus={oauth}
      onOAuthStatusChange={setOAuth}
      staticClientPanelOpen={open}
      onStaticClientPanelOpenChange={setOpen}
      oauthSectionRef={section}
      onOpenStaticClientSection={() => {
        setOpen(true);
        if (section.current) {
          section.current.open = true;
          section.current.scrollIntoView({ block: "nearest" });
        }
      }}
    />
  );
}

function Credentials({
  data,
  channel,
  onRotate
}: {
  data: WorkspaceState;
  channel: "local" | "extension";
  onRotate: () => void;
}) {
  const [token, setToken] = React.useState("");
  const [receipt, setReceipt] = React.useState<{ filePath: string; proxyCommand: string }>();
  const [error, setError] = React.useState("");
  const [confirm, setConfirm] = React.useState(false);
  const url = data.url!;
  const envName = "REPOSPACE_WORKSPACE_TOKEN";
  const reveal = async () => {
    setError("");
    if (token) {
      setToken("");
      return;
    }
    try {
      setToken((await revealWorkspaceToken(channel, data.revision)).token);
    } catch (err) {
      setError((err as Error).message);
    }
  };
  const exportConfig = async () => {
    try {
      setReceipt(await exportWorkspaceExtension(data.revision));
    } catch (err) {
      setError((err as Error).message);
    }
  };
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {channel === "local" ? (
          <Button size="sm" variant="outline" onClick={reveal}>
            {token ? "隐藏令牌" : "显示本地令牌"}
          </Button>
        ) : (
          <Button size="sm" variant="outline" onClick={exportConfig}>
            导出代理配置
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={() => setConfirm(!confirm)}>
          轮换令牌
        </Button>
      </div>
      {confirm && (
        <Alert variant="warning">
          旧令牌将失效，需要更新这个渠道的客户端。
          <Button className="ml-2" size="xs" onClick={onRotate}>
            确认轮换
          </Button>
        </Alert>
      )}
      {error && <Alert variant="destructive">{error}</Alert>}
      {token && <CodeBlock title="本地令牌 · 请勿发送到对话中" code={token} />}
      {channel === "local" ? (
        <details className="studio-disclosure rounded-xl bg-secondary/50 p-4 text-sm">
          <summary className="cursor-pointer font-medium">本地客户端配置</summary>
          <div className="mt-3 space-y-3">
            <p>在客户端环境中将 {envName} 设为本地令牌，保存配置后重新打开客户端。</p>
            <CodeBlock
              title="Codex · config.toml"
              code={'[mcp_servers.repospace]\nurl = "' + url + '"\nbearer_token_env_var = "' + envName + '"'}
            />
            <CodeBlock
              title="Claude Code · .mcp.json"
              code={JSON.stringify(
                {
                  mcpServers: {
                    repospace: { type: "http", url, headers: { Authorization: "Bearer ${REPOSPACE_WORKSPACE_TOKEN}" } }
                  }
                },
                null,
                2
              )}
            />
            <CodeBlock
              title="Gemini CLI · settings.json"
              code={JSON.stringify(
                {
                  mcpServers: {
                    repospace: { httpUrl: url, headers: { Authorization: "Bearer $REPOSPACE_WORKSPACE_TOKEN" } }
                  }
                },
                null,
                2
              )}
            />
          </div>
        </details>
      ) : receipt ? (
        <>
          <CodeBlock title="在本机终端运行并保持窗口开启" code={receipt.proxyCommand} />
          <p className="text-xs text-muted-foreground">
            在扩展侧栏连接代理输出的地址。配置保存在 {receipt.filePath}，权限增加或令牌轮换后请重新导出。
          </p>
        </>
      ) : (
        <p className="text-xs text-muted-foreground">
          导出包含扩展专用凭据的本机配置，运行生成的代理命令。请勿把配置文件发给他人。
        </p>
      )}
    </div>
  );
}

export function LocalMcpSettings({
  settings,
  data,
  onChange,
  onRotate,
  busy
}: {
  settings: WorkspaceSettings;
  data: WorkspaceState;
  onChange: (value: WorkspaceSettings) => void;
  onRotate: () => void;
  busy: boolean;
}) {
  const enabled = settings.channels.includes("local");
  const count = settings.members.filter((m) => m.enabled && m.channels.includes("local")).length;
  const active =
    data.active?.channels.includes("local") &&
    data.active.members.some((m) => m.enabled && m.channels.includes("local"));
  return (
    <div className="space-y-3 border-t pt-4">
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-1">
          <h3 className="flex items-center gap-2 text-sm font-semibold">
            <Laptop className="size-4" /> 本地 MCP
            {active && <Badge variant="success">运行中</Badge>}
          </h3>
          <p className="text-xs leading-5 text-muted-foreground">
            供本机客户端直连或调试。关闭此渠道不影响浏览器扩展和本地 Agent 委派。
          </p>
        </div>
        <Switch
          aria-label="启用本地 MCP"
          checked={enabled}
          disabled={busy}
          onCheckedChange={(checked) =>
            onChange({
              ...settings,
              channels: checked ? [...settings.channels, "local"] : settings.channels.filter((c) => c !== "local")
            })
          }
        />
      </div>
      {enabled && (
        <p className="text-xs text-muted-foreground">应用后允许本机访问 {count} 个项目。可在「项目管理」中逐个调整。</p>
      )}
      {active && data.url && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-secondary/50 p-3">
            <code className="text-sm [overflow-wrap:anywhere]">{data.url}</code>
            <CopyButton value={data.url} label="复制地址" size="sm" />
          </div>
          <Credentials key={data.revision} channel="local" data={data} onRotate={onRotate} />
        </>
      )}
    </div>
  );
}

export function WorkspaceConnect({
  settings,
  data,
  onChange,
  view,
  setView,
  onProjects,
  onRotate,
  token,
  setToken,
  remember,
  setRemember,
  refreshCredentials,
  approved,
  setApproved
}: {
  settings: WorkspaceSettings;
  data: WorkspaceState;
  onChange: (value: WorkspaceSettings) => void;
  view: QuickChannel;
  setView: (view: QuickChannel) => void;
  onProjects: () => void;
  onRotate: (c: Channel) => void;
  token: string;
  setToken: (token: string) => void;
  remember: boolean;
  setRemember: (remember: boolean) => void;
  refreshCredentials: () => Promise<void>;
  approved: boolean;
  setApproved: (approved: boolean) => void;
}) {
  const relay = relayRequirement(data, settings);
  const [proxyMsg, setProxyMsg] = React.useState("");
  function changeOrigin(value: string) {
    if (normalizeUrlOrigin(value) !== relay.origin) {
      setApproved(false);
      setToken("");
      setRemember(true);
    }
    onChange({ ...settings, relayBaseUrl: value });
  }
  const active = data.active?.members.filter((m) => m.enabled && m.channels.includes(view)).length ?? 0;
  const connected = data.active?.channels.includes(view) && active > 0;
  const address = connected ? (view === "public" ? data.publicUrl : data.url) : undefined;
  const activeCard = cards.find((card) => card.id === view)!;
  const enabled = settings.channels.includes(view);
  const count = settings.members.filter((m) => m.enabled && m.channels.includes(view)).length;
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold tracking-tight">接入渠道</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            一个地址连接多个项目。两种渠道可同时启用，项目权限分别设置。
          </p>
        </div>
        <Button variant="ghost" size="sm" onClick={onProjects}>
          管理项目 <ArrowRight className="size-4" />
        </Button>
      </div>
      <div id="workspace-channels" tabIndex={-1} className="grid scroll-mt-4 gap-3 sm:grid-cols-2">
        {cards.map(({ id, title, detail, icon: Icon }) => {
          const selected = view === id,
            checked = settings.channels.includes(id);
          return (
            <div
              key={id}
              className={cn(
                "relative rounded-2xl border bg-card transition-colors",
                selected && "border-brand bg-brand/5 ring-1 ring-brand/20"
              )}
            >
              <button
                type="button"
                aria-pressed={selected}
                onClick={() => setView(id)}
                className="block w-full rounded-2xl p-4 text-left focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="flex items-center gap-2 pr-11 text-sm font-semibold">
                  <Icon className="size-4 text-brand" />
                  {title}
                  {id === "public" && <Badge variant="success">推荐</Badge>}
                </span>
                <span className="mt-2 block text-xs leading-5 text-muted-foreground">{detail}</span>
              </button>
              <button
                type="button"
                role="switch"
                aria-label={"启用" + title}
                aria-checked={checked}
                className={cn(
                  "absolute top-4 right-4 flex h-5 w-9 items-center rounded-full px-0.5",
                  checked ? "justify-end bg-brand" : "bg-muted-foreground/45"
                )}
                onClick={() => {
                  setView(id);
                  onChange({
                    ...settings,
                    channels: checked ? settings.channels.filter((c) => c !== id) : [...settings.channels, id]
                  });
                }}
              >
                <span className="size-4 rounded-full bg-white shadow-sm" />
              </button>
            </div>
          );
        })}
      </div>
      <section id="workspace-connection" tabIndex={-1} className="studio-panel scroll-mt-4 space-y-4 p-4 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 font-semibold">
            {activeCard.title}
            {connected && (
              <Badge variant="success">
                <StatusDot tone="success" /> {active} 个项目
              </Badge>
            )}
          </h3>
          <span className="text-xs text-muted-foreground">
            {enabled ? "当前配置开放 " + count + " 个项目" : "尚未启用此渠道"}
          </span>
        </div>
        {address && (
          <>
            <div className="flex flex-wrap items-center gap-2 rounded-xl border bg-secondary/45 p-2 pl-3">
              <code className="min-w-40 flex-1 text-sm [overflow-wrap:anywhere]">{address}</code>
              <CopyButton value={address} label="复制地址" size="sm" />
            </div>
            {view === "public" ? (
              <>
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <StatusDot tone={data.relayAttached ? "success" : "warning"} />
                  {data.relayAttached ? "已连接 Worker" : "正在连接中继，请检查网络与出站代理"}
                </div>
                <PublicGuide data={data} approved={approved && relay.paired} />
              </>
            ) : (
              <Credentials key={view + data.revision} channel={view} data={data} onRotate={() => onRotate(view)} />
            )}
          </>
        )}
        {!enabled ? (
          <Button size="sm" onClick={() => onChange({ ...settings, channels: [...settings.channels, view] })}>
            启用{activeCard.title}
          </Button>
        ) : !count ? (
          <Alert variant="info">
            此渠道还没有可用项目。
            <Button size="xs" variant="outline" className="ml-2" onClick={onProjects}>
              选择项目
            </Button>
          </Alert>
        ) : (
          !address && (
            <p className="text-sm leading-relaxed text-muted-foreground">
              启动工作区后，在这里复制
              {view === "public" ? "工作区的固定 HTTPS 地址并管理 OAuth 授权。" : "代理命令并导出扩展配置。"}
            </p>
          )
        )}
        {view === "public" && enabled && (
          <div className="space-y-3 border-t pt-4 text-sm">
            <WorkerRelayDeployGuide deployed={!!relay.origin} context="config" />
            <details className="studio-disclosure text-xs leading-5 text-muted-foreground">
              <summary className="cursor-pointer">默认使用 workers.dev，也可以用自己的域名</summary>
              <div className="mt-2 space-y-1 rounded-lg bg-secondary/50 p-3">
                <p>
                  在部署终端选择「2」，输入 Cloudflare 托管的空闲域名，例如 <code>workspace.dev.example.com</code>。
                  确认后自动绑定并验证 HTTPS。域名冲突时可重新输入或改用 workers.dev。
                </p>
                <p>
                  如果已在 Cloudflare 控制台绑定，直接在下方填写完整地址，例如 <code>https://workspace.dev.example.com</code>。
                  不要附加 /mcp 路径。
                </p>
                <p>
                  更换域名需要重新配对和授权。旧地址的令牌不会自动发送到新地址。如果已锁定中继地址，请先检查
                  RELAY_PUBLIC_ORIGIN。
                </p>
              </div>
            </details>
            <Label htmlFor="workspace-origin">Worker 中继地址</Label>
            <Input
              id="workspace-origin"
              autoComplete="off"
              placeholder="https://your-relay.workers.dev"
              value={settings.relayBaseUrl}
              onChange={(e) => changeOrigin(e.target.value)}
            />
            {data.workerCredentials?.some((item) => item.origin !== relay.origin) && (
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                本机已保存
                {data.workerCredentials
                  .filter((item) => item.origin !== relay.origin)
                  .map(({ origin }) => (
                    <button
                      key={origin}
                      className="rounded-lg border px-2 py-1 text-brand hover:bg-secondary [overflow-wrap:anywhere]"
                      onClick={() => changeOrigin(origin)}
                    >
                      {origin}
                    </button>
                  ))}
              </div>
            )}
            {relay.origin && (
              <label className="flex items-start gap-2 text-xs leading-5">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={approved}
                  onChange={(e) => {
                    setApproved(e.target.checked);
                    setToken("");
                  }}
                />
                我确认 {relay.origin} 归我所有，并允许向它发送管理令牌。
              </label>
            )}
            {approved && relay.origin && (
              <>
                {relay.renew && (
                  <Alert variant="warning">
                    新增项目、扩大权限或更换 Agent 路径后，已连接的客户端需要重新授权。工作区地址保持不变。
                  </Alert>
                )}
                {(relay.needsToken || !!token || !data.workerCredentials) && (
                  <>
                    <Label htmlFor="workspace-admin">Worker 管理令牌（RELAY_ADMIN_TOKEN）</Label>
                    <Input
                      id="workspace-admin"
                      type="password"
                      value={token}
                      maxLength={512}
                      autoComplete="off"
                      placeholder={relay.needsToken ? "本次配对或扩权需要令牌" : "可留空"}
                      onChange={(e) => setToken(e.target.value)}
                    />
                    {data.workerCredentials && (
                      <label className="flex items-center gap-2 text-xs">
                        <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
                        配对或更新成功后，在本机记住此 Worker 的管理令牌
                      </label>
                    )}
                  </>
                )}
                {data.workerCredentials === null && (
                  <Alert variant="warning">无法读取本机凭据。请检查 Studio 私有目录权限，或输入令牌供本次使用。</Alert>
                )}
                {data.workerCredentials && (
                  <WorkerCredentialsPanel
                    key={relay.origin}
                    origin={relay.origin}
                    saved={relay.saved}
                    pairingToken={relay.needsToken || token ? token : undefined}
                    windows={data.credentialProtection === "windows"}
                    refresh={async (savedToken) => {
                      if (savedToken && savedToken === token.trim()) setToken("");
                      await refreshCredentials();
                    }}
                  />
                )}
              </>
            )}
            <details className="studio-disclosure">
              <summary className="cursor-pointer text-xs text-muted-foreground">
                出站代理{settings.relayProxyUrl && " · 已设置"}
              </summary>
              <div className="mt-2 flex gap-2">
                <Input
                  aria-label="出站代理"
                  value={settings.relayProxyUrl}
                  placeholder="http://127.0.0.1:7890"
                  onChange={(e) => onChange({ ...settings, relayProxyUrl: e.target.value })}
                />
                <Button
                  size="sm"
                  variant="outline"
                  onClick={async () => {
                    try {
                      const r = await detectLocalProxyApi();
                      if (r.proxyUrl) onChange({ ...settings, relayProxyUrl: r.proxyUrl });
                      setProxyMsg(r.proxyUrl ? "已填入本机代理" : "未检测到本机代理");
                    } catch (e) {
                      setProxyMsg((e as Error).message);
                    }
                  }}
                >
                  <RefreshCw className="size-3" />
                  检测
                </Button>
              </div>
              <p className="text-xs">{proxyMsg}</p>
            </details>
          </div>
        )}
      </section>
      <section className="rounded-2xl border bg-card p-5 text-sm">
        <h3 className="flex items-center gap-2 font-semibold">
          <ShieldCheck className="size-4 text-brand" />
          首次连接验证
        </h3>
        <p className="mt-2 text-muted-foreground">
          让客户端先调用 <code>list_projects</code>，再用返回的项目 ID 指定 <code>project</code>
          。每次调用都独立选择项目。
        </p>
        <div className="mt-3 flex items-center justify-between gap-2 rounded-xl bg-secondary/50 px-3 py-2">
          <span>列出可访问的项目、权限和可用 Agent，不修改任何文件。</span>
          <CopyButton
            value="请调用 list_projects，列出可访问的项目、权限和可用 Agent，不修改任何文件。"
            label="复制提示词"
            size="xs"
          />
        </div>
      </section>
    </div>
  );
}
