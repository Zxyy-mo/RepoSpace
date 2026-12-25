import * as React from "react";
import { ChevronDown, KeyRound } from "lucide-react";
import type { BridgeStatusSnapshot, RelayOAuthStatus, StudioProject } from "@/lib/api";
import { windsurfPublicConfig } from "@/lib/connection";
import { RelayOAuthPanel } from "../RelayOAuthPanel";
import { Badge, Button, CodeBlock, SegmentedControl, type SegmentedOption } from "../ui";

export type PublicClientGuideId = "gemini" | "chatgpt" | "claude" | "devin" | "windsurf" | "other";

export const PUBLIC_CLIENT_GUIDE_OPTIONS = [
  { value: "gemini", label: "Gemini" },
  { value: "chatgpt", label: "ChatGPT" },
  { value: "claude", label: "Claude" },
  { value: "devin", label: "Devin" },
  { value: "windsurf", label: "Windsurf" },
  { value: "other", label: "其他客户端" }
] as const satisfies ReadonlyArray<SegmentedOption<PublicClientGuideId>>;

export function PublicClientGuides({
  project,
  status,
  safeEndpointUrl,
  effectiveRelayBaseUrl,
  relayProxyUrl,
  effectiveConnectorId,
  relayUrlApproved,
  hasRelayOriginMismatch,
  publicClientGuide,
  onPublicClientGuideChange,
  oauthStatus,
  onOAuthStatusChange,
  staticClientPanelOpen,
  onStaticClientPanelOpenChange,
  oauthSectionRef,
  onOpenStaticClientSection
}: {
  project: StudioProject;
  status: BridgeStatusSnapshot | null;
  safeEndpointUrl: string | null;
  effectiveRelayBaseUrl: string;
  relayProxyUrl: string;
  effectiveConnectorId: string;
  relayUrlApproved: boolean;
  hasRelayOriginMismatch: boolean;
  publicClientGuide: PublicClientGuideId;
  onPublicClientGuideChange: (next: PublicClientGuideId) => void;
  oauthStatus: RelayOAuthStatus | null;
  onOAuthStatusChange: (next: RelayOAuthStatus | null) => void;
  staticClientPanelOpen: boolean;
  onStaticClientPanelOpenChange: (open: boolean) => void;
  oauthSectionRef: React.RefObject<HTMLDetailsElement | null>;
  onOpenStaticClientSection: () => void;
}) {
  const windsurfConfig = windsurfPublicConfig(safeEndpointUrl);
  const defaultClientLabel =
    publicClientGuide === "other"
      ? "MCP Client"
      : PUBLIC_CLIENT_GUIDE_OPTIONS.find((option) => option.value === publicClientGuide)?.label ?? "MCP Client";

  return (
    <div className="space-y-3">
      <div className="space-y-3 rounded-xl border border-border bg-card p-3.5 sm:p-4">
        <SegmentedControl
          ariaLabel="选择 Public MCP 客户端分步教程"
          value={publicClientGuide}
          onChange={onPublicClientGuideChange}
          options={PUBLIC_CLIENT_GUIDE_OPTIONS}
          scrollable
        />

        {publicClientGuide === "gemini" && (
          <div className="space-y-2 text-xs leading-relaxed text-foreground">
            <ol className="list-decimal space-y-1.5 pl-4 marker:text-muted-foreground">
              <li>
                打开 <code className="font-mono">gemini.google.com/devmode</code>（或{" "}
                <code className="font-mono">Settings → Connected Apps → Add a custom app</code>）。
              </li>
              <li>
                在 MCP Server URL 粘贴项目地址，<strong>Additional settings 留空</strong>。
              </li>
              <li>
                点击 <strong>Next</strong>，确认浏览器授权页域名属于你自己的 Cloudflare Worker，再输入{" "}
                <code className="font-mono">RELAY_ADMIN_PASSWORD</code> 同意授权。
              </li>
            </ol>
            <p className="text-xs text-muted-foreground">
              若自动注册失败，可展开下方授权管理，留空回调地址，生成 Client ID 和 Secret 填入 Additional settings。
            </p>
          </div>
        )}

        {publicClientGuide === "chatgpt" && (
          <ol className="list-decimal space-y-1.5 pl-4 text-xs leading-relaxed text-foreground marker:text-muted-foreground">
            <li>在 ChatGPT 打开支持自定义远端 MCP / Connectors 的应用设置入口，选择新增 MCP Server。</li>
            <li>
              粘贴项目地址，选择 <strong>OAuth</strong>。ChatGPT 可用 <strong>CIMD 公共客户端</strong>（
              <code className="font-mono">none</code> + PKCE，稳定 Client ID）或动态注册（DCR）。
            </li>
            <li>
              跳转授权时，确认授权页域名属于你自己的 Cloudflare Worker，输入{" "}
              <code className="font-mono">RELAY_ADMIN_PASSWORD</code> 完成 OAuth 授权。
            </li>
            <li>回到 ChatGPT 对话启用该连接器，再用步骤 3 的问题试读文件。</li>
          </ol>
        )}

        {(publicClientGuide === "claude" || publicClientGuide === "devin") && (
          <ol className="list-decimal space-y-1.5 pl-4 text-xs leading-relaxed text-foreground marker:text-muted-foreground">
            {publicClientGuide === "claude" ? (
              <>
                <li>在 Claude 的 Connectors 中添加自定义连接器，粘贴上方项目地址。</li>
                <li>选择 OAuth，使用 Claude 的 OAuth 客户端（CIMD）或自动注册（DCR）。</li>
              </>
            ) : (
              <>
                <li>在 Devin 云端打开 Customize → MCPs，选择 New MCP。</li>
                <li>传输选 HTTP，粘贴项目地址，认证选 OAuth。保存后点击 Connect。</li>
              </>
            )}
            <li>核对项目、回调地址及 Worker 域名，只在自己的 Worker 授权页输入 RELAY_ADMIN_PASSWORD。</li>
          </ol>
        )}

        {publicClientGuide === "windsurf" && (
          <div className="space-y-2.5 text-xs leading-relaxed text-foreground">
            <p className="text-muted-foreground">
              Windsurf 可通过第三方代理 <code className="font-mono text-foreground">mcp-remote</code>{" "}
              连接上方项目地址。代理在本机接收 OAuth 回调，首次运行会通过 npx 下载。
            </p>
            <ol className="list-decimal space-y-1.5 pl-4 marker:text-muted-foreground">
              <li>
                部署或更新自己的 Worker 时加上 <code className="font-mono">--desktop-oauth</code>
                ，保留原有部署参数。这会为该 Worker 的所有项目启用本机 IP 回调。
              </li>
              <li>在 Windsurf 打开 MCP 配置，将下方 repospace 条目合并到 mcpServers，保留已有服务。</li>
              <li>刷新 MCP 列表。在浏览器核对 Worker 域名和 127.0.0.1 回调，完成授权。</li>
            </ol>
            {windsurfConfig ? (
              <CodeBlock title="Windsurf · mcp_config.json" code={windsurfConfig} />
            ) : (
              <p className="text-muted-foreground">配置好项目的 HTTPS 地址后即可复制。</p>
            )}
          </div>
        )}

        {publicClientGuide === "other" && (
          <div className="space-y-2.5 text-xs leading-relaxed text-foreground">
            <ol className="list-decimal space-y-1.5 pl-4 marker:text-muted-foreground">
              <li>
                从目标客户端文档获取其精确的 HTTPS OAuth 回调地址（<code className="font-mono">redirect_uri</code>）。
              </li>
              <li>
                点击下方按钮，填写该客户端的<strong>精确 HTTPS 回调地址</strong>并生成静态 OAuth Client ID / Secret。
              </li>
              <li>
                在目标 MCP 客户端填入 HTTPS MCP Server URL 以及刚生成的静态 Client ID / Secret，发起 OAuth 2.1 + PKCE 授权。
              </li>
              <li>
                在你的 Cloudflare Worker 授权页核对来源并输入 <code className="font-mono">RELAY_ADMIN_PASSWORD</code> 同意授权。
              </li>
            </ol>
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2.5 text-xs text-muted-foreground">
              <span>注册前，请确认客户端支持 OAuth 2.1 和 PKCE。</span>
              <Button type="button" size="xs" variant="outline" onClick={onOpenStaticClientSection}>
                <KeyRound className="size-3" aria-hidden="true" />
                展开静态 Client 注册
              </Button>
            </div>
          </div>
        )}
      </div>

      <details ref={oauthSectionRef} className="studio-disclosure border-t border-border pt-2.5">
        <summary className="inline-flex cursor-pointer select-none items-center gap-1.5 rounded text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <ChevronDown className="disclosure-chevron size-3.5" aria-hidden="true" />
          <span>管理 OAuth 授权与撤销</span>
          {oauthStatus && <Badge variant="outline">{oauthStatus.grants.length} 项授权</Badge>}
        </summary>
        <div className="mt-3">
          <RelayOAuthPanel
            projectId={project.id}
            projectName={project.name}
            projectRoot={project.projectRoot}
            effectiveRelayBaseUrl={effectiveRelayBaseUrl}
            relayProxyUrl={relayProxyUrl}
            effectiveConnectorId={effectiveConnectorId}
            relayUrlApproved={relayUrlApproved}
            statusRelayBaseUrl={status?.relayBaseUrl}
            hasRelayOriginMismatch={hasRelayOriginMismatch}
            defaultClientLabel={defaultClientLabel}
            staticSectionOpen={staticClientPanelOpen}
            onStaticSectionOpenChange={onStaticClientPanelOpenChange}
            oauthStatus={oauthStatus}
            onOAuthStatusChange={onOAuthStatusChange}
          />
        </div>
      </details>
    </div>
  );
}
