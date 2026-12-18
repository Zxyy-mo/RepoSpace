import path from "node:path";
import { shellQuotePath } from "./runtimeCommands.js";
import { REPO_ROOT, type BridgeStatusSnapshot } from "./bridgeController.js";

export { shellQuotePath } from "./runtimeCommands.js";

export type ClientSnippetsBundle = {
  authMode: "static-bearer" | "relay-jwt";
  localClients?: {
    url: string;
    tokenEnv: string;
    codex: string;
    claudeCode: string;
    cursor: string;
  };
  superAssistantStdioConfig: string;
  superAssistantHttpConfig: string;
  antigravityMcpConfig: string;
  geminiCliSettingsConfig: string;
  remoteHttpEndpoint: string;
  bearerToken: string;
  stdioCommandPreview: string;
  stdioWarning?: string;
  oauthProtectedResourceUrl?: string;
};

export function superAssistantProxyCommand(configFile: string): string {
  return `npx -y @srbhptl39/mcp-superassistant-proxy@0.1.9 --config ${shellQuotePath(configFile)} --outputTransport streamableHttp`;
}

function localClientConfigs(port: number): ClientSnippetsBundle["localClients"] {
  const url = `http://127.0.0.1:${port}/mcp`;
  const tokenEnv = `REPOSPACE_MCP_TOKEN_${port}`;
  const json = (server: object) => JSON.stringify({ mcpServers: { repospace: server } }, null, 2);
  return {
    url,
    tokenEnv,
    codex: [
      "[mcp_servers.repospace]",
      `url = "${url}"`,
      `bearer_token_env_var = "${tokenEnv}"`
    ].join("\n"),
    claudeCode: json({ type: "http", url, headers: { Authorization: `Bearer \${${tokenEnv}}` } }),
    cursor: json({ url, headers: { Authorization: `Bearer \${env:${tokenEnv}}` } })
  };
}

export function generateClientSnippets(
  status: BridgeStatusSnapshot,
  options: { projectRoot: string; maskSecret?: boolean; repoRoot?: string }
): ClientSnippetsBundle {
  const repoRoot = options.repoRoot ?? REPO_ROOT;
  const runtimeEntry = path.join(repoRoot, "dist", "index.js");
  const stdioWarning = /(?:^|[\\/])_npx[\\/]/i.test(repoRoot)
    ? "npx 临时缓存可能被清理。请使用托管 HTTP，或从稳定的全局安装目录启动 RepoSpace 后再导出 stdio。"
    : undefined;
  const configPath = stdioWarning ? undefined : status.configPath;
  const authMode: "static-bearer" | "relay-jwt" =
    status.configSummary?.authMode === "relay-jwt" || status.relayAuthMode === "oauth"
      ? "relay-jwt"
      : "static-bearer";
  const remoteHttpEndpoint = status.publicMcpUrl ?? status.localMcpUrl ?? "http://127.0.0.1:8765/mcp";
  const rawToken =
    authMode === "relay-jwt"
      ? "<OAUTH_2_1_MANAGED_BY_RELAY>"
      : (status.token ?? "<START_BRIDGE_TO_GENERATE_TOKEN>");
  const bearerToken =
    authMode === "relay-jwt"
      ? rawToken
      : options.maskSecret && status.token
        ? maskToken(status.token)
        : rawToken;
  const oauthProtectedResourceUrl =
    authMode === "relay-jwt" && status.relayBaseUrl && status.relayConnectorId
      ? `${status.relayBaseUrl.replace(/\/+$/, "")}/.well-known/oauth-protected-resource/mcp/${encodeURIComponent(status.relayConnectorId)}`
      : undefined;

  const superAssistantStdioConfig = configPath ? JSON.stringify(
    {
      mcpServers: {
        "repospace": {
          command: "node",
          args: [runtimeEntry, `--config=${configPath}`, "--transport=stdio"]
        }
      }
    },
    null,
    2
  ) : "";

  const superAssistantHttpConfig = JSON.stringify(
    {
      mcpServers: {
        "repospace": {
          type: "streamable-http",
          url: remoteHttpEndpoint,
          headers: {
            Authorization: `Bearer ${bearerToken}`
          }
        }
      }
    },
    null,
    2
  );

  const antigravityMcpConfig = JSON.stringify(
    {
      mcpServers: {
        "repospace": {
          serverUrl: remoteHttpEndpoint,
          headers: {
            Authorization: `Bearer ${bearerToken}`
          }
        }
      }
    },
    null,
    2
  );

  const geminiCliSettingsConfig = JSON.stringify(
    {
      mcpServers: {
        "repospace": {
          httpUrl: remoteHttpEndpoint,
          headers: {
            Authorization: `Bearer ${bearerToken}`
          }
        }
      }
    },
    null,
    2
  );

  const stdioCommandPreview = configPath
    ? `node ${shellQuotePath(runtimeEntry)} --config=${shellQuotePath(configPath)} --transport=stdio`
    : "";

  return {
    authMode,
    localClients: status.running && authMode === "static-bearer" && status.configSummary?.port
      ? localClientConfigs(status.configSummary.port)
      : undefined,
    superAssistantStdioConfig,
    superAssistantHttpConfig,
    antigravityMcpConfig,
    geminiCliSettingsConfig,
    remoteHttpEndpoint,
    bearerToken,
    stdioCommandPreview,
    stdioWarning,
    ...(oauthProtectedResourceUrl ? { oauthProtectedResourceUrl } : {})
  };
}

function maskToken(token: string): string {
  if (token.length <= 10) return "••••••••";
  return `${token.slice(0, 6)}••••••${token.slice(-4)}`;
}

export type MultiProjectSnippetEntry = {
  name: string;
  endpointUrl: string;
  token: string;
};

export function toSafeServerKey(name: string, used: Set<string>): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "repo";
  let candidate = base;
  let suffix = 2;
  while (used.has(candidate)) {
    candidate = `${base}-${suffix}`;
    suffix += 1;
  }
  used.add(candidate);
  return candidate;
}

export function generateMultiProjectSuperAssistantConfig(
  entries: MultiProjectSnippetEntry[],
  options: { maskSecret?: boolean } = {}
): { configJson: string; serverNames: string[] } {
  const usedKeys = new Set<string>();
  const mcpServers: Record<string, unknown> = {};
  const serverNames: string[] = [];
  for (const entry of entries) {
    const key = toSafeServerKey(entry.name, usedKeys);
    serverNames.push(key);
    const tokenValue = options.maskSecret ? maskToken(entry.token) : entry.token;
    mcpServers[key] = {
      type: "streamable-http",
      url: entry.endpointUrl,
      headers: {
        Authorization: `Bearer ${tokenValue}`
      }
    };
  }
  return {
    configJson: JSON.stringify({ mcpServers }, null, 2),
    serverNames
  };
}
