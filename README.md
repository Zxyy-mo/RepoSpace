# RepoSpace · Per-Project Local Code Search MCP Server

**English** · [简体中文](README.zh-CN.md)

**A scoped, read-only-by-default local MCP server for code search.** Let local MCP clients or web AI (Gemini, ChatGPT) search and read specific local folders — including uncommitted changes you just saved — with no general-purpose host shell, no desktop GUI control, and an optional offline Docker sandbox.

- **Focused by design**: Instead of a global remote-control suite, each project runs in its own isolated server with its own port, credential, and permission tier. On first run you can verify live reads, secret-path denial, and instant stop.
- **[Beginner guide (简体中文)](docs/getting-started.zh-CN.md)** · **[Agent-assisted setup (AGENT_SETUP.md)](docs/AGENT_SETUP.md)** · **[Quick start](#quick-start)** · **[Architecture](#architecture)** · **[Security boundaries](#what-leaves-your-machine)**

![A web AI asks where the app starts. RepoSpace checks access locally, returns allowed code and blocks .env.](docs/assets/repospace-en.svg)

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

### Option A · Launch from source (recommended today)

Clone or download this repository, then run from the RepoSpace root:

```bash
npm run up
```

The first launch installs dependencies, builds the backend and Studio UI, and opens local Studio (default `http://127.0.0.1:8766`). Keep the one-time sign-in link and Access Token private to your own machine.

> **Prebuilt `npx repospace` CLI ready for npm**: The repository ships a standalone runtime CLI entrypoint (`bin/repospace.mjs`), read-only `doctor` diagnostics, hardened CLI defaults, and prebuilt `npm pack` packaging. Once published to npm, you can launch a pinned version directly via `npx repospace@<version>` from a trusted empty directory without cloning or compiling.

### Option B · Safe Agent-assisted preflight (zero secrets in chat)

Give this prompt to Claude Code, Codex, or Gemini CLI. It follows [docs/AGENT_SETUP.md](docs/AGENT_SETUP.md) to run read-only checks only — no `curl | bash`, no reading tokens or private state files:

```text
Read docs/AGENT_SETUP.md and follow its safety rules to verify Node.js and RepoSpace readiness on this machine. Do not read any token or state files, do not print secrets, and do not modify client configs automatically; report the exact command I should run in my own terminal.
```

### Choose your client route

| If you use | Choose in Studio | Verification & notes |
| --- | --- | --- |
| **Local MCP client** (Codex, Claude Code, Cursor) | **Shortest verification path.** Choose **Local MCP Client (`local-cli`)**, which defaults to loopback `127.0.0.1` with no Agent Handoff needed. | Click **Reveal secrets** before copying tokens or snippets, export `REPOSPACE_MCP_TOKEN_<port>`, and update it after restart or token rotation. |
| **Gemini Web / AI Studio** (local-only, no DevMode required) | Choose **Gemini Web / AI Studio (via MCP-SuperAssistant)** + loopback `127.0.0.1`. | Review the third-party Chrome extension permissions first; click **Write config file** before copying the `2B` proxy command; insert **MCP Instructions** in new chats and click **Run** manually. See the [illustrated guide (简体中文)](docs/getting-started.zh-CN.md). |
| **Gemini Custom Apps / DevMode** (no extension) | Choose **Gemini DevMode / Connected Apps** + [self-hosted Worker Relay](docs/13-worker-relay.md#deploying-the-worker) (OAuth 2.1). | Subject to Google's account/region/language eligibility and requires deploying your own Cloudflare Worker from the source repository. |
| **ChatGPT or another remote Streamable HTTP MCP client** | Choose **ChatGPT / Remote Streamable HTTP MCP** with Worker Relay, Quick Tunnel, or your own reverse proxy. | Verify that your client plan supports remote MCP and the selected auth method. |

After verifying two reads + `.env` denial on the isolated sample, try this prompt on your own repository:

> Where does this app start? Find the entry point and the first function it calls. Include file paths and line numbers.

<details>
<summary>Other launch options, hardened CLI defaults and Worker Relay deployment</summary>

- **Platform launchers**: Run `sh start.sh` on macOS/Linux, or double-click `start.cmd` / run `.\start.ps1` on Windows. Custom port without auto-opening browser: `npm run up -- --port 8768 --no-open`.
- **Read-only diagnostics & secret-free Studio output** (`--no-secrets` suppresses terminal credentials and disables auto sign-in when paired with `--no-open`; when passing `--env-file` through `npx`, use `npx -- repospace@<version> studio --env-file <path>` so outer Node does not intercept `--env-file`):
  ```bash
  node bin/repospace.mjs doctor --json
  node bin/repospace.mjs studio --port 8766 --no-open --no-secrets
  ```
- **Hardened CLI management** (requires explicit `--project-root`, defaults to `read-only-strict`, loopback `127.0.0.1`, `--tunnel none`, rejects unknown flags; `start`/`status`/`rotate` default to redacted `token: "REDACTED"`, print plaintext only with `--show-token`, and treat `--redact` and `--show-token` as mutually exclusive; transient `_npx` paths disable `stdio` export and recommend hosted HTTP or a global install):
  ```bash
  node bin/repospace.mjs bridge start --project-root /path/to/project
  node bin/repospace.mjs bridge status --project-root /path/to/project
  node bin/repospace.mjs bridge stop --project-root /path/to/project
  ```
- **Stable public URL (Worker Relay)**: Deploy from the source repository with `npm run relay:deploy` per [docs/13-worker-relay.md](docs/13-worker-relay.md). The local runner connects outbound to your Worker with no inbound port on your machine. See also [Linux deployment](docs/11-linux-server-tunnel.md).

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
| **Direct Workspace Edit** | Let an authorized client edit files directly | **Writes directly to your project without per-edit confirmation.** Supports version checks and undo; requires Python 3 on macOS/Linux; disables agent handoff and host MCP gateway. |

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
