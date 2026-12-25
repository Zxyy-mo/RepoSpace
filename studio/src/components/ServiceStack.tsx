import "./service-stack.css";
import * as React from "react";
import { Activity, Clock3, LoaderCircle, Power, SlidersHorizontal } from "lucide-react";
import { type bridgeActivity, formatBridgeUptime } from "@/lib/connection";

type ActivitySignal = ReturnType<typeof bridgeActivity>;
type Phase = "starting" | "stopping" | "restarting" | "running" | "stopped";

function Uptime({ startedAt }: { startedAt: string }) {
  const [now, setNow] = React.useState(Date.now);
  React.useEffect(() => {
    const tick = () => setNow(Date.now());
    const timer = window.setInterval(tick, 1000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      document.removeEventListener("visibilitychange", tick);
      window.clearInterval(timer);
    };
  }, []);
  return <time dateTime={startedAt}>{formatBridgeUptime(startedAt, now)}</time>;
}

// Treat the first visible snapshot as a baseline, including after switching projects or tabs.
function useCallPulse(session: string, signal: ActivitySignal) {
  const last = React.useRef<{ session: string; kind: string; value: number } | null>(null);
  const [pulse, setPulse] = React.useState(0);
  const kind = signal?.kind;
  const value = signal?.value;
  React.useEffect(() => {
    const reset = () => {
      last.current = null;
    };
    document.addEventListener("visibilitychange", reset);
    return () => document.removeEventListener("visibilitychange", reset);
  }, []);
  React.useEffect(() => {
    const previous = last.current;
    if (!kind || value === undefined || document.hidden) {
      last.current = null;
      setPulse(0);
      return;
    }
    if (previous?.session === session && previous.kind === kind && value > previous.value) {
      setPulse((n) => n + 1);
    } else {
      setPulse(0);
    }
    last.current = { session, kind, value };
  }, [session, kind, value]);
  return pulse;
}

const lid = "M-63-5 -9-33Q0-37.5 9-33L63-5Q73 0 63 5L9 33Q0 37.5-9 33L-63 5Q-73 0-63-5Z";
const edge = "M-68 0V7Q-68 10-63 12L-9 40Q0 44.5 9 40L63 12Q68 10 68 7V0";
const seam = "M-64 10 -9 38Q0 42.5 9 38L64 10";

function StackArt() {
  const id = React.useId();
  return (
    <svg className="stack-art" viewBox="0 0 184 128" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id={id + "-plate"} x1="0" y1="0" x2="1" y2=".7">
          <stop stopColor="var(--surface-elevated)" />
          <stop offset="1" stopColor="var(--secondary)" />
        </linearGradient>
        <linearGradient id={id + "-metal"}>
          <stop stopColor="var(--secondary)" />
          <stop offset=".45" stopColor="var(--card)" />
          <stop offset=".54" stopColor="var(--secondary)" />
          <stop offset="1" stopColor="color-mix(in srgb, var(--foreground) 18%, var(--card))" />
        </linearGradient>
        <linearGradient id={id + "-lid"} x1="0" y1="0" x2=".7" y2="1">
          <stop stopColor="color-mix(in srgb, var(--foreground) 73%, var(--card))" />
          <stop offset=".8" stopColor="var(--foreground)" />
        </linearGradient>
      </defs>
      <g transform="translate(92 80)" strokeLinejoin="round" strokeLinecap="round">
        <path d={lid} transform="translate(0 10) scale(1.18)" stroke="var(--input)" strokeDasharray="2 5" />
        {[0, 1, 2].map((n) => (
          <g className={`stack-deck stack-deck-${n}`} key={n}>
            <path d={edge} fill={n === 2 ? "var(--foreground)" : `url(#${id}-metal)`} stroke="var(--input)" />
            <path d={lid} fill={`url(#${id}-${n === 2 ? "lid" : "plate"})`} stroke="var(--input)" />
            <path
              d={lid}
              transform="scale(.94 .92)"
              stroke={n === 2 ? "var(--background)" : "var(--foreground)"}
              opacity=".1"
            />
            {n === 2 ? (
              <>
                <path d="m-16-7-12 7 12 7m32-14 12 7-12 7" stroke="var(--background)" strokeWidth="4" />
                <path d="M8-12-8 12" stroke="var(--background)" strokeWidth="4.2" className="stack-bridge" />
                <path d="m26 29 8-4" stroke="var(--background)" strokeWidth="2.6" className="stack-led" />
              </>
            ) : (
              <>
                <path d={seam} stroke="var(--input)" />
                <path d={seam} className="stack-glint" strokeWidth="1.8" pathLength="100" />
              </>
            )}
          </g>
        ))}
      </g>
    </svg>
  );
}

