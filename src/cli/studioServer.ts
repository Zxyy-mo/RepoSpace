import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { commandExists } from "../control/bridgeController.js";
import {
  findFallbackStudioPort,
  isLoopbackPortFree,
  isSafeLoopbackStudioUrl,
  listStudioInstanceStates,
  readStudioInstanceState,
  removeStudioInstanceState,
  requestLiveStudioShutdown,
  requestLiveStudioTicket,
  studioInstanceStateDir,
  waitForLoopbackPortFree,
  type LiveStudioAttachResult,
  type StudioInstanceState
} from "../studio/instanceState.js";
import { StudioProjectRegistry } from "../studio/projectRegistry.js";
import { ensureWindowsStudioDirectory } from "../utils/windowsFiles.js";
import {
  DEFAULT_STUDIO_PORT,
  STUDIO_LOGIN_TICKET_TTL_MS,
  startStudioServer,
  type StudioServerOptions
} from "../studio/studioServer.js";
import { REPOSPACE_VERSION } from "../version.js";

export type BrowserOpenResult =
  | { status: "opened" }
  | { status: "skipped-flag" }
  | { status: "skipped-ssh"; sshHint: string }
  | { status: "skipped-headless" }
  | { status: "rejected-url" };

export type StudioCliRuntimeOptions = {
  instanceStateDir?: string | false;
  buildFingerprint?: string;
  fromLauncher?: boolean;
  openBrowser?: (url: string, port: number) => BrowserOpenResult;
  onAction?: (action: "started" | "reopened" | "stopped") => void;
  onExit?: (code: number) => void;
};

type CliStyle = {
  color: boolean;
  unicode: boolean;
  accent: (text: string) => string;
  dim: (text: string) => string;
  bold: (text: string) => string;
  ok: (text: string) => string;
  warn: (text: string) => string;
};

function createCliStyle(): CliStyle {
  const isTty = Boolean(process.stdout.isTTY);
  const noColor = "NO_COLOR" in process.env && process.env.NO_COLOR !== "";
  const forceColor = "FORCE_COLOR" in process.env && process.env.FORCE_COLOR !== "0";
  const color = !noColor && (forceColor || isTty);
  const unicode =
    process.platform !== "win32" ||
    Boolean(process.env.WT_SESSION || process.env.TERM_PROGRAM || process.env.ConEmuPID || isTty);
  const wrap = (open: string, text: string) => (color ? `\x1b[${open}m${text}\x1b[0m` : text);
  return {
    color,
    unicode,
    accent: (text) => wrap("36", text),
    dim: (text) => wrap("2", text),
    bold: (text) => wrap("1", text),
    ok: (text) => wrap("32", text),
    warn: (text) => wrap("33", text)
  };
}

async function discoverLiveStudio(options: {
  requestedPort: number;
  explicitPort: boolean;
  stateDir: string | undefined;
  mintTicket: boolean;
}): Promise<{
  attached?: LiveStudioAttachResult;
  staleStates: StudioInstanceState[];
}> {
  const staleStates: StudioInstanceState[] = [];
  if (!options.stateDir || options.requestedPort === 0) {
    return { staleStates };
  }

  const candidates = options.explicitPort
    ? [await readStudioInstanceState(options.requestedPort, options.stateDir)].filter(
        (item): item is StudioInstanceState => Boolean(item)
      )
    : await listStudioInstanceStates(options.stateDir, options.requestedPort);

  for (const state of candidates) {
    const attached = await requestLiveStudioTicket(state, { mintTicket: options.mintTicket });
    if (attached) {
      return { attached, staleStates };
    }
    staleStates.push(state);
  }
  return { staleStates };
}

async function cleanupStaleStates(staleStates: StudioInstanceState[], stateDir: string | undefined): Promise<void> {
  if (!stateDir) return;
  for (const stale of staleStates) {
    const portFree = await isLoopbackPortFree(stale.port);
    if (portFree) {
      await removeStudioInstanceState(stale.port, stale.instanceId, stateDir).catch(() => undefined);
    }
  }
}

async function collectRegisteredProjectPorts(): Promise<number[]> {
  try {
    const projects = await new StudioProjectRegistry().list();
    return projects.map((project) => project.port);
  } catch {
    return [];
  }
}

function formatHelp(): string {
  return [
    "repospace studio [options]",
    "  --port <port>                  Studio port (default 8766, loopback only)",
    "  --project-root <dir>           Register a project explicitly (default: no project added)",
    "  --no-open                      Do not automatically open the browser",
    "  --no-secrets                   Hide the sign-in URL and access token from stdout",
    "  --restart                      Restart a running Studio instance (project bridges stay active)",
    "  --stop                         Stop a running Studio instance and exit",
    "  --new-instance                 Start a separate Studio instance instead of reopening an existing one",
    "  --env-file <path>              Private environment file (default ~/.repospace/studio.env)",
    "  -h, --help                     Show help"
  ].join("\n");
}

