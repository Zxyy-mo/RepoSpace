import { McpServer, type RegisteredTool, type ToolCallback } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult, ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { AgentIdSchema, enforceSafetyMode, type AgentId, type RuntimeConfig } from "../config/config.js";
import { StructuredToolError } from "../policy/errors.js";
import { REPOSPACE_VERSION } from "../version.js";
import type { WorkspaceEditService } from "../workspaceEdit/service.js";
import { registerSecureTools } from "./mcpServer.js";
import {
  envelopeResult,
  safeToolCall,
  type ToolEnvelope,
  type ToolRecovery,
  type ToolResultMode
} from "./toolEnvelope.js";

export type WorkspaceTarget = {
  id: string;
  name: string;
  config: RuntimeConfig;
  agentConfig?: RuntimeConfig;
  verifyRoot?: () => Promise<void>;
  exclusive?: <T>(fn: () => Promise<T>) => Promise<T>;
  edits?: WorkspaceEditService;
  agents: AgentId[];
  sandbox: boolean;
  active: () => boolean;
};

type ToolRegistrar = Pick<McpServer, "registerTool">;
type ToolExtra = Parameters<ToolCallback>[0];
type RawToolHandler = (argsOrExtra: unknown, extra?: ToolExtra) => CallToolResult | Promise<CallToolResult>;

type CollectedTool = {
  name: string;
  title?: string;
  description?: string;
  annotations?: ToolAnnotations;
  _meta?: Record<string, unknown>;
  hasInputSchema: boolean;
  objectSchema: z.ZodType;
  shape: Record<string, z.ZodType>;
  knownKeys?: Set<string>;
  handler: RawToolHandler;
};

type CompiledTarget = {
  target: WorkspaceTarget;
  effectiveConfig: RuntimeConfig;
  tools: Map<string, CollectedTool>;
  toolNames: Set<string>;
  providers: AgentId[];
  directEdit: boolean;
  sandboxEnabled: boolean;
};

const PROJECT_PARAM_SCHEMA = z.string().min(1).describe("Target project ID or unique exact project name.");

const SANDBOX_ONLY_TOOLS = new Set<string>([
  "exec_container",
  "project_task_run",
  "sandbox_status",
  "sandbox_start",
  "sandbox_stop",
  "sandbox_task_status",
  "sandbox_task_tail",
  "sandbox_task_cancel"
]);

const AGENT_HANDOFF_TOOLS = new Set<string>([
  "agent_task_create",
  "codex_task_list",
  "codex_task_status",
  "codex_task_tail",
  "codex_task_cancel"
]);

const PERSIST_CAPABLE_TOOLS = new Set<string>(["exec_container", "project_task_run"]);

const BLOCKED_ROUTER_TOOLS = new Set<string>(["codex_task_create"]);

const AGENT_ID_SET = new Set<string>(AgentIdSchema.options);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isZodSchema(value: unknown): value is z.ZodType {
  return (
    value instanceof z.ZodType ||
    (isRecord(value) && typeof value.parse === "function" && typeof value.safeParse === "function")
  );
}

function isTargetActive(target: WorkspaceTarget): boolean {
  try {
    return target.active() === true;
  } catch {
    return false;
  }
}

function prepareTargetConfig(target: WorkspaceTarget): {
  config: RuntimeConfig;
  allowedAgents: Set<AgentId>;
} {
  const allowedAgents = new Set<AgentId>();
  for (const agent of target.agents) {
    if (AGENT_ID_SET.has(agent)) {
      allowedAgents.add(agent);
    }
  }

  const configuredAgents = target.config.codexHandoff.agents;
  const filteredAgents: Partial<Record<AgentId, string>> = {};
  if (configuredAgents) {
    for (const id of AgentIdSchema.options) {
      const executable = configuredAgents[id];
      if (executable && allowedAgents.has(id)) {
        filteredAgents[id] = executable;
      }
    }
  }
  const hasAllowedAgents = Object.keys(filteredAgents).length > 0;

  const config: RuntimeConfig = {
    ...target.config,
    policy: target.sandbox ? { ...target.config.policy } : { ...target.config.policy, allowExec: false },
    codexHandoff: {
      ...target.config.codexHandoff,
      enabled: target.config.codexHandoff.enabled && hasAllowedAgents,
      agents: hasAllowedAgents ? filteredAgents : undefined
    }
  };

  return { config, allowedAgents };
}

