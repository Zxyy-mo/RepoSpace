import * as React from "react";
import { normalizeUrlOrigin } from "@/lib/presets";
import { Input, Label } from "./ui";
import { WorkerRelayDeployGuide } from "./WorkerRelayDeployGuide";

type Pairing = { relayBaseUrl: string; relayUrlApproved: boolean; relayAdminToken: string };

export function RelaySetupFields({
  context,
  values,
  onChange,
  paired,
  urlRef,
  approvalRef,
  error,
  children
}: {
  context: "setup" | "config";
  values: Pairing;
  onChange: (values: Pairing) => void;
  paired?: boolean;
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
          自行部署 Worker Relay 后，可将同一个项目地址添加到多个客户端，分别通过 OAuth 2.1 授权。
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
              我确认 <code className="font-mono text-foreground">{origin}</code> 归我所有，并允许向它发送配对令牌。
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
          <Label htmlFor={id + "-token"}>配对令牌（RELAY_ADMIN_TOKEN）</Label>
          <Input
            id={id + "-token"}
            type="password"
            autoComplete="off"
            value={values.relayAdminToken}
            onChange={(e) => onChange({ ...values, relayAdminToken: e.target.value })}
            placeholder={paired ? "已配对可留空" : "首次配对时填写"}
          />
          <p className="text-xs text-muted-foreground">仅在启动时用于配对，不会保存在项目中。</p>
        </div>
      )}
    </div>
  );
}
