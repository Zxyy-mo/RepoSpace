import { parseArgs } from "node:util";

const location = ["project-root", "state-dir", "config"];
const startup = [
  "port", "host", "token-env", "tunnel", "public-base-url", "client-preset", "safety-mode",
  "session-mode", "tool-profile", "tool-result-mode", "allowed-origins", "allowed-hosts", "max-sessions",
  "session-ttl-ms", "container-path", "mount-mode", "max-read-bytes", "max-hash-bytes", "max-batch-read-bytes",
  "max-batch-read-items", "max-directory-entries", "container-name", "image", "sandbox-start-mode", "network",
  "memory", "cpus", "pids-limit", "user", "read-only-rootfs", "tmpfs", "timeout-ms", "max-output-bytes",
  "max-snapshot-files", "max-snapshot-bytes", "sandbox-task-path", "command-yield-ms", "max-task-log-bytes",
  "task-cancel-grace-ms", "allow-exec", "exec-mode", "allowed-commands", "deny-network-commands",
  "deny-docker-inside-container", "deny-secrets-read", "audit-enabled", "audit-path", "extensions",
  "enable-extensions", "host-mcp", "host-mcp-enabled", "skill-dirs", "extensions-config", "max-skills",
  "max-skill-bytes", "extension-discovery-ttl-ms", "mcp-connect-timeout-ms", "mcp-call-timeout-ms",
  "extension-max-result-bytes", "max-tools-per-mcp-server", "max-concurrent-mcp-processes", "extension-safe-env-keys",
  "codex-handoff", "enable-codex-handoff", "codex-queue-path", "codex-max-prompt-bytes", "codex-max-result-bytes",
  "codex-max-tasks-listed", "codex-task-timeout-ms", "codex-worker-poll-interval-ms", "codex-worker-heartbeat-interval-ms",
  "codex-worker-heartbeat-ttl-ms", "codex-cancellation-poll-interval-ms", "codex-cancellation-grace-ms",
  "codex-fail-on-context-drift", "codex-command", "codex-args", "codex-allowed-env-keys", "codex-allowed-env-prefixes",
  "relay-base-url", "relay-proxy-url", "relay-connector-id", "relay-auth-mode", "relay-label", "relay-admin-token-env",
  "relay-pairing-secret-env", "relay-local-mcp-url", "relay-reconnect-min-delay-ms", "relay-reconnect-max-delay-ms",
  "relay-head-timeout-ms", "relay-heartbeat-interval-ms", "relay-heartbeat-timeout-ms"
];

export const bridgeHelp = `repospace bridge <start|status|stop|rotate> --project-root <dir> [options]
  --port <port>                  Default 8765 on 127.0.0.1
  --safety-mode <mode>           read-only-strict (default), read-only-sandbox,
                                 sandbox-plus-handoff, workspace-direct-edit
  --tunnel <mode>                none (default), external, cloudflare, worker-relay
  --public-base-url <url>        Required for external
  --relay-base-url <url>         Required for worker-relay
  --relay-auth-mode <mode>       bearer or oauth
  --client-preset <preset>       local-cli, public, gemini-superassistant, gemini-devmode, chatgpt
                                 public requires Worker Relay + OAuth
  --redact                       Mask the saved token in output (default)
  --show-token                   Reveal a static Bearer token in start, status or rotate output`;

export async function runBridge([action, ...args]) {
  if (!["start", "status", "stop", "rotate"].includes(action)) throw new Error(bridgeHelp);
  const keys = action === "start" || action === "rotate" ? [...location, ...startup] : location;
  const { values } = parseArgs({
    args,
    options: {
      ...Object.fromEntries(keys.map(key => [key, { type: "string" }])),
      redact: { type: "boolean" },
      ...(action !== "stop" && { "show-token": { type: "boolean" } })
    }
  });
  const { "show-token": showToken, redact, ...flags } = values;
  if (redact && showToken) throw new Error("--redact and --show-token cannot be combined.");
  if (!flags["project-root"]?.trim()) throw new Error("An explicit --project-root <dir> is required.");
  const options = {};
  for (const [key, value] of Object.entries(flags)) {
    if (!value.trim()) throw new Error(`--${key} requires a value.`);
    options[key.replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = value;
  }
  if (options.host && options.host !== "127.0.0.1") throw new Error("Bridge must bind to 127.0.0.1.");
  if (action === "start" && options.clientPreset !== "public") options.tunnel ??= "none";
  if (options.relayBaseUrl) options.trustedRelayBaseUrls = [options.relayBaseUrl];

  const controller = await import("../dist/control/bridgeController.js");
  let result;
  if (action === "stop") {
    result = await controller.stopBridge(options);
  } else if (action === "status") {
    result = await controller.getBridgeStatus({ ...options, includeSecret: Boolean(showToken) });
    if (result.relayAuthMode === "oauth" || (result.running && !showToken)) result.token = "REDACTED";
  } else {
    const unrestorableFlags = controller.collectUnrestorableCliFlags(Object.keys(flags));
    options.managedBy = "cli";
    options.cliMeta = {
      ...(options.clientPreset ? { explicitPreset: options.clientPreset } : {}),
      unrestorableFlags,
      canRestartInStudio: unrestorableFlags.length === 0
    };
    const run = action === "start" ? controller.startBridge : controller.rotateBridge;
    const state = await run(options);
    result = showToken && state.tunnel?.relayAuthMode !== "oauth" ? state : { ...state, token: "REDACTED" };
  }
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}