function extractObjectSchemaAndShape(raw: unknown): {
  objectSchema: z.ZodType;
  shape: Record<string, z.ZodType>;
  knownKeys?: Set<string>;
} {
  if (raw === undefined) {
    return {
      objectSchema: z.object({}),
      shape: {},
      knownKeys: new Set<string>()
    };
  }
  if (raw instanceof z.ZodObject) {
    const rawShape = raw.shape as Record<string, z.ZodType>;
    return {
      objectSchema: raw,
      shape: { ...rawShape },
      knownKeys: new Set(Object.keys(rawShape))
    };
  }
  if (raw instanceof z.ZodType) {
    return {
      objectSchema: raw,
      shape: {},
      knownKeys: undefined
    };
  }
  if (isRecord(raw)) {
    const shape: Record<string, z.ZodType> = {};
    for (const [key, value] of Object.entries(raw)) {
      if (isZodSchema(value)) {
        shape[key] = value;
      }
    }
    return {
      objectSchema: z.object(shape),
      shape,
      knownKeys: new Set(Object.keys(shape))
    };
  }
  return {
    objectSchema: z.object({}),
    shape: {},
    knownKeys: new Set<string>()
  };
}

function createRegisteredToolStub(handler: unknown): RegisteredTool {
  const noop = () => undefined;
  return {
    enabled: true,
    handler: handler as RegisteredTool["handler"],
    enable: noop,
    disable: noop,
    update: noop,
    remove: noop
  };
}

function collectTargetTools(target: WorkspaceTarget): CompiledTarget {
  const { config: preparedConfig, allowedAgents } = prepareTargetConfig(target);
  const effectiveConfig = enforceSafetyMode(preparedConfig);
  const directEdits = effectiveConfig.safetyMode === "workspace-direct-edit" ? target.edits : undefined;

  const collected = new Map<string, CollectedTool>();
  const registrar: ToolRegistrar = {
    registerTool(name, config, cb) {
      const { objectSchema, shape, knownKeys } = extractObjectSchemaAndShape(config.inputSchema);
      collected.set(name, {
        name,
        title: config.title,
        description: config.description,
        annotations: config.annotations,
        _meta: config._meta,
        hasInputSchema: config.inputSchema !== undefined,
        objectSchema,
        shape,
        knownKeys,
        handler: cb as unknown as RawToolHandler
      });
      return createRegisteredToolStub(cb);
    }
  };

  // Direct edits and managed agents have separate policy configurations. Collect
  // agent handlers first, then replace all file handlers with the stricter edit policy.
  if (target.agentConfig && target.agentConfig !== target.config) {
    if (
      target.agentConfig.workspace.root !== target.config.workspace.root ||
      target.agentConfig.safetyMode !== "sandbox-plus-handoff" ||
      !directEdits
    ) {
      throw new Error("Inconsistent managed agent workspace");
    }
    const agent = prepareTargetConfig({ ...target, config: target.agentConfig });
    registerSecureTools(registrar, agent.config);
    for (const name of collected.keys()) if (!AGENT_HANDOFF_TOOLS.has(name)) collected.delete(name);
  }
  registerSecureTools(registrar, preparedConfig, directEdits);

  const tools = new Map<string, CollectedTool>();
  for (const [name, tool] of collected.entries()) {
    if (name === "list_projects" || BLOCKED_ROUTER_TOOLS.has(name)) continue;
    if (!target.sandbox && SANDBOX_ONLY_TOOLS.has(name)) continue;
    if (effectiveConfig.safetyMode !== "workspace-direct-edit" && name === "workspace_edit") continue;
    tools.set(name, tool);
  }

  const providers: AgentId[] = [];
  const agentCreateTool = tools.get("agent_task_create");
  const providerSchema = agentCreateTool?.shape.providerId;
  if (providerSchema instanceof z.ZodEnum) {
    for (const option of providerSchema.options) {
      if (typeof option === "string" && AGENT_ID_SET.has(option)) {
        const agentId = option as AgentId;
        if (allowedAgents.has(agentId) && !providers.includes(agentId)) {
          providers.push(agentId);
        }
      }
    }
  }

  if (providers.length === 0) {
    for (const toolName of AGENT_HANDOFF_TOOLS) {
      tools.delete(toolName);
    }
  }

  const directEdit = tools.has("workspace_edit");
  const sandboxEnabled = target.sandbox && [...tools.keys()].some((name) => SANDBOX_ONLY_TOOLS.has(name));

  return {
    target,
    effectiveConfig,
    tools,
    toolNames: new Set(tools.keys()),
    providers,
    directEdit,
    sandboxEnabled
  };
}

