import * as React from "react";
import { Check, ChevronDown, Cloud, Eye, EyeOff, FileOutput } from "lucide-react";
import type {
  BridgeStatusSnapshot,
  ClientSnippetsBundle,
  RelayOAuthStatus,
  SafetyMode,
  StudioProject,
  TunnelMode
} from "@/lib/api";
import { tunnelShortLabel } from "@/lib/presets";
import { RelayOAuthPanel } from "../RelayOAuthPanel";
import { Alert, Badge, Button, CodeBlock, SegmentedControl, type SegmentedOption } from "../ui";

export type SuperAssistantTransport = "http" | "stdio";
export type LocalClientId = "codex" | "claudeCode" | "cursor";

const TRANSPORT_OPTIONS: ReadonlyArray<SegmentedOption<SuperAssistantTransport>> = [
  { value: "http", label: "HTTP（推荐）" },
  { value: "stdio", label: "stdio" }
];

const LOCAL_CLIENT_OPTIONS: ReadonlyArray<SegmentedOption<LocalClientId>> = [
  { value: "codex", label: "Codex CLI" },
  { value: "claudeCode", label: "Claude Code" },
  { value: "cursor", label: "Cursor" }
];

function posixShellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export function LocalAndExtensionGuides({
  project,
  status,
  snippets,
  isWindows,
  isSuperAssistantMode,
  isOAuthRelayMode,
  isLocalClient,
  isLoopbackOnly,
  activeSafetyMode,
  activeTunnel,
  hasGeneratedToken,
  hasUsableCredential,
  hasRuntimeConfig,
  revealSecrets,
  busyAction,
  exportDisabled,
  exportedInfo,
  saTransport,
  setSaTransport,
  localClient,
  setLocalClient,
  effectiveRelayBaseUrl,
  relayProxyUrl,
  effectiveConnectorId,
  relayUrlApproved,
  hasRelayOriginMismatch,
  staticClientPanelOpen,
  onStaticClientPanelOpenChange,
  oauthStatus,
  onOAuthStatusChange,
  onToggleSecrets,
  onExportConfig,
  onGoConfig
}: {
  project: StudioProject;
  status: BridgeStatusSnapshot | null;
  snippets: ClientSnippetsBundle;
  isWindows: boolean;
  isSuperAssistantMode: boolean;
  isOAuthRelayMode: boolean;
  isLocalClient: boolean;
  isLoopbackOnly: boolean;
  activeSafetyMode: SafetyMode;
  activeTunnel: TunnelMode | string;
  hasGeneratedToken: boolean;
  hasUsableCredential: boolean;
  hasRuntimeConfig: boolean;
  revealSecrets: boolean;
  busyAction: "start" | "stop" | "rotate" | "export" | "save" | "convert" | null;
  exportDisabled: boolean;
  exportedInfo: { filePath: string; proxyCommand: string } | null;
  saTransport: SuperAssistantTransport;
  setSaTransport: (next: SuperAssistantTransport) => void;
  localClient: LocalClientId;
  setLocalClient: (next: LocalClientId) => void;
  effectiveRelayBaseUrl: string;
  relayProxyUrl: string;
  effectiveConnectorId: string;
  relayUrlApproved: boolean;
  hasRelayOriginMismatch: boolean;
  staticClientPanelOpen: boolean;
  onStaticClientPanelOpenChange: (open: boolean) => void;
  oauthStatus: RelayOAuthStatus | null;
  onOAuthStatusChange: (next: RelayOAuthStatus | null) => void;
  onToggleSecrets: () => void;
  onExportConfig: () => void;
  onGoConfig: () => void;
}) {
  if (isSuperAssistantMode) {
    return (
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-3.5 sm:px-4">
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-foreground">
              <span>2A · 生成本地配置文件</span>
              <Badge variant={saTransport === "http" ? "success" : "warning"}>
                {saTransport === "http" ? "托管 HTTP（推荐）" : "stdio 独立进程"}
              </Badge>
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              以 <code className="font-mono">0600</code> 权限写入 <code className="font-mono">~/.repospace/</code>
              ，重启或轮换密钥后需重新写入。
            </p>
          </div>
          <Button
            size="sm"
            loading={busyAction === "export"}
            disabled={exportDisabled}
            onClick={onExportConfig}
          >
            {busyAction !== "export" && <FileOutput className="size-3.5" aria-hidden="true" />}
            {busyAction === "export" ? "写入中…" : exportedInfo ? "重新写入配置" : "一键写入配置"}
          </Button>
        </div>

        {saTransport === "http" && !hasGeneratedToken && (
          <Alert variant="warning">
            尚未生成该项目的独立 Bearer Token，请在「模式配置」保存并重启服务后再写入配置文件。
          </Alert>
        )}

        {saTransport === "stdio" && !hasRuntimeConfig && (
          <Alert variant="warning">
            {snippets.stdioWarning ??
              "尚未生成受信任的 runtime.config.json。请先启动一次服务初始化项目，再导出 stdio 配置。"}
          </Alert>
        )}

        {saTransport === "stdio" && hasRuntimeConfig && (
          <Alert variant="warning">
            当前已切换为 stdio 独立进程模式：由 <code className="font-mono">mcp-superassistant-proxy</code>{" "}
            自行拉起进程，在 Studio 点击“停止服务”或调整安全模式不会关闭已运行的 stdio 进程，修改后需手动重启 proxy。
          </Alert>
        )}

        {exportedInfo ? (
          <div className="space-y-2">
            <p className="flex items-start gap-1.5 text-xs leading-relaxed text-status-success">
              <Check className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0 [overflow-wrap:anywhere]">
                已写入 <code className="font-mono">{exportedInfo.filePath}</code>（权限 0600），在新终端启动代理：
              </span>
            </p>
            <CodeBlock title="2B · 启动本地代理（localhost:3006/mcp）" code={exportedInfo.proxyCommand} />
          </div>
        ) : (
          <Alert variant="info">
            <strong>2B · 启动本地代理命令</strong>将在点击上方「一键写入配置」后自动解锁。
          </Alert>
        )}

        <div className="space-y-2 rounded-xl border border-border bg-secondary/25 p-3.5">
          <div className="text-xs font-semibold text-foreground">2C · 在 Chrome 扩展中连接并核对工具</div>
          <ol className="list-decimal space-y-1.5 pl-4 text-xs leading-relaxed text-foreground marker:text-muted-foreground">
            <li>
              打开{" "}
              <a
                className="underline decoration-border underline-offset-2 hover:decoration-foreground"
                href="https://chromewebstore.google.com/detail/mcp-superassistant/kngiafgkdnlkgmefdafaibkibegkcaef"
                target="_blank"
                rel="noopener noreferrer"
              >
                Chrome 应用商店的 MCP-SuperAssistant 页面
              </a>
              ，核对第三方扩展申请的权限后再安装。
            </li>
            <li>
              在 <code className="font-mono">gemini.google.com</code> 打开扩展侧栏，选{" "}
              <strong>Streamable HTTP</strong>，地址填{" "}
              <code className="font-mono font-semibold">http://localhost:3006/mcp</code> 并点击{" "}
              <strong>Connect</strong>。
            </li>
            <li>
              在右侧 <strong>Tools</strong> 列表中取消勾选自带 <code className="font-mono">browser_*</code>，只保留{" "}
              <code className="font-mono font-semibold">repospace</code> 工具。
            </li>
            <li>
              新开对话先点输入框旁的 <strong>MCP</strong> 插入 <strong>MCP Instructions</strong>
              ；出现工具卡片时核对工具名和路径再手动点 <strong>Run</strong>（若结果停在卡片里再点{" "}
              <strong>Insert</strong>）。
            </li>
          </ol>
        </div>

        <details className="studio-disclosure border-t border-border pt-2.5">
          <summary className="inline-flex select-none items-center gap-1.5 rounded text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <ChevronDown className="disclosure-chevron size-3.5" aria-hidden="true" />
            <span>高级传输与原始 JSON（HTTP / stdio、明文密钥）</span>
          </summary>
          <div className="mt-3 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <SegmentedControl
                ariaLabel="MCP-SuperAssistant 传输方式"
                value={saTransport}
                onChange={setSaTransport}
                options={TRANSPORT_OPTIONS}
              />
              <Button
                variant="outline"
                size="xs"
                disabled={busyAction !== null}
                aria-pressed={revealSecrets}
                onClick={onToggleSecrets}
              >
                {revealSecrets ? (
                  <EyeOff className="size-3" aria-hidden="true" />
                ) : (
                  <Eye className="size-3" aria-hidden="true" />
                )}
                {revealSecrets ? "隐藏明文" : "显示明文"}
              </Button>
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              {saTransport === "http"
                ? "Streamable HTTP · 由 Studio 实时托管，停止服务或轮换密钥会立即生效。"
                : "stdio · 由 mcp-superassistant-proxy 拉起独立子进程运行。"}
            </p>
            {!(saTransport === "stdio" && !hasRuntimeConfig) && (
              <CodeBlock
                copyDisabled={!hasUsableCredential}
                title={
                  saTransport === "http"
                    ? "mcp-superassistant.config.json (HTTP)"
                    : "mcp-superassistant.config.json (stdio)"
                }
                code={
                  saTransport === "http"
                    ? snippets.superAssistantHttpConfig
                    : snippets.superAssistantStdioConfig
                }
              />
            )}
          </div>
        </details>
      </div>
    );
  }

  if (isOAuthRelayMode) {
    return (
      <div className="space-y-3">
        <Alert variant="info">
          <div className="flex items-start gap-2">
            <Cloud className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <div className="space-y-1">
              <div className="font-semibold">Gemini Connected Apps / DevMode 绑定步骤（历史预设）</div>
              <ol className="list-decimal space-y-1 pl-4 text-xs leading-relaxed">
                <li>
                  打开 <code className="font-mono">gemini.google.com/devmode</code>（或{" "}
                  <code className="font-mono">Settings → Connected Apps → Add a custom app</code>）。
                </li>
                <li>
                  在 <strong>MCP Server URL</strong> 粘贴下方地址；<strong>Additional settings 默认留空</strong>
                  （Worker 会通过 RFC 9728 / 8414 / 7591 自动完成动态客户端注册）。
                </li>
                <li>
                  点击 <strong>Next</strong>，确认授权页域名是你自己的 Worker，再输入{" "}
                  <code className="font-mono">RELAY_ADMIN_PASSWORD</code> 并同意授权。
                </li>
              </ol>
            </div>
          </div>
        </Alert>

        <CodeBlock title="MCP Server URL" code={snippets.remoteHttpEndpoint} />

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
          defaultClientLabel="Gemini"
          staticSectionOpen={staticClientPanelOpen}
          onStaticSectionOpenChange={onStaticClientPanelOpenChange}
          oauthStatus={oauthStatus}
          onOAuthStatusChange={onOAuthStatusChange}
        />
      </div>
    );
  }

  if (isLocalClient) {
    const localEnvTokenDisplay = hasUsableCredential
      ? snippets.bearerToken
      : (snippets.bearerToken ?? "<START_BRIDGE_TO_GENERATE_TOKEN>");
    const localEnvCommand = snippets.localClients
      ? isWindows
        ? `$env:${snippets.localClients.tokenEnv} = '${localEnvTokenDisplay.replace(/'/g, "''")}'`
        : `export ${snippets.localClients.tokenEnv}=${posixShellQuote(localEnvTokenDisplay)}`
      : "";

    return (
      <div className="space-y-3">
        {activeSafetyMode !== "read-only-strict" && (
          <Alert variant="warning">
            当前并非极致只读模式。客户端将获得当前模式开放的全部工具，请确认授权范围无误。
          </Alert>
        )}

        {!isLoopbackOnly && (
          <Alert variant="warning">
            当前项目已配置公网外接方式（{tunnelShortLabel(activeTunnel)}
            ）。下方本地片段默认指向回环地址；若从远端设备连接，请使用步骤 1 的公网端点地址。
          </Alert>
        )}

        {snippets.localClients && (
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <SegmentedControl
                ariaLabel="选择本地 MCP 客户端"
                className="max-sm:w-full max-sm:[&>button]:flex-1 max-sm:[&>button]:justify-center max-sm:[&>button]:px-2"
                value={localClient}
                onChange={setLocalClient}
                options={LOCAL_CLIENT_OPTIONS}
              />
              <span className="text-xs text-muted-foreground">
                轮换密钥后需更新 <code className="font-mono text-foreground">{snippets.localClients.tokenEnv}</code>
              </span>
            </div>

            <CodeBlock
              title={isWindows ? "2A · 环境变量（PowerShell）" : "2A · 环境变量（Shell）"}
              code={localEnvCommand}
              copyDisabled={!hasUsableCredential}
            />

            {localClient === "codex" && (
              <CodeBlock
                title="2B · ~/.codex/config.toml"
                code={snippets.localClients.codex}
                copyDisabled={!hasUsableCredential}
              />
            )}
            {localClient === "claudeCode" && (
              <CodeBlock
                title="2B · .mcp.json（项目根目录）"
                code={snippets.localClients.claudeCode}
                copyDisabled={!hasUsableCredential}
              />
            )}
            {localClient === "cursor" && (
              <CodeBlock
                title="2B · ~/.cursor/mcp.json"
                code={snippets.localClients.cursor}
                copyDisabled={!hasUsableCredential}
              />
            )}
          </div>
        )}

        <details className="studio-disclosure border-t border-border pt-2.5">
          <summary className="inline-flex select-none items-center gap-1.5 rounded text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <ChevronDown className="disclosure-chevron size-3.5" aria-hidden="true" />
            <span>其他客户端片段与原始 Bearer Token（Antigravity / Gemini CLI）</span>
          </summary>
          <div className="mt-3 space-y-2.5">
            {hasGeneratedToken && (
              <>
                <CodeBlock
                  title="裸 Bearer Token"
                  code={snippets.bearerToken}
                  copyDisabled={!hasUsableCredential}
                />
                <CodeBlock
                  title="Authorization 请求头"
                  code={`Authorization: Bearer ${snippets.bearerToken}`}
                  copyDisabled={!hasUsableCredential}
                />
                <CodeBlock
                  title="Antigravity MCP 配置"
                  code={snippets.antigravityMcpConfig}
                  copyDisabled={!hasUsableCredential}
                />
                <CodeBlock
                  title="Gemini CLI settings 配置"
                  code={snippets.geminiCliSettingsConfig}
                  copyDisabled={!hasUsableCredential}
                />
              </>
            )}
          </div>
        </details>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {project.clientPreset === "gemini-devmode" && (
        <Alert variant="info">
          当前历史配置未启用 Cloudflare Worker Relay OAuth 2.1。如需使用 OAuth 2.1 接入 Gemini / ChatGPT / Claude
          等客户端，请在「模式配置」显式切换为 <strong>Public（公网 MCP）</strong>。
        </Alert>
      )}
      {project.clientPreset === "chatgpt" && isLoopbackOnly && (
        <Alert variant="warning" className="flex flex-wrap items-center justify-between gap-2">
          <span className="min-w-0 flex-1">
            当前仅监听本机 127.0.0.1。要连接远端客户端，请在「模式配置」切换为{" "}
            <strong>Public（公网 MCP）</strong>。
          </span>
          <Button size="xs" variant="outline" onClick={onGoConfig}>
            前往模式配置
          </Button>
        </Alert>
      )}
      {hasGeneratedToken && (
        <>
          <CodeBlock title="裸 Bearer Token" code={snippets.bearerToken} copyDisabled={!hasUsableCredential} />
          <CodeBlock
            title="Authorization 请求头"
            code={`Authorization: Bearer ${snippets.bearerToken}`}
            copyDisabled={!hasUsableCredential}
          />
        </>
      )}
    </div>
  );
}
