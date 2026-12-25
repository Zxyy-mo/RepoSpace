import * as React from "react";
import type { PublicRelayAccess } from "@/lib/connection";
import { normalizeUrlOrigin, safetyShortLabel } from "@/lib/presets";
import { Alert, Input, Label } from "./ui";
import { WorkerRelayDeployGuide } from "./WorkerRelayDeployGuide";

type Pairing = { relayBaseUrl: string; relayUrlApproved: boolean; relayAdminToken: string };

export function RelayRenewalNotice({ access }: { access: PublicRelayAccess }) {
  if (!access.renew) return null;
  return (
    <Alert variant="warning" role="status" className="text-xs leading-5">
      {access.action === "capabilities"
        ? `启用「${safetyShortLabel(access.safetyMode)}」会增加此项目的 MCP 权限。`
        : "此连接器需要更新 OAuth 授权。"}
      {access.useEnvironment
        ? "启动时会使用本机环境中的管理令牌。"
        : access.needsToken ? "启动前请填写 Worker 管理令牌。" : ""}
      更新后，此项目已连接的客户端需要分别重新授权。
    </Alert>
  );
}

export function RelaySetupFields({
  context,
  values,
  onChange,
  access,
  tokenRef,
  urlRef,
  approvalRef,
  error,
  children
}: {
  context: "setup" | "config";
  values: Pairing;
  onChange: (values: Pairing) => void;
  access: PublicRelayAccess;
  tokenRef?: React.Ref<HTMLInputElement>;
  urlRef?: React.Ref<HTMLInputElement>;
  approvalRef?: React.Ref<HTMLInputElement>;
  error?: { field: string; message: string } | null;
  children?: React.ReactNode;
}) {
  const uniqueId = React.useId();
  const id = context === "config" ? "cfg-relay-url" : uniqueId;
  const [touched, setTouched] = React.useState(false);
  const origin = normalizeUrlOrigin(values.relayBaseUrl);
  const hasUrl = Boolean(values.relayBaseUrl.trim());
  const invalid = touched && hasUrl && !origin;
  const urlError =
    error?.field === "relayBaseUrl"
      ? error.message
      : invalid
        ? "请使用以 https:// 开头的中继地址，去掉路径、参数和登录信息。"
        : null;

  return (
    <div className="space-y-3 pt-2 [overflow-wrap:anywhere]">
      <div className="space-y-1">
        <h3 className="text-sm font-semibold text-foreground">连接你的 Cloudflare 中继</h3>
        <p className="text-xs leading-relaxed text-muted-foreground">
          在这里填入 Worker 的域名。启动后，复制「快速接入」中的完整项目 MCP 地址，添加到 Gemini 的「关联应用」或其他客户端，分别通过 OAuth 2.1 授权。
        </p>
      </div>
      <WorkerRelayDeployGuide deployed={Boolean(origin)} context={context} />
      {children}
      <div className="space-y-1.5">
        <Label htmlFor={id}>中继地址（Worker Base URL）</Label>
        <Input
          ref={urlRef}
          id={id}
          type="url"
          autoComplete="off"
          spellCheck={false}
          value={values.relayBaseUrl}
          aria-invalid={Boolean(urlError)}
          aria-describedby={urlError ? id + "-error" : undefined}
          onBlur={() => setTouched(true)}
          onChange={(e) => {
            const relayBaseUrl = e.target.value;
            const next = normalizeUrlOrigin(relayBaseUrl);
            onChange(
              next && origin === next
                ? { ...values, relayBaseUrl }
                : { relayBaseUrl, relayUrlApproved: false, relayAdminToken: "" }
            );
          }}
          placeholder="https://repospace-relay.your-name.workers.dev"
          className="font-mono text-xs"
        />
        {urlError && (
          <p id={id + "-error"} role="alert" className="text-xs text-destructive">
            {urlError}
          </p>
        )}
        {origin && (
          <label className="flex cursor-pointer items-start gap-2 pt-1 text-xs leading-relaxed text-muted-foreground">
            <input
              ref={approvalRef}
              type="checkbox"
              checked={values.relayUrlApproved}
              onChange={(e) =>
                onChange({
                  ...values,
                  relayUrlApproved: e.target.checked,
                  relayAdminToken: e.target.checked ? values.relayAdminToken : ""
                })
              }
              className="mt-1 size-3.5 shrink-0"
            />
            <span>
              我确认 <code className="font-mono text-foreground">{origin}</code> 归我所有，并允许向它发送管理令牌。
            </span>
          </label>
        )}
        {error?.field === "relayUrlApproved" && (
          <p role="alert" className="text-xs text-destructive">
            {error.message}
          </p>
        )}
      </div>
      {origin && values.relayUrlApproved && (
        <div className="space-y-1.5">
          <Label htmlFor={id + "-token"}>Worker 管理令牌（RELAY_ADMIN_TOKEN）</Label>
          <Input
            ref={tokenRef}
            id={id + "-token"}
            type="password"
            autoComplete="off"
            aria-describedby={id + "-token-hint"}
            value={values.relayAdminToken}
            onChange={(e) => onChange({ ...values, relayAdminToken: e.target.value })}
            placeholder={access.useEnvironment ? "已从本机环境读取，可留空"
              : access.renew ? "更新授权时填写"
              : access.action === "reuse" ? "可沿用现有配对，留空即可"
              : access.action === "pair" ? "首次配对时填写" : "输入部署时生成的管理令牌"}
          />
          {error?.field === "relayAdminToken" && <p role="alert" className="text-xs text-destructive">{error.message}</p>}
          <p id={id + "-token-hint"} className="text-xs leading-5 text-muted-foreground">
            {access.renew ? "更新授权需要部署 Worker 时生成的管理令牌。"
              : access.action === "pair" ? "此连接器尚未配对，首次启动需要管理令牌。"
              : "首次配对或新增权限时需要管理令牌。"}
            表单中的令牌仅用于本次操作，不保存到项目。
          </p>
          {access.needsToken && (
            <details className="studio-disclosure text-xs leading-5 text-muted-foreground">
              <summary className="cursor-pointer font-medium">如何避免重复填写？</summary>
              <p className="mt-1">
                在工作区外、仅当前用户可读写的 <code>~/.repospace/studio.env</code> 中设置
                <code> RELAY_BASE_URL</code> 和 <code>RELAY_ADMIN_TOKEN</code>，然后重启 Studio。
                Studio 只会对地址匹配的 Worker 使用该令牌。
              </p>
            </details>
          )}
        </div>
      )}
    </div>
  );
}