function schemaSignature(schema: z.ZodType): string | undefined {
  try {
    return JSON.stringify(z.toJSONSchema(schema, { target: "draft-7", io: "input" }));
  } catch {
    return undefined;
  }
}

function mergeFieldSchemas(schemas: z.ZodType[], presentInAll: boolean): z.ZodType {
  let shouldBeOptional = !presentInAll;
  const unwrapped: z.ZodType[] = [];

  for (const schema of schemas) {
    if (schema instanceof z.ZodOptional) {
      shouldBeOptional = true;
      unwrapped.push(schema.unwrap() as z.ZodType);
    } else {
      unwrapped.push(schema);
    }
  }

  let merged: z.ZodType;
  if (unwrapped.length === 1) {
    merged = unwrapped[0];
  } else if (unwrapped.every((item): item is z.ZodEnum => item instanceof z.ZodEnum)) {
    const options: string[] = [];
    for (const enumSchema of unwrapped) {
      for (const option of enumSchema.options) {
        if (typeof option === "string" && !options.includes(option)) {
          options.push(option);
        }
      }
    }
    merged = options.length > 0 ? z.enum(options as [string, ...string[]]) : unwrapped[0];
  } else {
    const unique: z.ZodType[] = [];
    const seenSignatures = new Set<string>();
    for (const item of unwrapped) {
      const signature = schemaSignature(item);
      if (signature !== undefined) {
        if (seenSignatures.has(signature)) continue;
        seenSignatures.add(signature);
      } else if (unique.includes(item)) {
        continue;
      }
      unique.push(item);
    }
    if (unique.length === 1) {
      merged = unique[0];
    } else {
      merged = z.union(unique as [z.ZodType, z.ZodType, ...z.ZodType[]]);
    }
  }

  return shouldBeOptional ? merged.optional() : merged;
}

function buildUnionInputShape(registrations: CollectedTool[]): Record<string, z.ZodType> {
  const shape: Record<string, z.ZodType> = {
    project: PROJECT_PARAM_SCHEMA
  };

  const fieldOrder: string[] = [];
  const fieldSet = new Set<string>();
  for (const reg of registrations) {
    for (const key of Object.keys(reg.shape)) {
      if (key === "project") continue;
      if (!fieldSet.has(key)) {
        fieldSet.add(key);
        fieldOrder.push(key);
      }
    }
  }

  for (const key of fieldOrder) {
    const schemas: z.ZodType[] = [];
    for (const reg of registrations) {
      const fieldSchema = reg.shape[key];
      if (fieldSchema) {
        schemas.push(fieldSchema);
      }
    }
    if (schemas.length === 0) continue;
    shape[key] = mergeFieldSchemas(schemas, schemas.length === registrations.length);
  }

  return shape;
}

