import { resolveStatusPresentation } from "@/config/status";
import { cn } from "@/lib/utils";

type StatusBadgeProps = {
  status?: string | null;
  label?: string | null;
  isOverdue?: boolean;
  className?: string;
  size?: "sm" | "md";
  hideIcon?: boolean;
};

const toneClassName = {
  default: "border border-border bg-muted/70 text-foreground",
  neutral: "border border-border bg-muted/70 text-foreground",
  success: "chip-tone-success",
  warning: "chip-tone-warning",
  danger: "chip-tone-danger",
  info: "chip-tone-info",
} as const;

export default function StatusBadge({
  status,
  label,
  isOverdue = false,
  className,
  size = "sm",
  hideIcon = false,
}: StatusBadgeProps) {
  const presentation = resolveStatusPresentation(status, {
    isOverdue,
    label,
  });
  const Icon = presentation.icon;

  const title = presentation.hint
    ? `${presentation.label} — ${presentation.hint}`
    : presentation.token
      ? `${presentation.label} (${presentation.token})`
      : presentation.label;

  return (
    <span
      className={cn(
        "inline-flex items-center rounded-md font-medium tracking-[0.005em] whitespace-nowrap",
        size === "md" ? "gap-1.5 px-2.5 py-1 text-xs" : "gap-1 px-2 py-0.5 text-[11px]",
        toneClassName[presentation.tone],
        className
      )}
      title={title}
    >
      {!hideIcon ? (
        <Icon className={cn(size === "md" ? "h-3.5 w-3.5" : "h-3 w-3")} />
      ) : null}
      <span>{presentation.label}</span>
    </span>
  );
}
