// Run from a built checkout with relay dependencies installed. No cloud account,
// real client credentials, user registry, or externally reachable port required.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

const repo = path.resolve(import.meta.dirname, "..");
const relay = path.join(repo, "relay");
const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "repospace-public-"));
const project = path.join(root, "测试项目 Alpha");
const env = { HOME: root, USERPROFILE: root, PATH: process.env.PATH, CI: "true", WRANGLER_SEND_METRICS: "false" };
const secret = () => randomBytes(32).toString("hex");
const adminToken = secret();
const password = secret();
const probe = net.createServer().listen(0, "127.0.0.1");
await once(probe, "listening");
const port = probe.address().port;
const origin = `http://127.0.0.1:${port}`;
probe.close();
await once(probe, "close");

async function bridge(action, ...args) {
  const { stdout } = await promisify(execFile)(process.execPath, [
    path.join(repo, "bin/repospace.mjs"), "bridge", action, "--project-root", project, ...args
  ], {
    cwd: root, timeout: 30000,
    env: { ...env, RELAY_ADMIN_TOKEN: adminToken, RELAY_BASE_URL: origin }
  });
  return JSON.parse(stdout);
}

async function local(url, expected = 200, init = {}) {
  assert.equal(new URL(url).origin, origin);
  const response = await fetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(10000) });
  assert.equal(response.status, expected, new URL(url).pathname);
  return response;
}

async function connect(endpoint, config, name, redirect, clientOrigin, manual) {
  const client = manual ?? await (await local(config.registration_endpoint, 201, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      redirect_uris: [redirect], client_name: name, token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"]
    })
  })).json();
  const verifier = secret();
  const state = secret();
  const query = new URLSearchParams({
    client_id: client.client_id, redirect_uri: redirect, response_type: "code", resource: endpoint,
    scope: "mcp", state, code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256"
  });
  const consent = await local(config.authorization_endpoint + "?" + query);
  const requestId = (await consent.text()).match(/name="request_id" value="([^"]+)"/)?.[1];
  assert(requestId);
  const approved = await local(config.authorization_endpoint, 303, {
    method: "POST", headers: { Cookie: consent.headers.get("set-cookie").split(";")[0], Origin: origin },
    body: new URLSearchParams({ request_id: requestId, decision: "approve", password })
  });
  // Inspect the redirect without contacting any provider.
  const target = new URL(approved.headers.get("location"));
  assert.equal(target.origin + target.pathname, redirect);
  assert.equal(target.searchParams.get("state"), state);
  assert.equal(target.searchParams.get("iss"), config.issuer);
  const tokens = await (await local(config.token_endpoint, 200, {
    method: "POST",
    ...(manual ? { headers: { Authorization: "Basic " + Buffer.from(manual.client_id + ":" + manual.client_secret).toString("base64") } } : {}),
    body: new URLSearchParams({
      grant_type: "authorization_code", client_id: client.client_id, redirect_uri: redirect,
      code: target.searchParams.get("code"), code_verifier: verifier, resource: endpoint
    })
  })).json();

  let session;
  let seq = 0;
  async function rpc(method, params, expected = 200, sessionId = session, toolError) {
    const headers = {
      Authorization: `Bearer ${tokens.access_token}`, ...(clientOrigin ? { Origin: clientOrigin } : {}),
      "Content-Type": "application/json", Accept: "application/json, text/event-stream"
    };
    if (sessionId) headers["Mcp-Session-Id"] = sessionId;
    const response = await local(endpoint, expected, {
      method: "POST", headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: method.startsWith("notifications/") ? undefined : ++seq, method, params })
    });
    const raw = await response.text();
    if (expected !== 200) return;
    session ??= response.headers.get("mcp-session-id");
    const message = JSON.parse(raw.startsWith("{") ? raw : raw.match(/^data: (.*)$/m)[1]);
    assert(!message.error && message.result, method);
    if (toolError) assert.equal(message.result.structuredContent?.error?.code, toolError);
    else assert(!message.result.isError, method);
    return message.result;
  }

  await rpc("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name, version: "1.0" } });
  assert(session);
  await rpc("notifications/initialized", {}, 202);
  const { tools } = await rpc("tools/list", {});
  assert(tools.some(tool => tool.name === "read_file"));
  const read = async expected => {
    const result = await rpc("tools/call", { name: "read_file", arguments: { path: "note.txt" } });
    assert.equal(result.structuredContent.data.content, expected);
    return result.structuredContent.data.sha256;
  };
  const edit = (sha256, content, toolError) => rpc("tools/call", {
    name: "workspace_edit", arguments: { operationId: secret(), operations: [{ action: "replace", path: "note.txt", sha256, content }] }
  }, 200, session, toolError);
  return { rpc, read, edit, session, clientId: client.client_id, canEdit: tools.some(tool => tool.name === "workspace_edit") };
}

