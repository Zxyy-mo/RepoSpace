import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildWranglerDeployArgs,
  extractDeployedWorkerUrl,
  formatDeploySummary,
  generateStrongSecret,
  maskSecretPreview,
  mergeStudioEnvContent,
  normalizeHttpsOrigin,
  normalizeProxyUrl,
  offerStudioCredentials,
  parseRelayDeployArgs,
  parseWranglerSecretList,
  printDeploySummary,
  redactProxyUrl,
  resolveWranglerBin,
  savePrivateSecretsFile,
  savePrivateStudioEnv
} from "../scripts/deploy_relay.mjs";
import { loadPrivateStudioEnv, REPO_ROOT } from "../scripts/start_studio.mjs";
import { privateFixture } from "./helpers.js";

const execFileAsync = promisify(execFile);
const tempDirs: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe("deploy_relay.mjs helpers", () => {
  it("parses flags, validates origins/proxies, and rejects conflicting flags", () => {
    expect(parseRelayDeployArgs([])).toEqual({
      help: false,
      checkOnly: false,
      dryRun: false,
      install: false,
      noSecrets: false,
      rotateSecrets: false,
      disableConsole: false,
      desktopOAuth: false,
      saveStudioEnv: false,
      showSecrets: false,
      secretsOut: undefined,
      yes: false,
      name: undefined,
      publicOrigin: undefined,
      proxy: undefined,
      envFile: undefined
    });

    expect(
      parseRelayDeployArgs([
        "--",
        "--name",
        "my-relay",
        "--public-origin=https://relay.example.com/",
        "--disable-console",
        "--proxy",
        "http://127.0.0.1:7890/",
        "--save-studio-env",
        "--show-secrets",
        "--secrets-out", "private/relay.env",
        "-y"
      ])
    ).toMatchObject({
      name: "my-relay",
      publicOrigin: "https://relay.example.com",
      disableConsole: true,
      proxy: "http://127.0.0.1:7890",
      saveStudioEnv: true,
      showSecrets: true,
      secretsOut: "private/relay.env",
      yes: true
    });

    expect(parseRelayDeployArgs(["--secrets-out=private.env", "--yes"])).toMatchObject({
      secretsOut: "private.env", showSecrets: false, yes: true
    });
    expect(() => parseRelayDeployArgs(["--secrets-out", "--yes"])).toThrow(/requires a value/);
    expect(() => parseRelayDeployArgs(["--no-secrets", "--rotate-secrets"])).toThrow(/cannot be used together/);
    expect(() => parseRelayDeployArgs(["--public-origin", "http://relay.example.com"])).toThrow(/https:\/\//);
    expect(() => parseRelayDeployArgs(["--public-origin", "https://relay.example.com/mcp/abc"])).toThrow(/origin only/);
    expect(() => parseRelayDeployArgs(["--name", "../evil"])).toThrow(/Invalid Worker name/);
    expect(() => parseRelayDeployArgs(["--unknown-flag"])).toThrow(/Unknown option/);
    expect(normalizeHttpsOrigin("https://relay.example.com/")).toBe("https://relay.example.com");
    expect(normalizeProxyUrl("http://127.0.0.1:7890/")).toBe("http://127.0.0.1:7890");
  });

  it("redacts proxy userinfo and never echoes malformed URLs", () => {
    expect(redactProxyUrl("http://user:pa%40ss@proxy.test:7890/")).toBe("http://***@proxy.test:7890");
    expect(redactProxyUrl("https://alice@proxy.test")).toBe("https://***@proxy.test");
    expect(redactProxyUrl("https://:password@proxy.test")).toBe("https://***@proxy.test");
    expect(redactProxyUrl("http://localhost:7890/")).toBe("http://localhost:7890/");
    expect(redactProxyUrl("user:pass@proxy.test")).toBe("[invalid-proxy-url]");
    expect(redactProxyUrl("bad proxy")).toBe("[invalid-proxy-url]");
  });

  const newlySetSecrets = { RELAY_ADMIN_TOKEN: "tok_1234567890abcd", RELAY_ADMIN_PASSWORD: "pwd_1234567890efgh" };

  it("offers GUI storage only for newly set credentials and keeps terminal output masked", async () => {
    const origin = "https://relay.example.test";
    const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const question = vi.fn().mockResolvedValueOnce("n").mockResolvedValue("");
    const save = vi.fn();
    expect(await offerStudioCredentials(undefined, origin, newlySetSecrets, save)).toBe(false);
    expect(await offerStudioCredentials({question}, undefined, newlySetSecrets, save)).toBe(false);
    expect(await offerStudioCredentials({question}, origin, {}, save)).toBe(false);
    expect(question).not.toHaveBeenCalled();
    expect(await offerStudioCredentials({question}, origin, newlySetSecrets, save)).toBe(false);
    expect(save).not.toHaveBeenCalled();
    expect(await offerStudioCredentials({question}, origin, newlySetSecrets, save)).toBe(true);
    expect(save).toHaveBeenCalledWith({action:"save", origin, token:newlySetSecrets.RELAY_ADMIN_TOKEN,
      password:newlySetSecrets.RELAY_ADMIN_PASSWORD});
    await printDeploySummary({workerUrl:origin,newlySetSecrets,savedStudioCredentials:true}, {question});
    expect(question).toHaveBeenCalledTimes(2);
    save.mockRejectedValueOnce(new Error(newlySetSecrets.RELAY_ADMIN_TOKEN));
    expect(await offerStudioCredentials({question}, origin, newlySetSecrets, save)).toBe(false);
    const output = stdout.mock.calls.map(([chunk]) => chunk).join("");
    expect(output).toContain("Worker 凭据");
    for (const value of Object.values(newlySetSecrets)) expect(output).not.toContain(value);
  });

  it("masks previews and only reveals newly written credentials on explicit request", () => {
    expect(maskSecretPreview("")).toBe("••••••••");
    expect(maskSecretPreview("1234567890")).toBe("••••••••");
    expect(maskSecretPreview("12345678901")).toBe("1234••••••8901");
    const summary = formatDeploySummary({ newlySetSecrets });
    for (const value of Object.values(newlySetSecrets)) {
      expect(summary).toContain(maskSecretPreview(value));
      expect(summary).not.toContain(value);
      expect(formatDeploySummary({ newlySetSecrets, showSecrets: true })).toContain(value);
    }
    for (const flag of ["--secrets-out", "--show-secrets", "--save-studio-env"]) expect(summary).toContain(flag);
  });

  it.each(["", "N", "maybe", "y", "YES"])("requires explicit interactive confirmation (%s)", async (answer) => {
    const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const question = vi.fn().mockResolvedValue(answer);
    await printDeploySummary({ newlySetSecrets }, { question });
    expect(question).toHaveBeenCalledWith(expect.stringContaining("[y/N]"));
    const text = stdout.mock.calls.map(([chunk]) => chunk).join("");
    for (const value of Object.values(newlySetSecrets)) {
      expect(text.includes(value)).toBe(answer === "y" || answer === "YES");
    }
  });

  it("does not prompt or reveal secrets with private delivery, non-TTY output or no new secrets", async () => {
    const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const question = vi.fn();
    await printDeploySummary({ newlySetSecrets, secretsOut: "private.env" }, { question });
    await printDeploySummary({ newlySetSecrets: {} }, { question });
    await printDeploySummary({ newlySetSecrets }, undefined);
    expect(question).not.toHaveBeenCalled();
    const text = stdout.mock.calls.map(([chunk]) => chunk).join("");
    expect(text).toContain("private.env");
    for (const value of Object.values(newlySetSecrets)) expect(text).not.toContain(value);
  });

  it("writes only private credentials and refuses links, overwrites and malformed values", async () => {
    const dir = await privateFixture("repospace-secrets-");
    tempDirs.push(dir);
    const file = path.join(dir, "relay.env");
    for (const value of ["a\nb", "a\rb", "a\0b", "a b"]) {
      await expect(savePrivateSecretsFile(file, { RELAY_ADMIN_TOKEN: value })).rejects.toThrow(/Invalid/);
    }
    await expect(savePrivateSecretsFile(file, { UNKNOWN: "bad" })).rejects.toThrow(/Invalid/);
    await expect(savePrivateSecretsFile(file, newlySetSecrets)).resolves.toEqual({ path: file, saved: true });
    const text = await fs.readFile(file, "utf8");
    for (const [key, value] of Object.entries(newlySetSecrets)) expect(text).toContain(`${key}="${value}"`);
    if (process.platform !== "win32") expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
    await expect(savePrivateSecretsFile(file, newlySetSecrets)).rejects.toThrow();
    const link = path.join(dir, "link.env");
    await fs.symlink(file, link, "file");
    await expect(savePrivateSecretsFile(link, newlySetSecrets)).rejects.toThrow();
    const alias = path.join(dir, "redirect");
    await fs.symlink(dir, alias, process.platform === "win32" ? "junction" : "dir");
    await expect(savePrivateSecretsFile(path.join(alias, "other.env"), newlySetSecrets)).rejects.toThrow();
    expect(await fs.readFile(file, "utf8")).toBe(text);
  });

  it("builds wrangler deploy arguments cleanly without mutating wrangler.toml", () => {
    expect(buildWranglerDeployArgs({})).toEqual(["deploy"]);
    expect(buildWranglerDeployArgs(parseRelayDeployArgs(["--desktop-oauth"]))).toEqual([
      "deploy", "--var", "RELAY_OAUTH_ALLOW_LOOPBACK_REDIRECTS:true"
    ]);
    expect(
      buildWranglerDeployArgs({
        name: "custom-relay",
        publicOrigin: "https://relay.example.com",
        disableConsole: true
      })
    ).toEqual([
      "deploy",
      "--name",
      "custom-relay",
      "--var",
      "RELAY_PUBLIC_ORIGIN:https://relay.example.com",
      "--var",
      "RELAY_DISABLE_CONSOLE:true"
    ]);
  });

  it("extracts deployed workers.dev URLs and custom origins from wrangler output", () => {
    const sample = `
Total Upload: 120.5 KiB / gzip: 32.1 KiB
Uploaded repospace-relay (2.14 sec)
Deployed repospace-relay triggers (0.42 sec)
  https://repospace-relay.alice.workers.dev
Current Version ID: 00000000-0000-0000-0000-000000000000
`;
    expect(extractDeployedWorkerUrl(sample)).toBe("https://repospace-relay.alice.workers.dev");
    expect(extractDeployedWorkerUrl("Published to https://relay.mydomain.example\n")).toBe("https://relay.mydomain.example");
    expect(extractDeployedWorkerUrl("no url here")).toBeUndefined();
    expect(extractDeployedWorkerUrl(sample, "repospace-relay")).toBe("https://repospace-relay.alice.workers.dev");
    expect(extractDeployedWorkerUrl(sample, "another")).toBeUndefined();
    expect(extractDeployedWorkerUrl("https://relay.a.workers.dev.example.com", "relay")).toBeUndefined();
    expect(extractDeployedWorkerUrl("https://relay.workers.dev", "relay")).toBeUndefined();
    expect(extractDeployedWorkerUrl("https://unrelated.example", "repospace-relay")).toBeUndefined();
  });

  it("parses wrangler secret list JSON output even with leading banner lines", () => {
    const out = `
⛅️ wrangler 4.171.0
-------------------
[
  { "name": "RELAY_ADMIN_TOKEN", "type": "secret_text" },
  { "name": "RELAY_ADMIN_PASSWORD", "type": "secret_text" }
]
`;
    expect([...parseWranglerSecretList(out)]).toEqual(["RELAY_ADMIN_TOKEN", "RELAY_ADMIN_PASSWORD"]);
    expect([...parseWranglerSecretList("[]")]).toEqual([]);
    expect([...parseWranglerSecretList("not json")]).toEqual([]);
  });

  it("generates distinct 32-byte base64url secrets", () => {
    const a = generateStrongSecret();
    const b = generateStrongSecret();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(b).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a).not.toBe(b);
  });

  it("merges and saves private studio.env while preserving existing keys and excluding RELAY_ADMIN_PASSWORD", async () => {
    const dir = await privateFixture("repospace-deploy-env-");
    tempDirs.push(dir);
    const envPath = path.join(dir, "studio.env");

    const initial = mergeStudioEnvContent("", {
      HTTP_PROXY: "http://127.0.0.1:7890",
      HTTPS_PROXY: "http://127.0.0.1:7890",
      RELAY_ADMIN_PASSWORD: "must-never-be-written"
    });
    expect(initial).toContain('HTTP_PROXY="http://127.0.0.1:7890"');
    expect(initial).not.toMatch(/^RELAY_ADMIN_PASSWORD=/m);
    expect(initial).not.toContain("must-never-be-written");

    await savePrivateStudioEnv(envPath, {
      HTTP_PROXY: "http://127.0.0.1:7890",
      HTTPS_PROXY: "http://127.0.0.1:7890"
    });
    await savePrivateStudioEnv(envPath, {
      RELAY_BASE_URL: "https://repospace-relay.demo.workers.dev",
      RELAY_ADMIN_TOKEN: "demo-admin-token-1234567890",
      RELAY_ADMIN_PASSWORD: "never-stored-here"
    });

    const raw = await fs.readFile(envPath, "utf8");
    expect(raw).not.toMatch(/^RELAY_ADMIN_PASSWORD=/m);
    expect(raw).not.toContain("never-stored-here");
    const loaded = await loadPrivateStudioEnv(envPath, {});
    expect(loaded.env).toEqual({
      RELAY_BASE_URL: "https://repospace-relay.demo.workers.dev",
      RELAY_ADMIN_TOKEN: "demo-admin-token-1234567890",
      HTTP_PROXY: "http://127.0.0.1:7890",
      HTTPS_PROXY: "http://127.0.0.1:7890"
    });

    // Same origin (trailing slash / case differences) preserves the existing admin token.
    const sameOriginMerged = mergeStudioEnvContent(raw, {
      RELAY_BASE_URL: "https://REPOSPACE-RELAY.demo.workers.dev/"
    });
    expect(sameOriginMerged).toContain('RELAY_ADMIN_TOKEN="demo-admin-token-1234567890"');

    // Switching to a different Worker origin without a new token clears the old Worker's admin token.
    const switchedOriginMerged = mergeStudioEnvContent(raw, {
      RELAY_BASE_URL: "https://other-worker.demo.workers.dev"
    });
    expect(switchedOriginMerged).toContain('RELAY_BASE_URL="https://other-worker.demo.workers.dev"');
    expect(switchedOriginMerged).not.toMatch(/^RELAY_ADMIN_TOKEN=/m);

    // Switching origin while providing a matching new token saves the new token cleanly.
    const switchedWithToken = mergeStudioEnvContent(raw, {
      RELAY_BASE_URL: "https://other-worker.demo.workers.dev",
      RELAY_ADMIN_TOKEN: "new-worker-token-abcdef"
    });
    expect(switchedWithToken).toContain('RELAY_ADMIN_TOKEN="new-worker-token-abcdef"');
  });

  it("uses only the Wrangler login exit status without forwarding account information", async () => {
    const dir = await privateFixture("relay-login-");
    tempDirs.push(dir);
    const wrangler = resolveWranglerBin(dir);
    await fs.mkdir(path.dirname(wrangler), { recursive: true });
    await fs.writeFile(wrangler, `
      if (process.argv.slice(2).join(" ") !== "whoami --json") process.exit(2);
      console.log(JSON.stringify({email: "private@example.test", accounts: [{name: "private team"}]}));
      console.error("private diagnostic");
      process.exitCode = Number(process.env.MOCK_LOGIN_EXIT);
    `);
    const deploy = pathToFileURL(path.join(REPO_ROOT, "scripts", "deploy_relay.mjs")).href;
    const script = `
      import { checkCloudflareLogin } from ${JSON.stringify(deploy)};
      console.log(await checkCloudflareLogin(process.env, process.cwd()));
    `;
    for (const code of [0, 1]) {
      const result = await execFileAsync(process.execPath, ["--input-type=module", "-e", script], {
        cwd: dir, env: { ...process.env, MOCK_LOGIN_EXIT: String(code) }
      });
      expect(result.stdout.trim()).toBe(String(code === 0));
      expect(result.stderr).toBe("");
    }
  });

  it("prints help cleanly via CLI invocation", async () => {
    const { stdout } = await execFileAsync(process.execPath, ["--", path.join(REPO_ROOT, "scripts", "deploy_relay.mjs"), "--help"], {
      cwd: REPO_ROOT
    });
    expect(stdout).toContain("npm run relay:deploy");
    expect(stdout).toContain("--show-secrets");
    expect(stdout).toContain("--secrets-out");
    expect(stdout).toContain("RELAY_ADMIN_TOKEN");
    expect(stdout).toContain("RELAY_ADMIN_PASSWORD");
  });
});
