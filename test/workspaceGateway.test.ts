import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import http from "node:http";
import { once } from "node:events";
import { WebSocketServer } from "ws";
import { execFileSync } from "node:child_process";
import { baseClaims, generateTestEs256Key, signTestJwt } from "./relayJwtFixture.js";
import { startStudioServer } from "../src/studio/studioServer.js";
import type { WorkspaceSettings } from "../src/studio/workspaceSettings.js";
import { privateFixture } from "./helpers.js";

async function listen(server: http.Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return (server.address() as { port: number }).port;
}

describe("Studio workspace gateway", () => {
  let temp: string;
  let studio: Awaited<ReturnType<typeof startStudioServer>>;
  let settings: WorkspaceSettings;
  let revision: string;
  let url: string;
  const headers = () => ({
    Authorization: "Bearer " + studio.bootstrapToken,
    "X-Studio-Request": "1",
    "Content-Type": "application/json"
  });

  async function api(route = "workspace", body?: object, status = 200) {
    const response = await fetch(studio.url + "/api/" + route, {
      method: body ? "POST" : "GET",
      headers: headers(),
      body: body && JSON.stringify(body)
    });
    const json = await response.json();
    expect(response.status, JSON.stringify(json.error)).toBe(status);
    return json;
  }

  async function update(action = "start", opts: object = {}) {
    const result = await api("workspace", { action, settings, revision, ...opts });
    revision = result.revision;
    url = result.url;
    return result;
  }
  async function token(channel = "local") {
    return (await api("workspace/credential", { channel, revision })).token as string;
  }
  async function rpc(key: string, method: string, params: object, session?: string) {
    return fetch(url, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + key,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...(session ? { "mcp-session-id": session } : {})
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })
    });
  }
  async function call(key: string, name = "list_projects", args = {}) {
    const response = await rpc(key, "tools/call", { name, arguments: args });
    const payload = await response.text();
    expect(response.status, payload).toBe(200);
    const message = JSON.parse(
      payload
        .split("\n")
        .find((line) => line.startsWith("data:"))
        ?.slice(5) ?? payload
    );
    expect(message.error).toBeUndefined();
    return message.result;
  }

  beforeEach(async () => {
    temp = await privateFixture("workspace-http-");
    vi.stubEnv("REPOSPACE_STATE_DIR", path.join(temp, "state"));
    vi.stubEnv("RELAY_ADMIN_TOKEN", "");
    vi.stubEnv("RELAY_BASE_URL", "");
    studio = await startStudioServer({
      port: 0,
      instanceStateDir: false,
      discoverCliProjects: false,
      registryPath: path.join(temp, "registry", "studio-projects.json")
    });
    for (const name of ["Northwind", "Orbit"]) {
      const projectRoot = path.join(temp, name);
      await fs.mkdir(projectRoot);
      await fs.writeFile(path.join(projectRoot, "README.md"), "Testing " + name);
      await api(
        "projects",
        { name, projectRoot, clientPreset: "local-cli", tunnel: "none", safetyMode: "read-only-strict" },
        201
      );
    }
    ({ settings, revision } = await api());
    // Most integration tests exercise an explicitly enabled local client.
    settings.channels = ["local"];
    const free = http.createServer();
    settings.port = await listen(free);
    await new Promise<void>((resolve) => free.close(() => resolve()));
  });

  afterEach(async () => {
    await studio?.close();
    vi.unstubAllEnvs();
    await fs.rm(temp, { recursive: true, force: true });
  });

  it("requires a local Studio session and a guarded POST to reveal a specific saved Worker secret", async () => {
    const route = "workspace/worker-credentials";
    const endpoint = studio.url + "/api/" + route;
    const origin = "https://demo.example.test";
    const request = { action: "reveal", origin, field: "token" };
    const body = JSON.stringify(request);
    await api(route, { action: "save", origin, token: "test-token", password: "test-password" });
    await api(route, undefined, 405);
    await api(route, { action: "reveal", origin }, 400);
    const unauth = await fetch(endpoint, {
      method: "POST",
      headers: { "X-Studio-Request": "1", "Content-Type": "application/json" },
      body
    });
    expect(unauth.status).toBe(401);
    const other = await fetch(endpoint, {
      method: "POST",
      headers: { ...headers(), Origin: "https://other.example.test" },
      body
    });
    expect(other.status).toBe(403);
    const response = await fetch(endpoint, { method: "POST", headers: headers(), body });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ value: "test-token" });
  });

  it("starts with no channels and supports an extension without issuing a local credential", async () => {
    const initial = await api();
    expect(initial.settings.channels).toEqual([]);
    expect(initial.running).toBe(false);
    settings.members[0].enabled = true;
    settings.channels = ["extension"];
    const started = await update();
    expect(started.active.channels).toEqual(["extension"]);
    await api("workspace/credential", { channel: "local", revision }, 409);
    expect((await call(await token("extension"))).structuredContent.data.projects).toHaveLength(1);
  });

  it("retains an existing local-only workspace and its permissions across restarts", async () => {
    settings.members[0].enabled = true;
    settings.members[0].channels = ["local"];
    await update();
    const original = await token();
    await update("stop");
    const saved = await api();
    expect(saved.settings.channels).toEqual(["local"]);
    expect(saved.settings.members[0].channels).toEqual(["local"]);
    const restarted = await api("workspace", { action: "start", revision: saved.revision, settings: saved.settings });
    revision = restarted.revision;
    expect(await token()).toBe(original);
    expect(restarted.active.channels).toEqual(["local"]);
  });

  it("isolates channels and sessions, edits and undoes in only one project, rotates expanded credentials and stops", async () => {
    const [a, b] = settings.members;
    expect(settings.members.every((m) => !m.enabled)).toBe(true);
    settings.channels = ["local", "extension"];
    a.enabled = b.enabled = a.directEdit = true;
    a.channels = ["local"];
    const initial = await update();
    expect(initial.running).toBe(true);
    const local = await token();
    const extension = await token("extension");
    expect(local).not.toBe(extension);
    expect(JSON.stringify(await api())).not.toContain(local);
    const exported = await api("workspace/credential", { channel: "extension", revision, exportConfig: true });
    const client = JSON.parse(await fs.readFile(exported.filePath, "utf8"));
    expect(client.mcpServers.repospace.headers.Authorization).toBe("Bearer " + extension);
    const ids = async (key: string) =>
      (await call(key)).structuredContent.data.projects.map((p: { id: string }) => p.id);
    expect(await ids(local)).toEqual([a.id, b.id]);
    expect(await ids(extension)).toEqual([b.id]);
    const init = await rpc(local, "initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "user", version: "1" }
    });
    const session = init.headers.get("mcp-session-id")!;
    await init.text();
    expect(session).toBeTruthy();
    expect((await rpc(extension, "tools/list", {}, session)).ok).toBe(false);
    expect((await call(extension, "read_file", { project: a.id, path: "README.md" })).isError).toBe(true);
    expect(JSON.stringify(await call(local, "read_file", { project: a.id, path: "README.md" }))).toContain(
      "Testing Northwind"
    );
    const edit = { operationId: "op1", operations: [{ action: "create", path: "one.md", content: "only A" }] };
    expect((await call(local, "workspace_edit", { ...edit, project: b.id })).isError).toBe(true);
    const result = await call(local, "workspace_edit", { ...edit, project: a.id });
    expect(result.isError, JSON.stringify(result)).toBe(false);
    const file = path.join(temp, "Northwind", "one.md");
    expect(await fs.readFile(file, "utf8")).toBe("only A");
    await expect(fs.stat(path.join(temp, "Orbit", "one.md"))).rejects.toMatchObject({ code: "ENOENT" });
    const history = "projects/" + a.id + "/workspace-edits";
    const changeId = result.structuredContent.data.changeId;
    expect(JSON.stringify(await api(history))).toContain(changeId);
    await api(history + "/" + changeId, { operationId: "undo1" });
    await expect(fs.stat(file)).rejects.toMatchObject({ code: "ENOENT" });
    a.enabled = false;
    await update();
    const query = new URLSearchParams({
      projectRoot: await fs.realpath(path.join(temp, "Northwind")),
      workspaceProjectId: a.id
    });
    expect(JSON.stringify(await api("audit/tail?" + query))).toContain("workspace_edit");
    expect(await ids(local)).toEqual([b.id]);
    await api("workspace", { revision: initial.revision, action: "stop" }, 409);
    a.enabled = true;
    await update();
    expect(await token()).not.toBe(local);
    expect((await rpc(local, "tools/list", {})).status).toBe(401);
    expect(await token("extension")).toBe(extension);
    const lastUrl = url;
    expect((await update("stop")).running).toBe(false);
    await expect(fetch(lastUrl)).rejects.toThrow();
  }, 30000);

  it("only runs a managed queue in the assigned project and combines direct edits with delegation", async () => {
    const [a, b] = settings.members;
    const root = path.join(temp, "Northwind");
    execFileSync("git", ["init", "-q", root]);
    await fs.writeFile(path.join(root, "marker.txt"), "");
    settings.agentPaths.codex = path.resolve("test/fixtureHandoffAgent.mjs");
    a.agents = ["codex"];
    a.directEdit = a.enabled = b.enabled = true;
    await update();
    const projects = (await call(await token())).structuredContent.data.projects;
    expect(projects[0].tools).toEqual(expect.arrayContaining(["workspace_edit", "agent_task_create"]));
    expect(projects[1].tools).not.toContain("agent_task_create");
    await vi.waitFor(async () => expect((await api("projects/" + a.id + "/handoff")).online).toBe(true), {
      timeout: 5000
    });
    await api("projects/" + b.id + "/handoff", undefined, 409);
    const key = await token();
    const task = await call(key, "agent_task_create", {
      project: a.id,
      providerId: "codex",
      title: "Append marker",
      prompt: "Append marker",
      relevantFiles: ["marker.txt"]
    });
    expect(task.isError, JSON.stringify(task)).toBe(false);
    const taskId = task.structuredContent.data.task.id;
    const route = "projects/" + a.id + "/handoff";
    const status = async () => (await api(route)).tasks.find((t: { taskId: string }) => t.taskId === taskId);
    await expect.poll(async () => (await status())?.permission?.kind, { timeout: 15000, interval: 150 }).toBe("read");
    const collision = await call(key, "workspace_edit", {
      project: a.id,
      operationId: "parallel",
      operations: [{ action: "create", path: "blocked.txt", content: "blocked" }]
    });
    expect(collision.isError).toBe(true);
    await api(route, { taskId, id: (await status()).permission.id, decision: "trust-task" });
    await expect.poll(async () => (await status())?.status, { timeout: 10000 }).toBe("succeeded");
    expect(await fs.readFile(path.join(root, "marker.txt"), "utf8")).toContain("approved");
    await expect(fs.stat(path.join(temp, "Orbit", "marker.txt"))).rejects.toMatchObject({ code: "ENOENT" });
  }, 35000);

  it.runIf(process.env.RUN_E2E === "1")(
    "keeps simultaneous sandbox writes with an identical operation ID separate",
    async () => {
      for (const m of settings.members) m.enabled = m.sandbox = m.directEdit = true;
      await update();
      const key = await token();
      const run = async (project: string) => {
        const result = await call(key, "exec_container", {
          project,
          command: "sleep 2 && cp README.md result.md",
          operationId: "duplicate-id",
          persistPaths: ["result.md"],
          yieldMs: 1
        });
        expect(result.isError, JSON.stringify(result)).toBe(false);
        return result.structuredContent.data.taskId;
      };
      const [a, b] = settings.members.map((m) => m.id);
      try {
        const [first, second] = await Promise.all([run(a), run(b)]);
        expect(first).toBeTruthy();
        expect(second).toBe(first);
        await expect
          .poll(
            async () => {
              const result = await call(key, "sandbox_task_status", { project: b, taskId: second });
              return result.structuredContent.data.task.status;
            },
            { timeout: 25000, interval: 250 }
          )
          .toBe("succeeded");
        for (const project of ["Northwind", "Orbit"]) {
          await expect
            .poll(async () => fs.readFile(path.join(temp, project, "result.md"), "utf8").catch(() => ""), {
              timeout: 12000
            })
            .toBe("Testing " + project);
        }
      } finally {
        await Promise.all([a, b].map((project) => call(key, "sandbox_stop", { project })));
      }
    },
    65000
  );

  it("persists closing all access, and never reactivates the old local credential", async () => {
    const [a] = settings.members;
    a.enabled = true;
    await update();
    const old = await token();
    a.enabled = false;
    expect((await update()).running).toBe(false);
    expect((await api()).settings.members[0].enabled).toBe(false);
    a.enabled = true;
    await update();
    expect(await token()).not.toBe(old);
    settings.port = Number(new URL(studio.url).port);
    await api("workspace", { action: "start", revision, settings }, 409);
    expect((await api()).running).toBe(true);
  });

  it("supports a single isolated sample, but rejects overlapping nested directories", async () => {
    const sample = await api("projects/sample", {}, 201);
    await api(
      "projects",
      { projectRoot: sample.projectRoot, name: "Sample", clientPreset: "local-cli", tunnel: "none" },
      201
    );
    settings.members = (await api()).settings.members;
    settings.members[2].enabled = true;
    await update();
    expect((await call(await token())).structuredContent.data.projects).toHaveLength(1);
    const nested = path.join(temp, "Northwind", "child");
    await fs.mkdir(nested);
    await api("projects", { projectRoot: nested, name: "Nested", clientPreset: "local-cli", tunnel: "none" }, 201);
    settings.members[0].enabled = true;
    await api("workspace", { action: "start", revision, settings }, 409);
    expect((await call(await token())).structuredContent.data.projects).toHaveLength(1);
  });

  it("keeps the Worker URL, requires a new grant for another project even at the same power, and remembers a token only with consent", async () => {
    const admin = "test-admin-secret";
    const secret = "fake-pairing-secret";
    let generation = "gen-1";
    const key = generateTestEs256Key();
    const server = http.createServer(async (req, res) => {
      if (req.url === "/.well-known/jwks.json") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ keys: [key.publicJwk] }));
        return;
      }
      if (req.headers.authorization !== "Bearer " + admin) {
        res.writeHead(401).end();
        return;
      }
      const chunks = [];
      for await (const data of req) chunks.push(data);
      if (req.method === "PATCH") generation = JSON.parse(Buffer.concat(chunks).toString()).nextAuthGeneration;
      res.writeHead(req.method === "POST" ? 201 : 200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          authMode: "oauth",
          authGeneration: generation,
          provisioned: true,
          supportsPlannedAuthModeChange: true,
          pairingSecret: secret,
          grants: [],
          staticClient: null
        })
      );
    });
    const wss = new WebSocketServer({ server });
    wss.on("connection", (ws, req) => {
      if (req.headers.authorization !== "Bearer " + secret) {
        ws.close();
        return;
      }
      ws.on("message", (raw) => {
        if (JSON.parse(raw.toString()).type === "hello") {
          ws.send(JSON.stringify({ type: "hello-ack", version: 1, connectorId: req.url?.split("/")[2] }));
        }
      });
    });
    async function forward(jwt: string) {
      const ws = Array.from(wss.clients)[0];
      const id = "list";
      const result = new Promise<{ status: number; body: string }>((resolve, reject) => {
        let status = 0;
        let body = "";
        const receive = (raw: Buffer) => {
          const msg = JSON.parse(raw.toString());
          if (msg.id !== id) return;
          if (msg.type === "response-head") status = msg.status;
          if (msg.type === "response-chunk") body += Buffer.from(msg.dataBase64, "base64").toString();
          if (msg.type === "response-end" || msg.type === "response-error") {
            ws.off("message", receive);
            if (msg.type === "response-error") reject(new Error(msg.message));
            else resolve({ status, body });
          }
        };
        ws.on("message", receive);
      });
      ws.send(
        JSON.stringify({
          type: "request-start",
          id,
          method: "POST",
          path: "/mcp",
          query: "",
          headers: [
            ["authorization", "Bearer " + jwt],
            ["content-type", "application/json"],
            ["accept", "application/json, text/event-stream"]
          ],
          bodyBase64: Buffer.from(
            JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              method: "tools/call",
              params: { name: "list_projects", arguments: {} }
            })
          ).toString("base64")
        })
      );
      return result;
    }
    try {
      const [a, b] = settings.members;
      a.enabled = true;
      settings.relayBaseUrl = "http://127.0.0.1:" + (await listen(server));
      settings.channels = ["public", "local"];
      const approval = { approveRelayBaseUrl: true, relayAdminToken: admin };
      const first = await update("start", approval);
      expect(first.publicUrl).toContain(settings.relayBaseUrl + "/mcp/");
      expect(JSON.stringify(first)).not.toContain(secret);
      const resultStatus = await api("relay/oauth/status", {
        ...approval,
        projectRoot: first.relayRoot,
        relayConnectorId: first.relayConnectorId,
        relayBaseUrl: settings.relayBaseUrl
      });
      expect(resultStatus.oauthStatus.grants).toEqual([]);
      await vi.waitFor(async () => expect((await api()).relayAttached).toBe(true), { timeout: 5000 });
      const access = () =>
        signTestJwt(
          key,
          baseClaims({
            iss: settings.relayBaseUrl + "/oauth/c/" + first.relayConnectorId,
            aud: first.publicUrl,
            cid: first.relayConnectorId,
            gen: generation
          })
        );
      const original = access();
      const result = await forward(original);
      expect(result.status, result.body).toBe(200);
      expect(result.body).toContain(a.id);
      expect(result.body).not.toContain(b.id);
      b.enabled = true;
      const failure = await api("workspace", { action: "start", settings, revision, approveRelayBaseUrl: true }, 400);
      expect(JSON.stringify(failure)).toContain("RELAY_ADMIN_TOKEN");
      expect((await api()).running).toBe(true);
      const rejected = await api(
        "workspace",
        {
          action: "start",
          revision,
          settings,
          approveRelayBaseUrl: true,
          relayAdminToken: "wrong-token",
          rememberRelayToken: true
        },
        400
      );
      expect(rejected.code).toBe("RELAY_ADMIN_TOKEN_REJECTED");
      expect((await api()).running).toBe(true);
      expect((await api()).workerCredentials).toEqual([]);
      const two = await update("start", { ...approval, rememberRelayToken: true });
      expect(two.publicUrl).toBe(first.publicUrl);
      expect(two.workerCredentials).toMatchObject([
        { origin: settings.relayBaseUrl, hasToken: true, hasPassword: false }
      ]);
      expect(JSON.stringify(two)).not.toContain(admin);
      expect(generation).not.toBe("gen-1");
      await vi.waitFor(
        async () => {
          expect((await api()).relayAttached).toBe(true);
          expect(wss.clients.size).toBe(1);
        },
        { timeout: 5000 }
      );
      expect((await forward(original)).status).toBe(401);
      expect((await forward(access())).body).toContain(b.id);
      const asTwo = access();
      const secondGeneration = generation;
      const origin = settings.relayBaseUrl;
      const credentials = "workspace/worker-credentials";
      const password = "synthetic-browser-password";
      await api(credentials, { action: "save", origin, password });
      expect(await api(credentials, { action: "reveal", origin, field: "password" })).toEqual({ value: password });
      expect(await api(credentials, { action: "reveal", origin, field: "token" })).toEqual({ value: admin });
      expect(JSON.stringify(await api())).not.toContain(password);
      const oauth = await api("relay/oauth/status", {
        approveRelayBaseUrl: true,
        projectRoot: first.relayRoot,
        relayConnectorId: first.relayConnectorId,
        relayBaseUrl: origin
      });
      expect(oauth.oauthStatus.grants).toEqual([]);
      const thirdRoot = path.join(temp, "Third");
      await fs.mkdir(thirdRoot);
      await api("projects", { name: "Third", projectRoot: thirdRoot, clientPreset: "local-cli", tunnel: "none" }, 201);
      const third = (await api()).settings.members.find((m: { id: string }) => m.id !== a.id && m.id !== b.id);
      settings.members.push({ ...third, enabled: true });
      await api("workspace", { action: "start", revision, settings }, 409);
      expect(generation).toBe(secondGeneration);
      const three = await update("start", { approveRelayBaseUrl: true });
      expect(three.publicUrl).toBe(first.publicUrl);
      expect(generation).not.toBe(secondGeneration);
      await vi.waitFor(
        async () => {
          expect((await api()).relayAttached).toBe(true);
          expect(wss.clients.size).toBe(1);
        },
        { timeout: 5000 }
      );
      expect((await forward(asTwo)).status).toBe(401);
      expect((await forward(access())).body).toContain(third.id);
      await api(credentials, { action: "forget", origin });
      expect((await api()).workerCredentials).toEqual([]);
      expect((await api()).running).toBe(true);
      const second = generation;
      a.enabled = false;
      await update("start", { approveRelayBaseUrl: true });
      expect(generation).toBe(second);
      settings.channels = ["local"];
      await update();
      settings.channels = ["local", "public"];
      await api("workspace", { action: "start", settings, revision, approveRelayBaseUrl: true }, 400);
      expect((await update("start", approval)).publicUrl).toBe(first.publicUrl);
      expect(generation).not.toBe(second);
      expect(await fs.readFile(path.join(temp, "registry", "workspace.json"), "utf8")).not.toContain(admin);
    } finally {
      await studio.close();
      for (const ws of wss.clients) ws.terminate();
      wss.close();
      server.closeAllConnections();
      server.close();
    }
  }, 30000);
});