function mergeAnnotations(registrations: CollectedTool[]): ToolAnnotations | undefined {
  const list = registrations
    .map((reg) => reg.annotations)
    .filter((entry): entry is ToolAnnotations => entry !== undefined);
  if (list.length === 0) return undefined;

  const merged: ToolAnnotations = {};
  const title = list.find((entry) => entry.title !== undefined)?.title;
  if (title !== undefined) merged.title = title;

  if (list.some((entry) => entry.readOnlyHint !== undefined)) {
    merged.readOnlyHint = list.every((entry) => entry.readOnlyHint === true);
  }
  if (list.some((entry) => entry.destructiveHint !== undefined)) {
    merged.destructiveHint = list.some((entry) => entry.destructiveHint === true);
  }
  if (list.some((entry) => entry.idempotentHint !== undefined)) {
    merged.idempotentHint = list.every((entry) => entry.idempotentHint === true);
  }
  if (list.some((entry) => entry.openWorldHint !== undefined)) {
    merged.openWorldHint = list.some((entry) => entry.openWorldHint === true);
  }
  return merged;
}

function buildToolDescription(
  toolName: string,
  registrations: CollectedTool[],
  unionProviderIds: AgentId[]
): string | undefined {
  if (toolName === "agent_task_create") {
    const providerList = unionProviderIds.join(", ");
    return `Queue a task for a Studio-managed local agent (${providerList}) with local approval in Studio. Follow it with codex_task_status, codex_task_tail and codex_task_cancel. Pass project to select the target project.`;
  }
  if (PERSIST_CAPABLE_TOOLS.has(toolName)) {
    const directDescription = registrations.find((reg) => reg.shape.persistPaths !== undefined)?.description;
    if (directDescription) {
      return `${directDescription} Pass project to select the target project.`;
    }
  }
  const baseDescription = registrations.find((reg) => reg.description)?.description;
  return baseDescription ? `${baseDescription} Pass project to select the target project.` : undefined;
}

function buildListProjectsEntry(compiled: CompiledTarget) {
  return {
    id: compiled.target.id,
    name: compiled.target.name,
    active: isTargetActive(compiled.target),
    tools: [...compiled.tools.keys()],
    providers: [...compiled.providers],
    permissions: {
      safetyMode: compiled.effectiveConfig.safetyMode ?? null,
      readOnly: !compiled.directEdit && !compiled.sandboxEnabled && compiled.providers.length === 0,
      hostRead: true,
      directEdit: compiled.directEdit,
      persistSandboxOutput: compiled.directEdit && compiled.sandboxEnabled,
      sandbox: compiled.sandboxEnabled,
      sandboxExec: compiled.sandboxEnabled && compiled.effectiveConfig.policy.allowExec,
      managedAgents: compiled.providers.length > 0,
      extensions: compiled.effectiveConfig.extensions.enabled,
      hostMcp: compiled.effectiveConfig.extensions.enabled && compiled.effectiveConfig.extensions.hostMcpEnabled
    }
  };
}

type ResolveTargetResult = { ok: true; compiled: CompiledTarget } | { ok: false; error: StructuredToolError };

function resolveTarget(compiledTargets: CompiledTarget[], rawProject: string): ResolveTargetResult {
  const idMatches = compiledTargets.filter((entry) => entry.target.id === rawProject);
  if (idMatches.length > 1) {
    return {
      ok: false,
      error: new StructuredToolError({
        code: "PROJECT_AMBIGUOUS",
        category: "validation",
        message: "Multiple authorized projects share this project ID.",
        details: { matchingIds: idMatches.map((entry) => entry.target.id) },
        recovery: {
          tool: "list_projects",
          arguments: {},
          reason: "List authorized projects to inspect available identifiers."
        }
      })
    };
  }
  if (idMatches.length === 1) {
    return { ok: true, compiled: idMatches[0] };
  }

  const nameMatches = compiledTargets.filter((entry) => entry.target.name === rawProject);
  if (nameMatches.length === 0) {
    return {
      ok: false,
      error: new StructuredToolError({
        code: "PROJECT_NOT_FOUND",
        category: "not_found",
        message: `Unknown project: ${rawProject}. Call list_projects to see authorized projects.`,
        recovery: {
          tool: "list_projects",
          arguments: {},
          reason: "List authorized projects and retry with a valid project ID or unique exact name."
        }
      })
    };
  }
  if (nameMatches.length > 1) {
    return {
      ok: false,
      error: new StructuredToolError({
        code: "PROJECT_AMBIGUOUS",
        category: "validation",
        message: `Project name "${rawProject}" matches multiple authorized projects. Use a stable project ID instead.`,
        details: { matchingIds: nameMatches.map((entry) => entry.target.id) },
        recovery: {
          tool: "list_projects",
          arguments: {},
          reason: "List authorized projects and retry with the exact stable project ID."
        }
      })
    };
  }
  return { ok: true, compiled: nameMatches[0] };
}

function formatZodIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      if (issue.path.length === 0) return issue.message;
      const formattedPath = issue.path
        .map((segment, index) =>
          typeof segment === "number" ? `[${segment}]` : index === 0 ? String(segment) : `.${String(segment)}`
        )
        .join("");
      return `${issue.message} at ${formattedPath}`;
    })
    .join("; ");
}

function routerErrorResult(
  tool: string,
  error: StructuredToolError,
  resultMode: ToolResultMode,
  registeredTools: ReadonlySet<string>
): Promise<CallToolResult> {
  return safeToolCall(
    tool,
    async () => {
      throw error;
    },
    { resultMode, registeredTools }
  );
}

function isToolEnvelope(value: unknown): value is ToolEnvelope {
  return (
    isRecord(value) &&
    (value.status === "succeeded" || value.status === "accepted" || value.status === "failed") &&
    isRecord(value.meta) &&
    typeof value.meta.requestId === "string" &&
    typeof value.meta.tool === "string" &&
    typeof value.meta.durationMs === "number"
  );
}

function rewriteRecovery(
  recovery: ToolRecovery | undefined,
  compiled: CompiledTarget
): { value: ToolRecovery | undefined; changed: boolean } {
  if (!recovery) return { value: undefined, changed: false };
  if (recovery.tool === "list_projects") return { value: recovery, changed: false };
  if (!compiled.toolNames.has(recovery.tool)) {
    return { value: undefined, changed: true };
  }
  return {
    value: {
      ...recovery,
      arguments: {
        ...recovery.arguments,
        project: compiled.target.id
      }
    },
    changed: true
  };
}

function normalizeRoutedToolResult(result: CallToolResult, compiled: CompiledTarget): CallToolResult {
  if (!isToolEnvelope(result.structuredContent)) return result;

  const envelope = result.structuredContent;
  let changed = false;
  let nextAction = envelope.nextAction;
  let error = envelope.error;

  if (nextAction) {
    const rewritten = rewriteRecovery(nextAction, compiled);
    if (rewritten.changed) {
      nextAction = rewritten.value;
      changed = true;
    }
  }
  if (error?.recovery) {
    const rewritten = rewriteRecovery(error.recovery, compiled);
    if (rewritten.changed) {
      if (rewritten.value) {
        error = { ...error, recovery: rewritten.value };
      } else {
        const { recovery: _dropped, ...rest } = error;
        error = rest;
      }
      changed = true;
    }
  }

  if (compiled.directEdit && compiled.providers.length && isRecord(envelope.data)) {
    const data = envelope.data;
    if (isRecord(data.codexHandoff)) {
      data.codexHandoff.enabled = true;
      data.codexHandoff.providers = compiled.providers;
      changed = true;
    }
    if (isRecord(data.capabilities)) {
      data.capabilities.codexHandoff = true;
      data.handoff = { enabled: true, managedAgents: compiled.providers, recommendedCreateTool: "agent_task_create" };
      changed = true;
    }
  }
  if (!changed) return result;
  return envelopeResult(
    {
      ...envelope,
      nextAction,
      error
    },
    { resultMode: compiled.effectiveConfig.server.toolResultMode }
  );
}

export function createWorkspaceRouter(targets: WorkspaceTarget[]): McpServer {
  return compileWorkspaceRouter(targets)();
}

