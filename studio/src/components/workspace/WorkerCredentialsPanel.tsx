import * as React from "react";
import { Eye, EyeOff, KeyRound } from "lucide-react";
import { workerCredential, type WorkerCredentialSummary } from "@/lib/workspace";
import { CopyButton } from "../CopyButton";
import { Alert, Button, Input, Label } from "../ui";

type Field = "token" | "password";
const fields = [
  { field: "token", title: "管理令牌", name: "RELAY_ADMIN_TOKEN" },
  { field: "password", title: "浏览器审批密码", name: "RELAY_ADMIN_PASSWORD" }
] as const;

function SavedValue({ origin, field, title, name }: { origin: string; field: Field; title: string; name: string }) {
  const [value, setValue] = React.useState("");
  const [error, setError] = React.useState("");
  const sequence = React.useRef(0);
  const hide = React.useCallback(() => {
    sequence.current++;
    setValue("");
  }, []);
  React.useEffect(() => {
    window.addEventListener("blur", hide);
    document.addEventListener("visibilitychange", hide);
    return () => {
      sequence.current++;
      window.removeEventListener("blur", hide);
      document.removeEventListener("visibilitychange", hide);
    };
  }, [hide]);
  React.useEffect(() => {
    if (!value) return;
    const timer = window.setTimeout(hide, 30000);
    return () => window.clearTimeout(timer);
  }, [value, hide]);
  const read = React.useCallback(async () => {
    setError("");
    const response = await workerCredential({ action: "reveal", origin, field });
    return response.value ?? "";
  }, [origin, field]);
  async function toggle() {
    if (value) return hide();
    const attempt = ++sequence.current;
    try {
      const secret = await read();
      if (attempt === sequence.current && !document.hidden) setValue(secret);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <div className="space-y-1.5 border-t py-3 last:pb-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="font-medium">{title}</div>
          <code className="text-xs text-muted-foreground">{name}</code>
        </div>
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="xs" aria-label={(value ? "隐藏" : "查看") + title} onClick={toggle}>
            {value ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
            {value ? "隐藏" : "查看"}
          </Button>
          <CopyButton value={read} label={"复制" + (field === "token" ? "令牌" : "密码")} size="xs" />
        </div>
      </div>
      {value && <code className="block select-all break-all rounded-md bg-background p-2 text-xs">{value}</code>}
      {error && <Alert variant="destructive">{error}</Alert>}
    </div>
  );
}

export function WorkerCredentialsPanel({
  origin,
  saved,
  pairingToken,
  windows,
  refresh
}: {
  origin: string;
  saved?: WorkerCredentialSummary;
  pairingToken?: string;
  windows: boolean;
  refresh: (savedToken?: string) => Promise<void>;
}) {
  const hasSecrets = saved?.hasToken || saved?.hasPassword;
  const [editing, setEditing] = React.useState(false);
  const [confirm, setConfirm] = React.useState(false);
  const [manualToken, setManualToken] = React.useState("");
  const token = pairingToken ?? manualToken;
  const [password, setPassword] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  function reset() {
    setEditing(false);
    setConfirm(false);
    setManualToken("");
    setPassword("");
    setError("");
  }
  async function change(action: "save" | "forget") {
    setBusy(true);
    setError("");
    try {
      await workerCredential(
        action === "forget"
          ? { action, origin }
          : {
              action,
              origin,
              token: token.trim() || undefined,
              password: password.trim() || undefined
            }
      );
      reset();
      await refresh(action === "save" ? token.trim() : undefined);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="rounded-xl border bg-secondary/30 p-3 sm:px-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="flex items-center gap-2 font-medium">
          <KeyRound className="size-4 text-brand" />
          Worker 凭据
        </h4>
        {!confirm && !editing && (
          <div className="flex gap-1">
            <Button size="xs" variant="outline" onClick={() => setEditing(true)}>
              {saved?.hasToken && saved.hasPassword ? "更新本机凭据" : "补录凭据"}
            </Button>
            {saved && (
              <Button size="xs" variant="ghost" onClick={() => setConfirm(true)}>
                {hasSecrets ? "移除" : "移除地址"}
              </Button>
            )}
          </div>
        )}
      </div>
      <p className="mt-1 text-xs leading-5 text-muted-foreground">
        {windows ? "凭据由当前 Windows 账户加密。" : "凭据以明文保存在仅当前用户可读的本机文件中。"}
        {saved?.hasToken ? "新增项目时自动使用此 Worker 的管理令牌。" : "尚未保存管理令牌。"}
        {saved && !saved.hasPassword && "浏览器审批密码可单独补录。"}
        {hasSecrets && "查看后 30 秒自动隐藏。"}
      </p>
      {editing ? (
        <div className="mt-3 space-y-2">
          <p className="text-xs">仅更新本机记录，留空保留原值。不会修改 Cloudflare 上的密钥。</p>
          {pairingToken !== undefined && (
            <p className="text-xs text-muted-foreground">上方填写的管理令牌会一并保存。只补录密码时，请将令牌留空。</p>
          )}
          {fields
            .filter(({ field }) => field !== "token" || pairingToken === undefined)
            .map(({ field, name, title }) => (
              <div key={field} className="space-y-1">
                <Label htmlFor={"save-worker-" + field}>
                  {title}（{name}）
                </Label>
                <Input
                  id={"save-worker-" + field}
                  type="password"
                  autoComplete="new-password"
                  disabled={busy}
                  value={field === "token" ? token : password}
                  maxLength={field === "token" ? 512 : 4096}
                  onChange={(e) => (field === "token" ? setManualToken : setPassword)(e.target.value)}
                />
              </div>
            ))}
          <div className="flex gap-2">
            <Button size="sm" disabled={busy || (!token.trim() && !password.trim())} onClick={() => change("save")}>
              保存到本机
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={reset}>
              取消
            </Button>
          </div>
        </div>
      ) : confirm ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <span>{hasSecrets ? "移除本机保存的凭据？中继会继续运行。请先备份，移除后无法找回。" : "移除本机保存的地址？Cloudflare 域名绑定会保留。"}</span>
          <Button size="sm" disabled={busy} onClick={() => change("forget")}>
            确认移除
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={reset}>
            取消
          </Button>
        </div>
      ) : (
        saved && hasSecrets && (
          <div className="mt-3">
            {fields.map(
              (info) =>
                (info.field === "token" ? saved.hasToken : saved.hasPassword) && (
                  <SavedValue key={info.field + saved.updatedAt} origin={origin} {...info} />
                )
            )}
          </div>
        )
      )}
      {error && (
        <Alert variant="destructive" className="mt-2">
          {error}
        </Alert>
      )}
    </div>
  );
}
