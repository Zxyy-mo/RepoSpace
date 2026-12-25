#!/usr/bin/env -S node --
import { readFile } from "node:fs/promises";
import { bridgeHelp, runBridge } from "./bridge.mjs";
import { checkPlatform, doctor } from "./doctor.mjs";
import { defaultStudioEnvPath, isSupportedNodeVersion, loadPrivateStudioEnv } from "./startup.mjs";

const help = `RepoSpace — Local Setup Studio

repospace [studio] [options]
  --port <port>                  Studio port (default 8766, loopback only)
  --project-root <dir>           Register a project explicitly (default: no project added)
  --no-open                      Do not open the browser
  --no-secrets                   Hide the sign-in URL and access token from stdout
  --restart                      Restart a running Studio instance (project bridges stay active)
  --stop                         Stop a running Studio instance and exit
  --new-instance                 Start a separate Studio instance instead of reopening an existing one
  --env-file <path>              Private environment file (default ~/.repospace/studio.env)
  -h, --help                     Show help

repospace doctor [--json]        Read-only runtime checks
repospace relay deploy [options] Deploy or update your Cloudflare Worker Relay
repospace --version, -v          Show version

${bridgeHelp}

Use "npx -- repospace studio --env-file <path>" so Node leaves the file to RepoSpace for permission checks.
Run "repospace relay deploy --help" for Worker Relay options.`;

async function loadEnv(file) {
  try {
    const { env } = await loadPrivateStudioEnv(file ?? defaultStudioEnvPath());
    Object.assign(process.env, env);
  } catch (error) {
    if (file) throw new Error("Cannot load --env-file. Check the path, ownership and private permissions.", { cause: error });
    if (error.code !== "ENOENT") console.error("Skipped invalid or non-private ~/.repospace/studio.env.");
  }
}

async function main(args) {
  const [command, ...rest] = args;
  if (command === "--version" || command === "-v") {
    if (rest.length) throw new Error("Unexpected arguments after --version.");
    console.log(JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8")).version);
    return;
  }
  if (command === "doctor") {
    if (rest.length && (rest.length !== 1 || rest[0] !== "--json")) throw new Error("Usage: repospace doctor [--json]");
    return doctor(rest.length === 1);
  }
  const studioArgs = command === "studio" ? rest : args;
  if (command === "relay") {
    if (rest[0] !== "deploy" && !["-h", "--help"].includes(rest[0])) {
      throw new Error("Usage: repospace relay deploy [options]");
    }
    const { main: deploy } = await import("../scripts/deploy_relay.mjs");
    process.exitCode = await deploy(rest[0] === "deploy" ? rest.slice(1) : ["--help"]);
    return;
  }
  if (studioArgs.length === 1 && ["-h", "--help"].includes(studioArgs[0])) {
    console.log(help);
    return;
  }
  if (!isSupportedNodeVersion()) throw new Error("RepoSpace requires Node 22.18+ (22.x), 24.x or 26.x.");
  const platform = await checkPlatform();
  if (!platform.ok) throw new Error(platform.error);
  if (command === "bridge") return runBridge(rest);
  if (command && command !== "studio" && !command.startsWith("-")) throw new Error("Unknown command. See repospace --help.");
  const { runStudioCli } = await import("../dist/cli/studioServer.js");
  await runStudioCli(studioArgs, loadEnv);
}

main(process.argv.slice(2)).catch(error => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
