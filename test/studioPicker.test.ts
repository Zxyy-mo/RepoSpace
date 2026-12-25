import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildWindowsOpenFileDialogScript,
  buildWindowsRelayTerminalScript,
  isNativeFolderPickerSupported,
  isNativePickerCancelError,
  normalizePickedPath,
  startStudioServer,
  type RunningStudioServer
} from "../src/studio/studioServer.js";
import { privateFixture } from "./helpers.js";

const execFileAsync = promisify(execFile);

const tempDirs: string[] = [];
let studio: RunningStudioServer | undefined;

afterEach(async () => {
  if (studio) {
    await studio.close().catch(() => undefined);
    studio = undefined;
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe("Studio native file and directory pickers", () => {
  it("reports native folder picker support on Windows and macOS and normalizes picked paths", () => {
    expect(isNativeFolderPickerSupported("win32")).toBe(true);
    expect(isNativeFolderPickerSupported("darwin")).toBe(true);

    expect(normalizePickedPath("C:\\Users\\demo\\project\\\r\n", "win32")).toBe("C:\\Users\\demo\\project");
    expect(normalizePickedPath("D:\\项目\\测试目录\\", "win32")).toBe("D:\\项目\\测试目录");
    expect(normalizePickedPath("C:\\", "win32")).toBe("C:\\");
    expect(normalizePickedPath("/Users/demo/project/\n", "darwin")).toBe("/Users/demo/project");
    expect(normalizePickedPath("/", "darwin")).toBe("/");

    // Linux zenity/kdialog cancellation sets numeric exit code 1 on error.code without "code 1" in error.message.
    expect(isNativePickerCancelError(Object.assign(new Error("Command failed: zenity --file-selection"), { code: 1 }), "linux")).toBe(true);
    expect(isNativePickerCancelError(Object.assign(new Error("Command failed: kdialog --getopenfilename"), { code: 1 }), "linux")).toBe(true);
    expect(isNativePickerCancelError(Object.assign(new Error("Command failed: zenity"), { code: 255 }), "linux")).toBe(false);
    expect(isNativePickerCancelError(Object.assign(new Error("spawn zenity ENOENT"), { code: "ENOENT" }), "linux")).toBe(false);
    expect(isNativePickerCancelError(new Error("execution error: User canceled. (-128)"), "darwin")).toBe(true);
  });

  it("exposes platform and nativeFolderPickerSupported and gates /api/fs/pick-* behind Studio auth", async () => {
    const projectDir = await privateFixture("repospace-picker-");
    tempDirs.push(projectDir);

    studio = await startStudioServer({
      port: 0,
      defaultProjectRoot: projectDir,
      bootstrapToken: "picker-test-token"
    });

    const unauthDir = await fetch(`${studio.url}/api/fs/pick-directory`, {
      method: "POST",
      headers: { "X-Studio-Request": "1" }
    });
    expect(unauthDir.status).toBe(401);

    const unauthFile = await fetch(`${studio.url}/api/fs/pick-file`, {
      method: "POST",
      headers: { "X-Studio-Request": "1" }
    });
    expect(unauthFile.status).toBe(401);

    const headers = { Authorization: `Bearer ${studio.bootstrapToken}` };
    const session = (await (await fetch(`${studio.url}/api/session`, { headers })).json()) as {
      platform?: string;
      relayDeployCommand?: string;
    };
    expect(session.platform).toBe(process.platform);
    expect(session.relayDeployCommand).toMatch(/repospace\.mjs' relay deploy$/);
    expect(await (await fetch(studio.url + "/api/session")).json()).not.toHaveProperty("relayDeployCommand");
    const terminal = studio.url + "/api/relay/deploy-terminal";
    const post = { method: "POST", body: JSON.stringify({ desktopOAuth: true, command: "unexpected" }) };
    expect((await fetch(terminal, { ...post, headers })).status).toBe(403);
    expect((await fetch(terminal, { ...post, headers: { "X-Studio-Request": "1" } })).status).toBe(401);
    expect((await fetch(terminal, { ...post, headers: { ...headers, "X-Studio-Request": "1" } })).status).toBe(400);

    const listed = (await (await fetch(`${studio.url}/api/projects`, { headers })).json()) as {
      nativeFolderPickerSupported: boolean;
    };
    expect(listed.nativeFolderPickerSupported).toBe(isNativeFolderPickerSupported(process.platform));
  });

  it.runIf(process.platform === "win32")("returns the selected shell folder verbatim and nothing on cancel", async () => {
    const parent = await privateFixture("repospace-picker-");
    tempDirs.push(parent);
    const child = path.join(parent, "测试项目 Demo");
    await fs.mkdir(child);

    // Keep the real Explorer options and IShellItem conversion. Substitute the modal
    // UI calls so this runs unattended, without opening a window even on fallback.
    const [picker] = buildWindowsOpenFileDialogScript("directory").split("$unm =");
    const probe = picker
      .replace("$browser = New-Object System.Windows.Forms.FolderBrowserDialog", "throw 'Explorer picker unavailable'")
      .replace("$hr = $dialog.GetMethod('Show').Invoke($dlg, @($owner.Handle))", `
        [void]$dialog.GetMethod('GetOptions').Invoke($dlg, $options)
        if (-not ($options[0] -band $fos::FOS_PICKFOLDERS)) { throw 'Missing folder mode' }
        $hr = if ($env:PICKED_FOLDER) { 0 } else { -2147023673 }`)
      .replace("[void]$dialog.GetMethod('GetResult').Invoke($dlg, $result)",
        "$result[0] = [System.Windows.Forms.FileDialog].GetMethod('GetShellItemForPath', $bf).Invoke($null, @($env:PICKED_FOLDER))");
    expect(probe).not.toContain("GetMethod('Show')");
    expect(probe).not.toContain("New-Object System.Windows.Forms.FolderBrowserDialog");
    const script = `$ErrorActionPreference = 'Stop'
${probe}
$picked = Show-StudioPicker $null
if ($picked) { [Console]::Out.Write($picked) }`;
    for (const folder of [child, parent, ""]) {
      const { stdout } = await execFileAsync("powershell.exe", ["-NoProfile", "-NonInteractive", "-STA", "-Command", script], {
        env: { ...process.env, PICKED_FOLDER: folder },
        windowsHide: true, encoding: "utf8", timeout: 10000
      });
      expect(stdout).toBe(folder);
    }
  }, 35000);

  it("builds valid foreground-promoted Windows PowerShell dialog scripts for directory and file picking", async () => {
    const dirScript = buildWindowsOpenFileDialogScript("directory");
    const fileScript = buildWindowsOpenFileDialogScript("file");

    for (const script of [dirScript, fileScript]) {
      expect(script).toContain("$owner.Opacity = 0");
      expect(script).toContain("$owner.TopMost = $true");
      expect(script).toContain("$owner.Add_Shown({");
      expect(script).toContain("SetWindowPos");
      expect(script).toContain("SetForegroundWindow");
      expect(script).toContain("Screen]::FromPoint");
      expect(script).toContain("[void]$owner.ShowDialog()");
    }
    expect(dirScript).toContain("FOS_PICKFOLDERS");
    expect(dirScript).toContain("FOS_FORCEFILESYSTEM");
    expect(dirScript).toContain("SIGDN_FILESYSPATH");
    expect(dirScript).toContain("0x800704C7");
    expect(dirScript).not.toContain("System.Windows.Forms.OpenFileDialog");
    expect(dirScript).not.toContain("__repospace_folder__");
    expect(dirScript).not.toContain("Split-Path");
    expect(fileScript).toContain("System.Windows.Forms.OpenFileDialog");
    expect(fileScript).toContain("$dlg.CheckFileExists = $true");
    expect(fileScript).not.toContain("FOS_PICKFOLDERS");
    expect(buildWindowsRelayTerminalScript(false)).not.toContain("--desktop-oauth");
    expect(buildWindowsRelayTerminalScript(true)).toContain("--desktop-oauth");

    if (process.platform === "win32") {
      const checkDir = await privateFixture("repospace-ps-parse-");
      tempDirs.push(checkDir);
      for (const [name, script] of [
        ["dir.ps1", dirScript],
        ["relay.ps1", buildWindowsRelayTerminalScript(true)],
        ["file.ps1", fileScript]
      ] as const) {
        const scriptPath = path.join(checkDir, name);
        await fs.writeFile(scriptPath, `\uFEFF${script}`, "utf8");
        const { stdout } = await execFileAsync(
          "powershell.exe",
          [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            `$t = $null; $e = $null; [void][System.Management.Automation.Language.Parser]::ParseFile('${scriptPath.replace(/'/g, "''")}', [ref]$t, [ref]$e); if ($e.Count -gt 0) { $e | ForEach-Object { [Console]::Error.WriteLine($_.Message) }; exit 1 }; [Console]::Out.Write('OK')`
          ],
          { windowsHide: true, encoding: "utf8", timeout: 10000 }
        );
        expect(stdout.trim()).toBe("OK");
      }
    }
  });
});
