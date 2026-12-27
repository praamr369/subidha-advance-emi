"use client";

import { X } from "lucide-react";
import { type ReactNode } from "react";
import { cn } from "@/lib/utils";
import ModalShell from "./ModalShell";

export type ModalProps = {
  title: string;
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  size?: "sm" | "md" | "lg" | "xl";
};

const MODAL_SIZES: Record<NonNullable<ModalProps["size"]>, string> = {
  sm: "max-w-sm",
  md: "max-w-md",
  lg: "max-w-lg",
  xl: "max-w-xl",
};

/**
 * Canonical headered dialog wrapper built on top of ModalShell so every caller
 * inherits portal rendering, Escape handling, focus management, and scroll lock.
 */
export default function Modal({
  title,
  open,
  onClose,
  children,
  size = "md",
}: ModalProps) {
  return (
    <ModalShell
      open={open}
      title={title}
      onClose={onClose}
      align="center"
      panelClassName={cn(
        "w-full overflow-hidden rounded-2xl border border-border bg-card shadow-xl sm:rounded-xl",
        MODAL_SIZES[size]
      )}
    >
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border px-4 py-3 sm:p-4">
        <h2 className="min-w-0 truncate text-base font-semibold text-foreground sm:text-lg">
          {title}
        </h2>
        <button
          type="button"
          aria-label="Close"
          onClick={onClose}
          className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-muted-foreground transition hover:bg-muted hover:text-foreground sm:h-8 sm:w-8 sm:rounded-lg"
        >
          <X className="h-5 w-5" />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4">
        {children}
      </div>
    </ModalShell>
  );
}