export async function runStudioCli(
  args: string[],
  loadEnv?: (file?: string) => Promise<void>,
  cliOptions?: StudioCliRuntimeOptions
): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      port: { type: "string" },
      "project-root": { type: "string" },
      "no-open": { type: "boolean" },
      "no-secrets": { type: "boolean" },
      restart: { type: "boolean" },
      stop: { type: "boolean" },
      "new-instance": { type: "boolean" },
      ...(loadEnv && { "env-file": { type: "string" as const } }),
      help: { type: "boolean", short: "h" }
    }
  });
  if (values.help) {
    console.log(formatHelp());
    return;
  }
  if (values.stop && (values.restart || values["new-instance"])) {
    throw new Error("--stop cannot be combined with --restart or --new-instance.");
  }
  if (values.restart && values["new-instance"]) {
    throw new Error("--restart and --new-instance cannot be combined.");
  }

  const explicitPort = values.port !== undefined;
  const requestedPort = Number(values.port ?? DEFAULT_STUDIO_PORT);
  if (!Number.isInteger(requestedPort) || requestedPort < 0 || requestedPort > 65535 || (explicitPort && !/^\d+$/.test(values.port!))) {
    throw new Error("--port requires an integer between 0 and 65535.");
  }
  const projectRoot = values["project-root"];
  if (projectRoot !== undefined && !projectRoot.trim()) throw new Error("--project-root requires a directory.");
  const file = values["env-file"];
  if (file !== undefined && (typeof file !== "string" || !file.trim())) throw new Error("--env-file requires a path.");
  if (process.platform === "win32" && !process.env.VITEST && !values.stop) ensureWindowsStudioDirectory();
  await loadEnv?.(file);

  const style = createCliStyle();
  const hideSecrets = Boolean(values["no-secrets"]);
  const noOpen = Boolean(values["no-open"]);
  const openFn = cliOptions?.openBrowser ?? openBrowserBestEffort;
  const resolvedStateDir =
    cliOptions?.instanceStateDir === false
      ? undefined
      : typeof cliOptions?.instanceStateDir === "string"
        ? cliOptions.instanceStateDir
        : process.env.VITEST
          ? undefined
          : studioInstanceStateDir();

  // Probe for an already-running Studio instance unless starting ephemeral (--port 0) or --new-instance.
  let targetPort = requestedPort;
  let restartedPid: number | undefined;
  if (resolvedStateDir && requestedPort !== 0 && !values["new-instance"]) {
    const shouldMintTicket = !values.stop && !values.restart && !(hideSecrets && noOpen);
    const { attached, staleStates } = await discoverLiveStudio({
      requestedPort,
      explicitPort,
      stateDir: resolvedStateDir,
      mintTicket: shouldMintTicket
    });
    await cleanupStaleStates(staleStates, resolvedStateDir);

    if (values.stop) {
      if (!attached) {
        process.stdout.write(
          `RepoSpace Studio is not running${explicitPort ? ` on port ${requestedPort}` : ""}.\n`
        );
        return;
      }
      const stopped = await requestLiveStudioShutdown(attached.state);
      if (!stopped) {
        throw new Error(`Failed to stop running Studio on ${attached.url} (PID ${attached.pid}).`);
      }
      await waitForLoopbackPortFree(attached.port, 5000);
      await removeStudioInstanceState(attached.port, attached.state.instanceId, resolvedStateDir).catch(() => undefined);
      const check = style.unicode ? "✓" : "[ok]";
      process.stdout.write(
        `  ${style.ok(check)} Studio        stopped ${attached.url} (PID ${attached.pid}); running project bridges stay active\n`
      );
      cliOptions?.onAction?.("stopped");
      return;
    }

    if (attached && values.restart) {
      const stopped = await requestLiveStudioShutdown(attached.state);
      if (!stopped) {
        throw new Error(`Failed to restart running Studio on ${attached.url} (PID ${attached.pid}).`);
      }
      const freed = await waitForLoopbackPortFree(attached.port, 5000);
      if (!freed) {
        throw new Error(`Previous Studio on port ${attached.port} (PID ${attached.pid}) did not release the port in time.`);
      }
      await removeStudioInstanceState(attached.port, attached.state.instanceId, resolvedStateDir).catch(() => undefined);
      targetPort = attached.port;
      restartedPid = attached.pid;
    } else if (attached) {
      const openResult: BrowserOpenResult =
        noOpen || !attached.authUrl ? { status: "skipped-flag" } : openFn(attached.authUrl, attached.port);
      const staleBuild =
        Boolean(cliOptions?.buildFingerprint) &&
        Boolean(attached.buildFingerprint) &&
        cliOptions!.buildFingerprint !== attached.buildFingerprint;
      writeAttachedBanner({
        style,
        attached,
        hideSecrets,
        openResult,
        staleBuild,
        fromLauncher: Boolean(cliOptions?.fromLauncher)
      });
      cliOptions?.onAction?.("reopened");
      return;
    }
  } else if (values.stop) {
    process.stdout.write(
      `RepoSpace Studio is not running${explicitPort ? ` on port ${requestedPort}` : ""}.\n`
    );
    return;
  }

  // Handle port occupation by a non-RepoSpace process cleanly before binding.
  let fallbackFromPort: number | undefined;
  if (targetPort !== 0 && !(process.env.VITEST && !cliOptions)) {
    const free = await isLoopbackPortFree(targetPort);
    if (!free) {
      const blockedPorts = new Set<number>([targetPort, ...(await collectRegisteredProjectPorts())]);
      const suggested = await findFallbackStudioPort(blockedPorts, targetPort + 1, Math.min(65535, targetPort + 33));
      if (explicitPort) {
        const hint = suggested ? ` Stop that process or run with --port ${suggested}.` : " Stop that process or specify another --port.";
        throw new Error(`Port ${targetPort} is already in use by another process (not RepoSpace Studio).${hint}`);
      }
      if (!suggested) {
        throw new Error(`Default port ${targetPort} and fallback range (${targetPort + 1}-${targetPort + 33}) are all in use.`);
      }
      fallbackFromPort = targetPort;
      targetPort = suggested;
    }
  }

  const exitProcess = cliOptions?.onExit ?? ((code: number) => process.exit(code));
  const useMinimalTestCall = Boolean(process.env.VITEST && !cliOptions);
  const serverOptions: StudioServerOptions = useMinimalTestCall
    ? {
        port: targetPort,
        defaultProjectRoot: projectRoot
      }
    : {
        port: targetPort,
        defaultProjectRoot: projectRoot,
        ...(cliOptions?.instanceStateDir !== undefined ? { instanceStateDir: cliOptions.instanceStateDir } : {}),
        ...(cliOptions?.buildFingerprint ? { buildFingerprint: cliOptions.buildFingerprint } : {}),
        onShutdownRequested: () => {
          process.stdout.write("\nRepoSpace Studio stopped by another launcher request.\n");
          exitProcess(0);
        }
      };

  let running;
  try {
    running = await startStudioServer(serverOptions);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "EADDRINUSE") {
      throw new Error(
        `Port ${targetPort} is already in use. Re-run with --port ${targetPort + 2} or stop the process using port ${targetPort}.`
      );
    }
    throw error;
  }

  const openResult: BrowserOpenResult = noOpen ? { status: "skipped-flag" } : openFn(running.authUrl, running.port);
  writeStartedBanner({
    style,
    url: running.url,
    authUrl: running.authUrl,
    bootstrapToken: running.bootstrapToken,
    projectRoot,
    hideSecrets,
    openResult,
    restartedPid,
    fallbackFromPort,
    fromLauncher: Boolean(cliOptions?.fromLauncher)
  });
  cliOptions?.onAction?.("started");

  let shuttingDown = false;
  const shutdown = (): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    void running.close().finally(() => {
      exitProcess(0);
    });
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