function Trace({ side, pulse }: { side: "left" | "right"; pulse: number }) {
  const line = "M4 22H54C70 22 70 8 86 8H156";
  return (
    <svg
      aria-hidden="true"
      className={`stack-trace stack-trace-${side}`}
      viewBox="0 0 160 36"
      preserveAspectRatio="none"
      fill="none"
    >
      <path d="M4 8H54C70 8 70 22 86 22H156" stroke="currentColor" strokeDasharray="3 4" />
      <path d={line} stroke="currentColor" />
      <circle cx="5" cy="22" r="2.8" fill="var(--card)" stroke="var(--muted-foreground)" />
      {pulse > 0 && (
        <path key={pulse} className="stack-pulse" d={line} pathLength="100" strokeLinecap="round" strokeWidth="2.5" />
      )}
    </svg>
  );
}

export function ServiceStack({
  session,
  startedAt,
  running,
  action,
  disabled,
  needsRelay,
  cliOnly,
  activity,
  onStart,
  onStop,
  onConfigure
}: {
  session: string;
  startedAt?: string;
  running: boolean;
  action: "start" | "stop" | "rotate" | null;
  disabled: boolean;
  needsRelay: boolean;
  cliOnly: boolean;
  activity: ActivitySignal;
  onStart: () => void;
  onStop: () => void;
  onConfigure: () => void;
}) {
  const phase: Phase =
    action === "stop"
      ? "stopping"
      : action === "rotate"
        ? "restarting"
        : action === "start"
          ? "starting"
          : running
            ? "running"
            : "stopped";
  const pulse = useCallPulse(session, activity);
  const setup = !running && (needsRelay || cliOnly);
  const label =
    phase === "starting"
      ? "启动中…"
      : phase === "stopping"
        ? "停止中…"
        : phase === "restarting"
          ? "重启中…"
          : running
            ? "停止服务"
            : cliOnly
              ? "查看配置"
              : needsRelay
                ? "配置中继"
                : "启动服务";
  const Icon = action ? LoaderCircle : setup ? SlidersHorizontal : Power;

  return (
    <div className="service-stack studio-grid" data-phase={phase}>
      <Trace side="left" pulse={running ? pulse : 0} />
      <Trace side="right" pulse={running ? pulse : 0} />
      <div className="stack-meter">
        <span>
          <Clock3 aria-hidden="true" />
          运行时长
        </span>
        <strong>{running && startedAt ? <Uptime startedAt={startedAt} /> : "—"}</strong>
      </div>
      <button
        type="button"
        className="stack-switch"
        disabled={disabled}
        aria-busy={!!action}
        onClick={setup ? onConfigure : running ? onStop : onStart}
      >
        <StackArt />
        <span className="stack-action">
          {running && !action ? (
            <span aria-hidden="true" className="stack-action-dot" />
          ) : (
            <Icon aria-hidden="true" className={action ? "size-3.5 animate-spin" : "size-3.5"} />
          )}
          {label}
        </span>
      </button>
      <div className="stack-meter">
        <span>
          <Activity aria-hidden="true" />
          {activity?.kind === "audit" ? "最近调用" : "工具调用"}
        </span>
        <strong title={running && !activity ? "当前没有可用的调用计数" : undefined}>
          {activity?.kind === "count"
            ? activity.value.toLocaleString()
            : activity?.kind === "audit" && activity.value
              ? new Date(activity.value).toLocaleTimeString([], { hour12: false })
              : "—"}
        </strong>
      </div>
    </div>
  );
}
