# RepoSpace — Let Web AI Drive Your Local Coding Workflow.

**English** · [简体中文](README.zh-CN.md)

**Let Gemini and ChatGPT read local projects directly, and call Codex, Claude Code, and Antigravity to write code, run tests, and complete tasks. Authorized per project, read-only by default, with local approval for sensitive actions.**

> **Scope & permission note**: New projects start in **Strict Read-Only** with no write or command access. Local agents (Codex, Claude Code, Antigravity) must be **installed separately, configured per project, and explicitly enabled** via **Sandbox + Local Agent Handoff**. Permissions differ by mode: Docker Sandbox runs commands on a filtered, offline copy; Agent Handoff supports local approval for sensitive actions (subject to Studio policy and each agent's own rules — not every action prompts); Direct Workspace Edit writes directly without per-edit confirmation. RepoSpace never exposes a general-purpose host shell or desktop GUI remote control.

- **Try it now:** Run `npx repospace@0.5.1` in a trusted empty folder, then click **Try Isolated Sample** (`试用隔离示例`). No clone or build required.
- **[Beginner guide (简体中文)](docs/getting-started.zh-CN.md)** · **[Agent-assisted setup (AGENT_SETUP.md)](docs/AGENT_SETUP.md)** · **[Quick start](#quick-start)** · **[Architecture](#architecture)** · **[Security boundaries](#what-leaves-your-machine)**

![A web AI asks where the app starts. RepoSpace checks access locally, returns allowed code and blocks .env.](docs/assets/repospace-en.svg)

## Connect multiple projects through one MCP address

Run `npm run up` from this branch to open the shared workspace. The same dashboard handles one folder or many. The screenshots below show the older npm 0.5.1 release.

1. Add local folders under Projects. New entries stay private until enabled. Select access channels and permissions individually or apply a preset in bulk.
2. Choose Public MCP or Browser Extension in Quick Connect. All channels start disabled. Start the workspace and connect each client once. Public clients share one Worker URL and authorize individually with OAuth.
3. Call `list_projects` first. Pass the returned ID as `project` on every project tool call. Tasks, approvals, audit logs and direct edit history stay scoped to their project.

Adding access rotates affected local credentials or requires a new OAuth authorization. Keep the Studio process running. Existing standalone bridges remain available under Advanced. See the [workspace guide in Chinese](docs/workspace.zh-CN.md).

## Verify in 3 steps (loopback-only, no Docker required)

<table>
  <tr>
    <td width="33.3%" valign="top">
      <strong>01 · Start Studio &amp; pick an isolated sample</strong><br><br>
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/steps/step1-studio-dark.webp" />
        <source media="(prefers-color-scheme: light)" srcset="docs/assets/steps/step1-studio-light.webp" />
        <img src="docs/assets/steps/step1-studio-dark.webp" width="100%" alt="Step 1: Empty Studio welcome screen with Add Project and Try Sample Project buttons, defaulting to Strict Read-Only" />
      </picture><br>
      <sub>Studio starts empty without sharing any folder implicitly. Click <strong>Try Sample Project</strong> to create an isolated copy in <strong>Strict Read-Only + 127.0.0.1 loopback</strong>.</sub>
    </td>
    <td width="33.3%" valign="top">
      <strong>02 · Connect your client (masked by default)</strong><br><br>
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/steps/step2-connect-dark.webp" />
        <source media="(prefers-color-scheme: light)" srcset="docs/assets/steps/step2-connect-light.webp" />
        <img src="docs/assets/steps/step2-connect-dark.webp" width="100%" alt="Step 2: Studio Quick Connect showing 6 read-only tools, masked Bearer token with copy protection, and 0600 config export" />
      </picture><br>
      <sub><strong>Shortest path</strong>: Local MCP (Codex / Claude Code / Cursor). For Gemini Web without DevMode, write the <code>0600</code> config first and launch the local <code>3006</code> proxy.</sub>
    </td>
    <td width="33.3%" valign="top">
      <strong>03 · Verify live edits &amp; .env blocking</strong><br><br>
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/steps/step3-verify-dark.webp" />
        <source media="(prefers-color-scheme: light)" srcset="docs/assets/steps/step3-verify-light.webp" />
        <img src="docs/assets/steps/step3-verify-dark.webp" width="100%" alt="Step 3: Live verification showing read_file reading note.txt before and after a local edit without restart, and blocking .env with POLICY_DENIED" />
      </picture><br>
      <sub>Save an edit to <code>note.txt</code> and read the new bytes immediately; confirm <code>.env</code> fails with <code>POLICY_DENIED</code>, then click <strong>Stop</strong> anytime.</sub>
    </td>
  </tr>
</table>

## Quick start

Requires Node.js **22.18+ (22.x), 24.x, or 26.x** and npm.

### Start Studio with npx

Open a terminal in a trusted empty folder and run the [published npm package](https://www.npmjs.com/package/repospace/v/0.5.1):

```bash
npx repospace@0.5.1
```

Keep the terminal open. Studio opens in your browser (default `http://127.0.0.1:8766`). No folder is shared until you select one. Keep the one-time sign-in link and Access Token private.

- **Check your setup without starting Studio:** `npx repospace@0.5.1 doctor --json`
- **If your registry mirror can't find this version:** `npx --registry=https://registry.npmjs.org/ repospace@0.5.1`
- **Run from source:** Clone or download this repository and run `npm run up` at its root. The first launch installs dependencies and builds Studio.

### Optional: Ask an agent to check your setup

From a checkout of this repository, give this prompt to Claude Code, Codex, or Gemini CLI. It follows [docs/AGENT_SETUP.md](docs/AGENT_SETUP.md) to run read-only checks only — no `curl | bash`, no reading tokens or private state files:

```text
Read docs/AGENT_SETUP.md and follow its safety rules to verify Node.js and RepoSpace readiness on this machine. Do not read any token or state files, do not print secrets, and do not modify client configs automatically; report the exact command I should run in my own terminal.
```

### Choose a connection mode

**Public MCP is available in this source checkout.** Run `npm run up` here and [deploy or update your Worker Relay](docs/13-worker-relay.md#deploying-the-worker). The published npm 0.5.1 package still uses the previous client presets.

| Mode | Clients | How to connect |
| --- | --- | --- |
| **Public** · remote MCP | Gemini, ChatGPT, Claude, Devin, Windsurf (via a local proxy) and other compatible clients | Confirm your Worker origin and pair the workspace. Copy [one HTTPS workspace URL](docs/13-worker-relay.md#public-mcp) into each client. Approve or revoke each OAuth grant separately. |
| **Extension** · local proxy | Gemini Web / AI Studio via a browser extension | Review the third-party extension permissions, write the configuration and start the local proxy. See the [illustrated guide in Chinese](docs/getting-started.zh-CN.md). |

For offline clients or debugging, enable Local MCP in Workspace Settings → Advanced. Use `REPOSPACE_WORKSPACE_TOKEN` for a shared workspace or `REPOSPACE_MCP_TOKEN_<port>` for a standalone bridge. Local agent handoff works independently.

Public starts read-only. The URL alone grants no access. Clients share the project's permission policy, so review active grants before changing it. A workspace can enable all three channels at once. Use Advanced on a project for a standalone port, separate credentials or existing settings.

After verifying two reads + `.env` denial on the isolated sample, try this prompt on your own repository:

> Where does this app start? Find the entry point and the first function it calls. Include file paths and line numbers.

<details>
<summary>Other launch options, CLI auto-discovery, advanced CLI tunnels and Worker Relay deployment</summary>

- **Platform launchers (source checkout)**: Run `./start.sh` on macOS/Linux (or double-click `start.command` on macOS Finder), or double-click `start.cmd` / run `.\start.ps1` on Windows. Launching again while Studio is already running automatically mints a fresh one-time sign-in link and opens it in your browser without spawning a duplicate server. Use `--restart` to reload Studio after updates (running project bridges stay active), `--stop` to stop Studio cleanly, or `npm run up -- --port 8768 --no-open` for a custom port.
- **Read-only diagnostics & secret-free Studio output** (`--no-secrets` suppresses terminal credentials and disables auto sign-in when paired with `--no-open`; when passing `--env-file` through `npx`, use `npx -- repospace@0.5.1 studio --env-file <path>` so outer Node does not intercept `--env-file`):
  ```bash
  npx repospace@0.5.1 doctor --json
  npx repospace@0.5.1 studio --port 8766 --no-open --no-secrets
  ```
- **Hardened CLI management & Studio auto-discovery** (requires explicit `--project-root`, defaults to `read-only-strict`, loopback `127.0.0.1`, `--tunnel none`, rejects unknown flags; `start`/`status`/`rotate` default to redacted `token: "REDACTED"`, print plaintext only with `--show-token`, and treat `--redact` and `--show-token` as mutually exclusive; transient `_npx` paths disable `stdio` export and recommend hosted HTTP or a global install):
  ```bash
  npx repospace@0.5.1 bridge start --project-root /path/to/project
  npx repospace@0.5.1 bridge status --project-root /path/to/project
  npx repospace@0.5.1 bridge stop --project-root /path/to/project
  ```
  - **Studio auto-discovery**: Projects started via CLI under the default user state directory automatically appear in Studio (tagged `CLI`) with live status, copyable endpoints, audit/approvals, stop/remove, read-only configuration, and explicit conversion to Studio's three modes. If a Studio project already exists for that directory, Studio displays the live CLI parameters temporarily and restores the untouched saved Studio configuration once the CLI bridge stops.
  - **Advanced CLI-only transports & isolation**: External reverse proxies (`--tunnel external --public-base-url <https-url>`), Cloudflare Quick Tunnel (`--tunnel cloudflare`), remote static Bearer Worker Relay (`--tunnel worker-relay --relay-auth-mode bearer`), and custom execution flags (`--exec-mode`, `--allowed-commands`, `--config`) remain fully supported via the CLI (see [docs/11-linux-server-tunnel.md](docs/11-linux-server-tunnel.md)). Pass `--state-dir <path>` or set `REPOSPACE_STATE_DIR` to run an isolated CLI bridge without registering it in Studio.
- **Stable public URL (Worker Relay)**. Open Studio's Cloudflare deployment guide and launch the terminal on Windows or copy the command. Press Enter at the address menu for `workers.dev` or select **2** to attach a custom domain. Packages built from this branch support `npx repospace relay deploy`. The published 0.5.1 release lacks this command. See the [Worker Relay guide](docs/13-worker-relay.md) and [Linux deployment](docs/11-linux-server-tunnel.md).

</details>

## Advanced recording: Gemini Custom Apps (DevMode + Worker Relay)

Want to see extension-free `@` invocation from Gemini Web over a self-hosted Worker Relay? Watch the 58-second live recording below.

> **Prerequisites**: This recording uses **Gemini Custom Apps / DevMode + self-hosted Cloudflare Worker Relay + OAuth 2.1** in Strict Read-Only mode (no Docker). Google currently enforces eligibility requirements (such as US region, 18+, personal account, activity history, and English) for Gemini custom apps, and this route requires deploying your own Worker. Otherwise use the **Local MCP** or **Chrome extension** route above.

The button says refresh every **2 seconds** while a local uncommitted edit changed the timer to **3.7 seconds**. Gemini spots the mismatch in one `read_files` call, confirmed by two consecutive timestamps on the page.

[![Gemini reads the uncommitted change and compares the 2-second label with the 3.7-second timer. Click to download the 58-second recording.](docs/assets/gemini-devmode.gif)](https://github.com/Zxyy-mo/RepoSpace/releases/download/v0.4.0/gemini-devmode.mp4)

- [Download 0:58 recording (1080p, Mandarin narration + bilingual captions)](https://github.com/Zxyy-mo/RepoSpace/releases/download/v0.4.0/gemini-devmode.mp4) · [Download 1:41 setup & demo (6 chapters)](https://github.com/Zxyy-mo/RepoSpace/releases/download/v0.4.0/gemini-devmode-full.mp4) · [Download Studio & Codex CLI walkthrough (1:00)](https://github.com/Zxyy-mo/RepoSpace/releases/download/v0.4.0/walkthrough.mp4) · [All v0.4.0 assets & SHA-256](https://github.com/Zxyy-mo/RepoSpace/releases/tag/v0.4.0)
- Want to reproduce it locally? [Try it with two files](docs/architecture.md#reproduce-the-demo).

## Choose project permissions (isolated per project)

| Mode | Use it to | What happens on your machine |
| --- | --- | --- |
| **Strict Read-Only** (default) | Explore code, trace bugs and explain behavior | Bounded reads, search and status only; forces secret-path denial; disables commands, agent handoff, host MCP gateway and Studio audit logs (inspect calls in the client tool card). |
| **Read-Only + Docker Sandbox** | Inspect redacted audit logs or run tests on a copy | Redacted audit logging is on by default. Commands run on a [filtered, offline-by-default copy](docs/03-architecture.md#sandbox-layer) and cannot write back to the project. Only commands require Docker. |
| **Sandbox + Local Agent Handoff** | Delegate implementation to a local agent | **The local agent can modify files.** Approval prompts depend on [Studio settings](docs/17-studio-agent-worker.md) and the agent's own rules. |
| **Direct Workspace Edit** | Let an authorized client edit files directly | **Writes directly to your project without per-edit confirmation.** Supports version checks and undo. Windows uses a local NTFS folder without Python. macOS and Linux require Python 3. Shared workspaces can also grant access to specific agents. Standalone direct edit mode disables agent handoff and the host MCP gateway. |

<details>
<summary>Local agents, Skills, host MCP gateway and multi-project export</summary>

- **Multi-project export**: Uses explicit per-project selection, rejects empty lists, and limits extension export by default to running **Strict Read-Only** static-Bearer projects (excluding direct-edit or handoff projects).
- **Agent handoff**: Connects to a local worker over ACP. `agy` supports ACP directly; Claude Code requires `claude-agent-acp` and Codex requires `codex-acp`. [Adapter setup](docs/17-studio-agent-worker.md#set-up-a-project) · [Codex queue](docs/10-codex-handoff.md)
- **Document Skills**: Return bounded `SKILL.md` text only and never execute scripts.
- **Host MCP gateway**: Exposes only explicitly allowlisted tools; those processes run directly on your host. Review [examples/extensions.example.json](examples/extensions.example.json) and [SECURITY.md](SECURITY.md) first.

</details>

## Architecture

Each project runs its own MCP server process and credential. Local clients connect over `127.0.0.1`, while web AI connects through a local extension proxy or a self-hosted Worker Relay. In every route, the local project server enforces path and permission checks.

[![Local clients and the optional Worker Relay reach the project server. Studio manages permissions for file reads, Docker, direct edits and local agents.](docs/assets/architecture-en.svg)](docs/assets/architecture-en.svg)

[Full-size diagram](docs/assets/architecture-en.svg) · [Follow a file request](docs/architecture.md#follow-a-file-request) · [Excalidraw source](docs/assets/architecture-en.excalidraw)

## What leaves your machine?

RepoSpace aims for a **verifiable least-privilege boundary**, not unrealistic promises that code never leaves your computer:

- **What leaves**: RepoSpace reads files on demand without uploading the entire repository upfront, but **your cloud AI provider can see the code snippets, search results and tool output returned to it**. If you enable a tunnel or Worker Relay, requests and responses also traverse that relay.
- **What is enforced by default**:
  - No general-purpose host shell and no desktop screenshot / GUI automation / AppleScript control.
  - File reads stay strictly inside the authorized directory and block sensitive paths such as `.env`, `.ssh`, and `.aws` by default (with fixed-drive/reparse-point checks on Windows and symlink containment on POSIX).
  - Studio binds strictly to `127.0.0.1` loopback and must never be tunneled; note that Studio itself administers all projects you register in it.
  - **Ordinary source files can still contain hardcoded secrets** — audit the folder before sharing, and remember that Agent Handoff and Direct Workspace Edit can modify local files when explicitly enabled.

Further reading: [Security](SECURITY.md) · [Threat model](docs/06-threat-model.md) · [Architecture](docs/architecture.md) · [User guide in Chinese](docs/12-中文使用指南.md) · [40-second replay](https://github.com/Zxyy-mo/RepoSpace/releases/download/v0.4.0/demo.mp4) · [Build and test](docs/15-dependency-governance.md) · [Third-party projects](SOURCES.md) · [Apache-2.0 license](LICENSE)