function writeStartedBanner(input: {
  style: CliStyle;
  url: string;
  authUrl: string;
  bootstrapToken: string;
  projectRoot?: string;
  hideSecrets: boolean;
  openResult: BrowserOpenResult;
  restartedPid?: number;
  fallbackFromPort?: number;
  fromLauncher: boolean;
}): void {
  const { style, url, authUrl, bootstrapToken, projectRoot, hideSecrets, openResult, restartedPid, fallbackFromPort, fromLauncher } = input;
  const rule = (style.unicode ? "─" : "-").repeat(60);
  const check = style.ok(style.unicode ? "✓" : "[ok]");
  const warn = style.warn(style.unicode ? "!" : "[!]");

  const lines: string[] = [];
  if (!fromLauncher) {
    lines.push("", `${style.bold("RepoSpace — Local Setup Studio")} ${style.dim(`v${REPOSPACE_VERSION}`)}`);
  } else {
    lines.push(`  ${check} Studio        listening on ${style.accent(url)}`);
  }
  if (restartedPid) {
    lines.push(`  ${check} Restart       replaced previous Studio (PID ${restartedPid}); project bridges kept running`);
  }
  if (fallbackFromPort !== undefined) {
    lines.push(`  ${warn} Port          ${fallbackFromPort} is in use by another app; switched to ${url}`);
  }

  lines.push(style.dim(rule));
  if (!hideSecrets) {
    lines.push(
      `Local URL (auto sign-in): ${style.accent(authUrl)}`,
      `Access Token            : ${bootstrapToken}`,
      style.dim(`Auto sign-in link works once and expires after ${STUDIO_LOGIN_TICKET_TTL_MS / 60_000} minutes.`),
      ...(projectRoot ? [`Default Project Root    : ${projectRoot}`] : [])
    );
  }
  lines.push(
    `Direct URL              : ${url}`,
    "Security                : Bound strictly to 127.0.0.1 (never tunneled)"
  );
  if (openResult.status === "opened") {
    lines.push(style.dim("Browser                 : Opened Studio automatically"));
  } else if (openResult.status === "skipped-ssh") {
    lines.push(`SSH Port Forward        : ${openResult.sshHint}`);
  }
  lines.push(style.dim(rule), "Press Ctrl+C to stop the Studio UI server.", "");
  process.stdout.write(`${lines.join("\n")}\n`);
}

