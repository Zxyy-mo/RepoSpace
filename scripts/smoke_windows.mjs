// Run under the account being tested, in a clean Windows profile. With no
// tarball, npx installs the exact published version into an empty cache.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
const [version, expectedSid, foreignFile, tarball] = process.argv.slice(2);
assert.equal(process.platform, "win32");
assert.match(version, /^\d+\.\d+\.\d+$/);
// Start-Process -Credential loads the new profile but passes the runner's
// environment. Use the actual logon token's profile for every child.
const { homedir, username } = os.userInfo();
const home = await fs.realpath(homedir);
const local = path.join(home, "AppData", "Local");
Object.assign(process.env, {
  USERNAME: username, USERPROFILE: home, HOME: home, LOCALAPPDATA: local,
  APPDATA: path.join(home, "AppData", "Roaming"), TEMP: path.join(local, "Temp"), TMP: path.join(local, "Temp")
});
console.log("Testing profile", home);
const identity = (await exec("whoami.exe", ["/user", "/fo", "csv", "/nh"])).stdout;
if (expectedSid) assert.equal(identity.match(/"(S-1-[\d-]+)"\s*$/)?.[1], expectedSid);
if (foreignFile) {
  for (const operation of [
    () => fs.readFile(foreignFile),
    () => fs.writeFile(foreignFile, "overwrite"),
    () => fs.rename(foreignFile, foreignFile + ".moved")
  ]) await assert.rejects(operation, { code: /^(EACCES|EPERM)$/ });
  console.log("Other user's state file denied read, write and rename");
}

const cwd = await fs.mkdtemp(path.join(home, "测试 npx "));
const env = {
  ...process.env, PATH: path.dirname(process.execPath) + ";" + process.env.PATH,
  npm_config_cache: path.join(cwd, "npm cache"), npm_config_yes: "true"
};
for (const key of ["VITEST", "REPOSPACE_STATE_DIR", "REPOSPACE_LOCK_DIR"]) delete env[key];
const options = { cwd, env, windowsHide: true, timeout: 90_000 };
if (tarball) {
  await fs.writeFile(path.join(cwd, "package.json"), '{"private":true}');
  await exec(process.execPath, [path.join(path.dirname(process.execPath), "node_modules/npm/bin/npm-cli.js"),
    "install", "--no-audit", "--no-fund", "--ignore-scripts", tarball], options);
  env.npm_config_offline = "true";
}

