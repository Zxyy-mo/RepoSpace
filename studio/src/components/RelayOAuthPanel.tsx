import * as React from "react";
import {
  ChevronDown,
  Eye,
  EyeOff,
  KeyRound,
  RefreshCw,
  ShieldAlert,
  Trash2,
  X
} from "lucide-react";
import {
  createRelayStaticOAuthClientApi,
  deleteRelayStaticOAuthClientApi,
  fetchRelayOAuthStatusApi,
  revokeRelayOAuthGrantApi,
  type RelayOAuthStatus,
  type RelayStaticOAuthClientCreated
} from "@/lib/api";
import { MAX_STATIC_REDIRECT_URIS, parseStaticRedirectUris } from "@/lib/connection";
import { cn } from "@/lib/utils";
import { Alert, Badge, Button, CodeBlock, Input, Label, ModalDialog } from "./ui";

const MASKED_SECRET_PREVIEW = "••••••••••••（点击「显示一次性 Secret」后可查看与复制）";

export function RelayOAuthPanel({
  projectId,
  projectName,
  projectRoot,
  effectiveRelayBaseUrl,
  relayProxyUrl,
  effectiveConnectorId,
  relayUrlApproved,
  hasSavedAdminToken,
  statusRelayBaseUrl,
  hasRelayOriginMismatch,
  defaultClientLabel,
  staticSectionOpen,
  onStaticSectionOpenChange,
  oauthStatus,
  onOAuthStatusChange
}: {
  projectId: string;
  projectName: string;
  projectRoot: string;
  effectiveRelayBaseUrl: string;
  relayProxyUrl: string;
  effectiveConnectorId: string;
  relayUrlApproved: boolean;
  hasSavedAdminToken?: boolean;
  statusRelayBaseUrl?: string;
  hasRelayOriginMismatch: boolean;
  defaultClientLabel: string;
  staticSectionOpen: boolean;
  onStaticSectionOpenChange: (open: boolean) => void;
  oauthStatus: RelayOAuthStatus | null;
  onOAuthStatusChange: (next: RelayOAuthStatus | null) => void;
}) {
  const [oauthAdminToken, setOauthAdminToken] = React.useState("");
  const [staticClientName, setStaticClientName] = React.useState("");
  const [redirectUrisText, setRedirectUrisText] = React.useState("");
  const [allowVertexRedirect, setAllowVertexRedirect] = React.useState(false);
  const [createdStaticClient, setCreatedStaticClient] = React.useState<RelayStaticOAuthClientCreated | null>(null);
  const [revealStaticSecret, setRevealStaticSecret] = React.useState(false);
  const [oauthBusy, setOauthBusy] = React.useState<"status" | "create" | "delete" | "revoke" | null>(null);
  const [oauthError, setOauthError] = React.useState<string | null>(null);
  const [oauthNotice, setOauthNotice] = React.useState<string | null>(null);

  const [confirmation, setConfirmation] = React.useState<{
    label: string;
    detail: string;
    run: () => Promise<void>;
  } | null>(null);
  const projectGenRef = React.useRef(0);
  const redirectUrisRef = React.useRef<HTMLTextAreaElement>(null);

  React.useEffect(() => {
    projectGenRef.current += 1;
    setConfirmation(null);
    setOauthAdminToken("");
    setStaticClientName("");
    setRedirectUrisText("");
    setAllowVertexRedirect(false);
    setCreatedStaticClient(null);
    setRevealStaticSecret(false);
    setOauthBusy(null);
    setOauthError(null);
    setOauthNotice(null);
    onOAuthStatusChange(null);
    return () => {
      projectGenRef.current += 1;
    };
  }, [projectId, effectiveRelayBaseUrl, effectiveConnectorId, relayUrlApproved, relayProxyUrl, onOAuthStatusChange]);

  const parsedRedirects = React.useMemo(() => parseStaticRedirectUris(redirectUrisText), [redirectUrisText]);
  const hasExplicitRedirects = parsedRedirects.uris.length > 0 || parsedRedirects.invalid.length > 0;

  async function runOAuthAdminAction<T>(
    kind: "status" | "create" | "delete" | "revoke",
    fn: () => Promise<T>
  ): Promise<T | undefined> {
    setOauthError(null);
    setOauthNotice(null);
    if (!effectiveRelayBaseUrl) {
      setOauthError("请先在「模式配置」填写合法的纯源站 Cloudflare Worker Base URL（不含路径、查询参数或片段）。");
      return undefined;
    }
    if (!relayUrlApproved) {
      setOauthError("请先在「模式配置」勾选确认 Cloudflare Worker 源属于你本人。");
      return undefined;
    }
    if (!hasSavedAdminToken && !oauthAdminToken.trim()) {
      setOauthError("请输入 RELAY_ADMIN_TOKEN（仅本次管理请求使用，绝不落盘）。");
      return undefined;
    }
    const gen = projectGenRef.current;
    setOauthBusy(kind);
    try {
      const result = await fn();
      if (gen !== projectGenRef.current) return undefined;
      return result;
    } catch (error) {
      if (gen !== projectGenRef.current) return undefined;
      setOauthError(error instanceof Error ? error.message : "Worker Relay OAuth 操作失败");
      return undefined;
    } finally {
      if (gen === projectGenRef.current) {
        setOauthBusy(null);
      }
    }
  }

  async function refreshStatusSilently(adminToken: string, gen: number) {
    const refreshed = await fetchRelayOAuthStatusApi({
      projectRoot,
      relayBaseUrl: effectiveRelayBaseUrl,
      relayProxyUrl: relayProxyUrl.trim() || undefined,
      relayConnectorId: effectiveConnectorId || undefined,
      relayAdminToken: adminToken,
      approveRelayBaseUrl: relayUrlApproved
    }).catch(() => undefined);
    if (gen !== projectGenRef.current) return;
    onOAuthStatusChange(refreshed?.oauthStatus ?? null);
    if (!refreshed) setOauthError("操作已完成，授权列表未能刷新。请重新查询。");
  }

  async function handleFetchOAuthStatus() {
    const token = oauthAdminToken.trim();
    const res = await runOAuthAdminAction("status", () =>
      fetchRelayOAuthStatusApi({
        projectRoot,
        relayBaseUrl: effectiveRelayBaseUrl,
        relayProxyUrl: relayProxyUrl.trim() || undefined,
        relayConnectorId: effectiveConnectorId || undefined,
        relayAdminToken: token,
        approveRelayBaseUrl: relayUrlApproved
      })
    );
    if (res) {
      onOAuthStatusChange(res.oauthStatus);
      setOauthNotice(`已更新授权记录，共 ${res.oauthStatus.grants.length} 项。`);
    }
  }

  function validateStaticClientInputs(): boolean {
    if (parsedRedirects.invalid.length > 0) {
      setOauthError(
        `回调 URI 格式无效：${parsedRedirects.invalid[0]}。仅允许精确的 https:// 回调地址，不能包含用户名密码、空格、#、\\ 或通配符 *。`
      );
      redirectUrisRef.current?.focus();
      return false;
    }
    if (parsedRedirects.tooMany) {
      setOauthError(`最多只能配置 ${MAX_STATIC_REDIRECT_URIS} 条精确 HTTPS 回调地址。`);
      redirectUrisRef.current?.focus();
      return false;
    }
    return true;
  }

  async function handleCreateStaticClient() {
    if (!validateStaticClientInputs()) return;

    const token = oauthAdminToken.trim();
    const gen = projectGenRef.current;
    const effectiveName = staticClientName.trim() || `${defaultClientLabel} (${projectName})`;
    const res = await runOAuthAdminAction("create", () =>
      createRelayStaticOAuthClientApi({
        projectRoot,
        relayBaseUrl: effectiveRelayBaseUrl,
        relayProxyUrl: relayProxyUrl.trim() || undefined,
        relayConnectorId: effectiveConnectorId || undefined,
        relayAdminToken: token,
        approveRelayBaseUrl: relayUrlApproved,
        clientName: effectiveName,
        ...(parsedRedirects.uris.length > 0 ? { redirectUris: parsedRedirects.uris } : {}),
        ...(parsedRedirects.uris.length === 0 && allowVertexRedirect ? { allowVertexRedirect: true } : {})
      })
    );
    if (res) {
      setCreatedStaticClient(res.client);
      setRevealStaticSecret(false);
      setOauthNotice(
        parsedRedirects.uris.length > 0
          ? `已生成绑定 ${parsedRedirects.uris.length} 条精确回调的静态 OAuth Client（Secret 默认隐藏，仅本次可查看）。`
          : "已生成 Google 受信回调模式的静态 OAuth Client（Secret 默认隐藏，仅本次可查看）。"
      );
      await refreshStatusSilently(token, gen);
    }
  }

  async function handleDeleteStaticClient() {
    const token = oauthAdminToken.trim();
    const gen = projectGenRef.current;
    const res = await runOAuthAdminAction("delete", () =>
      deleteRelayStaticOAuthClientApi({
        projectRoot,
        relayBaseUrl: effectiveRelayBaseUrl,
        relayProxyUrl: relayProxyUrl.trim() || undefined,
        relayConnectorId: effectiveConnectorId || undefined,
        relayAdminToken: token,
        approveRelayBaseUrl: relayUrlApproved
      })
    );
    if (res) {
      setCreatedStaticClient(null);
      setRevealStaticSecret(false);
      setOauthNotice("已删除静态 OAuth Client 并撤销其全部授权会话。");
      await refreshStatusSilently(token, gen);
    }
  }

  async function handleRevokeGrant(grantId?: string) {
    const token = oauthAdminToken.trim();
    const gen = projectGenRef.current;
    const res = await runOAuthAdminAction("revoke", () =>
      revokeRelayOAuthGrantApi({
        projectRoot,
        relayBaseUrl: effectiveRelayBaseUrl,
        relayProxyUrl: relayProxyUrl.trim() || undefined,
        relayConnectorId: effectiveConnectorId || undefined,
        relayAdminToken: token,
        approveRelayBaseUrl: relayUrlApproved,
        grantId
      })
    );
    if (res) {
      setOauthNotice(grantId ? "已撤销该项授权。" : "已立即撤销该项目全部 OAuth 授权会话。");
      await refreshStatusSilently(token, gen);
    }
  }

  const confirmDelete = () =>
    setConfirmation({
      label: "删除静态客户端",
      detail: "该客户端的密钥和全部授权将失效。其他客户端不受影响。",
      run: handleDeleteStaticClient
    });

  return (
    <div className="space-y-4 rounded-xl border border-border bg-card p-4">
      <ModalDialog
        open={Boolean(confirmation)}
        onClose={() => setConfirmation(null)}
        title={confirmation?.label ?? ""}
        description={projectName}
        maxWidthClass="max-w-md"
        footer={
          <>
            <Button variant="outline" onClick={() => setConfirmation(null)}>
              取消
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                setConfirmation(null);
                void confirmation?.run();
              }}
            >
              确认{confirmation?.label}
            </Button>
          </>
        }
      >
        <p className="text-sm">{confirmation?.detail}</p>
      </ModalDialog>

      <div className="space-y-1 text-xs leading-relaxed text-muted-foreground">
        <div>
          目标 Worker 地址：
          <code className="ml-1 font-mono text-foreground">{effectiveRelayBaseUrl || "未配置或格式无效"}</code>
          {effectiveConnectorId && (
            <span className="ml-2">
              · Connector：<code className="font-mono text-foreground">{effectiveConnectorId}</code>
            </span>
          )}
        </div>
        <p>
          「已授权」仅代表客户端持有此项目的 OAuth 授权会话，不代表当前已建立连接；切勿将{" "}
          <code className="font-mono text-foreground">RELAY_ADMIN_TOKEN</code> 或{" "}
          <code className="font-mono text-foreground">RELAY_ADMIN_PASSWORD</code> 填入任何 MCP 客户端。
        </p>
      </div>

      {hasRelayOriginMismatch && (
        <Alert variant="warning">
          当前项目状态文件记录的 Relay 地址（<code className="font-mono">{statusRelayBaseUrl}</code>
          ）与「模式配置」中已确认的 Worker 源不一致。管理凭证仅会发送至你在「模式配置」显式确认的源。
        </Alert>
      )}

      {/* Admin token & primary real OAuth status query — matched h-10 heights */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
        <div className="min-w-0 flex-1 space-y-1.5">
          <Label htmlFor={`oauth-admin-token-${projectId}`}>
            {hasSavedAdminToken ? "管理令牌（已保存，可临时替换）" : "RELAY_ADMIN_TOKEN（仅本次请求使用，不保存）"}
          </Label>
          <Input
            id={`oauth-admin-token-${projectId}`}
            type="password"
            autoComplete="off"
            value={oauthAdminToken}
            onChange={(e) => setOauthAdminToken(e.target.value)}
            placeholder={hasSavedAdminToken ? "留空使用此 Worker 已保存的令牌" : "输入你的 Worker RELAY_ADMIN_TOKEN"}
          />
        </div>
        <Button
          type="button"
          size="default"
          variant="outline"
          loading={oauthBusy === "status"}
          disabled={oauthBusy !== null}
          onClick={() => void handleFetchOAuthStatus()}
          className="shrink-0"
        >
          {oauthBusy !== "status" && <RefreshCw className="size-3.5" aria-hidden="true" />}
          {oauthBusy === "status" ? "查询中…" : "查询授权状态"}
        </Button>
      </div>

      {oauthError && (
        <Alert variant="destructive" role="alert">
          {oauthError}
        </Alert>
      )}
      {oauthNotice && (
        <Alert variant="success" role="status">
          {oauthNotice}
        </Alert>
      )}

      {/* Real OAuth Grants & Revocation (flat hairline section, zero nested cards) */}
      <div className="space-y-2.5 border-t border-border pt-3.5 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-foreground">OAuth 授权记录</span>
            {oauthStatus ? (
              <Badge variant={oauthStatus.grants.length > 0 ? "info" : "outline"}>
                {oauthStatus.grants.length > 0 ? `已授权 ${oauthStatus.grants.length} 项` : "暂无已授权会话"}
              </Badge>
            ) : (
              <Badge variant="outline">未查询</Badge>
            )}
          </div>
          {oauthStatus && oauthStatus.grants.length > 0 && (
            <Button
              type="button"
              size="xs"
              variant="danger-outline"
              loading={oauthBusy === "revoke"}
              disabled={oauthBusy !== null}
              onClick={() =>
                setConfirmation({
                  label: "撤销全部授权",
                  detail: "此项目的所有客户端都将失去访问权限，需要分别重新授权。",
                  run: () => handleRevokeGrant()
                })
              }
            >
              {oauthBusy !== "revoke" && <ShieldAlert className="size-3" aria-hidden="true" />}
              {oauthBusy === "revoke" ? "撤销中…" : "全部撤销"}
            </Button>
          )}
        </div>

        {!oauthStatus ? (
          <p className="leading-relaxed text-muted-foreground">
            {!hasSavedAdminToken && "输入管理令牌并"}点击「查询授权状态」，即可向你自己的 Worker
            读取真实授权记录、静态客户端状态并执行即时撤销。
          </p>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-secondary/45 px-3 py-2 text-xs">
              <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                <span className="text-muted-foreground">静态 OAuth Client：</span>
                {oauthStatus.staticClient ? (
                  <>
                    <code className="font-mono text-foreground">{oauthStatus.staticClient.clientId}</code>
                    {oauthStatus.staticClient.clientName && (
                      <span className="ml-1.5 text-muted-foreground">（{oauthStatus.staticClient.clientName}）</span>
                    )}
                  </>
                ) : (
                  <span className="text-muted-foreground">未创建（支持自动注册的客户端无需填写）</span>
                )}
              </div>
              {oauthStatus.staticClient && (
                <Button
                  type="button"
                  size="xs"
                  variant="danger-outline"
                  loading={oauthBusy === "delete"}
                  disabled={oauthBusy !== null}
                  onClick={confirmDelete}
                >
                  {oauthBusy !== "delete" && <Trash2 className="size-3" aria-hidden="true" />}
                  {oauthBusy === "delete" ? "删除中…" : "删除静态 Client"}
                </Button>
              )}
            </div>

            {oauthStatus.grants.length === 0 ? (
              <p className="text-muted-foreground">
                当前没有活跃的 OAuth 授权会话。请先在客户端完成 OAuth 登录授权，再点击「查询授权状态」核对。
              </p>
            ) : (
              <ul className="divide-y divide-border rounded-lg border border-border bg-secondary/15">
                {oauthStatus.grants.map((grant) => (
                  <li key={grant.grantId} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate font-medium text-foreground">
                          {grant.clientName || grant.clientId}
                        </span>
                        <Badge variant="outline">已授权</Badge>
                      </div>
                      <div className="truncate font-mono text-xs text-muted-foreground">
                        client: {grant.clientId} · scope: {grant.scope}
                      </div>
                      <div className="font-mono text-xs tabular-nums text-muted-foreground">
                        最近使用：{new Date(grant.lastUsedAt).toLocaleString()} · 过期：
                        {new Date(grant.expiresAt).toLocaleString()}
                      </div>
                    </div>
                    <Button
                      type="button"
                      size="xs"
                      variant="danger-outline"
                      disabled={oauthBusy !== null}
                      onClick={() => void handleRevokeGrant(grant.grantId)}
                    >
                      撤销授权
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>

      {/* Admin Capability: Static OAuth Client Registration (flat divider disclosure) */}
      <details
        open={staticSectionOpen}
        onToggle={(e) => onStaticSectionOpenChange((e.currentTarget as HTMLDetailsElement).open)}
        className="studio-disclosure border-t border-border pt-3"
      >
        <summary className="flex select-none items-center gap-2 rounded py-0.5 text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <ChevronDown className="disclosure-chevron size-4 shrink-0" aria-hidden="true" />
          <KeyRound className="size-3.5 shrink-0" aria-hidden="true" />
          <span>手动注册 OAuth 客户端（高级）</span>
        </summary>

        <div className="mt-3 space-y-3">
          <p className="text-xs leading-relaxed text-muted-foreground">
            Gemini、ChatGPT、Claude 和 Devin 可自动注册。手动接入时，填写客户端提供的精确 HTTPS 回调地址，最多{" "}
            {MAX_STATIC_REDIRECT_URIS} 条。留空时仅支持 Google 默认回调。每个项目保留一个静态客户端，重新生成会撤销旧授权。
          </p>

          <div className="space-y-2.5">
            <div className="space-y-1.5">
              <Label htmlFor={`static-client-name-${projectId}`}>静态客户端名称（可选）</Label>
              <Input
                id={`static-client-name-${projectId}`}
                value={staticClientName}
                onChange={(e) => setStaticClientName(e.target.value)}
                placeholder={`${defaultClientLabel} (${projectName})`}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor={`static-redirect-uris-${projectId}`}>
                精确回调 URI（每行一个 https://…，留空则仅用于 Google 回调模式）
              </Label>
              <textarea
                ref={redirectUrisRef}
                id={`static-redirect-uris-${projectId}`}
                rows={3}
                value={redirectUrisText}
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                onChange={(e) => {
                  setRedirectUrisText(e.target.value);
                  if (oauthError) setOauthError(null);
                }}
                placeholder={"https://client.example/oauth/callback\n（最多 16 条精确 HTTPS 地址，不支持通配符 *）"}
                className="w-full resize-y rounded-md border border-input bg-card px-3 py-2 font-mono text-xs text-foreground placeholder:text-muted-foreground/75 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
              <p className="text-xs leading-relaxed text-muted-foreground">
                {parsedRedirects.uris.length > 0
                  ? `已解析 ${parsedRedirects.uris.length} 条精确 HTTPS 回调（将锁定仅允许所列回调）。`
                  : "为 Gemini 手动注册时可留空，Worker 会校验 Google 受信回调地址。"}
              </p>
            </div>

            <label
              className={cn(
                "flex items-start gap-2 text-xs",
                hasExplicitRedirects ? "cursor-not-allowed text-muted-foreground/60" : "cursor-pointer text-muted-foreground"
              )}
            >
              <input
                type="checkbox"
                className="mt-0.5 size-3.5 rounded"
                disabled={hasExplicitRedirects}
                checked={!hasExplicitRedirects && allowVertexRedirect}
                onChange={(e) => setAllowVertexRedirect(e.target.checked)}
              />
              <span>
                同时允许 Vertex AI Search 回调（
                <code className="font-mono">vertexaisearch.cloud.google.com/oauth-redirect</code>
                {hasExplicitRedirects ? "；填写精确回调 URI 时此项不适用" : "，仅 Google 回调模式适用"}）
              </span>
            </label>

            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                loading={oauthBusy === "create"}
                disabled={oauthBusy !== null}
                onClick={() => {
                  if (!validateStaticClientInputs()) return;
                  setOauthError(null);
                  setConfirmation({
                    label: "生成静态客户端",
                    detail: oauthStatus?.staticClient
                      ? `当前已存在静态客户端（${oauthStatus.staticClient.clientId}），继续生成会立即替换它并撤销其关联授权。`
                      : "每个项目只能保留一个静态客户端。若已存在，旧密钥及其关联授权会立即失效。",
                    run: handleCreateStaticClient
                  });
                }}
              >
                {oauthBusy !== "create" && <KeyRound className="size-3.5" aria-hidden="true" />}
                {oauthBusy === "create" ? "生成中…" : "生成静态 OAuth Client"}
              </Button>
              {oauthStatus?.staticClient && (
                <Button
                  type="button"
                  size="sm"
                  variant="danger-outline"
                  loading={oauthBusy === "delete"}
                  disabled={oauthBusy !== null}
                  onClick={confirmDelete}
                >
                  {oauthBusy !== "delete" && <Trash2 className="size-3.5" aria-hidden="true" />}
                  删除当前静态 Client
                </Button>
              )}
            </div>
          </div>

          {createdStaticClient && (
            <div className="space-y-2.5 border-t border-border pt-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-medium text-foreground">
                  已生成静态 OAuth 凭证（仅本次内存保留，刷新后无法再找回）
                </div>
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    aria-pressed={revealStaticSecret}
                    onClick={() => setRevealStaticSecret((prev) => !prev)}
                  >
                    {revealStaticSecret ? (
                      <EyeOff className="size-3" aria-hidden="true" />
                    ) : (
                      <Eye className="size-3" aria-hidden="true" />
                    )}
                    {revealStaticSecret ? "隐藏 Secret" : "显示一次性 Secret"}
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    aria-label="清除本次一次性凭证显示"
                    onClick={() => {
                      setCreatedStaticClient(null);
                      setRevealStaticSecret(false);
                    }}
                  >
                    <X className="size-3" aria-hidden="true" />
                    清除
                  </Button>
                </div>
              </div>
              <CodeBlock title="OAuth Client ID" code={createdStaticClient.clientId} />
              <CodeBlock
                title={
                  revealStaticSecret ? "OAuth Client Secret（一次性明文）" : "OAuth Client Secret（已脱敏保护）"
                }
                code={revealStaticSecret ? createdStaticClient.clientSecret : MASKED_SECRET_PREVIEW}
                copyDisabled={!revealStaticSecret}
              />
            </div>
          )}
        </div>
      </details>
    </div>
  );
}
