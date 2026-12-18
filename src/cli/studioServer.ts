import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { spawn } from "node:child_process";
import { DEFAULT_STUDIO_PORT, STUDIO_LOGIN_TICKET_TTL_MS, startStudioServer } from "../studio/studioServer.js";

export async function runStudioCli(args: string[], loadEnv?: (file?: string) => Promise<void>): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      port: { type: "string" },
      "project-root": { type: "string" },
      "no-open": { type: "boolean" },
      "no-secrets": { type: "boolean" },
      ...(loadEnv && { "env-file": { type: "string" as const } }),
      help: { type: "boolean", short: "h" }
    }
  });
  if (values.help) {
    console.log("repospace studio [--port <port>] [--project-root <dir>] [--no-open] [--no-secrets] [--env-file <path>]");
    return;
  }
  const port = Number(values.port ?? DEFAULT_STUDIO_PORT);
  if (!Number.isInteger(port) || port < 0 || port > 65535 || (values.port !== undefined && !/^\d+$/.test(values.port))) {
    throw new Error("--port requires an integer between 0 and 65535.");
  }
  const projectRoot = values["project-root"];
  if (projectRoot !== undefined && !projectRoot.trim()) throw new Error("--project-root requires a directory.");
  const file = values["env-file"];
  if (file !== undefined && (typeof file !== "string" || !file.trim())) throw new Error("--env-file requires a path.");
  await loadEnv?.(file);

  const running = await startStudioServer({
    port,
    defaultProjectRoot: projectRoot
  });

  process.stdout.write(
    [
      "",
      "RepoSpace — Local Setup Studio",
      "------------------------------------------------------------",
      ...(values["no-secrets"] ? [] : [
        `Local URL (auto sign-in): ${running.authUrl}`,
        `Access Token            : ${running.bootstrapToken}`,
        `Auto sign-in link works once and expires after ${STUDIO_LOGIN_TICKET_TTL_MS / 60_000} minutes.`,
        ...(projectRoot ? [`Default Project Root    : ${projectRoot}`] : [])
      ]),
      `Direct URL              : ${running.url}`,
      "Security                : Bound strictly to 127.0.0.1 (never tunneled)",
      "Press Ctrl+C to stop the Studio UI server.",
      ""
    ].join("\n")
  );

  if (!values["no-open"]) {
    openBrowserBestEffort(running.authUrl);
  }

  const shutdown = (): void => {
    void running.close().finally(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

function openBrowserBestEffort(url: string): void {
  try {
    const child =
      process.platform === "darwin"
        ? spawn("open", [url], { detached: true, stdio: "ignore" })
        : process.platform === "win32"
          ? spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore" })
          : spawn("xdg-open", [url], { detached: true, stdio: "ignore" });
    // Missing launchers (e.g. headless Linux without xdg-open) emit an async
    // ENOENT error event outside try/catch; swallow it so Studio stays up.
    child.on("error", () => undefined);
    child.unref();
  } catch {
    // Non-fatal: user can open the printed URL manually.
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  runStudioCli(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
