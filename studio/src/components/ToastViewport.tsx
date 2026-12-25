import { X } from "lucide-react";
import { StatusDot } from "./ui";

export type ToastNotice = {
  id: number;
  variant: "success" | "destructive" | "warning" | "info";
  text: string;
};

export function ToastViewport({
  toasts,
  onDismiss,
  onPause,
  onResume
}: {
  toasts: ToastNotice[];
  onDismiss: (id: number) => void;
  onPause?: (id: number) => void;
  onResume?: (id: number) => void;
}) {
  if (toasts.length === 0) return null;

  return (
    <div
      aria-live="polite"
      aria-relevant="additions"
      className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-[min(24rem,calc(100vw-2rem))] flex-col gap-2"
    >
      {toasts.map((toast) => {
        const tone =
          toast.variant === "success"
            ? "success"
            : toast.variant === "destructive"
              ? "danger"
              : toast.variant === "warning"
                ? "warning"
                : "neutral";
        return (
          <div
            key={toast.id}
            onMouseEnter={() => onPause?.(toast.id)}
            onMouseLeave={() => onResume?.(toast.id)}
            onFocus={() => onPause?.(toast.id)}
            onBlur={() => onResume?.(toast.id)}
            className="studio-toast pointer-events-auto flex items-start gap-2.5 rounded-xl border border-border bg-surface-elevated px-3.5 py-3 text-sm"
          >
            <StatusDot tone={tone} className="mt-1.5" />
            <p className="min-w-0 flex-1 text-xs leading-relaxed text-foreground [overflow-wrap:anywhere]">
              {toast.text}
            </p>
            <button
              type="button"
              aria-label="关闭通知"
              onClick={() => onDismiss(toast.id)}
              className="touch-target -mr-1 -mt-0.5 shrink-0 cursor-pointer rounded p-1 text-muted-foreground transition-colors [@media(hover:hover)]:hover:bg-hover [@media(hover:hover)]:hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
