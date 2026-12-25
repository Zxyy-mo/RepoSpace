import * as React from "react";
import { ChevronDown, LoaderCircle, X } from "lucide-react";
import { CopyButton } from "./CopyButton";
import { cn } from "@/lib/utils";

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "default" | "secondary" | "outline" | "ghost" | "destructive" | "danger-outline";
  size?: "default" | "sm" | "xs" | "lg" | "icon" | "icon-sm";
  loading?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = "default", size = "default", loading = false, disabled, type = "button", children, ...props }, ref) => {
    const variantClasses: Record<NonNullable<ButtonProps["variant"]>, string> = {
      default:
        "bg-primary text-primary-foreground shadow-xs [@media(hover:hover)]:hover:bg-[var(--primary-hover)]",
      secondary:
        "border border-border bg-secondary text-secondary-foreground [@media(hover:hover)]:hover:bg-selected",
      outline:
        "border border-input bg-card text-foreground shadow-xs [@media(hover:hover)]:hover:bg-secondary disabled:border-border",
      ghost:
        "text-foreground [@media(hover:hover)]:hover:bg-hover",
      destructive:
        "bg-destructive text-destructive-foreground shadow-xs [@media(hover:hover)]:hover:bg-[var(--destructive-hover)]",
      "danger-outline":
        "border border-destructive/35 bg-card text-destructive shadow-xs [@media(hover:hover)]:hover:border-destructive/55 [@media(hover:hover)]:hover:bg-[var(--badge-danger-bg)] [@media(hover:hover)]:hover:text-[var(--badge-danger-fg)]"
    };
    const sizeClasses: Record<NonNullable<ButtonProps["size"]>, string> = {
      default: "h-10 px-4 py-2 text-sm",
      sm: "h-9 px-3 text-sm",
      xs: "h-8 px-2.5 text-xs",
      lg: "h-11 px-5 text-base",
      icon: "size-10 p-0",
      "icon-sm": "size-8 p-0 touch-target"
    };
    const isDisabled = Boolean(disabled || loading);
    return (
      <button
        ref={ref}
        type={type}
        disabled={isDisabled}
        aria-busy={loading || undefined}
        data-loading={loading ? "" : undefined}
        className={cn(
          "inline-flex items-center justify-center gap-2 rounded-md font-medium whitespace-nowrap cursor-pointer select-none",
          "transition-[background-color,border-color,color,box-shadow,transform] duration-[var(--dur-fast)] ease-[var(--ease-out)] active:translate-y-px",
          "[&_svg]:shrink-0",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background",
          "disabled:pointer-events-none disabled:opacity-45",
          variantClasses[variant],
          sizeClasses[size],
          className
        )}
        {...props}
      >
        {loading && <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
        {children}
      </button>
    );
  }
);
Button.displayName = "Button";

export function Card({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn("studio-panel text-card-foreground", className)}
      {...props}
    />
  );
}

export function CardHeader({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("flex flex-col space-y-1 p-5 pb-3", className)} {...props} />;
}

export function CardTitle({ className, ...props }: React.HTMLAttributes<HTMLHeadingElement>) {
  return <h2 className={cn("text-base font-semibold tracking-tight text-foreground", className)} {...props} />;
}

export function CardDescription({ className, ...props }: React.HTMLAttributes<HTMLParagraphElement>) {
  return <p className={cn("text-xs text-muted-foreground leading-relaxed", className)} {...props} />;
}

export function CardContent({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("p-5 pt-2", className)} {...props} />;
}

type ToneVariant = "success" | "warning" | "info" | "destructive";

const TONE_TOKEN_PREFIX: Record<ToneVariant, string> = {
  success: "success",
  warning: "warning",
  info: "info",
  destructive: "danger"
};

function toneTokenStyle(variant: string): React.CSSProperties | undefined {
  const prefix = TONE_TOKEN_PREFIX[variant as ToneVariant];
  if (!prefix) return undefined;
  return {
    backgroundColor: `var(--badge-${prefix}-bg)`,
    color: `var(--badge-${prefix}-fg)`,
    borderColor: `var(--badge-${prefix}-border)`
  };
}

export type BadgeVariant = "default" | "secondary" | "outline" | "success" | "warning" | "destructive" | "info";

