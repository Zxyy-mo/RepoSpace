import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "repospace-pack-"));
const install = path.join(root, "_npx", "fixture");
const pkg = path.join(install, "node_modules", "repospace");
const cli = path.join(install, "node_modules", ".bin", "repospace");
const project = path.join(root, "example project");
const cwd = path.join(root, "empty");
const env = { HOME: path.join(root, "home"), PATH: process.env.PATH, REPOSPACE_STATE_DIR: path.join(root, "state") };
const run = async (...args) => (await exec(cli, args, { cwd, env, timeout: 20_000 })).stdout;
const bridge = async (action, ...args) => JSON.parse(await run("bridge", action, "--project-root", project, ...args));

async function checkStudio(noSecrets, expectedVersion) {
  const args = ["--port", "0", "--no-open"];
  if (noSecrets) args.push("--no-secrets");
  else args.push("--env-file", path.join(env.HOME, "private.env"));
  const child = spawn(cli, ["studio", ...args], { cwd, env, stdio: ["ignore", "pipe", "inherit"], timeout: 20_000 });
  const closed = once(child, "close");
  let output = "";
  try {
    for await (const chunk of child.stdout) {
      output += chunk;
      if (!output.includes("Press Ctrl+C")) continue;
      const url = output.match(/Direct URL\s*: (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
      assert.ok(url);
      const html = await fetch(url);
      assert.equal(html.status, 200);
      assert.match(await html.text(), /<title>RepoSpace/);
      const session = await (await fetch(url + "/api/session")).json();
      assert.equal(session.version, expectedVersion, "Studio version must match the installed package");
      assert.equal(session.defaultProjectRoot, undefined);
      const endpoint = url + "/api/projects";
      assert.equal((await fetch(endpoint)).status, 401);
      if (noSecrets) {
        assert.ok(!/ticket|token|local url|sign-in|[\w-]{42,43}\b/i.test(output.replace(/^-+$/gm, "")));
        console.log(`Studio ${url} served HTML, no secrets, anonymous projects request rejected`);
      } else {
        // Authenticate in a separate launch. Never forward the captured credentials to the log.
        const token = output.match(/Access Token\s*: (\S+)/)?.[1];
        assert.ok(token);
        const headers = { Authorization: "Bearer " + token };
        const session = await (await fetch(url + "/api/session", { headers })).json();
        assert.equal(session.trustedRelayBaseUrl, "https://relay.example");
        const response = await fetch(endpoint, { headers });
        assert.equal(response.status, 200);
        assert.deepEqual((await response.json()).projects, []);
        console.log("Authenticated GET /api/projects returned 200 and an empty list");
      }
      return;
    }
    throw new Error("Studio exited before it became ready");
  } finally {
    child.kill("SIGTERM");
    await closed;
  }
}

try {
  const { stdout } = await exec("npm", ["pack", "--json", "--foreground-scripts=false", "--pack-destination", root]);
  // npm 8 can prepend lifecycle output even with --json.
  const [packed] = JSON.parse(stdout.slice(stdout.lastIndexOf("\n[\n") + 1));
  const allowed = /^(?:bin\/|dist\/|studio\/dist\/|examples\/first-project\/note\.txt$|scripts\/(?:workspace_edit\.py|deploy_relay\.mjs)$|relay\/(?:src\/[\w-]+\.ts|package(?:-lock)?\.json|wrangler\.toml|README\.md)$|(?:LICENSE|README\.md|README\.zh-CN\.md|SECURITY\.md|SOURCES\.md|package\.json)$)/;
  for (const { path: file } of packed.files) assert.match(file, allowed);
  for (const required of ["bin/repospace.mjs", "studio/dist/index.html", "dist/index.js", "scripts/workspace_edit.py",
    "scripts/deploy_relay.mjs", "bin/relay-terminal.mjs", "relay/wrangler.toml", "relay/src/worker.ts",
    "relay/package-lock.json", "dist/relay-console/index.html", "dist/relay-console/_headers",
    "examples/first-project/note.txt", "README.md", "README.zh-CN.md", "LICENSE", "SECURITY.md", "SOURCES.md"]) {
    assert.ok(packed.files.some(file => file.path === required), "Missing " + required);
  }
  console.log(`${packed.filename}: ${packed.files.length} files, ${packed.size} bytes packed, ${packed.unpackedSize} bytes unpacked`);
  for (const dir of [install, cwd, env.HOME]) await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  // npm ci populated the tarball cache, even when registry metadata was never cached.
  // Resolve production dependencies from that lock in a fresh consumer project.
  const lock = JSON.parse(await fs.readFile("package-lock.json", "utf8"));
  const { dependencies, bin, engines } = lock.packages[""];
  const resolved = "file:../../" + packed.filename;
  const consumer = { name: "smoke", version: "1.0.0", private: true, dependencies: { repospace: resolved } };
  lock.packages[""] = consumer;
  lock.packages["node_modules/repospace"] = {
    version: packed.version, resolved, integrity: packed.integrity, dependencies, bin, engines
  };
  await fs.writeFile(path.join(install, "package.json"), JSON.stringify(consumer));
  await fs.writeFile(path.join(install, "package-lock.json"), JSON.stringify(lock));
  await exec("npm", ["ci", "--offline", "--omit=dev", "--registry=https://registry.npmjs.org/",
    "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: install });
  await exec("chmod", ["-R", "a-w", pkg]);
  await fs.cp(path.join(pkg, "examples/first-project"), project, { recursive: true });
  assert.equal((await run("--version")).trim(), packed.version);
  const npx = (...args) => exec("npx", ["--offline", "--", "repospace", ...args], { cwd: install, env, timeout: 20_000 });
  assert.equal((await npx("--version")).stdout.trim(), packed.version);
  await assert.rejects(npx("doctor", "--env-file", "absent"), { code: 1, stderr: /repospace doctor/ });
  assert.match(await run("--help"), /Worker Relay/);
  assert.match((await npx("relay", "deploy", "--help")).stdout, /--desktop-oauth/);
  assert.match(await run("relay", "deploy", "--check-only"), /bundled/);
  const dryRun = await exec(cli, ["relay", "deploy", "--desktop-oauth", "--dry-run"], {
    cwd, env: { ...env, WRANGLER_SEND_METRICS: "false" }, timeout: 120_000
  });
  assert.match(dryRun.stdout, /RELAY_OAUTH_ALLOW_LOOPBACK_REDIRECTS/);
  assert.deepEqual(await fs.readdir(path.join(env.HOME, ".repospace", "deploy")), []);
  assert.equal(JSON.parse(await run("doctor", "--json")).ok, true);
  await assert.rejects(run("doctor", "--env-file", "absent"), { code: 1 });
  console.log("Read-only installation passed version, help and doctor");
  const file = path.join(env.HOME, "private.env");
  await fs.writeFile(file, "RELAY_BASE_URL=https://relay.example\nNODE_OPTIONS=--invalid-node-option\n", { mode: 0o600 });
  await fs.chmod(file, 0o644);
  await assert.rejects(run("studio", "--env-file", file, "--no-open"), { code: 1, stderr: /--env-file/ });
  await fs.chmod(file, 0o600);
  await checkStudio(true, packed.version);
  await checkStudio(false, packed.version);
  await assert.rejects(run("bridge", "start"), { code: 1, stderr: /--project-root/ });
  const start = await bridge("start", "--port", "0");
  try {
    assert.ok(start.token === "REDACTED");
    assert.equal(start.safetyMode, "read-only-strict");
    assert.equal(start.tunnel.mode, "none");
    const status = await bridge("status");
    assert.ok(status.running && status.token === "REDACTED");
    assert.equal(status.configSummary.host, "127.0.0.1");
    assert.equal(status.configSummary.allowExec, false);
    assert.equal(status.configSummary.auditEnabled, false);
    console.log(`Bridge ${start.localMcpUrl} requires explicit root, strict read-only, no tunnel, redacted`);
  } finally {
    const stop = await bridge("stop");
    assert.ok(stop.stopped.some(entry => entry.pid === start.runtime.pid && entry.exited));
  }
  assert.equal((await bridge("status")).running, false);
  assert.deepEqual(await fs.readdir(cwd), []);
  console.log("Bridge stopped and working directory stayed empty");
} finally {
  await exec("chmod", ["-R", "u+w", root]);
  await fs.rm(root, { recursive: true, force: true });
}
