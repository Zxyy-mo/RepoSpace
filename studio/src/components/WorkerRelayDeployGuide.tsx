import * as React from "react";
import { ChevronDown, Cloud } from "lucide-react";
import { CopyButton } from "./CopyButton";

export function WorkerRelayDeployGuide({
  deployed,
  context
}: {
  deployed: boolean;
  context: "setup" | "config" | "connect";
}) {
  const [desktopOAuth, setDesktopOAuth] = React.useState(false);
  const deployCommand = desktopOAuth ? "npm run relay:deploy -- --desktop-oauth" : "npm run relay:deploy";

  return (
    <details className="studio-disclosure rounded-xl bg-secondary/65 text-xs leading-relaxed">
      <summary className="flex items-center gap-2.5 rounded-xl px-4 py-3 font-medium hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring">
        <Cloud className="size-4 shrink-0" aria-hidden="true" />
        {deployed ? "查看部署与配对说明" : "还没有中继地址？查看 Cloudflare 部署步骤"}
        <ChevronDown className="disclosure-chevron ml-auto size-4 shrink-0" aria-hidden="true" />
      </summary>
      <ol className="list-decimal space-y-3 px-4 pb-4 pl-9 text-muted-foreground marker:font-medium marker:text-foreground [overflow-wrap:anywhere]">
        <li>
          <p>在 RepoSpace 源码仓库根目录运行以下命令，按提示登录 Cloudflare 并部署 Worker。</p>
          <label className="mt-2 flex cursor-pointer items-start gap-2">
            <input
              className="mt-1 shrink-0"
              type="checkbox"
              checked={desktopOAuth}
              onChange={(event) => setDesktopOAuth(event.target.checked)}
            />
            <span>需要 Windsurf（mcp-remote）接入。勾选会为这个 Worker 的所有项目启用本机 IP 回调。</span>
          </label>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-card p-2 pl-3">
            <code className="text-foreground">{deployCommand}</code>
            <CopyButton value={deployCommand} label="复制命令" size="xs" />
          </div>
        </li>
        <li>
          保存部署生成的 Worker 地址和两项凭据。用 <code>RELAY_ADMIN_TOKEN</code> 在本机配对， 用{" "}
          <code>RELAY_ADMIN_PASSWORD</code> 在浏览器里批准客户端访问。
        </li>
        <li>
          {context === "connect"
            ? "打开「模式配置」，填入 Worker 地址并确认归属，再输入配对令牌并启动。"
            : "在下方填写地址，确认归属后输入配对令牌。"}
          {context === "setup" && "暂时无法部署时，可以先选「仅保存项目」。"}
          同一 Worker 可以服务多个项目，各项目独立授权。
        </li>
      </ol>
    </details>
  );
}