export function Badge({
  className,
  variant = "secondary",
  style,
  ...props
}: React.HTMLAttributes<HTMLSpanElement> & { variant?: BadgeVariant }) {
  const baseClass: Record<BadgeVariant, string> = {
    default: "border-transparent bg-primary text-primary-foreground",
    secondary: "border-transparent bg-secondary text-secondary-foreground",
    outline: "border-border bg-transparent text-muted-foreground",
    success: "",
    warning: "",
    info: "",
    destructive: ""
  };

  return (
    <span
      style={{ ...toneTokenStyle(variant), ...style }}
      className={cn(
        "inline-flex items-center gap-1 rounded-sm border px-2 py-0.5 text-xs font-medium leading-tight whitespace-nowrap",
        baseClass[variant],
        className
      )}
      {...props}
    />
  );
}

export type StatusTone = "success" | "warning" | "danger" | "neutral";

const STATUS_TONE_CLASS: Record<StatusTone, string> = {
  success: "bg-status-success",
  warning: "bg-status-warning",
  danger: "bg-status-danger",
  neutral: "bg-status-neutral"
};

export function StatusDot({
  tone = "neutral",
  pulse = false,
  className
}: {
  tone?: StatusTone;
  pulse?: boolean;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-block size-1.5 shrink-0 rounded-full",
        STATUS_TONE_CLASS[tone],
        pulse && "ring-[3px] ring-status-success/20",
        className
      )}
    />
  );
}

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement> & {
  controlSize?: "default" | "sm";
}>(
  ({ className, controlSize = "default", ...props }, ref) => (
    <input
      ref={ref}
      className={cn(
        "flex w-full min-w-0 rounded-md border border-input bg-card px-3 py-1.5 text-sm text-foreground",
        "transition-[background-color,border-color] duration-[var(--dur-fast)] ease-[var(--ease-out)]",
        "[@media(hover:hover)]:hover:bg-surface-1/65",
        controlSize === "sm" ? "h-9" : "h-10",
        "placeholder:text-muted-foreground/75 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:border-foreground/35",
        "aria-invalid:border-destructive aria-invalid:focus-visible:ring-destructive",
        "disabled:cursor-not-allowed disabled:opacity-50",
        className
      )}
      {...props}
    />
  )
);
Input.displayName = "Input";

export interface SelectProps extends React.SelectHTMLAttributes<HTMLSelectElement> {
  controlSize?: "default" | "sm";
  wrapperClassName?: string;
}

export const Select = React.forwardRef<HTMLSelectElement, SelectProps>(
  ({ className, wrapperClassName, controlSize = "default", children, ...props }, ref) => (
    <span className={cn("relative inline-flex w-full min-w-0", wrapperClassName)}>
      <select
        ref={ref}
        className={cn(
          "w-full min-w-0 cursor-pointer appearance-none truncate rounded-md border border-input bg-card pl-3 pr-8 text-sm text-foreground",
          "transition-[background-color,border-color] duration-[var(--dur-fast)] ease-[var(--ease-out)]",
          "[@media(hover:hover)]:hover:bg-surface-1/65",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:border-foreground/35",
          "aria-invalid:border-destructive aria-invalid:focus-visible:ring-destructive",
          "disabled:cursor-not-allowed disabled:opacity-50",
          controlSize === "sm" ? "h-9" : "h-10",
          className
        )}
        {...props}
      >
        {children}
      </select>
      <ChevronDown
        aria-hidden="true"
        className="pointer-events-none absolute right-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
      />
    </span>
  )
);
Select.displayName = "Select";

export function Label({ className, ...props }: React.LabelHTMLAttributes<HTMLLabelElement>) {
  return <label className={cn("text-sm font-medium leading-snug text-foreground", className)} {...props} />;
}

