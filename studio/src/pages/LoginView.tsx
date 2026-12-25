import * as React from "react";
import { ChevronDown, Eye, EyeOff, KeyRound, Lock, Moon, Sun } from "lucide-react";
import { Brand } from "@/components/Brand";
import { loginStudio } from "@/lib/api";
import { useColorScheme } from "@/lib/theme";
import { Alert, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Input, Label } from "@/components/ui";

type AuthRedirectBanner = {
  variant: "warning" | "destructive";
  text: string;
};

function consumeAuthQueryNotice(): AuthRedirectBanner | null {
  if (typeof window === "undefined" || !window.location.search) return null;
  const params = new URLSearchParams(window.location.search);
  const auth = params.get("auth");
  if (!auth) return null;

  let notice: AuthRedirectBanner | null = null;
  if (auth === "expired") {
    notice = {
      variant: "warning",
      text: "一次性自动登录链接已失效或已被使用。双击 start.cmd / 运行 npm run up 可自动重新打开并登录，或在下方粘贴终端显示的 Access Token。"
    };
  } else if (auth === "locked") {
    const rawRetry = Number(params.get("retryAfter"));
    const retrySec = Number.isFinite(rawRetry) && rawRetry > 0 ? Math.ceil(rawRetry) : null;
    notice = {
      variant: "destructive",
      text: retrySec
        ? `登录尝试过于频繁，请等待 ${retrySec} 秒后重试，或在终端重启 Studio。`
        : "登录尝试过于频繁，请稍后重试，或在终端重启 Studio。"
    };
  }

  try {
    window.history.replaceState({}, "", window.location.pathname || "/");
  } catch {
    // Ignore restricted history APIs.
  }

  return notice;
}

export function LoginView({
  studioPort,
  onAuthenticated
}: {
  studioPort: number;
  onAuthenticated: () => void;
}) {
  const { resolved: resolvedTheme, toggle: toggleTheme } = useColorScheme();
  const [token, setToken] = React.useState("");
  const [showToken, setShowToken] = React.useState(false);
  const [redirectNotice, setRedirectNotice] = React.useState<AuthRedirectBanner | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [submitting, setSubmitting] = React.useState(false);
  const inputRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    const notice = consumeAuthQueryNotice();
    if (notice) setRedirectNotice(notice);
    inputRef.current?.focus();
  }, []);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const cleaned = token.trim();
    if (!cleaned) {
      setError("请粘贴启动 Studio 时终端显示的访问 Token。使用 --no-secrets 时请通过自动打开的浏览器链接登录。");
      inputRef.current?.focus();
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await loginStudio(cleaned);
      onAuthenticated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "认证失败，请检查 Token 是否正确。");
      inputRef.current?.focus();
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="studio-grid relative flex min-h-dvh flex-col bg-background">
      <header className="relative z-10 flex h-16 shrink-0 items-center justify-between px-5 sm:px-8">
        <span
          className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1 font-mono text-xs text-muted-foreground shadow-xs"
          title="Studio 仅监听本机回环地址，不对外暴露"
        >
          <Lock className="size-3 text-brand" aria-hidden="true" />
          <span>127.0.0.1:{studioPort}</span>
        </span>
        <Button variant="ghost" size="sm" onClick={toggleTheme} className="text-muted-foreground hover:text-foreground">
          {resolvedTheme === "dark" ? (
            <>
              <Sun className="size-3.5" aria-hidden="true" />
              浅色模式
            </>
          ) : (
            <>
              <Moon className="size-3.5" aria-hidden="true" />
              深色模式
            </>
          )}
        </Button>
      </header>

      <div className="relative z-10 flex flex-1 items-center justify-center px-4 pb-16 pt-4">
        <div className="w-full max-w-[26.5rem] space-y-4">
          <Card className="p-1.5 sm:p-2">
            <CardHeader className="space-y-4">
              <div className="flex items-center justify-between gap-3">
                <Brand />
                <span className="rounded-sm border border-brand-border bg-brand-soft px-2 py-0.5 font-mono text-[11px] font-medium text-brand">
                  LOCAL STUDIO
                </span>
              </div>
              <div className="space-y-1">
                <CardTitle className="text-lg tracking-[-0.02em]">解锁本地工作台</CardTitle>
                <CardDescription>
                  仅限本机回环地址访问。可通过启动时的自动登录链接直接进入，或粘贴本次访问 Token 解锁。
                </CardDescription>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              {redirectNotice && (
                <Alert variant={redirectNotice.variant} role={redirectNotice.variant === "destructive" ? "alert" : "status"}>
                  {redirectNotice.text}
                </Alert>
              )}

              <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4" noValidate>
                <div className="space-y-1.5">
                  <Label htmlFor="studio-token">本地访问 Token</Label>
                  <div className="relative flex items-center">
                    <Input
                      ref={inputRef}
                      id="studio-token"
                      name="token"
                      type={showToken ? "text" : "password"}
                      autoComplete="off"
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      placeholder="粘贴终端显示的 Access Token"
                      value={token}
                      onChange={(e) => {
                        setToken(e.target.value);
                        if (error) setError(null);
                      }}
                      aria-invalid={error ? "true" : undefined}
                      aria-describedby={error ? "studio-token-error" : undefined}
                      className="pr-10 font-mono text-xs"
                      required
                    />
                    <button
                      type="button"
                      onClick={() => setShowToken((prev) => !prev)}
                      aria-label={showToken ? "隐藏访问 Token" : "显示访问 Token"}
                      aria-pressed={showToken}
                      className="touch-target absolute right-1.5 inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors [@media(hover:hover)]:hover:bg-hover [@media(hover:hover)]:hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {showToken ? (
                        <EyeOff className="size-3.5" aria-hidden="true" />
                      ) : (
                        <Eye className="size-3.5" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                </div>

                {error && (
                  <Alert id="studio-token-error" variant="destructive" role="alert">
                    {error}
                  </Alert>
                )}

                <Button type="submit" className="w-full" loading={submitting}>
                  {!submitting && <KeyRound className="size-4" aria-hidden="true" />}
                  {submitting ? "正在验证…" : "解锁控制面板"}
                </Button>
              </form>

              <details className="studio-disclosure border-t border-border pt-3 text-xs text-muted-foreground">
                <summary className="inline-flex select-none items-center gap-1.5 rounded py-0.5 font-medium text-muted-foreground transition-colors [@media(hover:hover)]:hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <ChevronDown className="disclosure-chevron size-3.5" aria-hidden="true" />
                  找不到 Token 或链接已过期？
                </summary>
                <ul className="mt-2.5 list-disc space-y-1.5 pl-4 leading-relaxed">
                  <li>
                    <strong className="font-medium text-foreground">最快方式：</strong>
                    重新双击 <code className="font-mono text-foreground">start.cmd</code>（或运行{" "}
                    <code className="font-mono text-foreground">npm run up</code>），系统会自动复用运行中的 Studio 并打开新的免密登录页。
                  </li>
                  <li>
                    <strong className="font-medium text-foreground">手动输入：</strong>
                    查看当前运行 Studio 的终端窗口，复制 <code className="font-mono text-foreground">Access Token</code> 一行粘贴到上方即可。
                  </li>
                  <li>
                    如果启动时启用了 <code className="font-mono text-foreground">--no-secrets</code>，终端不会打印明文 Token，请直接用自动打开的浏览器标签访问。
                  </li>
                </ul>
              </details>
            </CardContent>
          </Card>
        </div>
      </div>
    </main>
  );
}