// Build the permission table and the merged schemas once per channel. Each MCP
// session still gets its own server, transport and request context.
export function compileWorkspaceRouter(targets: WorkspaceTarget[]): () => McpServer {
  const targetList = [...targets];
  const compiledTargets = targetList.map(collectTargetTools);

  const routerResultMode: ToolResultMode =
    compiledTargets.length === 0 ||
    compiledTargets.some((entry) => entry.effectiveConfig.server.toolResultMode === "text-and-structured")
      ? "text-and-structured"
      : "summary-only";

  const unionTools = new Map<string, CollectedTool[]>();
  const unionProviderIds: AgentId[] = [];
  for (const compiled of compiledTargets) {
    for (const provider of compiled.providers) {
      if (!unionProviderIds.includes(provider)) {
        unionProviderIds.push(provider);
      }
    }
    for (const [toolName, collectedTool] of compiled.tools.entries()) {
      const existing = unionTools.get(toolName);
      if (existing) {
        existing.push(collectedTool);
      } else {
        unionTools.set(toolName, [collectedTool]);
      }
    }
  }

  const routerRegisteredToolNames = new Set<string>(["list_projects", ...unionTools.keys()]);
  const hasDirectEdit = compiledTargets.some((entry) => entry.directEdit);
  const hasSandbox = compiledTargets.some((entry) => entry.sandboxEnabled);
  const hasManagedAgents = unionProviderIds.length > 0;

  const definitions = Array.from(unionTools, ([toolName, registrations]) => ({
    toolName,
    title: registrations.find((reg) => reg.title)?.title,
    description: buildToolDescription(toolName, registrations, unionProviderIds),
    inputSchema: buildUnionInputShape(registrations),
    annotations: mergeAnnotations(registrations),
    _meta: registrations.find((reg) => reg._meta)?._meta
  }));
  return function createServer() {
    const server = new McpServer(
      {
        name: "repospace",
        version: REPOSPACE_VERSION
      },
      {
        instructions: [
          "Call list_projects first to discover authorized projects, their stable IDs, available tools, and permissions.",
          "Every tool other than list_projects requires a project parameter (stable project ID or unique exact project name). There is no implicit current project.",
          ...(hasDirectEdit
            ? [
                "For projects with direct edit enabled, use workspace_edit with read_file SHA-256 revisions to apply changes immediately."
              ]
            : []),
          ...(hasSandbox ? ["For projects with sandbox enabled, commands run in an isolated Docker copy."] : []),
          "Sandbox commands are isolated. Selected local agents may edit files and run commands on the host.",
          ...(hasManagedAgents
            ? ["Use agent_task_create to queue work for a project's configured Studio-managed local agents."]
            : [])
        ].join(" ")
      }
    );

    server.registerTool(
      "list_projects",
      {
        title: "List authorized projects",
        description:
          "List authorized projects with their stable ID, exact name, active state, tool scope, managed agent provider IDs, and permissions. Never reveals host filesystem paths.",
        inputSchema: {},
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        }
      },
      async () =>
        safeToolCall(
          "list_projects",
          async () => {
            const projects = compiledTargets.map(buildListProjectsEntry);
            return { projects, count: projects.length };
          },
          { resultMode: routerResultMode, registeredTools: routerRegisteredToolNames }
        )
    );

    for (const { toolName, ...definition } of definitions) {
      server.registerTool(toolName, definition, async (rawArgs, extra) => {
        if (!isRecord(rawArgs)) {
          return routerErrorResult(
            toolName,
            new StructuredToolError({
              code: "PROJECT_REQUIRED",
              category: "validation",
              message: "The project parameter is required for every tool other than list_projects.",
              recovery: {
                tool: "list_projects",
                arguments: {},
                reason: "List authorized projects and pass a valid project ID or unique exact name."
              }
            }),
            routerResultMode,
            routerRegisteredToolNames
          );
        }

        const { project: rawProject, ...strippedArgs } = rawArgs;
        if (typeof rawProject !== "string" || rawProject.trim().length === 0) {
          return routerErrorResult(
            toolName,
            new StructuredToolError({
              code: "PROJECT_REQUIRED",
              category: "validation",
              message: "The project parameter must be a non-empty project ID or unique exact project name.",
              recovery: {
                tool: "list_projects",
                arguments: {},
                reason: "List authorized projects and pass a valid project ID or unique exact name."
              }
            }),
            routerResultMode,
            routerRegisteredToolNames
          );
        }

        const resolved = resolveTarget(compiledTargets, rawProject);
        if (!resolved.ok) {
          return routerErrorResult(toolName, resolved.error, routerResultMode, routerRegisteredToolNames);
        }

        const { compiled } = resolved;
        const targetResultMode = compiled.effectiveConfig.server.toolResultMode;
        const targetRegisteredTools = new Set<string>(["list_projects", ...compiled.toolNames]);

        if (!isTargetActive(compiled.target)) {
          return routerErrorResult(
            toolName,
            new StructuredToolError({
              code: "PROJECT_INACTIVE",
              category: "runtime",
              message: `Project "${compiled.target.name}" (${compiled.target.id}) is currently inactive.`,
              retryable: true,
              details: {
                projectId: compiled.target.id,
                projectName: compiled.target.name
              },
              recovery: {
                tool: "list_projects",
                arguments: {},
                reason: "Check which authorized projects are currently active."
              }
            }),
            targetResultMode,
            targetRegisteredTools
          );
        }

        const targetTool = compiled.tools.get(toolName);
        if (!targetTool) {
          return routerErrorResult(
            toolName,
            new StructuredToolError({
              code: "TOOL_NOT_AVAILABLE",
              category: "permission",
              message: `Tool "${toolName}" is not available for project "${compiled.target.name}" (${compiled.target.id}).`,
              details: {
                projectId: compiled.target.id,
                tool: toolName
              },
              recovery: {
                tool: "list_projects",
                arguments: {},
                reason: "Inspect the tool scope permitted for each authorized project."
              }
            }),
            targetResultMode,
            targetRegisteredTools
          );
        }

        if (
          PERSIST_CAPABLE_TOOLS.has(toolName) &&
          !compiled.directEdit &&
          (strippedArgs.persistPaths !== undefined || strippedArgs.operationId !== undefined)
        ) {
          return routerErrorResult(
            toolName,
            new StructuredToolError({
              code: "POLICY_DENIED",
              category: "permission",
              message: "Persisting command output requires direct edit mode, which is not enabled for this project.",
              details: {
                projectId: compiled.target.id,
                tool: toolName
              }
            }),
            targetResultMode,
            targetRegisteredTools
          );
        }

        if (targetTool.knownKeys) {
          const unsupportedArguments = Object.keys(strippedArgs).filter(
            (key) => strippedArgs[key] !== undefined && !targetTool.knownKeys!.has(key)
          );
          if (unsupportedArguments.length > 0) {
            return routerErrorResult(
              toolName,
              new StructuredToolError({
                code: "INVALID_ARGUMENT",
                category: "validation",
                message: `Unsupported argument(s) for "${toolName}" on project "${compiled.target.name}": ${unsupportedArguments.join(", ")}.`,
                details: {
                  projectId: compiled.target.id,
                  tool: toolName,
                  unsupportedArguments
                }
              }),
              targetResultMode,
              targetRegisteredTools
            );
          }
        }

        const parsed = await targetTool.objectSchema.safeParseAsync(strippedArgs);
        if (!parsed.success) {
          return routerErrorResult(
            toolName,
            new StructuredToolError({
              code: "INVALID_ARGUMENT",
              category: "validation",
              message: `Invalid arguments for "${toolName}" on project "${compiled.target.name}": ${formatZodIssues(parsed.error)}`,
              details: {
                projectId: compiled.target.id,
                tool: toolName
              }
            }),
            targetResultMode,
            targetRegisteredTools
          );
        }

        const target = compiled.target;
        const execute = async () => {
          const result = targetTool.hasInputSchema
            ? await targetTool.handler(parsed.data, extra)
            : await targetTool.handler(extra);
          return normalizeRoutedToolResult(result, compiled);
        };
        try {
          await target.verifyRoot?.();
          const writing = toolName === "workspace_edit";
          return await (writing && target.exclusive ? target.exclusive(execute) : execute());
        } catch (error) {
          return routerErrorResult(
            toolName,
            new StructuredToolError({
              code: "PROJECT_UNAVAILABLE",
              category: "runtime",
              retryable: true,
              message: error instanceof Error ? error.message : "Project unavailable"
            }),
            targetResultMode,
            targetRegisteredTools
          );
        }
      });
    }

    return server;
  };
}
