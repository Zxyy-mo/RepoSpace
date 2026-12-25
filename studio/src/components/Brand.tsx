import type { ReactNode } from "react";
import { type LucideIcon, FolderOpen, Sparkles } from "lucide-react";
import { cn } from "@/lib/utils";

export function Brand({
  className,
  size = "default"
}: {
  className?: string;
  size?: "default" | "sm";
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center font-semibold tracking-[-0.04em] text-foreground select-none",
        size === "sm" ? "gap-2 text-base" : "gap-2.5 text-xl",
        className
      )}
    >
      <img
        src="/repospace.svg"
        alt=""
        className={cn(
          "shrink-0 rounded-md shadow-xs",
          size === "sm" ? "size-7" : "size-8"
        )}
      />
      <span>RepoSpace</span>
    </span>
  );
}

// The three layers of the mark connect a project folder to an AI client.
export function WorkspaceIllustration() {
  return (
    <div aria-hidden="true" className="workspace-illustration">
      <svg viewBox="0 0 540 184" fill="none" className="relative w-full overflow-visible">
        <defs>
          <linearGradient id="plate" x1="0" x2="0.9" y1="0" y2="1">
            <stop stopColor="var(--surface-elevated)" />
            <stop offset="1" stopColor="var(--secondary)" />
          </linearGradient>
          <linearGradient id="lid" x1="0" x2=".8" y1="0" y2="1">
            <stop stopColor="var(--foreground)" />
            <stop offset="1" stopColor="color-mix(in srgb, var(--foreground) 84%, var(--background))" />
          </linearGradient>
          <path
            id="deck"
            d="M-72 -5 -10 -38 Q0 -43 10 -38 L72 -5 Q82 0 72 5 L10 38 Q0 43 -10 38 L-72 5 Q-82 0 -72 -5Z"
          />
        </defs>
        <g stroke="currentColor" strokeWidth="1.2" opacity=".28">
          <path d="M82 92h49q10 0 17 6l19 16q7 6 17 6h39M458 92h-49q-10 0-17 6l-19 16q-7 6-17 6h-39" />
          <path
            strokeDasharray="4 5"
            d="M16 92h116q10 0 17-6l20-17q7-6 17-6h36m302 29H408q-10 0-17-6l-20-17q-7-6-17-6h-36"
          />
          <path d="M132 36h10m-5-5v10m238 107h10m-5-5v10M127 145h8m-4-4v8M391 32h8m-4-4v8" />
        </g>
        {[82, 458].map((cx) => (
          <g key={cx} transform={`translate(${cx},92)`}>
            <rect
              x="-25"
              y="-25"
              width="50"
              height="50"
              rx="14"
              fill="var(--card)"
              stroke="var(--input)"
              className="diagram-shadow"
            />
            {cx === 82 ? (
              <FolderOpen x="-12" y="-12" strokeWidth={1.6} />
            ) : (
              <Sparkles x="-12" y="-12" strokeWidth={1.6} />
            )}
          </g>
        ))}
        <g>
          <circle cx="155" cy="104" r="6.5" fill="var(--brand-soft)" />
          <circle cx="385" cy="104" r="6.5" fill="var(--brand-soft)" />
          <circle cx="155" cy="104" r="3" fill="var(--brand)" />
          <circle cx="385" cy="104" r="3" fill="var(--brand)" />
        </g>
        <g transform="translate(270 122)" className="diagram-shadow" stroke="var(--input)">
          {[0, -26, -52].map((y) => (
            <g key={y} transform={`translate(0 ${y})`}>
              <path
                d="M-77 0v7q0 3 5 6l62 33q10 5 20 0l62-33q5-3 5-6V0"
                fill={y === -52 ? "var(--foreground)" : "var(--secondary)"}
              />
              <use href="#deck" fill={y === -52 ? "url(#lid)" : "url(#plate)"} />
            </g>
          ))}
          <path
            d="m-19-60-14 8 14 8m38-16 14 8-14 8"
            stroke="var(--background)"
            strokeWidth="4.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M9-66-9-38"
            stroke="var(--brand-inverted)"
            strokeWidth="4.8"
            strokeLinecap="round"
          />
        </g>
      </svg>
    </div>
  );
}

// A common footprint keeps the connection map and empty states in the same perspective.
function Deck({ y }: { y: number }) {
  return (
    <g transform={`translate(50 ${y})`} stroke="var(--input)" strokeWidth="1">
      <path
        d="M-39 0v4q0 2 3 3.5l31 16q5 2.5 10 0l31-16q3-1.5 3-3.5V0Z"
        fill="var(--secondary)"
      />
      <path
        d="M-36-3-5-19q5-2.5 10 0L36-3q6 3 0 6L5 19q-5 2.5-10 0L-36 3q-6-3 0-6Z"
        fill="var(--surface-elevated)"
      />
      <path d="M-33 6 0 23 33 6" opacity=".12" stroke="var(--foreground)" />
    </g>
  );
}

export function EmptyState({
  icon: Icon,
  title,
  headingLevel = "h2",
  children,
  action
}: {
  icon: LucideIcon;
  title: string;
  headingLevel?: "h2" | "h3";
  children: ReactNode;
  action?: ReactNode;
}) {
  const Heading = headingLevel;
  return (
    <section className="studio-panel overflow-hidden px-5 py-9 text-center sm:py-12">
      <div aria-hidden="true" className="studio-grid relative mx-auto mb-4 w-full max-w-sm">
        <svg className="diagram-shadow relative mx-auto h-22" viewBox="0 0 100 96" fill="none">
          <Deck y={64} />
          <Deck y={53} />
          <rect x="26" y="5" width="48" height="48" rx="14" fill="var(--foreground)" />
          <Icon x="38" y="17" color="var(--background)" strokeWidth={1.65} />
          <circle cx="64.5" cy="14.5" r="3" fill="var(--brand-inverted)" />
        </svg>
      </div>
      <Heading className="text-lg font-semibold tracking-tight text-foreground sm:text-xl">{title}</Heading>
      <p className="mx-auto mt-2 max-w-md text-sm leading-6 text-balance text-muted-foreground">{children}</p>
      {action && <div className="mt-5">{action}</div>}
    </section>
  );
}
