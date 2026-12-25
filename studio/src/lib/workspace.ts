import { apiRequest, type AgentId, type AgentPaths } from "./api";

export type Channel = "local" | "public" | "extension";
export type WorkspaceMember = {
  id: string;
  enabled: boolean;
  sandbox: boolean;
  directEdit: boolean;
  agents: AgentId[];
  channels: Channel[];
};

export type WorkspaceSettings = {
  name: string;
  port: number;
  agentPaths: AgentPaths;
  channels: Channel[];
  relayBaseUrl: string;
  relayProxyUrl: string;
  members: WorkspaceMember[];
};

export type WorkerCredentialSummary = {
  origin: string;
  updatedAt: string;
  hasToken: boolean;
  hasPassword: boolean;
};

export type WorkspaceState = {
  workerCredentials?: WorkerCredentialSummary[] | null;
  credentialProtection?: "windows" | "private-file";
  credentialWarning?: string;
  revision: string;
  settings: WorkspaceSettings;
  active?: WorkspaceSettings;
  url?: string;
  publicUrl?: string;
  relayAttached: boolean;
  relayRoot: string;
  relayConnectorId?: string;
  relayAdminTokenOrigin?: string;
  pairedOrigin?: string;
  publicMembers?: WorkspaceMember[];
  publicAgentPaths?: AgentPaths;
  running: boolean;
};

export const getWorkspace = () => apiRequest<WorkspaceState>("/api/workspace");
export const updateWorkspace = (
  action: "save" | "start" | "stop" | "rotate",
  revision: string,
  settings?: WorkspaceSettings,
  options?: { relayAdminToken?: string; rememberRelayToken?: boolean; approveRelayBaseUrl?: boolean; channel?: Channel }
) =>
  apiRequest<WorkspaceState>("/api/workspace", {
    method: "POST",
    body: JSON.stringify({ action, revision, settings, ...options })
  });
type WorkerCredentialAction =
  | { action: "save"; origin: string; token?: string; password?: string }
  | { action: "forget"; origin: string }
  | { action: "reveal"; origin: string; field: "token" | "password" };

export function workerCredential(request: WorkerCredentialAction) {
  return apiRequest<{ value?: string }>("/api/workspace/worker-credentials", {
    method: "POST",
    body: JSON.stringify(request)
  });
}

export const exportWorkspaceExtension = (revision: string) =>
  apiRequest<{ filePath: string; proxyCommand: string }>("/api/workspace/credential", {
    method: "POST",
    body: JSON.stringify({ channel: "extension", revision, exportConfig: true })
  });
export const revealWorkspaceToken = (channel: Channel, revision: string) =>
  apiRequest<{ token: string }>("/api/workspace/credential", {
    method: "POST",
    body: JSON.stringify({ channel, revision })
  });

export function workspaceExpansion(
  active: WorkspaceMember[] | undefined,
  settings: WorkspaceSettings,
  previous?: AgentPaths
) {
  return settings.members.some((member) => {
    if (!member.enabled || !member.channels.includes("public")) return false;
    const old = active?.find((item) => item.id === member.id);
    return (
      !old ||
      (member.directEdit && !old.directEdit) ||
      (member.sandbox && !old.sandbox) ||
      member.agents.some((id) => !old.agents.includes(id) || previous?.[id] !== settings.agentPaths[id])
    );
  });
}
