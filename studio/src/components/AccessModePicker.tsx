import type { ReactNode } from "react";
import { Bot, Box, Check, Eye, FilePenLine, Globe, Puzzle, Terminal, type LucideIcon } from "lucide-react";
import type { ClientPreset, SafetyMode, StudioAccessMode } from "@/lib/api";
import { PRIMARY_CLIENT_PRESETS, SAFETY_MODES } from "@/lib/presets";
import { cn } from "@/lib/utils";
import { Badge } from "./ui";

const icons = {
  "local-cli": Terminal,
  public: Globe,
  "gemini-superassistant": Puzzle,
  "read-only-strict": Eye,
  "read-only-sandbox": Box,
  "sandbox-plus-handoff": Bot,
  "workspace-direct-edit": FilePenLine
};

function ChoiceCard({
  name,
  id,
  selected,
  onSelect,
  icon: Icon,
  title,
  description,
  family,
  badge
}: {
  name: string;
  id: string;
  selected: boolean;
  onSelect: () => void;
  icon: LucideIcon;
  title: string;
  description: string;
  family?: string;
  badge?: ReactNode;
}) {
  return (
    <label
      className={cn(
        "relative grid cursor-pointer grid-cols-[auto_minmax(0,1fr)_auto] content-start gap-x-3 gap-y-1 rounded-xl border p-3.5 transition-[border-color,box-shadow,background-color] duration-150",
        "has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring has-[:focus-visible]:ring-offset-2 has-[:focus-visible]:ring-offset-background",
        family && "@min-[610px]:grid-cols-[minmax(0,1fr)_auto] @min-[610px]:p-4",
        selected
          ? "border-brand bg-brand-soft/45 shadow-[inset_0_0_0_0.5px_var(--brand)]"
          : "border-border bg-card [@media(hover:hover)]:hover:border-foreground/35 [@media(hover:hover)]:hover:bg-hover"
      )}
    >
      <input type="radio" name={name} value={id} checked={selected} onChange={onSelect} className="sr-only" />
      <span
        className={cn(
          "row-span-2 flex items-start gap-2",
          family && "@min-[610px]:row-span-1 @min-[610px]:items-center"
        )}
      >
        <span
          className={cn(
            "grid size-8 shrink-0 place-items-center rounded-lg border transition-colors duration-150",
            selected
              ? "border-brand-border bg-brand-soft text-brand"
              : "border-transparent bg-secondary text-secondary-foreground"
          )}
        >
          <Icon className="size-[17px]" aria-hidden="true" />
        </span>
        {family && (
          <span
            className={cn(
              "hidden font-mono text-xs font-medium @min-[610px]:inline",
              selected ? "text-brand" : "text-muted-foreground"
            )}
          >
            {family}
          </span>
        )}
      </span>
      <span
        aria-hidden="true"
        className={cn(
          "col-start-3 row-start-1 mt-0.5 grid size-[18px] place-items-center rounded-full border transition-colors duration-150",
          family && "@min-[610px]:col-start-2 @min-[610px]:mt-1.5",
          selected ? "border-brand bg-brand text-brand-foreground" : "border-input bg-card"
        )}
      >
        {selected && <Check className="size-3" strokeWidth={3} />}
      </span>
      <span
        className={cn(
          "col-start-2 row-start-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-semibold text-foreground",
          family && "@min-[610px]:col-span-full @min-[610px]:row-start-2 @min-[610px]:mt-2"
        )}
      >
        {title}
        {family && (
          <span className="font-mono text-xs font-normal text-muted-foreground @min-[610px]:hidden">{family}</span>
        )}
        {badge}
      </span>
      <span
        className={cn(
          "col-span-2 col-start-2 text-xs leading-5 text-pretty text-muted-foreground",
          family && "@min-[610px]:col-span-full"
        )}
      >
        {description}
      </span>
    </label>
  );
}

export function AccessModePicker({
  name,
  value,
  onChange
}: {
  name: string;
  value: ClientPreset;
  onChange: (next: StudioAccessMode) => void;
}) {
  return (
    <fieldset className="@container min-w-0">
      <legend className="sr-only">选择接入方式</legend>
      <div className="grid gap-3 @min-[610px]:grid-cols-3">
        {PRIMARY_CLIENT_PRESETS.map((mode) => (
          <ChoiceCard
            key={mode.id}
            name={name}
            id={mode.id}
            selected={value === mode.id}
            onSelect={() => onChange(mode.id)}
            icon={icons[mode.id]}
            title={mode.title}
            family={mode.family}
            description={mode.description}
          />
        ))}
      </div>
    </fieldset>
  );
}

export function SafetyModePicker({
  name,
  value,
  onChange
}: {
  name: string;
  value: SafetyMode;
  onChange: (next: SafetyMode) => void;
}) {
  return (
    <div className="grid gap-2">
      {SAFETY_MODES.map((mode) => (
        <ChoiceCard
          key={mode.id}
          name={name}
          id={mode.id}
          selected={value === mode.id}
          onSelect={() => onChange(mode.id)}
          icon={icons[mode.id]}
          title={mode.title}
          badge={
            <Badge variant={mode.badgeVariant} className="whitespace-nowrap">
              {mode.badge}
            </Badge>
          }
          description={mode.description}
        />
      ))}
    </div>
  );
}
