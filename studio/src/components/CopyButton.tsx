import * as React from "react";
import { Check, Copy, AlertCircle } from "lucide-react";
import { Button } from "@/components/ui";
import { canCopyValue } from "@/lib/connection";
import { cn } from "@/lib/utils";

let lastAnnouncement = "";

function legacyCopyFallback(text: string, hostElement: HTMLElement | null): boolean {
  const previousFocus = document.activeElement as HTMLElement | null;
  const mountTarget = hostElement?.closest("dialog") ?? document.body;
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.cssText = "position:fixed;inset-block-start:0;opacity:0;pointer-events:none";
  mountTarget.append(textarea);
  textarea.focus({ preventScroll: true });
  textarea.select();
  try {
    return document.execCommand("copy");
  } finally {
    textarea.remove();
    previousFocus?.focus?.({ preventScroll: true });
  }
}

export function CopyButton({
  value,
  disabled = false,
  label = "复制",
  ariaLabel,
  compact = false,
  className,
  size = "sm"
}: {
  value: string | (() => Promise<string>);
  disabled?: boolean;
  label?: string;
  ariaLabel?: string;
  compact?: boolean;
  className?: string;
  size?: "xs" | "sm" | "default" | "icon";
}) {
  const canCopy = typeof value === "function" ? !disabled : canCopyValue(value, disabled);
  const [state, setState] = React.useState<"idle" | "copied" | "failed">("idle");
  const [statusMessage, setStatusMessage] = React.useState("");
  const buttonRef = React.useRef<HTMLButtonElement>(null);
  const timerRef = React.useRef<number | undefined>(undefined);
  const rafRef = React.useRef<number | undefined>(undefined);
  const attemptSeqRef = React.useRef(0);
  const mountedRef = React.useRef(true);

  React.useEffect(() => {
    attemptSeqRef.current += 1;
    setState("idle");
    setStatusMessage("");
  }, [value]);

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      attemptSeqRef.current += 1;
      if (timerRef.current !== undefined) window.clearTimeout(timerRef.current);
      if (rafRef.current !== undefined) window.cancelAnimationFrame(rafRef.current);
    };
  }, []);

  async function handleCopy() {
    if (!canCopy) return;
    const attemptSeq = ++attemptSeqRef.current;
    let capturedValue = "";
    if (timerRef.current !== undefined) window.clearTimeout(timerRef.current);
    if (rafRef.current !== undefined) window.cancelAnimationFrame(rafRef.current);

    let ok = false;
    try {
      capturedValue = typeof value === "function" ? await value() : value;
      if (!mountedRef.current || attemptSeq !== attemptSeqRef.current) return;
      if (!capturedValue) throw new Error("无法读取凭据");
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(capturedValue);
        ok = true;
      } else {
        ok = !!capturedValue && legacyCopyFallback(capturedValue, buttonRef.current);
      }
    } catch {
      if (!mountedRef.current || attemptSeq !== attemptSeqRef.current) return;
      try {
        ok = !!capturedValue && legacyCopyFallback(capturedValue, buttonRef.current);
      } catch {
        ok = false;
      }
    }

    if (!mountedRef.current || attemptSeq !== attemptSeqRef.current) return;

    let message = ok ? "已复制" : "复制失败";
    if (message === lastAnnouncement) message += "\u00A0";
    lastAnnouncement = message;

    setState(ok ? "copied" : "failed");
    setStatusMessage("");
    rafRef.current = requestAnimationFrame(() => {
      if (!mountedRef.current || attemptSeq !== attemptSeqRef.current) return;
      setStatusMessage(message);
    });

    timerRef.current = window.setTimeout(() => {
      if (!mountedRef.current || attemptSeq !== attemptSeqRef.current) return;
      setState("idle");
      setStatusMessage("");
    }, 2200);
  }

  const iconClass = size === "xs" ? "size-3 shrink-0" : "size-3.5 shrink-0";

  return (
    <span className={cn("relative inline-flex items-center gap-1.5", className)}>
      <Button
        ref={buttonRef}
        type="button"
        variant="outline"
        size={size}
        className={cn(
          size === "xs" && "touch-target",
          compact && "max-sm:h-9 max-sm:min-w-9 max-sm:px-2 max-[380px]:w-9",
          state === "copied" && "border-status-success/40 text-status-success"
        )}
        disabled={!canCopy}
        title={!canCopy ? "请先启动服务并显示明文" : undefined}
        onClick={() => void handleCopy()}
        aria-label={size === "icon" ? (ariaLabel ?? label) : undefined}
        data-copied={state === "copied" ? "" : undefined}
        data-failed={state === "failed" ? "" : undefined}
      >
        <span className="relative inline-grid place-items-center" aria-hidden="true">
          <Copy
            className={cn(
              iconClass,
              "[grid-area:1/1] transition-[opacity,transform] duration-[var(--dur-fast)] ease-[var(--ease-out)]",
              state === "idle" ? "scale-100 opacity-100" : "scale-75 opacity-0"
            )}
          />
          <Check
            className={cn(
              iconClass,
              "[grid-area:1/1] text-status-success transition-[opacity,transform] duration-[var(--dur-fast)] ease-[var(--ease-out)]",
              state === "copied" ? "scale-100 opacity-100" : "scale-75 opacity-0"
            )}
          />
          <AlertCircle
            className={cn(
              iconClass,
              "[grid-area:1/1] text-status-danger transition-[opacity,transform] duration-[var(--dur-fast)] ease-[var(--ease-out)]",
              state === "failed" ? "scale-100 opacity-100" : "scale-75 opacity-0"
            )}
          />
        </span>
        {size !== "icon" && (
          <span
            className={cn(
              "inline-grid items-center text-center",
              compact && "max-[380px]:sr-only"
            )}
          >
            <span
              className={cn(
                "[grid-area:1/1] transition-opacity duration-[var(--dur-fast)] ease-[var(--ease-out)]",
                state === "idle" ? "opacity-100" : "opacity-0 select-none"
              )}
              aria-hidden={state !== "idle"}
            >
              {label}
            </span>
            <span
              className={cn(
                "[grid-area:1/1] transition-opacity duration-[var(--dur-fast)] ease-[var(--ease-out)]",
                state === "copied" ? "opacity-100" : "opacity-0 select-none"
              )}
              aria-hidden={state !== "copied"}
            >
              已复制
            </span>
            <span
              className={cn(
                "[grid-area:1/1] transition-opacity duration-[var(--dur-fast)] ease-[var(--ease-out)]",
                state === "failed" ? "opacity-100" : "opacity-0 select-none"
              )}
              aria-hidden={state !== "failed"}
            >
              失败
            </span>
          </span>
        )}
      </Button>
      <span role="status" className="sr-only">
        {statusMessage}
      </span>
    </span>
  );
}
