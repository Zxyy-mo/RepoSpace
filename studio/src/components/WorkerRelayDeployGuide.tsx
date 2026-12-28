import * as React from "react";
import { ChevronDown, Cloud, Terminal } from "lucide-react";
import { openRelayDeployTerminal, type SessionInfo } from "@/lib/api";
import { Button } from "@/components/ui";
import { CopyButton } from "./CopyButton";

export const RelayDeploymentContext = React.createContext<Pick<SessionInfo, "platform" | "relayDeployCommand">>({});

export function WorkerRelayDeployGuide({
  deployed,
  context
}: {
  deployed: boolean;
  context: "setup" | "config" | "connect";
}) {
  const [desktopOAuth, setDesktopOAuth] = React.useState(false);
  const [launch, setLaunch] = React.useState<"idle" | "opening" | "opened" | "failed">("idle");
  const { platform, relayDeployCommand } = React.useContext(RelayDeploymentContext);
  const windows = platform === "win32";
  const deployCommand = (relayDeployCommand ?? "npx repospace relay deploy") + (desktopOAuth ? " --desktop-oauth" : "");

  async function openTerminal() {
    setLaunch("opening");
    try {
      await openRelayDeployTerminal(desktopOAuth);
      setLaunch("opened");
    } catch {
      setLaunch("failed");
    }
  }

  return (
    <details className="studio-disclosure rounded-xl bg-secondary/65 text-xs leading-relaxed">
      <summary className="flex items-center gap-2.5 rounded-xl px-4 py-3 font-medium hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring">
        <Cloud className="size-4 shrink-0" aria-hidden="true" />
        {deployed ? "查看部署与配对说明" : "还没有中继地址？查看 Cloudflare 部署步骤"}
        <ChevronDown className="disclosure-chevron ml-auto size-4 shrink-0" aria-hidden="true" />
      </summary>
      <ol className="list-decimal space-y-3 px-4 pb-4 pl-9 text-muted-foreground marker:font-medium marker:text-foreground [overflow-wrap:anywhere]">
        <li>
          <p>{windows ? "打开部署终端，确认后按提示登录 Cloudflare。" : "在本机终端运行以下命令，按提示登录 Cloudflare。"}</p>
          <p className="mt-1">直接回车使用 workers.dev。选择「2」可自动绑定自己的域名，例如 workspace.dev.example.com。</p>
          <p className="mt-1">Wrangler 会检查登录状态。仅在选择自定义域名后，脚本才会按输入查询所属站点、域名绑定和 DNS 记录。确认后由 Cloudflare 创建记录和证书。</p>
          <label className="mt-2 flex cursor-pointer items-start gap-2">
            <input
              className="mt-1 shrink-0"
              type="checkbox"
              checked={desktopOAuth}
              disabled={launch === "opening"}
              onChange={(event) => { setDesktopOAuth(event.target.checked); setLaunch("idle"); }}
            />
            <span>接入 Windsurf（mcp-remote）时勾选。此 Worker 的所有项目都将允许本机 IP 回调。</span>
          </label>
          {windows && (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Button type="button" size="sm" onClick={openTerminal} disabled={launch === "opening"}>
                <Terminal className="size-4" />{launch === "opening" ? "正在打开…" : "打开部署终端"}
              </Button>
              <span role="status">
                {launch === "opened" && "请在新窗口中确认部署。"}
                {launch === "failed" && "未能打开终端，请复制下方命令到 PowerShell 运行。"}
              </span>
            </div>
          )}
          <details open={!windows || launch === "failed"} className="mt-2">
            <summary className="cursor-pointer font-medium text-foreground">{windows ? "或复制 PowerShell 命令" : "部署命令"}</summary>
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-card p-2 pl-3">
              <code className="min-w-0 text-foreground">{deployCommand}</code>
              <CopyButton value={deployCommand} label="复制命令" size="xs" />
            </div>
          </details>
        </li>
        <li>
          在终端确认保存后，可在「快速接入 → 公网 MCP → Worker 凭据」查看或复制。用管理令牌 <code>RELAY_ADMIN_TOKEN</code> 配对或更新权限，用{" "}
          <code>RELAY_ADMIN_PASSWORD</code> 在浏览器里批准客户端访问。
        </li>
        <li>
          {context === "connect"
            ? "打开「模式配置」，填入 Worker 地址并确认归属，再输入管理令牌并启动。"
            : "在下方确认 Worker 地址。共享工作区可直接复用此地址已保存的管理令牌。"}
          {context === "setup" && "暂时无法部署时，可以先选「仅保存项目」。"}
          同一 Worker 可以服务多个项目，按项目设置权限。
        </li>
      </ol>
    </details>
  );
}