function writeAttachedBanner(input: {
  style: CliStyle;
  attached: LiveStudioAttachResult;
  hideSecrets: boolean;
  openResult: BrowserOpenResult;
  staleBuild: boolean;
  fromLauncher: boolean;
}): void {
  const { style, attached, hideSecrets, openResult, staleBuild, fromLauncher } = input;
  const rule = (style.unicode ? "─" : "-").repeat(60);
  const check = style.ok(style.unicode ? "✓" : "[ok]");
  const warn = style.warn(style.unicode ? "!" : "[!]");

  const lines: string[] = [];
  if (!fromLauncher) {
    lines.push("", `${style.bold("RepoSpace — Local Setup Studio")} ${style.dim(`v${attached.version}`)}`);
  }
  lines.push(
    `  ${check} Studio        already running on ${style.accent(attached.url)} (PID ${attached.pid})`,
    style.dim(rule)
  );
  if (!hideSecrets && attached.authUrl) {
    const minutes = Math.round((attached.expiresInMs ?? STUDIO_LOGIN_TICKET_TTL_MS) / 60_000);
    lines.push(
      `Local URL (auto sign-in): ${style.accent(attached.authUrl)}`,
      style.dim(`Fresh one-time link minted (${minutes}m). Existing Studio process left running.`)
    );
  }
  lines.push(
    `Direct URL              : ${attached.url}`,
    "Security                : Bound strictly to 127.0.0.1 (never tunneled)"
  );
  if (openResult.status === "opened") {
    lines.push(style.dim("Browser                 : Opened Studio in your browser"));
  } else if (openResult.status === "skipped-ssh") {
    lines.push(`SSH Port Forward        : ${openResult.sshHint}`);
  }
  if (staleBuild) {
    lines.push(`  ${warn} Notice        newer local build detected; run with --restart to reload Studio.`);
  }
  lines.push(style.dim(rule), "");
  process.stdout.write(`${lines.join("\n")}\n`);
}

export function openBrowserBestEffort(url: string, port?: number): BrowserOpenResult {
  if (!isSafeLoopbackStudioUrl(url)) {
    return { status: "rejected-url" };
  }
  if (process.platform === "linux") {
    const isWsl = Boolean(process.env.WSL_DISTRO_NAME);
    const isSsh = Boolean(process.env.SSH_CONNECTION || process.env.SSH_TTY);
    const hasGui = Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
    if (!isWsl && isSsh && !hasGui) {
      const targetPort = port ?? Number(new URL(url).port);
      return {
        status: "skipped-ssh",
        sshHint: `ssh -L ${targetPort}:127.0.0.1:${targetPort} <user>@<host>`
      };
    }
    if (!isWsl && !hasGui) {
      return { status: "skipped-headless" };
    }
    try {
      const child = isWsl
        ? commandExists("wslview")
          ? spawn("wslview", [url], { detached: true, stdio: "ignore" })
          : spawn("cmd.exe", ["/d", "/c", "start", "", url], { detached: true, stdio: "ignore" })
        : spawn("xdg-open", [url], { detached: true, stdio: "ignore" });
      child.on("error", () => undefined);
      child.unref();
      return { status: "opened" };
    } catch {
      return { status: "skipped-headless" };
    }
  }

  try {
    const child =
      process.platform === "darwin"
        ? spawn("open", [url], { detached: true, stdio: "ignore" })
        : spawn("cmd.exe", ["/d", "/c", "start", "", url], { detached: true, stdio: "ignore", windowsHide: true });
    // Missing launchers emit an async ENOENT error event outside try/catch; swallow it so Studio stays up.
    child.on("error", () => undefined);
    child.unref();
    return { status: "opened" };
  } catch {
    return { status: "skipped-headless" };
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  runStudioCli(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
