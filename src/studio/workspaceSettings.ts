import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { AgentIdSchema, AgentPathsSchema } from "../config/config.js";
import { getEnvTrustedRelayBaseUrl, writePrivateFileAtomic } from "../control/bridgeController.js";
import type { WorkspaceChannel } from "../server/mcpServer.js";
import { isMissingFile, openRegularFile, readBoundedFile } from "../utils/safeFile.js";
import { allocateAvailablePort, type StudioProjectRecord, type StudioProjectRegistry } from "./projectRegistry.js";

const Channel = z.enum(["local", "public", "extension"]);
const channels = z
  .array(Channel)
  .max(3)
  .refine((items) => new Set(items).size === items.length);
export const MemberSchema = z
  .object({
    id: z.string().min(1).max(64),
    enabled: z.boolean(),
    sandbox: z.boolean(),
    directEdit: z.boolean(),
    agents: z
      .array(AgentIdSchema)
      .max(3)
      .refine((items) => new Set(items).size === items.length),
    channels
  })
  .strict();
export const SettingsSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    port: z.number().int().min(1).max(65535),
    agentPaths: AgentPathsSchema,
    channels,
    relayBaseUrl: z.string().trim().max(2048),
    relayProxyUrl: z.string().trim().max(2048),
    members: z
      .array(MemberSchema)
      .max(500)
      .refine((items) => new Set(items.map((i) => i.id)).size === items.length)
  })
  .strict();
export const WorkspaceRequest = z
  .object({
    action: z.enum(["start", "stop", "save", "rotate"]),
    revision: z.string(),
    channel: Channel.optional(),
    settings: SettingsSchema.optional(),
    relayAdminToken: z.string().trim().max(512).optional(),
    rememberRelayToken: z.boolean().optional(),
    approveRelayBaseUrl: z.boolean().optional()
  })
  .strict();
export const CredentialRequest = z
  .object({ channel: z.enum(["local", "extension"]), revision: z.string(), exportConfig: z.boolean().optional() })
  .strict();
const Credential = z.object({ token: z.string().min(32), scope: z.array(z.string()) });
const Stored = z.object({
  revision: z.string(),
  settings: SettingsSchema,
  local: Credential.optional(),
  extension: Credential.optional(),
  publicMembers: z.array(MemberSchema).optional(),
  publicAgentPaths: AgentPathsSchema.optional()
});
export type WorkspaceData = z.infer<typeof Stored>;
export type WorkspaceSettings = z.infer<typeof SettingsSchema>;
export type Member = z.infer<typeof MemberSchema>;
export const newSecret = () => randomBytes(32).toString("base64url");
export const fingerprint = (data: unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex");

export function membersFor(settings: WorkspaceSettings, channel: WorkspaceChannel) {
  return settings.channels.includes(channel)
    ? settings.members.filter((m) => m.enabled && m.channels.includes(channel))
    : [];
}

// Never infer shared access from standalone bridge permissions. Newly added directories stay private.
export function syncMembers(settings: WorkspaceSettings, projects: StudioProjectRecord[]): WorkspaceSettings {
  const byId = new Map(settings.members.map((item) => [item.id, item]));
  return {
    ...settings,
    members: projects.map(
      ({ id }) =>
        byId.get(id) ?? {
          id,
          enabled: false,
          directEdit: false,
          sandbox: false,
          agents: [],
          channels: ["local", "public", "extension"]
        }
    )
  };
}

export async function readWorkspace(registry: StudioProjectRegistry): Promise<WorkspaceData> {
  const dir = await registry.ensureRegistryDir();
  const file = await openRegularFile(path.join(dir, "workspace.json"), { singleLink: true, privateOwner: true }).catch(
    (error) => {
      if (!isMissingFile(error)) throw error;
    }
  );
  if (!file) {
    return {
      revision: "new",
      settings: {
        name: "我的工作区",
        port: await allocateAvailablePort([], 0),
        agentPaths: {},
        // Highlight the public setup guide in Studio, but require an explicit choice before serving projects.
        channels: [],
        relayBaseUrl: getEnvTrustedRelayBaseUrl() ?? "",
        relayProxyUrl: "",
        members: []
      }
    };
  }
  try {
    const bytes = await readBoundedFile(file, 4 * 1024 * 1024);
    return Stored.parse(JSON.parse(bytes.toString("utf8")));
  } finally {
    await file.close();
  }
}

export async function writeWorkspace(registry: StudioProjectRegistry, data: WorkspaceData) {
  data.revision = newSecret();
  const value = JSON.stringify(Stored.parse(data), null, 2);
  if (Buffer.byteLength(value) >= 4 * 1024 * 1024) throw new Error("工作区配置过大。");
  await writePrivateFileAtomic(await registry.ensureRegistryDir(), "workspace.json", value);
}

export async function rootIdentity(root: string) {
  const real = await fs.realpath(root);
  const stats = await fs.stat(real, { bigint: true });
  if (!stats.isDirectory()) throw new Error("项目目录不可用。");
  return { real, identity: fingerprint([real, String(stats.dev), String(stats.ino)]) };
}

export function scopeOf(members: Member[], identities: Map<string, string>, settings: WorkspaceSettings) {
  return members
    .flatMap((m) => {
      const subject = [m.id, identities.get(m.id)];
      return [
        "read",
        ...(m.directEdit ? ["edit"] : []),
        ...(m.sandbox ? ["sandbox"] : []),
        ...m.agents.map((id) => [id, settings.agentPaths[id]])
      ].map((action) => fingerprint([...subject, action]));
    })
    .sort();
}
