import { describe, expect, it } from "vitest";
import {
  approvalClientLabel,
  bridgeActivity,
  formatBridgeUptime,
  cliStartGuidanceCommand,
  countAuditCallsSinceStart,
  deriveProjectName,
  directEditUnavailableReason,
  extraComponentRequirement,
  firstPromptsForProject,
  isOAuthRelaySession,
  isSampleProjectPath,
  isValidExactHttpsRedirectUri,
  parseStaticRedirectUris,
  windsurfPublicConfig,
  publicOAuthStageSummary,
  publicRelayAccess,
  safetyBadgeVariant,
  safetyScopeSummary,
  setupNextStepHint
} from "../studio/src/lib/connection.js";
import {
  CLIENT_PRESETS,
  SAFETY_MODES,
  CLIENT_PRESET_SETTINGS,
  PRIMARY_CLIENT_PRESETS,
  enforcePresetTransport,
  enforceStudioModeTransport,
  isCliManagedProject,
  isHistoricalAdvancedProject,
  isLegacyPreset,
  isPublicPreset,
  isStudioStandardMode,
  presetFormPatch,
  presetShortLabel,
  projectModeSummaryLabel
} from "../studio/src/lib/presets.js";

describe("Studio connection & onboarding helpers", () => {
  it("checks the actual connector and authorized modes before asking for a Worker token", () => {
    const saved = {
      hasRelayState: true, savedRelayBaseUrl: "https://relay.example", savedRelayConnectorId: "demo",
      publicRelayRenewal: { "workspace-direct-edit": "capabilities" as const }
    };
    const form = {
      relayBaseUrl: "https://relay.example/", relayConnectorId: "", relayAdminToken: "  ",
      safetyMode: "workspace-direct-edit" as const
    };
    expect(publicRelayAccess(saved, form)).toMatchObject({ action: "capabilities", renew: true, needsToken: true });
    expect(publicRelayAccess(saved, { ...form, relayAdminToken: "once" })).toMatchObject({ renew: true, needsToken: false });
    for (const safetyMode of ["read-only-strict", "read-only-sandbox", "sandbox-plus-handoff"] as const) {
      expect(publicRelayAccess(saved, { ...form, relayConnectorId: "demo", safetyMode }))
        .toMatchObject({ action: "reuse", renew: false, needsToken: false });
    }
    expect(publicRelayAccess(saved, { ...form, relayConnectorId: "other" }))
      .toMatchObject({ action: "pair", renew: false, needsToken: true });
    const fromEnv = { ...saved, relayAdminTokenOrigin: saved.savedRelayBaseUrl };
    expect(publicRelayAccess(fromEnv, form)).toMatchObject({ renew: true, needsToken: false, useEnvironment: true });
    expect(publicRelayAccess(fromEnv, { ...form, relayBaseUrl: "https://other.example" }))
      .toMatchObject({ action: "pair", needsToken: true, useEnvironment: false });
    expect(publicRelayAccess({ hasRelayState: false }, form)).toMatchObject({ action: "pair", needsToken: true });
    expect(publicRelayAccess(null, form)).toMatchObject({ action: "unknown", needsToken: false });
  });

  it("waits for Windows directory inspection and enables direct edit on supported projects", () => {
    expect(directEditUnavailableReason("win32")).toContain("检测");
    expect(directEditUnavailableReason("win32", false)).toContain("NTFS");
    expect(directEditUnavailableReason("win32", false)).not.toContain("Python");
    expect(directEditUnavailableReason("win32", true)).toBeUndefined();
    expect(directEditUnavailableReason("linux", false)).toContain("当前目录");
    expect(directEditUnavailableReason("darwin", true)).toBeUndefined();
    expect(directEditUnavailableReason("linux")).toBeUndefined();
    expect(directEditUnavailableReason(undefined, false)).toBeTruthy();
  });

  it("detects isolated sample project paths and derives project names dynamically", () => {
    expect(isSampleProjectPath("/tmp/home/.repospace/samples/first-project-ab12")).toBe(true);
    expect(isSampleProjectPath("C:\\Users\\demo\\.repospace\\samples\\first-project\\")).toBe(true);
    expect(isSampleProjectPath("/tmp/workspace/my-app")).toBe(false);

    expect(deriveProjectName("/tmp/home/.repospace/samples/first-project-ab12")).toBe("示例项目");
    expect(deriveProjectName("/tmp/workspace/real-repo/")).toBe("real-repo");
    expect(deriveProjectName("C:\\Users\\demo\\projects\\billing-api\\")).toBe("billing-api");
    expect(deriveProjectName("   ")).toBe("");
  });

  it("provides copyable first prompts tailored to sample and regular projects", () => {
    const repoPrompts = firstPromptsForProject("/tmp/workspace/my-app");
    expect(repoPrompts.map((item) => item.prompt)).toContain("这个项目从哪里启动？请引用文件路径和行号。");
    expect(repoPrompts.some((item) => item.prompt.includes(".env"))).toBe(true);

    const samplePrompts = firstPromptsForProject("/tmp/home/.repospace/samples/first-project-1234");
    expect(samplePrompts[0]?.prompt).toContain("note.txt");
    expect(samplePrompts.map((item) => item.prompt)).toContain("这个项目从哪里启动？请引用文件路径和行号。");
  });

  it("distinguishes direct MCP writes from local agent tasks in the picker and read-only checks", () => {
    const direct = SAFETY_MODES.find(item => item.id === "workspace-direct-edit")!;
    const agent = SAFETY_MODES.find(item => item.id === "sandbox-plus-handoff")!;
    expect(direct.title).toBe("工作区直改");
    expect(direct.description).toMatch(/MCP.*删除.*无需安装本地 Agent/);
    expect(agent.title).toContain("本地 Agent");
    expect(agent.badge).toContain("按策略审批");
    for (const root of ["/tmp/app", "/tmp/.repospace/samples/first-project-abc"]) {
      const directCheck = firstPromptsForProject(root, direct.id).at(-1)!;
      expect(directCheck.prompt).toContain("hostWrite");
      expect(directCheck.prompt).toContain("不要修改文件");
      const agentCheck = firstPromptsForProject(root, agent.id).at(-1)!;
      expect(agentCheck.prompt).toContain("codexHandoff.providers");
      expect(agentCheck.prompt).toContain("不要创建任务");
    }
  });

  it("isolates the live counter by process and falls back to current-session audit timestamps only", () => {
    const live = { running: true, runtimePid: 1, startedAt: "2026-12-21T08:00:00.000Z" };
    const poll = { ...live, toolCallCount: 4 };
    const last = "2026-12-21T08:00:02.000Z";
    expect(bridgeActivity(live, poll, last, true)).toEqual({ kind: "count", value: 4 });
    expect(bridgeActivity({ ...live, toolCallCount: 0 }, { ...poll, runtimePid: 2 }, last, true))
      .toEqual({ kind: "count", value: 0 });
    expect(bridgeActivity(live, { ...poll, startedAt: last }, last, false)).toBeNull();
    expect(bridgeActivity({ running: false }, poll, last, false)).toBeNull();
    expect(bridgeActivity(live, live, last, true)).toBeNull();
    expect(bridgeActivity(live, live, last, false)).toEqual({ kind: "audit", value: Date.parse(last) });
    expect(bridgeActivity(live, live, "2026-12-21T07:59:59.999Z", false)).toEqual({ kind: "audit", value: 0 });
  });

  it("uses elapsed time across days and never invents a missing or negative uptime", () => {
    const now = Date.parse("2026-12-22T10:01:02Z");
    expect(formatBridgeUptime("2026-12-21T08:00:00Z", now)).toBe("26:01:02");
    expect(formatBridgeUptime(undefined, now)).toBe("—");
    expect(formatBridgeUptime("2026-12-22T10:02:00Z", now)).toBe("—");
  });

  it("counts only audit entries recorded since the current bridge start time", () => {
    const startedAt = "2026-12-21T08:00:00.000Z";
    const entries = [
      { timestamp: "2026-12-21T08:01:00.000Z", tool: "read_file", action: "allow" },
      { timestamp: "2026-12-21T08:00:02.000Z", tool: "grep_files", action: "allow" },
      { timestamp: "2026-12-21T07:59:59.999Z", tool: "read_file", action: "allow" },
      { timestamp: "2026-12-21T07:55:00.000Z", tool: "read_file", action: "deny" }
    ];
    expect(countAuditCallsSinceStart(entries, startedAt)).toBe(2);
    expect(countAuditCallsSinceStart(entries, undefined)).toBe(0);
    expect(countAuditCallsSinceStart(entries, "not-a-date")).toBe(0);
  });

  it("keeps dynamic hints and component requirements consistent across Studio 3 modes, CLI projects, and historical configs", () => {
    const extDirect = setupNextStepHint("gemini-superassistant", "workspace-direct-edit");
    expect(extDirect).toContain("工作区直改");
    expect(extDirect).toContain("127.0.0.1");
    expect(extDirect).not.toContain("极致只读");

    const localDirect = setupNextStepHint("local-cli", "workspace-direct-edit");
    expect(localDirect).toContain("工作区直改");
    expect(localDirect).toContain("127.0.0.1");
    expect(localDirect).not.toContain("极致只读");

    // Loopback defaults for standard Studio modes
    expect(extraComponentRequirement("local-cli", "none").needsExtra).toBe(false);
    expect(extraComponentRequirement("gemini-superassistant", "none").detail).toContain("零公网");

    // CLI projects report truthful transport independent of preset
    expect(extraComponentRequirement("local-cli", "none", { managedBy: "cli" })).toMatchObject({
      needsExtra: false,
      label: expect.stringContaining("CLI")
    });
    expect(extraComponentRequirement("local-cli", "external", { managedBy: "cli" })).toMatchObject({
      needsExtra: true,
      label: expect.stringContaining("外部反向代理")
    });
    expect(extraComponentRequirement("local-cli", "cloudflare", { managedBy: "cli" })).toMatchObject({
      needsExtra: true,
      label: expect.stringContaining("Quick Tunnel")
    });
    expect(
      extraComponentRequirement("local-cli", "worker-relay", { managedBy: "cli", relayAuthMode: "bearer" }).label
    ).toContain("静态 Bearer");

    // Historical Studio projects show read-only factual requirements
    expect(extraComponentRequirement("chatgpt", "external").label).toContain("历史配置");
    expect(extraComponentRequirement("chatgpt", "none").label).toContain("127.0.0.1");
    expect(extraComponentRequirement("local-cli", "external").label).toContain("历史");
  });

  it("uses client-appropriate labels in approval prompts instead of hardcoding Gemini", () => {
    expect(approvalClientLabel("gemini-superassistant")).toBe("Gemini");
    expect(approvalClientLabel("gemini-devmode")).toBe("Gemini");
    expect(approvalClientLabel("chatgpt")).toBe("ChatGPT");
    expect(approvalClientLabel("local-cli")).toBe("MCP 客户端");
    expect(approvalClientLabel("public")).toBe("公网 MCP 客户端");
  });

  it("converges Studio presets to 3 modes while classifying CLI and historical projects accurately", () => {
    expect(PRIMARY_CLIENT_PRESETS.map((item) => item.id)).toEqual([
      "local-cli",
      "public",
      "gemini-superassistant"
    ]);
    expect(CLIENT_PRESETS.map((item) => item.id)).toEqual([
      "local-cli",
      "public",
      "gemini-superassistant"
    ]);
    expect(CLIENT_PRESET_SETTINGS.public).toEqual(CLIENT_PRESET_SETTINGS["gemini-devmode"]);
    expect(isPublicPreset("public")).toBe(true);
    expect(isPublicPreset("gemini-devmode")).toBe(false);
    expect(isLegacyPreset("gemini-devmode")).toBe(true);
    expect(isLegacyPreset("chatgpt")).toBe(true);
    expect(isLegacyPreset("public")).toBe(false);

    // Public forbids downgrading to bearer, none, cloudflare, or external
    expect(enforcePresetTransport("public", "none", "bearer")).toEqual({
      tunnel: "worker-relay",
      relayAuthMode: "oauth"
    });
    expect(enforcePresetTransport("public", "cloudflare", "bearer")).toEqual({
      tunnel: "worker-relay",
      relayAuthMode: "oauth"
    });
    expect(enforcePresetTransport("public", "external", "bearer")).toEqual({
      tunnel: "worker-relay",
      relayAuthMode: "oauth"
    });

    // Local & Extension lock strictly to loopback ("none") so switching modes leaves no stale transport
    expect(enforcePresetTransport("local-cli", "external", "bearer")).toEqual({
      tunnel: "none",
      relayAuthMode: "bearer"
    });
    expect(enforcePresetTransport("gemini-superassistant", "cloudflare", "oauth")).toEqual({
      tunnel: "none",
      relayAuthMode: "bearer"
    });
    expect(enforceStudioModeTransport("local-cli")).toEqual({ tunnel: "none", relayAuthMode: undefined });
    expect(enforceStudioModeTransport("gemini-superassistant")).toEqual({ tunnel: "none", relayAuthMode: undefined });
    expect(enforceStudioModeTransport("public")).toEqual({ tunnel: "worker-relay", relayAuthMode: "oauth" });

    // Legacy presets keep their exact custom tunnel/auth selections intact
    expect(enforcePresetTransport("chatgpt", "external", "bearer")).toEqual({
      tunnel: "external",
      relayAuthMode: "bearer"
    });
    expect(enforcePresetTransport("gemini-devmode", "cloudflare", "bearer")).toEqual({
      tunnel: "cloudflare",
      relayAuthMode: "bearer"
    });

    const patchToPublic = presetFormPatch("local-cli", "public");
    expect(patchToPublic).toMatchObject({
      clientPreset: "public",
      tunnel: "worker-relay",
      publicBaseUrl: "",
      relayAuthMode: "oauth",
      toolProfile: "full"
    });

    // Switching from Public to Local clears all relay & publicBaseUrl fields so no old transport lingers
    const patchBackToLocal = presetFormPatch("public", "local-cli");
    expect(patchBackToLocal).toMatchObject({
      clientPreset: "local-cli",
      tunnel: "none",
      publicBaseUrl: "",
      relayBaseUrl: "",
      relayProxyUrl: "",
      relayConnectorId: "",
      relayAdminToken: "",
      relayUrlApproved: false
    });

    expect(isStudioStandardMode({ clientPreset: "local-cli", tunnel: "none" })).toBe(true);
    expect(isStudioStandardMode({ clientPreset: "gemini-superassistant", tunnel: "none" })).toBe(true);
    expect(isStudioStandardMode({ clientPreset: "public", tunnel: "worker-relay", relayAuthMode: "oauth" })).toBe(true);
    expect(isStudioStandardMode({ clientPreset: "local-cli", tunnel: "external" })).toBe(false);
    expect(isStudioStandardMode({ clientPreset: "chatgpt", tunnel: "external" })).toBe(false);
    expect(isStudioStandardMode({ clientPreset: "public", tunnel: "worker-relay", relayAuthMode: "bearer" })).toBe(false);

    // Visual distinction: ONLY CLI-managed or temporary CLI runtime override gets CLI styling
    expect(isCliManagedProject({ managedBy: "cli" })).toBe(true);
    expect(isCliManagedProject({ managedBy: "studio", cliRuntimeOverride: true })).toBe(true);
    expect(isCliManagedProject({ managedBy: "studio", cliRuntimeOverride: false })).toBe(false);
    expect(isHistoricalAdvancedProject({ managedBy: "studio", clientPreset: "chatgpt", tunnel: "external" })).toBe(true);
    expect(isHistoricalAdvancedProject({ managedBy: "cli", clientPreset: "chatgpt", tunnel: "external" })).toBe(false);
    expect(projectModeSummaryLabel({ managedBy: "cli", clientPreset: "local-cli", tunnel: "external" })).toBe("外部反向代理");
    expect(projectModeSummaryLabel({ managedBy: "studio", clientPreset: "chatgpt", tunnel: "external" })).toContain("历史");

    expect(presetShortLabel("public")).toContain("Public");
    expect(presetShortLabel("gemini-devmode")).toContain("DevMode");
    expect(presetShortLabel("chatgpt")).toContain("Bearer");
  });

  it("offers all Public web origins without replacing a custom allowlist", () => {
    const origins = "https://chatgpt.com, https://chat.openai.com, https://gemini.google.com";
    const expanded = presetFormPatch("local-cli", "public", origins)?.allowedOriginsText;
    expect(expanded).toBe(origins + ", https://claude.ai, https://app.devin.ai");
    expect(presetFormPatch("public", "local-cli", expanded)?.allowedOriginsText).toBe(origins);
    expect(presetFormPatch("local-cli", "public", "https://team.example")).not.toHaveProperty("allowedOriginsText");
  });

  it("formats CLI restart guidance commands safely for POSIX and Windows paths", () => {
    expect(cliStartGuidanceCommand("/Users/dev/it's my app", "darwin")).toBe(
      "repospace bridge start --project-root '/Users/dev/it'\\''s my app'"
    );
    expect(cliStartGuidanceCommand("C:\\Users\\dev\\my%app", "win32")).toBe(
      'repospace bridge start --project-root "C:\\Users\\dev\\my%%app"'
    );
  });

  it("uses the same HTTPS project URL for Windsurf and never exports URL credentials", () => {
    const endpoint = "https://relay.example/mcp/project-A";
    const config = JSON.parse(windsurfPublicConfig(endpoint)!);
    expect(config.mcpServers.repospace).toEqual({
      command: "npx", args: ["-y", "mcp-remote@0.19.0", endpoint, "--host", "127.0.0.1", "--transport", "http-only"]
    });
    for (const unsafe of [null, "", "http://127.0.0.1:8765/mcp", "https://user:pass@relay.example/mcp/a",
      endpoint + "?token=secret", endpoint + "#secret", "https://relay.example/admin"]) {
      expect(windsurfPublicConfig(unsafe)).toBeNull();
    }
  });

  it("describes Public MCP requirements, deployment hints, and honest OAuth authorization vs connection states", () => {
    const req = extraComponentRequirement("public", "none");
    expect(req.needsExtra).toBe(true);
    expect(req.label).toContain("Worker Relay");
    expect(req.label).toContain("OAuth 2.1");

    const publicStrictHint = setupNextStepHint("public", "read-only-strict");
    expect(publicStrictHint).toContain("Worker Relay");
    expect(publicStrictHint).toContain("部署步骤");
    expect(publicStrictHint).not.toMatch(/源码|npm run/);
    expect(publicStrictHint).toContain("仅保存项目");

    const publicDirectHint = setupNextStepHint("public", "workspace-direct-edit");
    expect(publicDirectHint).toContain("工作区直改");
    expect(publicDirectHint).not.toContain("极致只读");

    expect(isOAuthRelaySession({ preset: "public" })).toBe(true);
    expect(isOAuthRelaySession({ preset: "local-cli", projectTunnel: "none" })).toBe(false);

    // Must never conflate OAuth grants ("已授权") with an active client connection ("已连接")
    expect(
      publicOAuthStageSummary({ isRunning: false, relayUnattached: false, oauthStatus: null })
    ).toEqual({ state: "idle", detail: "请先启动服务" });
    expect(
      publicOAuthStageSummary({ isRunning: true, relayUnattached: true, oauthStatus: null }).state
    ).toBe("warning");
    expect(
      publicOAuthStageSummary({ isRunning: true, relayUnattached: false, oauthStatus: null }).detail
    ).toContain("未查询");
    const withGrants = publicOAuthStageSummary({
      isRunning: true,
      relayUnattached: false,
      oauthStatus: {
        connectorId: "conn_1",
        relayBaseUrl: "https://relay.example.workers.dev",
        authMode: "oauth",
        authGeneration: "gen_1",
        staticClient: null,
        grants: [
          {
            grantId: "g_1",
            clientId: "dcr_1",
            clientName: "ChatGPT",
            scope: "mcp",
            createdAt: "2026-12-21T08:00:00.000Z",
            lastUsedAt: "2026-12-21T08:05:00.000Z",
            expiresAt: "2026-12-22T08:00:00.000Z"
          }
        ]
      }
    });
    expect(withGrants.state).toBe("pending-verified");
    expect(withGrants.detail).toContain("已授权");
    expect(withGrants.detail).toContain("已授权 ≠ 已连接");
  });

  it("validates exact HTTPS redirect URIs for static OAuth client registration", () => {
    expect(isValidExactHttpsRedirectUri("https://client.example/oauth/callback")).toBe(true);
    expect(isValidExactHttpsRedirectUri("http://client.example/oauth/callback")).toBe(false);
    expect(isValidExactHttpsRedirectUri("https://client.example/oauth/*")).toBe(false);
    expect(isValidExactHttpsRedirectUri("https://user:pass@client.example/cb")).toBe(false);
    expect(isValidExactHttpsRedirectUri("https://client.example/cb#frag")).toBe(false);

    const parsed = parseStaticRedirectUris(
      "https://a.example/cb\nhttps://a.example/cb\nhttp://insecure.example/cb\nhttps://b.example/oauth/callback"
    );
    expect(parsed.uris).toEqual(["https://a.example/cb", "https://b.example/oauth/callback"]);
    expect(parsed.invalid).toEqual(["http://insecure.example/cb"]);
    expect(parsed.tooMany).toBe(false);

    const seventeen = Array.from({ length: 17 }, (_, i) => `https://c${i}.example/cb`).join("\n");
    expect(parseStaticRedirectUris(seventeen).tooMany).toBe(true);
  });

  it("describes safety mode boundaries accurately", () => {
    expect(safetyScopeSummary("read-only-strict")).toContain("不写 Studio 审计日志");
    expect(safetyScopeSummary("sandbox-plus-handoff")).toContain("本地 Agent 可修改工作区文件");
    expect(safetyScopeSummary("workspace-direct-edit")).toContain("无需逐次确认");
    expect(safetyBadgeVariant("read-only-strict")).toBe("success");
    expect(safetyBadgeVariant("sandbox-plus-handoff")).toBe("info");
    expect(safetyBadgeVariant("workspace-direct-edit")).toBe("warning");
  });
});
