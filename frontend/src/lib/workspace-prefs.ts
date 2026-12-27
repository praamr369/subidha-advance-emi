import { readStringArray, writeStringArray } from "@/lib/storage";

const FAVORITES_VERSION = 1;
const RECENTS_VERSION = 1;
const listeners = new Set<() => void>();

function emitChange() {
  listeners.forEach((listener) => listener());
}

export function subscribeWorkspacePrefs(listener: () => void) {
  listeners.add(listener);

  if (typeof window !== "undefined") {
    const handleStorage = (event: StorageEvent) => {
      if (
        event.key?.startsWith("subidha:favorites") ||
        event.key?.startsWith("subidha:recents") ||
        event.key?.startsWith("subidha:freq") ||
        event.key?.startsWith("subidha:searches")
      ) {
        listener();
      }
    };

    window.addEventListener("storage", handleStorage);
    return () => {
      listeners.delete(listener);
      window.removeEventListener("storage", handleStorage);
    };
  }

  return () => {
    listeners.delete(listener);
  };
}

function scopedKey(prefix: string, sessionId: number, role: string) {
  return `${prefix}:v${prefix.includes("favorites") ? FAVORITES_VERSION : RECENTS_VERSION}:${sessionId}:${role}`;
}

export function favoritesKey(sessionId: number, role: string) {
  return scopedKey("subidha:favorites", sessionId, role);
}

export function recentsKey(sessionId: number, role: string) {
  return scopedKey("subidha:recents", sessionId, role);
}

export function readFavorites(sessionId: number, role: string): string[] {
  return readStringArray(favoritesKey(sessionId, role));
}

export function readFavoritesSnapshot(sessionId: number, role: string): string {
  if (typeof window === "undefined") return "[]";
  return window.localStorage.getItem(favoritesKey(sessionId, role)) ?? "[]";
}

export function writeFavorites(sessionId: number, role: string, values: readonly string[]): void {
  writeStringArray(favoritesKey(sessionId, role), values);
  emitChange();
}

export function toggleFavorite(sessionId: number, role: string, href: string): string[] {
  const trimmed = href.trim();
  if (!trimmed) return readFavorites(sessionId, role);

  const current = readFavorites(sessionId, role);
  const next = current.includes(trimmed) ? current.filter((value) => value !== trimmed) : [trimmed, ...current];
  writeFavorites(sessionId, role, next.slice(0, 24));
  return next;
}

export function readRecents(sessionId: number, role: string): string[] {
  return readStringArray(recentsKey(sessionId, role));
}

export function readRecentsSnapshot(sessionId: number, role: string): string {
  if (typeof window === "undefined") return "[]";
  return window.localStorage.getItem(recentsKey(sessionId, role)) ?? "[]";
}

export function pushRecent(sessionId: number, role: string, href: string): string[] {
  const trimmed = href.trim();
  if (!trimmed) return readRecents(sessionId, role);

  const current = readRecents(sessionId, role);
  const next = [trimmed, ...current.filter((value) => value !== trimmed)].slice(0, 12);
  writeStringArray(recentsKey(sessionId, role), next);
  emitChange();
  return next;
}

const FREQ_VERSION = 1;
const SEARCHES_VERSION = 1;

export function visitCountsKey(sessionId: number, role: string) {
  return `subidha:freq:v${FREQ_VERSION}:${sessionId}:${role}`;
}

export function searchHistoryKey(sessionId: number, role: string) {
  return `subidha:searches:v${SEARCHES_VERSION}:${sessionId}:${role}`;
}

export function readVisitCounts(sessionId: number, role: string): Record<string, number> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(visitCountsKey(sessionId, role));
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const clean: Record<string, number> = {};
    for (const [key, val] of Object.entries(parsed)) {
      if (typeof val === "number" && Number.isFinite(val) && val > 0) {
        clean[key] = Math.floor(val);
      }
    }
    return clean;
  } catch {
    return {};
  }
}

export function bumpVisitCount(sessionId: number, role: string, href: string): Record<string, number> {
  const trimmed = href.trim();
  if (!trimmed || typeof window === "undefined") return readVisitCounts(sessionId, role);

  const current = readVisitCounts(sessionId, role);
  const next: Record<string, number> = {
    ...current,
    [trimmed]: (current[trimmed] ?? 0) + 1,
  };
  // Keep storage bounded to top 60 visited routes.
  const entries = Object.entries(next)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 60);
  const bounded = Object.fromEntries(entries);
  try {
    window.localStorage.setItem(visitCountsKey(sessionId, role), JSON.stringify(bounded));
  } catch {
    // Non-critical preference persistence.
  }
  emitChange();
  return bounded;
}

export function readSearchHistory(sessionId: number, role: string): string[] {
  return readStringArray(searchHistoryKey(sessionId, role));
}

export function pushSearchHistory(sessionId: number, role: string, query: string): string[] {
  const trimmed = query.trim();
  if (trimmed.length < 2) return readSearchHistory(sessionId, role);

  const current = readSearchHistory(sessionId, role);
  const normalized = trimmed.toLowerCase();
  const next = [
    trimmed,
    ...current.filter((value) => value.toLowerCase() !== normalized),
  ].slice(0, 6);
  writeStringArray(searchHistoryKey(sessionId, role), next);
  emitChange();
  return next;
}

export function clearSearchHistory(sessionId: number, role: string): void {
  writeStringArray(searchHistoryKey(sessionId, role), []);
  emitChange();
}
