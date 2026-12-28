import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentId } from "../src/config/config.js";
import type { ToolEnvelope } from "../src/server/toolEnvelope.js";
import { createWorkspaceRouter, type WorkspaceTarget } from "../src/server/workspaceRouter.js";
import { WorkspaceEditService } from "../src/workspaceEdit/service.js";
import { privateFixture, testConfig } from "./helpers.js";

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

const SANDBOX_TOOLS = [
  "exec_container",
  "project_task_run",
  "sandbox_status",
  "sandbox_start",
  "sandbox_stop",
  "sandbox_task_status",
  "sandbox_task_tail",
  "sandbox_task_cancel"
] as const;

type ProjectListing = {
  id: string;
  name: string;
  active: boolean;
  tools: string[];
  providers: AgentId[];
  permissions: {
    safetyMode: string | null;
    readOnly: boolean;
    hostRead: boolean;
    directEdit: boolean;
    persistSandboxOutput: boolean;
    sandbox: boolean;
    sandboxExec: boolean;
    managedAgents: boolean;
    extensions: boolean;
    hostMcp: boolean;
  };
};

describe("createWorkspaceRouter", () => {
  let temp: string;
  let stateDir: string;
  let rootA: string;
  let rootB: string;
  let rootC: string;
  const openClosers: Array<() => Promise<unknown>> = [];

  beforeEach(async () => {
    temp = await privateFixture("repospace-router-test-");
    stateDir = path.join(temp, "state");
    rootA = path.join(temp, "alpha");
    rootB = path.join(temp, "beta");
    rootC = path.join(temp, "gamma");
    await Promise.all([fs.mkdir(rootA), fs.mkdir(rootB), fs.mkdir(rootC)]);
    await fs.writeFile(path.join(rootA, "hello.txt"), "from-alpha");
    await fs.writeFile(path.join(rootA, "second.txt"), "alpha-two");
    await fs.writeFile(path.join(rootB, "hello.txt"), "from-beta");
    await fs.writeFile(path.join(rootB, "second.txt"), "beta-two");
    await fs.writeFile(path.join(rootC, "hello.txt"), "from-gamma");
    vi.stubEnv("REPOSPACE_STATE_DIR", stateDir);
  });

  afterEach(async () => {
    while (openClosers.length > 0) {
      const close = openClosers.pop();
      await close?.().catch(() => undefined);
    }
    vi.unstubAllEnvs();
    await fs.rm(temp, { recursive: true, force: true });
  });

  async function connectRouter(targets: WorkspaceTarget[]): Promise<Client> {
    const server: McpServer = createWorkspaceRouter(targets);
    const client = new Client({ name: "workspace-router-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    openClosers.push(() => client.close());
    openClosers.push(() => server.close());
    return client;
  }

  function envelopeOf(result: Awaited<ReturnType<Client["callTool"]>>): ToolEnvelope {
    return result.structuredContent as ToolEnvelope;
  }

  it("exposes list_projects without leaking absolute paths and handles empty target lists", async () => {
    const emptyClient = await connectRouter([]);
    const emptyTools = await emptyClient.listTools();
    expect(emptyTools.tools.map((tool) => tool.name)).toEqual(["list_projects"]);
    const emptyList = await emptyClient.callTool({ name: "list_projects", arguments: {} });
    expect(emptyList.isError).toBe(false);
    expect(envelopeOf(emptyList).data).toEqual({ projects: [], count: 0 });

    const fakeCodexBin = path.join(temp, "bin", "codex-fake");
    const client = await connectRouter([
      {
        id: "proj_alpha",
        name: "Alpha",
        config: testConfig(rootA, {
          safetyMode: "sandbox-plus-handoff",
          codexHandoff: { enabled: true, agents: { codex: fakeCodexBin } },
          audit: { enabled: true, path: path.join(stateDir, "alpha-audit.log") }
        }),
        agents: ["codex"],
        sandbox: true,
        active: () => true
      }
    ]);

    const listed = await client.callTool({ name: "list_projects", arguments: {} });
    expect(listed.isError).toBe(false);
    const envelope = envelopeOf(listed);
    const data = envelope.data as { projects: ProjectListing[]; count: number };
    expect(data.count).toBe(1);
    expect(data.projects[0]).toMatchObject({
      id: "proj_alpha",
      name: "Alpha",
      active: true,
      providers: ["codex"],
      permissions: {
        safetyMode: "sandbox-plus-handoff",
        readOnly: false,
        hostRead: true,
        directEdit: false,
        persistSandboxOutput: false,
        sandbox: true,
        sandboxExec: true,
        managedAgents: true
      }
    });
    expect(data.projects[0].tools).toContain("agent_task_create");
    expect(data.projects[0].tools).not.toContain("codex_task_create");

    const serialized = JSON.stringify(listed);
    expect(serialized).not.toContain(rootA);
    expect(serialized).not.toContain(stateDir);
    expect(serialized).not.toContain(fakeCodexBin);
    expect(serialized).not.toContain(temp);
  });

  it("requires project on every tool except list_projects and enforces id/name/ambiguity/active rules without global state", async () => {
    let activeB = true;
    const client = await connectRouter([
      {
        id: "proj_a",
        name: "Alpha",
        config: testConfig(rootA, { safetyMode: "read-only-strict" }),
        agents: [],
        sandbox: false,
        active: () => true
      },
      {
        id: "proj_b",
        name: "Duplicate",
        config: testConfig(rootB, { safetyMode: "read-only-strict" }),
        agents: [],
        sandbox: false,
        active: () => activeB
      },
      {
        id: "proj_c",
        name: "Duplicate",
        config: testConfig(rootC, { safetyMode: "read-only-strict" }),
        agents: [],
        sandbox: false,
        active: () => false
      }
    ]);

    const tools = (await client.listTools()).tools;
    const listProjectsTool = tools.find((tool) => tool.name === "list_projects");
    expect(listProjectsTool?.inputSchema.required ?? []).not.toContain("project");

    for (const tool of tools) {
      if (tool.name === "list_projects") continue;
      expect(tool.inputSchema.required).toContain("project");
      expect(tool.inputSchema.properties?.project).toMatchObject({ type: "string" });
    }

    // Missing, empty, and whitespace-only project arguments are rejected.
    for (const args of [
      { path: "hello.txt" },
      { project: "", path: "hello.txt" },
      { project: "   ", path: "hello.txt" }
    ]) {
      const missing = await client.callTool({ name: "read_file", arguments: args });
      expect(missing.isError).toBe(true);
    }

    // Exact unique name and stable id both work.
    const byName = await client.callTool({ name: "read_file", arguments: { project: "Alpha", path: "hello.txt" } });
    expect(byName.isError).toBe(false);
    expect((envelopeOf(byName).data as { content: string }).content).toBe("from-alpha");

    // Wrong case is rejected.
    const wrongCase = await client.callTool({ name: "read_file", arguments: { project: "alpha", path: "hello.txt" } });
    expect(wrongCase.isError).toBe(true);
    expect(envelopeOf(wrongCase).error?.code).toBe("PROJECT_NOT_FOUND");

    // Duplicate project name is rejected even when one duplicate is inactive.
    const ambiguous = await client.callTool({
      name: "read_file",
      arguments: { project: "Duplicate", path: "hello.txt" }
    });
    expect(ambiguous.isError).toBe(true);
    expect(envelopeOf(ambiguous).error?.code).toBe("PROJECT_AMBIGUOUS");

    // Stable id resolves unambiguously.
    const byId = await client.callTool({ name: "read_file", arguments: { project: "proj_b", path: "hello.txt" } });
    expect(byId.isError).toBe(false);
    expect((envelopeOf(byId).data as { content: string }).content).toBe("from-beta");

    // No mutable global current project: omitting project after a successful call still fails.
    const afterSuccess = await client.callTool({ name: "read_file", arguments: { path: "hello.txt" } });
    expect(afterSuccess.isError).toBe(true);

    // Concurrent calls stay isolated to their respective projects.
    const [resA, resB] = await Promise.all([
      client.callTool({ name: "read_file", arguments: { project: "proj_a", path: "hello.txt" } }),
      client.callTool({ name: "read_file", arguments: { project: "proj_b", path: "hello.txt" } })
    ]);
    expect((envelopeOf(resA).data as { content: string }).content).toBe("from-alpha");
    expect((envelopeOf(resB).data as { content: string }).content).toBe("from-beta");

    // Dynamic active() toggling blocks access and updates list_projects.
    activeB = false;
    const inactiveCall = await client.callTool({
      name: "read_file",
      arguments: { project: "proj_b", path: "hello.txt" }
    });
    expect(inactiveCall.isError).toBe(true);
    expect(envelopeOf(inactiveCall).error?.code).toBe("PROJECT_INACTIVE");

    const updatedList = await client.callTool({ name: "list_projects", arguments: {} });
    const updatedProjects = (envelopeOf(updatedList).data as { projects: ProjectListing[] }).projects;
    expect(updatedProjects.find((item) => item.id === "proj_b")?.active).toBe(false);
    expect(updatedProjects.find((item) => item.id === "proj_a")?.active).toBe(true);
  });

  it("hides all sandbox/Docker tools when sandbox is false and blocks them per target", async () => {
    const noSandboxClient = await connectRouter([
      {
        id: "proj_no_sandbox",
        name: "NoSandbox",
        config: testConfig(rootA, {
          safetyMode: "read-only-sandbox",
          policy: { allowExec: true },
          server: { toolProfile: "full" }
        }),
        agents: [],
        sandbox: false,
        active: () => true
      }
    ]);
    const noSandboxNames = (await noSandboxClient.listTools()).tools.map((tool) => tool.name);
    for (const sandboxTool of SANDBOX_TOOLS) {
      expect(noSandboxNames).not.toContain(sandboxTool);
    }

    const mixedClient = await connectRouter([
      {
        id: "proj_sandbox",
        name: "WithSandbox",
        config: testConfig(rootA, {
          safetyMode: "read-only-sandbox",
          policy: { allowExec: true },
          server: { toolProfile: "full" }
        }),
        agents: [],
        sandbox: true,
        active: () => true
      },
      {
        id: "proj_plain",
        name: "WithoutSandbox",
        config: testConfig(rootB, {
          safetyMode: "read-only-sandbox",
          policy: { allowExec: true },
          server: { toolProfile: "full" }
        }),
        agents: [],
        sandbox: false,
        active: () => true
      }
    ]);

    const mixedNames = (await mixedClient.listTools()).tools.map((tool) => tool.name);
    expect(mixedNames).toContain("sandbox_status");
    expect(mixedNames).toContain("exec_container");

    const listData = envelopeOf(await mixedClient.callTool({ name: "list_projects", arguments: {} })).data as {
      projects: ProjectListing[];
    };
    expect(listData.projects.find((item) => item.id === "proj_sandbox")?.permissions.sandbox).toBe(true);
    expect(listData.projects.find((item) => item.id === "proj_plain")?.permissions.sandbox).toBe(false);

    const blockedStatus = await mixedClient.callTool({ name: "sandbox_status", arguments: { project: "proj_plain" } });
    expect(blockedStatus.isError).toBe(true);
    expect(envelopeOf(blockedStatus).error?.code).toBe("TOOL_NOT_AVAILABLE");

    const blockedExec = await mixedClient.callTool({
      name: "exec_container",
      arguments: { project: "proj_plain", command: "echo hi" }
    });
    expect(blockedExec.isError).toBe(true);
    expect(envelopeOf(blockedExec).error?.code).toBe("TOOL_NOT_AVAILABLE");
  });

  it("preserves workspace_edit validation, edits only the target project, and blocks persist on non-direct projects", async () => {
    const editsA = new WorkspaceEditService(rootA);
    openClosers.push(() => editsA.close());

    const client = await connectRouter([
      {
        id: "proj_direct",
        name: "Direct",
        config: testConfig(rootA, {
          safetyMode: "workspace-direct-edit",
          policy: { allowExec: true }
        }),
        edits: editsA,
        agents: [],
        sandbox: true,
        active: () => true
      },
      {
        id: "proj_readonly",
        name: "ReadOnly",
        config: testConfig(rootB, {
          safetyMode: "read-only-sandbox",
          policy: { allowExec: true }
        }),
        agents: [],
        sandbox: true,
        active: () => true
      }
    ]);

    const badOpId = await client.callTool({
      name: "workspace_edit",
      arguments: {
        project: "proj_direct",
        operationId: "invalid id with spaces!",
        operations: [{ action: "create", path: "bad.txt", content: "x" }]
      }
    });
    expect(badOpId.isError).toBe(true);

    const badSha = await client.callTool({
      name: "workspace_edit",
      arguments: {
        project: "proj_direct",
        operationId: "bad-sha",
        operations: [{ action: "replace", path: "hello.txt", sha256: "not-a-sha", content: "x" }]
      }
    });
    expect(badSha.isError).toBe(true);

    const editResult = await client.callTool({
      name: "workspace_edit",
      arguments: {
        project: "proj_direct",
        operationId: "router-edit-1",
        operations: [
          {
            action: "edit",
            path: "hello.txt",
            sha256: sha256("from-alpha"),
            edits: [{ oldText: "from-alpha", newText: "edited-alpha" }]
          }
        ]
      }
    });
    expect(editResult.isError).toBe(false);
    expect(await fs.readFile(path.join(rootA, "hello.txt"), "utf8")).toBe("edited-alpha");
    expect(await fs.readFile(path.join(rootB, "hello.txt"), "utf8")).toBe("from-beta");

    const editOnNonDirect = await client.callTool({
      name: "workspace_edit",
      arguments: {
        project: "proj_readonly",
        operationId: "denied-edit",
        operations: [{ action: "create", path: "blocked.txt", content: "nope" }]
      }
    });
    expect(editOnNonDirect.isError).toBe(true);
    expect(envelopeOf(editOnNonDirect).error?.code).toBe("TOOL_NOT_AVAILABLE");

    const persistExec = await client.callTool({
      name: "exec_container",
      arguments: {
        project: "proj_readonly",
        command: "echo hi",
        persistPaths: ["out.txt"],
        operationId: "persist-blocked"
      }
    });
    expect(persistExec.isError).toBe(true);
    expect(envelopeOf(persistExec).error?.code).toBe("POLICY_DENIED");

    const persistTask = await client.callTool({
      name: "project_task_run",
      arguments: {
        project: "proj_readonly",
        name: "test",
        persistPaths: ["out.txt"],
        operationId: "persist-task-blocked"
      }
    });
    expect(persistTask.isError).toBe(true);
    expect(envelopeOf(persistTask).error?.code).toBe("POLICY_DENIED");
  });

  it("exposes union managed agent providers without codex_task_create and isolates tasks across projects", async () => {
    const fakeCodex = path.join(temp, "bin", "codex");
    const fakeClaude = path.join(temp, "bin", "claude");
    const fakeAgy = path.join(temp, "bin", "agy");

    const noAgentsClient = await connectRouter([
      {
        id: "proj_unmanaged",
        name: "Unmanaged",
        config: testConfig(rootC, {
          safetyMode: "sandbox-plus-handoff",
          codexHandoff: { enabled: true, agents: { codex: fakeCodex } }
        }),
        agents: [],
        sandbox: false,
        active: () => true
      }
    ]);
    const noAgentToolNames = (await noAgentsClient.listTools()).tools.map((tool) => tool.name);
    expect(noAgentToolNames).not.toContain("codex_task_create");
    expect(noAgentToolNames).not.toContain("agent_task_create");
    expect(noAgentToolNames).not.toContain("codex_task_list");
    expect(noAgentToolNames).not.toContain("codex_task_status");
    expect(noAgentToolNames).not.toContain("codex_task_tail");
    expect(noAgentToolNames).not.toContain("codex_task_cancel");

    const client = await connectRouter([
      {
        id: "proj_codex",
        name: "CodexProject",
        config: testConfig(rootA, {
          safetyMode: "sandbox-plus-handoff",
          codexHandoff: { enabled: true, agents: { codex: fakeCodex, claude: fakeClaude } }
        }),
        agents: ["codex"],
        sandbox: false,
        active: () => true
      },
      {
        id: "proj_multi",
        name: "MultiProject",
        config: testConfig(rootB, {
          safetyMode: "sandbox-plus-handoff",
          codexHandoff: { enabled: true, agents: { claude: fakeClaude, agy: fakeAgy } }
        }),
        agents: ["claude", "agy"],
        sandbox: false,
        active: () => true
      },
      {
        id: "proj_unmanaged",
        name: "Unmanaged",
        config: testConfig(rootC, {
          safetyMode: "sandbox-plus-handoff",
          codexHandoff: { enabled: true, agents: { codex: fakeCodex } }
        }),
        agents: [],
        sandbox: false,
        active: () => true
      }
    ]);

    const tools = (await client.listTools()).tools;
    const names = tools.map((tool) => tool.name);
    expect(names).not.toContain("codex_task_create");
    expect(names).toContain("agent_task_create");
    expect(names).toContain("codex_task_list");
    expect(names).toContain("codex_task_status");
    expect(names).toContain("codex_task_tail");
    expect(names).toContain("codex_task_cancel");

    const agentCreate = tools.find((tool) => tool.name === "agent_task_create");
    const providerProperty = agentCreate?.inputSchema.properties?.providerId as { enum?: string[] } | undefined;
    expect(new Set(providerProperty?.enum)).toEqual(new Set(["codex", "claude", "agy"]));

    // Target A allows codex, rejects claude even though its config object contains claude.
    const createdA = await client.callTool({
      name: "agent_task_create",
      arguments: {
        project: "proj_codex",
        providerId: "codex",
        title: "Task A",
        prompt: "Inspect alpha"
      }
    });
    expect(createdA.isError).toBe(false);
    const createdAEnvelope = envelopeOf(createdA);
    const taskIdA = (createdAEnvelope.data as { task: { id: string } }).task.id;
    expect(createdAEnvelope.nextAction?.tool).toBe("codex_task_status");
    expect(createdAEnvelope.nextAction?.arguments.project).toBe("proj_codex");

    const deniedProviderA = await client.callTool({
      name: "agent_task_create",
      arguments: {
        project: "proj_codex",
        providerId: "claude",
        title: "Disallowed",
        prompt: "Should fail"
      }
    });
    expect(deniedProviderA.isError).toBe(true);
    expect(envelopeOf(deniedProviderA).error?.code).toBe("INVALID_ARGUMENT");

    // Target B allows claude.
    const createdB = await client.callTool({
      name: "agent_task_create",
      arguments: {
        project: "proj_multi",
        providerId: "claude",
        title: "Task B",
        prompt: "Inspect beta"
      }
    });
    expect(createdB.isError).toBe(false);
    expect(envelopeOf(createdB).nextAction?.arguments.project).toBe("proj_multi");

    // Target C has agents: [] so agent/handoff tools are denied.
    const deniedCreateC = await client.callTool({
      name: "agent_task_create",
      arguments: {
        project: "proj_unmanaged",
        providerId: "codex",
        title: "Blocked",
        prompt: "Should fail"
      }
    });
    expect(deniedCreateC.isError).toBe(true);
    expect(envelopeOf(deniedCreateC).error?.code).toBe("TOOL_NOT_AVAILABLE");

    const deniedListC = await client.callTool({
      name: "codex_task_list",
      arguments: { project: "proj_unmanaged" }
    });
    expect(deniedListC.isError).toBe(true);
    expect(envelopeOf(deniedListC).error?.code).toBe("TOOL_NOT_AVAILABLE");

    // Cross-project isolation: Target B cannot query or cancel Target A's task.
    const crossStatus = await client.callTool({
      name: "codex_task_status",
      arguments: { project: "proj_multi", taskId: taskIdA }
    });
    expect(crossStatus.isError).toBe(true);

    const crossCancel = await client.callTool({
      name: "codex_task_cancel",
      arguments: { project: "proj_multi", taskId: taskIdA }
    });
    expect(crossCancel.isError).toBe(true);

    const realStatusA = await client.callTool({
      name: "codex_task_status",
      arguments: { project: "proj_codex", taskId: taskIdA }
    });
    expect(realStatusA.isError).toBe(false);
    expect((envelopeOf(realStatusA).data as { task: { status: string } }).task.status).toBe("queued");
  });

  it("preserves per-target zod validation and blocks cross-project path traversal", async () => {
    const client = await connectRouter([
      {
        id: "proj_one",
        name: "One",
        config: testConfig(rootA, {
          safetyMode: "read-only-strict",
          workspace: { maxBatchReadItems: 1 }
        }),
        agents: [],
        sandbox: false,
        active: () => true
      },
      {
        id: "proj_three",
        name: "Three",
        config: testConfig(rootB, {
          safetyMode: "read-only-strict",
          workspace: { maxBatchReadItems: 3 }
        }),
        agents: [],
        sandbox: false,
        active: () => true
      }
    ]);

    const twoItems = [{ path: "hello.txt" }, { path: "second.txt" }];
    const okOnB = await client.callTool({
      name: "read_files",
      arguments: { project: "proj_three", items: twoItems }
    });
    expect(okOnB.isError).toBe(false);

    const failOnA = await client.callTool({
      name: "read_files",
      arguments: { project: "proj_one", items: twoItems }
    });
    expect(failOnA.isError).toBe(true);
    expect(envelopeOf(failOnA).error?.code).toBe("INVALID_ARGUMENT");

    const traversal = await client.callTool({
      name: "read_file",
      arguments: { project: "proj_one", path: "../beta/hello.txt" }
    });
    expect(traversal.isError).toBe(true);
    expect(envelopeOf(traversal).error?.code).toBe("POLICY_DENIED");
  });

  it("supports combined workspace_edit and managed agents without standalone sandbox tools", async () => {
    const editsA = new WorkspaceEditService(rootA);
    openClosers.push(() => editsA.close());

    const client = await connectRouter([
      {
        id: "proj_combo",
        name: "Combo",
        config: testConfig(rootA, { safetyMode: "workspace-direct-edit" }),
        agentConfig: testConfig(rootA, {
          safetyMode: "sandbox-plus-handoff",
          codexHandoff: { enabled: true, agents: { codex: path.join(temp, "bin", "codex") } }
        }),
        edits: editsA,
        agents: ["codex"],
        sandbox: false,
        active: () => true
      }
    ]);

    const toolNames = (await client.listTools()).tools.map((tool) => tool.name);
    expect(toolNames).toContain("workspace_edit");
    expect(toolNames).toContain("agent_task_create");
    expect(toolNames).toContain("codex_task_status");
    expect(toolNames).not.toContain("codex_task_create");
    for (const sandboxTool of SANDBOX_TOOLS) {
      expect(toolNames).not.toContain(sandboxTool);
    }

    const editRes = await client.callTool({
      name: "workspace_edit",
      arguments: {
        project: "proj_combo",
        operationId: "combo-edit-1",
        operations: [{ action: "create", path: "combo.txt", content: "ok" }]
      }
    });
    expect(editRes.isError).toBe(false);

    const createRes = await client.callTool({
      name: "agent_task_create",
      arguments: {
        project: "proj_combo",
        providerId: "codex",
        title: "Combo task",
        prompt: "Check combo.txt"
      }
    });
    expect(createRes.isError).toBe(false);
    const taskId = (envelopeOf(createRes).data as { task: { id: string } }).task.id;

    const statusRes = await client.callTool({
      name: "codex_task_status",
      arguments: { project: "proj_combo", taskId }
    });
    expect(statusRes.isError).toBe(false);
  });
});