function command(shell, args) {
  const line = ["npx", "repospace@" + version, ...args.map(arg => {
    assert.doesNotMatch(arg, /["%\r\n'$\x60]/);
    return /\s/.test(arg) ? '"' + arg + '"' : arg;
  })].join(" ");
  return shell === "cmd"
    ? [process.env.ComSpec, ["/d", "/s", "/c", line], { ...options, windowsVerbatimArguments: true }]
    : ["pwsh.exe", ["-NoProfile", "-NonInteractive", "-Command", line + "; exit $LASTEXITCODE"], options];
}

async function checkStudio(shell) {
  const [exe, args, config] = command(shell, []);
  const child = spawn(exe, args, { ...config, stdio: ["ignore", "pipe", "inherit"] });
  const closed = once(child, "close");
  let output = "", url;
  try {
    for await (const chunk of child.stdout) {
      output += chunk;
      if (!output.includes("Press Ctrl+C")) continue;
      url = output.match(/Direct URL\s*: (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
      const token = output.match(/Access Token\s*: (\S+)/)?.[1];
      assert.ok(url && token);
      const html = await fetch(url);
      assert.equal(html.status, 200);
      assert.match(await html.text(), /<title>RepoSpace/);
      const post = async (route, body) => {
        const response = await fetch(url + route, {
          method: "POST", body: JSON.stringify(body),
          headers: { "x-studio-request": "1", "content-type": "application/json", Authorization: "Bearer " + token }
        });
        assert.equal(response.status, 201, route);
        return response.json();
      };
      const { projectRoot } = await post("/api/projects/sample", {});
      await fs.access(path.join(projectRoot, "note.txt"));
      const { project } = await post("/api/projects", { projectRoot, tunnel: "none" });
      assert.equal(project.projectRoot, projectRoot);
      console.log(shell, "Studio HTTP 200, sample created and registered");
      return;
    }
    throw new Error("Studio exited before readiness");
  } finally {
    // taskkill can return 255 when a descendant exits during enumeration.
    // Check the shell and the Studio listener independently.
    if (child.exitCode === null) {
      await exec("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], { timeout: 10_000 })
        .catch(error => { if (error.code !== 255 || !url) throw error; });
    }
    await closed;
    if (url) await assert.rejects(fetch(url, { signal: AbortSignal.timeout(3000) }),
      error => error.cause?.code === "ECONNREFUSED");
  }
}

for (const shell of ["cmd", "powershell"]) {
  const run = async (...args) => (await exec(...command(shell, args))).stdout.trim();
  assert.equal(await run("--version"), version);
  assert.equal(JSON.parse(await run("doctor", "--json")).ok, true);
  console.log(shell, "version and doctor passed");
  await checkStudio(shell);
  const project = path.join(cwd, "项目 with spaces");
  await fs.mkdir(project, { recursive: true });
  const custom = path.join(cwd, "自定义 state");
  for (const location of [[], ["--state-dir", custom]]) {
    const bridge = async (action, ...args) =>
      JSON.parse(await run("bridge", action, "--project-root", project, ...location, ...args));
    const start = await bridge("start", "--port", "0");
    const pid = start.runtime.pid;
    try {
      assert.equal(start.token, "REDACTED");
      const status = await bridge("status");
      assert.equal(status.running, true);
      assert.equal(status.runtimePid, pid);
      process.kill(pid, 0);
    } finally {
      const stop = await bridge("stop");
      assert.ok(stop.stopped.some(record => record.pid === pid && record.stopped && record.exited && !record.skippedReason));
    }
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
    assert.equal((await bridge("status")).running, false);
    if (location.length && shell === "cmd") {
      const file = path.join(custom, "bridge-state.json");
      const stale = JSON.parse(await fs.readFile(file, "utf8"));
      stale.runtime.pid = process.pid;
      await fs.writeFile(file, JSON.stringify(stale));
      assert.equal((await bridge("status")).running, false);
      const result = await bridge("stop");
      assert.equal(result.stopped[0].skippedReason, "unverified-process");
    }
    console.log(shell, location.length ? "custom" : "default", "start, status, stop and process exit passed");
  }
}

// Malformed permissions and junctions are created only in disposable fixtures.
const unsafe = path.join(cwd, "unsafe");
const junction = path.join(cwd, "junction");
await fs.mkdir(unsafe);
await fs.symlink(unsafe, junction, "junction");
await exec("icacls.exe", [unsafe, "/grant", "*S-1-1-0:(OI)(CI)M"]);
const rejected = [unsafe, junction];
if (foreignFile) {
  // Grant the local RID 500 user read access on a disposable directory.
  // LA must not be treated as trusted when a standard user runs Bridge.
  const otherAdmin = path.join(cwd, "other-admin");
  await fs.mkdir(otherAdmin);
  const adminSid = expectedSid.replace(/-\d+$/, "-500");
  await exec("icacls.exe", [otherAdmin, "/grant", "*" + adminSid + ":R"]);
  rejected.push(otherAdmin);
}
for (const dir of rejected) {
  await assert.rejects(exec(...command("cmd", ["bridge", "start", "--project-root", path.join(cwd, "项目 with spaces"),
    "--port", "0", "--state-dir", dir])), { stderr: dir === junction ? /reparse point/ : /ACL grants access/ });
}
console.log("Rejected Everyone-writable state and junction");