async function verifySharedEdits(endpoint, config, admin, headers) {
  const redirect = "https://other.example/oauth/callback";
  const other = await (await local(admin + "/oauth-client", 201, {
    method: "POST", headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ clientName: "Other client", redirectUris: [redirect] })
  })).json();
  const clients = await Promise.all([
    connect(endpoint, config, "Gemini", "https://oauth-redirect.googleusercontent.com/r/shared", "https://gemini.google.com"),
    connect(endpoint, config, "ChatGPT", "https://chatgpt.com/connector_platform_oauth_redirect", "https://chatgpt.com"),
    connect(endpoint, config, "Claude", "https://claude.ai/api/mcp/auth_callback", "https://claude.ai"),
    connect(endpoint, config, "Devin", "https://api.devin.ai/mcp/oauth/callback", "https://app.devin.ai"),
    connect(endpoint, config, "Windsurf via mcp-remote", "http://127.0.0.1:38121/oauth/callback"),
    connect(endpoint, config, "Other client", redirect, undefined, { client_id: other.clientId, client_secret: other.clientSecret })
  ]);
  assert.equal(new Set(clients.map(c => c.session)).size, clients.length);
  assert(clients.every(c => c.canEdit));
  const [gemini, chatgpt, claude] = clients;
  const [revision] = await Promise.all(clients.map(c => c.read("updated on disk")));
  await chatgpt.edit(revision, "changed by ChatGPT");
  const latest = await gemini.read("changed by ChatGPT");
  await claude.edit(revision, "stale edit", "EDIT_CONFLICT");
  await gemini.edit(latest, "updated by Gemini");
  await Promise.all(clients.map(c => c.read("updated by Gemini")));
  assert.equal(await fs.readFile(path.join(project, "note.txt"), "utf8"), "updated by Gemini");
  const { grants } = await (await local(admin + "/oauth", 200, { headers })).json();
  assert.equal(grants.length, clients.length);
  const grant = grants.find(entry => entry.clientId === claude.clientId);
  await local(admin + "/oauth-grants/" + grant.grantId, 204, { method: "DELETE", headers });
  await claude.rpc("tools/list", {}, 401);
  await Promise.all(clients.filter(c => c !== claude).map(c => c.read("updated by Gemini")));
}

