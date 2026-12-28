# RepoSpace 入门图解

> 使用源码分支时，请先看[共享工作区指南](workspace.zh-CN.md)。下面的截图对应 npm 0.5.1 的单项目流程。

[返回中文首页](../README.zh-CN.md) · [AI 安全预检（AGENT_SETUP.md）](AGENT_SETUP.md) · [下载 58 秒演示](https://github.com/Zxyy-mo/RepoSpace/releases/download/v0.4.0/gemini-devmode.mp4) · [遇到问题](#遇到问题)

**让 Gemini 读到你刚保存的本地文件。** 你在电脑上改一条取书提醒，点保存，再问 Gemini 几点去取书。如果它能读出你刚改的时间，就说明连接成功了。全程不用写代码、学 Git 或安装 Docker。

**准备好一台电脑、Chrome 浏览器和能使用 [Gemini 网页版](https://gemini.google.com/) 的账号。** 下面按 Windows 和 macOS 说明。只选一种接入方式即可。

| 你想怎么用 | 跟着哪里做 |
| --- | --- |
| 已有本地客户端（Codex / Claude Code / Cursor），想最快验通 | 做完第 1、2 步后，在 Studio 选「**本地 MCP 客户端（Codex / Claude Code / Cursor 等）**」（默认 `127.0.0.1`，无需公网、无需 Agent Handoff），点「显示明文」按页面指引填入 `REPOSPACE_MCP_TOKEN_<端口>` 环境变量即可。 |
| 第一次试用 Gemini 网页版，不想配置云服务 | **推荐**。按第 1 至 6 步操作，用第三方 Chrome 扩展连接本机。无需开通 Gemini DevMode。 |
| 使用 Gemini 自定义应用或 ChatGPT 远程 MCP | 先做第 1、2 步，再看[免扩展接入](#免扩展接入)。需要自己的 Cloudflare 中继。 |

> 练习时只选下面的示例文件夹。即使项目只在本机监听，Gemini 仍会收到工具返回的内容。不要选整个桌面、用户主目录或存放密钥的文件夹。

## 1. 安装 Node.js，准备一个空文件夹

1. 打开 [Node.js 下载页](https://nodejs.org/zh-cn/download)，选 **24.x LTS** 和你的操作系统。Windows 下载 `.msi`，macOS 下载 `.pkg`，双击安装。已有 Node.js 22.18 及以上的 22.x、24.x 或 26.x 可以跳过。
2. 新建一个空文件夹用来启动 Studio。不需要下载源码，练习文件会在第 3 步由 Studio 创建。

## 2. 启动管理页面 Studio

在刚建的空文件夹里打开终端：

| 系统 | 操作 |
| --- | --- |
| Windows | 在文件资源管理器里打开空文件夹，点击地址栏，输入 `cmd`，按回车。 |
| macOS | 按 ⌘ + 空格，搜索并打开「终端」。输入 `cd`，按一下空格，把空文件夹拖入终端，按回车。 |

运行下面这条命令。如果首次运行时询问是否安装，确认包名和版本是 `repospace@0.5.1`，再输入 `y` 并按回车。

```bash
npx repospace@0.5.1
```

**保留这个窗口**，下文叫它「窗口 A」。看到 `Local URL (auto sign-in)` 后，浏览器通常会自动打开 Studio。

> **从源码启动** 可在 GitHub 首页点 **Code → Download ZIP**，解压后找到同时包含 `package.json`、`start.cmd`、`start.sh` 的**程序目录**。在该目录打开终端，运行 `npm run up`，或在 Windows 双击 `start.cmd`。如果已经用 npx 启动了 Studio，不需要再启动一次。

**如果页面没打开**，把窗口 A 中 `Local URL (auto sign-in)` 后面的完整链接复制到浏览器。它只能使用一次，5 分钟内有效。若链接失效，打开同一窗口的 `Direct URL`，将这次启动打印的 `Access Token` 粘到「本地访问 Token」。这些信息只在本机使用，不要发给 AI 或贴到截图里。

想使用 Gemini 自定义应用或 ChatGPT 远程 MCP？现在跳到[免扩展接入](#免扩展接入)。其他人继续下一步。

## 3. 让 Studio 只开放练习目录

下文使用源码分支的界面。已发布的 0.5.1 仍使用旧版四步向导，截图中的入口可能不同。

首次打开 Studio 时，项目列表为空（仅在命令行显式传入 `--project-root` 时才会预登记目录）。

- **最快方式**：直接点欢迎页的 **试用隔离示例**，Studio 会自动把示例 `note.txt` 复制到 `~/.repospace/samples/first-project-*` 并打开向导、预填目录。
- **手动添加**：另建一个练习文件夹，把下面的内容保存为 `note.txt`。在欢迎页点 **选择文件夹**，已有项目时点 **我的项目** 旁的 **＋**。

打开练习目录里的 [note.txt](../examples/first-project/note.txt)，示例内容应为：

```text
周六下午三点，去海棠书店取书。
```

1. 确认目录。也可以点「手动输入本地路径」粘贴绝对路径。非 Git 目录或没有 Docker 都可以用极致只读模式。
2. 如果要按下文使用 Chrome 扩展，选 **Extension**，保持 **极致只读** 和 **仅本机**。核对底部显示的完整目录，再启动。使用本地编程工具请选择 **Local**。
3. 打开「快速接入」。服务运行后，仍需在客户端完成配置，并通过实际读取验证。

## 4. 连接 Chrome 扩展

这一步需要两个配套工具。Chrome 扩展在网页里显示工具调用，另一个小程序在本机转发请求。它们都来自独立的第三方项目 [MCP SuperAssistant](https://github.com/srbhptl39/MCP-SuperAssistant)。请先查看扩展申请的权限，确认信任后再安装。

### 在 Studio 里复制启动命令

1. 进入 **快速接入 → 步骤 2**，保留 **HTTP（推荐）**，点 **一键写入配置文件**。
2. 看到「已写入」后，**2B · 在终端运行本地代理** 才会解锁可用，点该行右侧的 **复制**。上面的 **2A** 是配置内容，请跳过（未点「显示明文」前默认锁定复制，防止误复制脱敏占位符）。注意：切换项目、切换传输方式、停止服务或轮换密钥后，需要先重新点「一键写入配置文件」再复制新命令。
3. **新开一个窗口 B**。Windows 按 Win + R，输入 `cmd` 后回车。Mac 在终端按 ⌘ + N。粘贴刚复制的整条命令，按回车，保持窗口运行。

![步骤 2 上方是写入配置文件按钮，下方 2B 右侧是复制按钮。图中已遮住配置和命令。](assets/guide/proxy.png)

### 在 Gemini 网页里连接

1. 用 Chrome 打开 [MCP SuperAssistant 扩展安装页](https://chromewebstore.google.com/detail/mcp-superassistant/kngiafgkdnlkgmefdafaibkibegkcaef)，添加扩展。打开或刷新 [Gemini](https://gemini.google.com/)，从浏览器工具栏的拼图图标打开扩展侧栏。
2. 点侧栏的连接状态（通常显示 **Disconnected**），传输方式选 **Streamable HTTP**，粘贴下面这行地址，点 **Connect**。

```text
http://localhost:3006/mcp
```

3. 看到 **Connected** 后打开 **Tools**。找到 `repospace.read_file`。练习时只保留这个工具即可，取消勾选 `browser_*` 等无关工具，先用手动确认。

**容易填错的地方**　窗口 A 的登录地址用于管理 Studio。项目自己的地址已由 Studio 写进配置。上面这个带 `3006` 的地址才是扩展连接本地代理时要填的。

## 5. 让 Gemini 读两次文件

在 Gemini 新开对话。使用 Chrome 扩展时，点输入框附近的 **MCP**，用 **Insert** 或附件按钮添加工具说明。看到 **MCP Instructions** 后，和下面的问题一起发送。使用 Gemini 自定义 MCP 应用时，输入 `@` 选中已连接的项目。

> 请调用 read_file 读取项目根目录的 note.txt，原样返回文件里的那一行。如果没有读到，请直接告诉我，不要猜。

出现工具卡片时，核对工具是 `read_file`、路径是 `note.txt`，再点 **Run**。若结果停在卡片里，点 **Insert** 把结果放入输入框，再发送给 Gemini。

**第一次**应该读到「周六下午三点，去海棠书店取书。」接下来用记事本或文本编辑打开你的**练习目录副本**（Studio 显示的路径，如 `~/.repospace/samples/first-project-*` 或你复制的本地目录）里的 `note.txt`，把「三点」改成「五点」，按 Ctrl + S 或 ⌘ + S 保存。保持文件名不变。

再发一条消息。

> 我刚保存了文件。请重新调用 read_file 读取 note.txt，不要沿用上次的回答。现在几点去取书？

**第二次**看到新的工具调用，返回内容里有「下午五点」，就成功了。不用上传文件，也不用重启服务。

## 6. 换成自己的项目，或结束使用

- **换项目 / 多项目**　先在扩展里断开连接，在窗口 B 按 Ctrl + C 停止代理。回 Studio 选中练习项目，点「停止服务」。再从第 3 步开始，选你自己的项目文件夹，重新写入配置并用新项目的 **2B** 命令启动代理。如需一次暴露多个项目给扩展，可在「多项目联合导出」里**逐项勾选**运行中的极致只读项目后导出。
- **结束使用**　按上面的顺序断开扩展、停止代理和项目，最后在窗口 A 按 Ctrl + C 退出 Studio。只关浏览器标签页，终端里的程序可能还在运行。
- **下次使用**　按第 2 步打开 Studio，选中已有项目，点「启动服务」。按第 4 步重新写入配置、启动代理并连接扩展；若用本地 MCP 客户端，需按新令牌更新 `REPOSPACE_MCP_TOKEN_<端口>` 环境变量。无需再次添加同一目录。

## 免扩展接入

**Public MCP** 让多个客户端使用同一个项目地址。需要支持自定义 MCP 的账号和自己管理的 Cloudflare Worker。无需运行窗口 B 的代理。

1. **部署或更新中继。** 在 Studio 展开 Cloudflare 部署步骤。需要 Windsurf 时先勾选对应选项，这会为整个 Worker 允许本机 IP 回调。Windows 用户点击「打开部署终端」，其他平台复制命令运行。按[部署说明](13-worker-relay.md#deploying-the-worker)完成登录和部署。升级已有部署时保留原地址、密钥与部署参数。
2. **选择 Public。** 选练习目录，保持极致只读，填入 Worker 的 HTTPS 源地址。确认域名属于自己后，用 `RELAY_ADMIN_TOKEN` 在 Studio 首次配对。暂时没有中继可以仅保存项目。
3. **复制项目地址。** 启动后只复制「快速接入」里的 `https://…/mcp/<项目标识>`。请勿把管理令牌、密码或 Studio 登录链接填入 AI 客户端。
4. **分别添加客户端。** 在 [Gemini 网页版](https://support.google.com/gemini/answer/17209137)打开「设置 → 关联应用 → 自定义应用」，把完整的项目地址填入 **MCP Server URL**，高级设置留空。要检查工具参数和请求日志，可以在 [DevMode](https://developers.google.com/connected-apps/mcp/dev-mode/usage) 选中此应用。[ChatGPT 自定义 MCP](https://developers.openai.com/api/docs/guides/custom-mcp-server) 使用同一地址，选择 OAuth。切换教程不需要重启服务。
5. **逐个授权。** 核对项目、回调地址及自己的 Worker 域名后，只在 Worker 授权页输入 `RELAY_ADMIN_PASSWORD`。分别要求已接入的客户端调用 `read_file` 读取 `note.txt`，核对真实内容。项目权限对所有获准客户端生效。
6. **按需断开。** 在「快速接入」查看授权记录并逐条撤销。停止项目会中断所有客户端的访问，已授予的权限仍需单独撤销。

### 多个 AI 共用一个项目

每个客户端只需接入一次。你可以让 ChatGPT 修改文件，再让 Gemini 用 `read_file` 重新读取并检查，Claude 和 Devin 可以继续连接。切换教程只会改变 Studio 中显示的说明。

- **[Claude 网页版](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp)** 在 Connectors 添加自定义连接器，选择 OAuth，使用 Claude 的客户端或自动注册。
- **[Devin 云端](https://docs.devin.ai/work-with-devin/mcp)** 在 Customize → MCPs 添加 HTTP 服务，选择 OAuth，保存后点击 Connect。
- **Windsurf** 在 Studio「快速接入」选择 Windsurf，将配置中的 repospace 条目合并到编辑器 MCP 配置的 mcpServers 中。该方式通过 npx 运行第三方 [mcp-remote](https://github.com/punkpeye/mcp-remote) 代理，浏览器回调到本机 127.0.0.1。核对授权页信息后再确认。

项目默认只读，所有已授权客户端共享项目权限。需要修改时，按执行方式选择权限并按提示重新授权。

使用 Public 时，从「本地 Agent 委派」切到「工作区直改」会新增直接写文件的权限。点击「填写管理令牌」，输入部署时生成的 `RELAY_ADMIN_TOKEN`，保存并启动后让各客户端分别重新授权。普通重启或只收窄权限时可沿用配对，不需要再次填写。暂时没有令牌时，已停止的项目可先「仅保存配置」。

| 方式 | 谁修改文件 | 如何检查 |
| --- | --- | --- |
| 委派给本地 Agent | 选定的 Codex、Claude Code 或 Antigravity 在本机执行任务 | 在「任务审批」查看进度和审批请求。已放行的操作可能直接执行，取消任务不会自动撤销已完成的修改。 |
| 工作区直改 | MCP 客户端用 `workspace_edit` 直接写入项目，Studio 不逐次询问 | 在「模式配置 → 查看直改记录」核对变更并按批次撤销。遇到 `EDIT_CONFLICT` 时，先让客户端重新读取文件。 |

工作区直改在 Windows 上需使用本机 NTFS 磁盘上的可写目录。macOS 和 Linux 需安装 Python 3。

## 遇到问题

| 看到的情况 | 先试这一步 |
| --- | --- |
| 找不到 `node`、`npm` 或 `npx` | 安装 Node.js 后关闭并重开终端。分别运行 `node -v` 和 `npm -v`，确认两条都有版本号。 |
| 镜像源找不到版本，出现 `E404` 或 `ETARGET` | 运行 `npx --registry=https://registry.npmjs.org/ repospace@0.5.1`，只为这一次启动指定 npm 官方源。 |
| 找不到 `package.json` | 只有源码方式需要在解压后的程序目录运行 `npm run up`。用 npx 启动不需要这个文件。 |
| Studio 提示端口已占用 | 在空文件夹里运行 `npx repospace@0.5.1 --port 8768`，使用新窗口打印的登录链接。 |
| 扩展一直显示 Disconnected | 确认窗口 B 还在运行，选的是 Streamable HTTP，地址以 `/mcp` 结尾。若找不到配置文件，先点「一键写入配置文件」，再重新复制 2B。 |
| 连上了，但没有读取工具 | 检查 Studio 选中的是哪个项目，确认服务运行中。重新导出配置，重启窗口 B 的代理，在扩展里断开再连接。 |
| 有工具，但 Gemini 说无法读取本机文件 | 使用扩展时，重新附上 **MCP Instructions** 并勾选 `read_file`。使用自定义 MCP 应用时，输入 `@` 选中练习项目。 |
| 回答还是旧时间 | 核对编辑的是 Studio 显示的练习目录副本、文件名没有变成 `note.txt.txt`，并确认第二次真的执行了读取。极致只读关闭 Studio 审计，请看工具卡片。 |
| Windows 提示 `reparse point` 或无法读取文件 | 目录可能位于 OneDrive 同步桌面/文档或网络盘。请点 Studio 的「试用隔离示例」，或把练习目录移到普通本地路径（如 `C:\repospace-demo`）。 |
| Gemini DevMode 提示 `Verify the URL and try again` | 核对完整项目地址、OAuth 模式和「快速接入」里的 Relay 连接状态。如果尚未跳到授权页，先不要输入密码。可先用第 3 至 5 步的扩展方式试读。 |

[用两个文件复现视频中的刷新间隔问题](architecture.zh-CN.md#复现演示视频) · [Studio 更多设置](14-快速上手与本地配置中心.md) · [安全说明](../SECURITY.md)
