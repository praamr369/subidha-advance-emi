"use client";

import { useSyncExternalStore } from "react";

const ACTIVE_BRANCH_STORAGE_KEY = "subidha:active-branch-id";
const BRANCH_EVENT_NAME = "subidha:branch-changed";

const listeners = new Set<() => void>();

export function getActiveBranchId(): string {
  if (typeof window === "undefined") return "";
  try {
    const raw = window.localStorage.getItem(ACTIVE_BRANCH_STORAGE_KEY) || "";
    const trimmed = raw.trim();
    if (!trimmed || trimmed.toUpperCase() === "ALL") return "";
    return /^\d+$/.test(trimmed) ? trimmed : "";
  } catch {
    return "";
  }
}

export function setActiveBranchId(branchId: string | number | null | undefined): void {
  const next = branchId == null ? "" : String(branchId).trim();
  const normalized = /^\d+$/.test(next) ? next : "";
  if (typeof window !== "undefined") {
    try {
      if (normalized) {
        window.localStorage.setItem(ACTIVE_BRANCH_STORAGE_KEY, normalized);
      } else {
        window.localStorage.removeItem(ACTIVE_BRANCH_STORAGE_KEY);
      }
      window.dispatchEvent(new CustomEvent(BRANCH_EVENT_NAME, { detail: { branchId: normalized } }));
    } catch {
      // ignore storage errors
    }
  }
  listeners.forEach((cb) => cb());
}

export function subscribeActiveBranch(callback: () => void): () => void {
  listeners.add(callback);
  const onStorage = (event: StorageEvent) => {
    if (event.key === ACTIVE_BRANCH_STORAGE_KEY) callback();
  };
  if (typeof window !== "undefined") {
    window.addEventListener("storage", onStorage);
  }
  return () => {
    listeners.delete(callback);
    if (typeof window !== "undefined") {
      window.removeEventListener("storage", onStorage);
    }
  };
}

function getServerSnapshot(): string {
  return "";
}

export function useActiveBranchId(): string {
  return useSyncExternalStore(subscribeActiveBranch, getActiveBranchId, getServerSnapshot);
}