async function verify() {
  const started = await bridge("start", "--client-preset", "public", "--port", "0", "--relay-base-url", origin, "--show-token");
  assert.equal(started.token, "REDACTED");
  const status = await bridge("status");
  assert(status.running && status.relayAuthMode === "oauth" && status.configSummary.authMode === "relay-jwt");
  assert.equal(status.token, "REDACTED");
  assert.equal((await bridge("status", "--show-token")).token, "REDACTED");
  const endpoint = status.publicMcpUrl;
  const challenge = await local(endpoint, 401);
  const metadata = challenge.headers.get("www-authenticate").match(/resource_metadata="([^"]+)"/)[1];
  const resource = await (await local(metadata)).json();
  assert.equal(resource.resource, endpoint);
  const issuer = resource.authorization_servers[0];
  const config = await (await local(origin + "/.well-known/oauth-authorization-server" + new URL(issuer).pathname)).json();
  assert.equal(config.issuer, issuer);
  const google = await connect(endpoint, config, "Gemini",
    "https://oauth-redirect.googleusercontent.com/r/fixture", "https://gemini.google.com");
  const openai = await connect(endpoint, config, "ChatGPT",
    "https://chatgpt.com/connector_platform_oauth_redirect", "https://chatgpt.com");
  assert(!google.canEdit && !openai.canEdit);
  await google.read("first line");
  await openai.read("first line");
  await openai.rpc("tools/list", {}, 403, google.session);
  const admin = origin + "/admin/connectors/" + status.relayConnectorId;
  const headers = { Authorization: `Bearer ${adminToken}` };
  const { grants } = await (await local(admin + "/oauth", 200, { headers })).json();
  const grant = grants.find(entry => entry.clientId === google.clientId);
  await local(admin + "/oauth-grants/" + grant.grantId, 204, { method: "DELETE", headers });
  await google.rpc("tools/list", {}, 401);
  await fs.writeFile(path.join(project, "note.txt"), "updated on disk");
  await openai.read("updated on disk");
  await assert.rejects(bridge("rotate", "--relay-auth-mode", "bearer"), /Public MCP requires/);
  await openai.read("updated on disk");
  const rotated = await bridge("rotate", "--show-token");
  assert.equal(rotated.publicMcpUrl, endpoint);
  assert.equal(rotated.token, "REDACTED");
  await bridge("stop");
  assert.equal((await bridge("status", "--show-token")).token, "REDACTED");
  const restarted = await bridge("start", "--client-preset", "public", "--port", "0", "--relay-base-url", origin,
    "--relay-admin-token-env", "UNSET_FOR_RESTART");
  assert.equal(restarted.publicMcpUrl, endpoint);
  assert.equal(restarted.tunnel.relayAuthMode, "oauth");
  await bridge("stop");
  const writable = await bridge("start", "--client-preset", "public", "--port", "0", "--relay-base-url", origin,
    "--safety-mode", "workspace-direct-edit");
  assert.equal(writable.publicMcpUrl, endpoint);
  await openai.rpc("tools/list", {}, 401);
  await verifySharedEdits(endpoint, config, admin, headers);
}

let worker;
try {
  await fs.mkdir(project);
  await fs.writeFile(path.join(project, "note.txt"), "first line");
  await fs.cp(path.join(relay, "src"), path.join(root, "src"), { recursive: true });
  await fs.copyFile(path.join(relay, "wrangler.toml"), path.join(root, "wrangler.toml"));
  await fs.cp(path.join(relay, "console/dist"), path.join(root, "console/dist"), { recursive: true });
  await fs.symlink(path.join(relay, "node_modules"), path.join(root, "node_modules"), "junction");
  await fs.writeFile(path.join(root, ".dev.vars"),
    `RELAY_ADMIN_TOKEN=${adminToken}\nRELAY_ADMIN_PASSWORD=${password}\nRELAY_PUBLIC_ORIGIN=${origin}\nRELAY_OAUTH_ALLOW_LOOPBACK_REDIRECTS=true\n`, { mode: 0o600 });
  worker = spawn(process.execPath, [
    path.join(relay, "node_modules/wrangler/bin/wrangler.js"), "dev", "--local",
    "--ip", "127.0.0.1", "--port", String(port), "--inspector-port", "0"
  ], { cwd: root, env, stdio: ["ignore", "ignore", "inherit"] });
  for (let i = 0; i < 100; i++) {
    if (worker.exitCode !== null) throw new Error("Local Worker exited before startup");
    if (await local(origin + "/healthz").catch(() => false)) break;
    await delay(150);
  }
  await local(origin + "/healthz");
  try {
    await verify();
  } finally {
    await bridge("stop");
  }
  assert.equal((await bridge("status")).running, false);
  console.log("Public MCP smoke passed (six clients, shared edits, conflict protection, isolated grants, rotation and stop).");
} finally {
  if (worker && worker.exitCode === null && worker.signalCode === null) {
    const closed = once(worker, "close");
    worker.kill("SIGTERM");
    await closed;
  }
  await fs.rm(root, { recursive: true, force: true });
}