export function Switch({
  checked,
  onCheckedChange,
  disabled = false,
  id,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  className
}: {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  id?: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "touch-target relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors duration-[var(--dur-fast)] ease-[var(--ease-out)]",
        "has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring has-[:focus-visible]:ring-offset-2 has-[:focus-visible]:ring-offset-background",
        checked ? "border-brand bg-brand" : "border-input bg-secondary",
        disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer",
        className
      )}
    >
      <input
        id={id}
        type="checkbox"
        role="switch"
        checked={checked}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        onChange={(event) => onCheckedChange(event.target.checked)}
        className="peer absolute inset-0 m-0 size-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
      />
      <span
        aria-hidden="true"
        className={cn(
          "pointer-events-none inline-block size-3.5 rounded-full shadow-xs transition-transform duration-[var(--dur-fast)] ease-[var(--ease-out)]",
          checked
            ? "translate-x-[17px] bg-brand-foreground"
            : "translate-x-[2px] bg-foreground/75"
        )}
      />
    </span>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={cn("rounded-md bg-secondary/85 animate-pulse motion-reduce:animate-none", className)}
    />
  );
}

export type SegmentedOption<T extends string> = {
  value: T;
  label: React.ReactNode;
  title?: string;
};

export function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  scrollable = false,
  className
}: {
  value: T;
  options: ReadonlyArray<SegmentedOption<T>>;
  onChange: (next: T) => void;
  ariaLabel: string;
  scrollable?: boolean;
  className?: string;
}) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className={cn(
        "inline-flex max-w-full items-center gap-1 rounded-xl border border-border/60 bg-secondary p-1",
        scrollable ? "flex-nowrap segmented-scroll" : "flex-wrap",
        className
      )}
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={active}
            title={option.title}
            onClick={() => onChange(option.value)}
            className={cn(
              "inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md px-3 text-sm font-medium",
              "transition-[background-color,color,box-shadow] duration-[var(--dur-fast)] ease-[var(--ease-out)]",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              active
                ? "bg-surface-elevated text-foreground shadow-xs ring-1 ring-border"
                : "text-muted-foreground [@media(hover:hover)]:hover:text-foreground"
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

export function Alert({
  className,
  variant = "default",
  style,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & { variant?: "default" | ToneVariant }) {
  return (
    <div
      style={{ ...toneTokenStyle(variant), ...style }}
      className={cn(
        "rounded-lg border px-3.5 py-2.5 text-xs leading-relaxed",
        variant === "default" && "border-border bg-secondary/60 text-foreground",
        className
      )}
      {...props}
    />
  );
}

export function useVerticalOverflow<T extends HTMLElement>(
  ref: React.RefObject<T | null>,
  active: boolean,
  contentKey: unknown
): boolean {
  const [overflowing, setOverflowing] = React.useState(false);

  React.useLayoutEffect(() => {
    const element = ref.current;
    if (!element || !active) return;
    const measure = () => setOverflowing(element.scrollHeight - element.clientHeight > 1);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, active, contentKey]);

  return overflowing;
}

const CODE_BLOCK_VERTICAL_PADDING = "1.25rem";

export function CodeBlock({
  title,
  code,
  copyDisabled = false,
  wrap = true,
  collapsedLines = 8
}: {
  title: string;
  code: string;
  copyDisabled?: boolean;
  wrap?: boolean;
  collapsedLines?: number;
}) {
  const normalizedCode = code.replace(/^\n+|\n+$/g, "");
  const lineCount = normalizedCode ? normalizedCode.split("\n").length : 0;
  const collapsible = collapsedLines > 0;
  const [expanded, setExpanded] = React.useState(false);
  const preRef = React.useRef<HTMLPreElement>(null);
  const preId = React.useId();
  const isCollapsed = collapsible && !expanded;
  const overflowing = useVerticalOverflow(preRef, isCollapsed, `${normalizedCode}\u0000${wrap}\u0000${collapsedLines}`);
  const showToggle = collapsible && (overflowing || expanded);

  return (
    <div className="code-surface overflow-hidden rounded-xl border">
      <div className="flex min-h-9 items-center justify-between gap-2 border-b border-code-border bg-code-header pl-3.5 pr-1.5">
        <span className="min-w-0 truncate py-1.5 text-xs font-medium text-code-muted" title={title}>
          {title}
        </span>
        <CopyButton
          value={normalizedCode}
          disabled={copyDisabled}
          label="复制"
          size="xs"
          className="shrink-0 [&_button]:border-transparent [&_button]:bg-transparent [&_button]:text-code-muted [&_button]:shadow-none [@media(hover:hover)]:[&_button]:hover:bg-hover [@media(hover:hover)]:[&_button]:hover:text-code-foreground"
        />
      </div>
      <div className="relative">
        <pre
          id={preId}
          ref={preRef}
          style={isCollapsed ? { maxHeight: `calc(${collapsedLines}lh + ${CODE_BLOCK_VERTICAL_PADDING})` } : undefined}
          className={cn(
            "px-3.5 py-2.5 font-mono text-xs leading-5 text-code-foreground",
            wrap ? "whitespace-pre-wrap [overflow-wrap:anywhere]" : "scroll-area overflow-x-auto whitespace-pre",
            isCollapsed && (wrap ? "overflow-hidden" : "overflow-y-hidden")
          )}
        >
          <code>{normalizedCode}</code>
        </pre>
        {isCollapsed && overflowing && (
          <div aria-hidden="true" className="code-fade pointer-events-none absolute inset-x-0 bottom-0 h-10" />
        )}
      </div>
      {showToggle && (
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={preId}
          onClick={() => setExpanded((prev) => !prev)}
          className={cn(
            "flex h-7 w-full cursor-pointer items-center justify-center gap-1 border-t border-code-border text-xs font-medium text-code-muted transition-colors",
            "[@media(hover:hover)]:hover:bg-hover [@media(hover:hover)]:hover:text-code-foreground",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          )}
        >
          <ChevronDown className={cn("size-3 transition-transform", expanded && "rotate-180")} aria-hidden="true" />
          {expanded ? "收起" : `展开全部（${lineCount} 行）`}
        </button>
      )}
    </div>
  );
}

export function ModalDialog({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  maxWidthClass,
  preventDismiss = false
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
  maxWidthClass?: string;
  preventDismiss?: boolean;
}) {
  const dialogRef = React.useRef<HTMLDialogElement>(null);
  const titleId = React.useId();

  React.useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  function requestDismiss() {
    if (preventDismiss) return;
    dialogRef.current?.close();
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onCancel={(event) => {
        if (preventDismiss) {
          event.preventDefault();
        }
      }}
      onClose={() => {
        if (dialogRef.current) {
          dialogRef.current.returnValue = "";
        }
        onClose();
      }}
      onClick={(event) => {
        if (preventDismiss) return;
        if (event.target === dialogRef.current) {
          const rect = dialogRef.current.getBoundingClientRect();
          const clickedOutside =
            event.clientX < rect.left ||
            event.clientX > rect.right ||
            event.clientY < rect.top ||
            event.clientY > rect.bottom;
          if (clickedOutside) {
            requestDismiss();
          }
        }
      }}
      className={cn("studio-modal", maxWidthClass)}
    >
      <div className="studio-modal-header flex shrink-0 items-start justify-between gap-3 border-b border-border px-5 py-4 sm:px-6">
        <div className="min-w-0">
          <h1 id={titleId} className="text-xl font-semibold tracking-tight text-foreground">
            {title}
          </h1>
          {description && <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{description}</p>}
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="关闭弹窗"
          disabled={preventDismiss}
          onClick={requestDismiss}
        >
          <X className="size-4" aria-hidden="true" />
        </Button>
      </div>
      <div className="scroll-area min-h-0 flex-1 overflow-y-auto px-5 py-5 sm:px-6">{children}</div>
      {footer && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border bg-muted/40 px-5 py-3 sm:px-6">
          {footer}
        </div>
      )}
    </dialog>
  );
}

// Keeps a failing tab from blanking the whole Studio; other tabs stay usable.
export class PanelErrorBoundary extends React.Component<
  { children: React.ReactNode; resetKey?: string },
  { error?: Error }
> {
  state: { error?: Error } = {};

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidUpdate(previous: { resetKey?: string }) {
    if (previous.resetKey !== this.props.resetKey && this.state.error) this.setState({ error: undefined });
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="p-5">
        <Alert variant="destructive" role="alert" className="flex flex-wrap items-center gap-3">
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
            这个页面显示出错：{this.state.error.message}。其他标签页不受影响；刷新页面或重启 Studio 后再试。
          </span>
          <Button size="xs" variant="outline" onClick={() => this.setState({ error: undefined })}>重试</Button>
        </Alert>
      </div>
    );
  }
}
