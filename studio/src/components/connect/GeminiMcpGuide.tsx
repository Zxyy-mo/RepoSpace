import { ChevronDown } from "lucide-react";

export function GeminiMcpGuide() {
  return (
    <div className="space-y-3 text-xs leading-5 text-foreground">
      <p className="font-semibold">Gemini 网页版 · 添加自定义 MCP 应用</p>
      <ol className="list-decimal space-y-1.5 pl-4 marker:text-muted-foreground">
        <li>
          打开 <a className="font-medium underline underline-offset-2" href="https://gemini.google.com/" target="_blank" rel="noopener noreferrer">Gemini</a>，
          进入「设置 → 关联应用（Connected Apps）」，在「自定义应用」中选择「添加」。
          如果设置里没有「关联应用」，先打开 Personal Intelligence。
        </li>
        <li>
          在 <strong>MCP Server URL</strong> 粘贴本项目的完整 HTTPS 地址，保留末尾的 <code>/mcp/&lt;项目标识&gt;</code>。
          高级设置默认留空，RepoSpace 会自动注册 OAuth 客户端。
        </li>
        <li>
          核对授权页的 Worker 域名和项目名，只在自己的 Worker 页面输入 <code>RELAY_ADMIN_PASSWORD</code>。
          回到 Gemini，确认工具列表中有 <code>read_file</code>，为应用命名并保存。
        </li>
        <li>在对话中输入 <strong>@</strong> 选中刚保存的应用，试着让 Gemini 列出项目根目录的文件。</li>
      </ol>
      <details className="studio-disclosure rounded-lg bg-secondary/45 px-3 py-2">
        <summary className="flex cursor-pointer items-center gap-1.5 font-medium">
          <ChevronDown className="disclosure-chevron size-3.5 shrink-0" aria-hidden="true" />
          可选 · 用 DevMode 调试 MCP 工具
        </summary>
        <p className="mt-2 text-muted-foreground">
          打开 <a className="underline underline-offset-2" href="https://gemini.google.com/devmode" target="_blank" rel="noopener noreferrer">Gemini Apps Developer Mode</a>，
          在「Choose an app」选择已连接的应用，或点「+ Create new」填入同一项目地址。
          在「Tool schemas」核对工具和参数，在「Event Log」检查实际调用和报错。
        </p>
      </details>
      <p className="text-muted-foreground">
        仅当自动注册失败时，在下方手动注册 OAuth 客户端，回调地址留空。将生成的 Client ID 和 Client Secret 填到 Gemini 的高级设置。
      </p>
    </div>
  );
}
