# RepoSpace — 让网页 AI 接管你的本地编程工作流。

[English](README.md) · **简体中文**

**让 Gemini、ChatGPT 直接读取本地项目，调用 Codex、Claude Code、Antigravity 编写代码、执行测试和完成任务。按项目授权，默认只读，关键操作可审批。**

> **能力与权限边界说明**：新项目默认仅启用**极致只读**，不具备写入或命令执行权限；Codex、Claude Code、Antigravity 等本地 Agent 需**另行在本机安装、配置，并在切换至「只读沙箱 + 本地 Agent Handoff」后才会启用**。不同权限模式彼此独立：Docker 沙箱在过滤后的无网副本中运行测试；Agent Handoff 支持关键操作本机审批（受项目策略与 Agent 自身权限规则约束，并非所有操作均逐次弹窗）；工作区直改直接写入文件、无需逐次确认。全模式均不提供通用宿主机 Shell 或桌面 GUI 遥控。

- **立即试用**：在可信的空目录运行 `npx repospace@0.5.1`，然后点 **试用隔离示例**。不用下载源码或本地编译。
- **[零基础图文入门](docs/getting-started.zh-CN.md)** · **[让 AI 协助安全预检（AGENT_SETUP.md）](docs/AGENT_SETUP.md)** · **[快速开始](#快速开始)** · **[系统架构](#系统架构)** · **[安全边界](#哪些数据会离开本机)**

![网页 AI 询问项目入口。RepoSpace 在本机检查权限，返回允许读取的代码，拦截 .env。](docs/assets/repospace-zh.svg)

## 一个 MCP 地址连接多个项目

本分支运行 `npm run up` 进入共享工作区。单项目和多项目使用同一套页面。已发布的 npm 0.5.1 仍使用下方截图中的旧版入口。

1. 在「项目管理」添加本地文件夹。新项目默认关闭。可以全部开启，也可以逐个设置只读、沙箱、直改、Agent 委派及可用渠道。
2. 在「快速接入」启用公网 MCP 或浏览器扩展。新工作区默认关闭所有渠道。启动后，同一渠道只需连接一次。用 Gemini 自定义应用时，添加一个工作区 URL 即可。
3. 让客户端先调用 `list_projects`。之后每次项目操作都传 `project`，优先使用返回的项目 ID。任务审批和直改撤销按项目处理。

[工作区使用指南](docs/workspace.zh-CN.md)介绍如何配置本地 Agent、处理权限变更和保留旧连接。

## 三步完成首次验证（默认零公网、无需 Docker）

<table>
  <tr>
    <td width="33.3%" valign="top">
      <strong>01 · 启动 Studio，创建隔离示例</strong><br><br>
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/steps/step1-studio-dark.webp" />
        <source media="(prefers-color-scheme: light)" srcset="docs/assets/steps/step1-studio-light.webp" />
        <img src="docs/assets/steps/step1-studio-dark.webp" width="100%" alt="步骤 1：空态 Studio 欢迎页，点击试用示例项目或添加映射项目，默认极致只读" />
      </picture><br>
      <sub>首次打开不隐式共享任何目录。点 <strong>试用示例项目</strong> 复制独立可编辑副本，默认 <strong>极致只读 + 仅本机 127.0.0.1</strong>。</sub>
    </td>
    <td width="33.3%" valign="top">
      <strong>02 · 按客户端接通（先写配置 / 明文保护）</strong><br><br>
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/steps/step2-connect-dark.webp" />
        <source media="(prefers-color-scheme: light)" srcset="docs/assets/steps/step2-connect-light.webp" />
        <img src="docs/assets/steps/step2-connect-dark.webp" width="100%" alt="步骤 2：Studio 快速接入页，仅暴露 6 个只读工具，脱敏保护默认锁定复制，写入 0600 配置文件后解锁本地代理命令" />
      </picture><br>
      <sub><strong>最短路径</strong>选本地 MCP（Codex / Claude Code / Cursor）；用网页 Gemini 默认走扩展路线，先 <strong>一键写入配置</strong> 再跑 <code>3006</code> 代理。</sub>
    </td>
    <td width="33.3%" valign="top">
      <strong>03 · 实测两次读取与 .env 拦截</strong><br><br>
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/steps/step3-verify-dark.webp" />
        <source media="(prefers-color-scheme: light)" srcset="docs/assets/steps/step3-verify-light.webp" />
        <img src="docs/assets/steps/step3-verify-dark.webp" width="100%" alt="步骤 3：实测 read_file 读取 note.txt，修改保存后无需重启读到新内容，读取 .env 返回 POLICY_DENIED" />
      </picture><br>
      <sub>改完 <code>note.txt</code> 保存即刻读出新值，尝试读 <code>.env</code> 返回 <code>POLICY_DENIED</code>；用完在 Studio 一键 <strong>停止服务</strong>。</sub>
    </td>
  </tr>
</table>

## 快速开始

需要 Node.js **22.18+（22.x）、24.x 或 26.x** 和 npm。

### 用 npx 启动 Studio

在可信的空目录打开终端，运行[已发布的 npm 包](https://www.npmjs.com/package/repospace/v/0.5.1)：

```bash
npx repospace@0.5.1
```

保持终端开启，浏览器会自动打开本机 Studio（默认 `http://127.0.0.1:8766`）。首次启动不会自动共享任何目录。终端里的一次性登录链接和 Access Token **仅供本机使用，切勿贴给 AI 或发到截图里**。

- **只检查环境，不启动 Studio**：`npx repospace@0.5.1 doctor --json`
- **镜像源找不到这个版本**：用 `npx --registry=https://registry.npmjs.org/ repospace@0.5.1` 临时指定官方源。
- **从源码启动**：下载或克隆本仓库，在根目录运行 `npm run up`。首次启动会安装依赖并构建 Studio。

### 可选：让 AI 帮你安全预检

如果已下载源码，可以在仓库目录把下面这句话发给 Claude Code / Codex / Gemini CLI，让它按 [docs/AGENT_SETUP.md](docs/AGENT_SETUP.md) **只做环境预检与脱敏引导**，不执行 `curl | bash`，也不读取任何令牌或私有状态文件：

```text
请先阅读 docs/AGENT_SETUP.md，按其中的安全约束检查当前机器的 Node.js 与 RepoSpace 运行环境，但不要读取任何令牌文件、不要打印密钥、不要自动修改客户端配置；预检完成后告诉我该在我自己的终端运行哪条启动命令。
```

### 选择接入方式

**Public MCP 目前在源码分支中。** 请用本分支的 `npm run up` 体验，并[部署或更新自己的 Worker Relay](docs/13-worker-relay.md#deploying-the-worker)。上面的 npm 0.5.1 仍使用原有客户端预设。

| 接入方式 | 适合谁 | 操作 |
| --- | --- | --- |
| **Public** · 公网 MCP | Gemini、ChatGPT、Claude、Devin、Windsurf（经本机代理）等 | 确认自己的 Worker 地址，首次配对后复制同一个 HTTPS 工作区 URL。每个客户端单独完成 OAuth 授权，可分别撤销。详见[免扩展接入](docs/getting-started.zh-CN.md#免扩展接入)。 |
| **Extension** · 浏览器扩展 | 通过本机代理访问项目的 Gemini 网页版 / AI Studio | 保留仅本机，核对第三方扩展权限，写入配置后启动本机代理。详见[图文教程](docs/getting-started.zh-CN.md)。 |

本机调试或离线使用时，可在「工作区设置 → 高级设置」开启本地 MCP。共享工作区使用 `REPOSPACE_WORKSPACE_TOKEN`，独立连接使用 `REPOSPACE_MCP_TOKEN_<端口>`。本地 Agent 委派可单独启用。

Public 默认只读，知道 URL 仍需授权。可以同时接入多个客户端，直接在想用的客户端下达任务。它们共享项目权限，更改权限前请核对已授权客户端。工作区可同时启用三种渠道。需要单独的端口、凭据或旧配置时，从项目的「高级」进入独立连接。

连接完成后，除了先用隔离样例验证“修改保存 → 两次读取 + 拦截 `.env`”，接入自己项目时也可以试试这个问题：

> 这个项目从哪里启动？请找出入口文件和它最先调用的函数，附上文件路径和行号。

<details>
<summary>其他启动方式、CLI 自动发现、高级命令行隧道与中继部署</summary>

- **源码仓库中的启动脚本**：macOS / Linux 运行 `./start.sh`（macOS 访达可直接双击 `start.command`）；Windows 双击 `start.cmd` 或运行 `.\start.ps1`。若 Studio 已在运行，再次双击或运行 `npm run up` 会自动签发新的一次性登录链接并在浏览器中重新打开，不会重复拉起冲突进程。更新代码后可用 `--restart` 平滑重启 Studio（已运行的项目桥接不受影响），用 `--stop` 停止 Studio；指定端口且不自动开浏览器：`npm run up -- --port 8768 --no-open`。
- **只读预检与无密钥启动**（`--no-secrets` 会隐藏终端凭据，与 `--no-open` 同用时无自动登录，适合自检；通过 `npx` 传 `--env-file` 时请用 `npx -- repospace@0.5.1 studio --env-file <path>`，防止外层 Node 抢先解析 `--env-file`）：
  ```bash
  npx repospace@0.5.1 doctor --json
  npx repospace@0.5.1 studio --port 8766 --no-open --no-secrets
  ```
- **命令行管理项目与 Studio 自动发现**（强制显式 `--project-root`，默认 `read-only-strict`、仅回环 `127.0.0.1`、`--tunnel none`、拒绝未知参数；`start`/`status`/`rotate` 默认脱敏输出 `token: "REDACTED"`，仅显式传 `--show-token` 才显示明文且与 `--redact` 互斥；在 `_npx` 临时缓存路径运行时会禁用 `stdio` 导出并推荐托管 HTTP 或全局安装）：
  ```bash
  npx repospace@0.5.1 bridge start --project-root /path/to/project
  npx repospace@0.5.1 bridge status --project-root /path/to/project
  npx repospace@0.5.1 bridge stop --project-root /path/to/project
  ```
  - **Studio 自动发现**：在同用户默认状态目录下通过 CLI 启动成功的项目（包含 Local 模式）会自动出现在 Studio 中（带克制 `CLI` 徽章），支持查看真实运行状态/端口/权限、复制端点、审计与审批、停止、移除及显式切换为三种 Studio 模式（配置只读）。若同目录已有 Studio 项目，仅临时展示 CLI 运行参数，CLI 停止后自动恢复原保存配置。
  - **高级 CLI 路径与状态隔离**：外部反向代理（`--tunnel external --public-base-url <https-url>`）、Cloudflare Quick Tunnel（`--tunnel cloudflare`）、远程静态 Bearer 模式 Worker Relay（`--tunnel worker-relay --relay-auth-mode bearer`）以及自定义命令/配置文件参数（`--exec-mode`、`--allowed-commands`、`--config`）继续由 CLI 完整支持（详见 [Linux 与高级隧道部署](docs/11-linux-server-tunnel.md)）。传入 `--state-dir <path>` 或设置 `REPOSPACE_STATE_DIR` 时与用户默认注册表完全隔离，不会写入 Studio 项目列表。
- **固定公网地址（Worker Relay）** 可在 Studio 展开 Cloudflare 部署步骤。Windows 用户点击「打开部署终端」，其他平台复制命令运行。选择地址时回车使用 `workers.dev`，选「2」自动绑定[自定义域名](docs/workspace.zh-CN.md#选择中继域名)。包含此功能的 npm 版本支持 `npx repospace relay deploy`，已发布的 0.5.1 暂不支持。详见 [Worker Relay 指南](docs/13-worker-relay.md) 和 [Linux 部署](docs/11-linux-server-tunnel.md)。

</details>

## 进阶实录：Gemini 官方自定义应用（DevMode + Worker Relay）

如果你想看免扩展、直接用 `@` 在网页版 Gemini 里跨公网读取未提交改动的完整效果，可以参考下面的 58 秒实录。

> **提前说明前提**：该路线使用 **Gemini 自定义应用 / DevMode + 自托管 Cloudflare Worker Relay + OAuth 2.1**（极致只读，未运行 Docker）。Google 官方目前对 Gemini 自定义应用有账号、地区与语言等资格限制，且需自行部署 Worker；没有该资格或不想部署云服务时，请直接使用上面的**本地 MCP** 或 **Chrome 扩展**路线。

按钮写着每 **2 秒** 刷新，本地计时器刚改成了 **3.7 秒**。Gemini 调用一次 `read_files` 找出了差异，页面两次刷新的时间戳也验证了判断。

[![Gemini 读取未提交的改动，发现按钮写着 2 秒，计时器实际为 3.7 秒。点击下载 58 秒实录。](docs/assets/gemini-devmode.gif)](https://github.com/Zxyy-mo/RepoSpace/releases/download/v0.4.0/gemini-devmode.mp4)

- [下载 58 秒精华版 (1080p, 中文配音 + 双语字幕)](https://github.com/Zxyy-mo/RepoSpace/releases/download/v0.4.0/gemini-devmode.mp4) · [下载 1:41 完整接入版 (6 章节)](https://github.com/Zxyy-mo/RepoSpace/releases/download/v0.4.0/gemini-devmode-full.mp4) · [下载 Studio 与 Codex CLI 实录 (1:00)](https://github.com/Zxyy-mo/RepoSpace/releases/download/v0.4.0/walkthrough.mp4) · [v0.4.0 全部原片与 SHA-256](https://github.com/Zxyy-mo/RepoSpace/releases/tag/v0.4.0)
- 想亲手试出同样效果？[用两个文件复现这个例子](docs/architecture.zh-CN.md#复现演示视频)。

## 选择项目权限（按项目独立隔离）

| 模式 | 适合的任务 | 对本机的影响与边界 |
| --- | --- | --- |
| **极致只读**（默认） | 查代码、定位问题、解释实现 | 仅开放受限读取、搜索与状态查询；强制拦截敏感路径；关闭命令执行、Agent 交接、本机 MCP 网关与 Studio 审计日志（可在客户端工具卡片核查调用）。 |
| **安全只读 + Docker 沙箱** | 查看脱敏审计记录，或在副本里跑测试 | 默认开启脱敏审计；命令仅在[过滤后的默认断网临时副本](docs/03-architecture.md#sandbox-layer)中运行，不能写回原项目。仅执行命令时需要 Docker。 |
| **只读沙箱 + 本地 Agent Handoff** | 把实现任务交给本机 Agent | **本地 Agent 可以修改文件。** 是否弹出审批取决于 [Studio 设置](docs/17-studio-agent-worker.md)与 Agent 自身权限规则。 |
| **工作区直改** | 让已授权客户端直接编辑项目 | **改动直接写入本机，无需逐次确认。** 支持版本校验与撤销。Windows 使用本机 NTFS 目录，无需 Python。macOS 和 Linux 需安装 Python 3。共享工作区可以另行授权本地 Agent。独立连接的直改模式会关闭 Agent 交接与宿主机 MCP 网关。 |

<details>
<summary>本地 Agent、Skills、本机 MCP 网关与多项目联合导出</summary>

- **多项目联合导出**：面向第三方扩展的联合导出采用逐项显式勾选、拒绝空列表，且默认仅允许导出运行中的**极致只读**静态 Bearer 项目，不混入直改或 Agent 交接项目。
- **Agent 交接**：通过 ACP 连接本机 Worker；`agy` 原生支持 ACP，Claude Code 和 Codex 分别需要 `claude-agent-acp` 和 `codex-acp`。[适配器配置](docs/17-studio-agent-worker.md#set-up-a-project) · [Codex 队列](docs/10-codex-handoff.md)
- **文档型 Skills**：仅返回限量的 `SKILL.md` 文本，不执行脚本。
- **本机 MCP 网关**：仅开放显式白名单工具；对应进程运行在宿主机上，启用前请核对[扩展示例](examples/extensions.example.json)与[安全说明](SECURITY.md)。

</details>

## 系统架构

每个项目都有独立的 MCP 服务进程与凭据。本地客户端直连 `127.0.0.1`，网页 AI 可经本机扩展代理或自托管 Worker Relay 接入；两条路径都由本机项目服务执行权限与路径检查。

[![本地客户端和可选的 Worker Relay 将请求交给项目服务。Studio 管理项目权限，文件读取、Docker 沙箱、工作区直改和本地 Agent 各有独立的执行路径。](docs/assets/architecture-zh.svg)](docs/assets/architecture-zh.svg)

[查看大图](docs/assets/architecture-zh.svg) · [跟踪一次文件读取](docs/architecture.zh-CN.md#一次文件读取如何完成) · [Excalidraw 源文件](docs/assets/architecture-zh.excalidraw)

## 哪些数据会离开本机？

RepoSpace 追求的是**可验证的最小授权边界**，而不是夸大宣传“代码绝对不出本机”：

- **什么会离开本机**：RepoSpace 不会预先上传整个仓库，但**你连接的云端 AI 服务商能看到返回给它的代码片段、搜索结果和工具输出**；如果使用公网隧道或 Worker Relay，请求与响应也会经过你选用的中继服务。
- **默认保护了什么**：
  - 不提供通用宿主机 Shell，也不提供桌面截屏 / GUI 自动化 / AppleScript 控制；
  - 读取严格限制在所选项目目录内，默认拦截 `.env`、`.ssh`、`.aws` 等敏感路径（Windows 还会执行本地固定盘与重解析点校验，POSIX 拒绝符号链接越界）；
  - Studio 仅绑定 `127.0.0.1` 回环地址，严禁接入公网隧道，但注意 Studio 控制台本身能管理你登记的多个项目；
  - **普通源码文件里仍可能硬编码密钥**，授权前请先检查所选目录；若主动切换到 Agent Handoff 或工作区直改模式，本地文件会被修改。

进一步阅读：[安全说明](SECURITY.md) · [威胁模型](docs/06-threat-model.md) · [系统架构](docs/architecture.zh-CN.md) · [中文使用指南](docs/12-中文使用指南.md) · [40 秒原理回放](https://github.com/Zxyy-mo/RepoSpace/releases/download/v0.4.0/demo.mp4) · [构建与测试](docs/15-dependency-governance.md) · [第三方项目](SOURCES.md) · [Apache-2.0 许可证](LICENSE)
