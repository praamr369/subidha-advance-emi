import { API_BASE_URL } from "@/lib/constants";
import { clearSession, getStoredSession } from "@/lib/auth/session";
import {
  getAccessToken,
  getRefreshToken,
  setAccessToken,
  setRefreshToken,
} from "@/lib/auth/tokens";
import { refreshTokenRequest } from "@/services/auth.service";
import { isEffectiveOffline } from "@/lib/offline/network-status";

function buildApiUrl(path: string): string {
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const base = API_BASE_URL.replace(/\/+$/, "");
  if (base.endsWith("/api/v1") && normalizedPath.startsWith("/api/v1")) {
    return `${base}${normalizedPath.slice("/api/v1".length) || ""}`;
  }
  return `${base}${normalizedPath}`;
}

function resolveFilename(
  headerValue: string | null,
  fallback: string
): string {
  if (!headerValue) return fallback.replace(/\//g, "-");

  const utf8Match = headerValue.match(/filename\*=UTF-8''([^;]+)/i);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1]).replace(/\//g, "-");
    } catch {
      return utf8Match[1].replace(/\//g, "-");
    }
  }

  const basicMatch = headerValue.match(/filename="?([^"]+)"?/i);
  return (basicMatch?.[1] || fallback).replace(/\//g, "-");
}

async function refreshAccessToken(): Promise<string | null> {
  const refreshToken = getRefreshToken() ?? getStoredSession()?.refreshToken ?? null;
  if (!refreshToken) {
    clearSession();
    return null;
  }

  try {
    const body = await refreshTokenRequest(refreshToken);
    if (!body.access?.trim()) {
      clearSession();
      return null;
    }

    setAccessToken(body.access);
    if (typeof body.refresh === "string" && body.refresh.trim()) {
      setRefreshToken(body.refresh);
    }

    return body.access;
  } catch (err: unknown) {
    if (typeof window !== "undefined") {
      if (!navigator.onLine || isEffectiveOffline()) {
        return getAccessToken();
      }
      const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
      if (
        msg.includes("fetch") ||
        msg.includes("network") ||
        msg.includes("offline") ||
        msg.includes("timeout") ||
        msg.includes("abort")
      ) {
        return getAccessToken();
      }
    }
    clearSession();
    return null;
  }
}

async function fetchDownload(
  path: string,
  token: string | null | undefined
): Promise<Response> {
  const headers = new Headers();
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }

  return fetch(buildApiUrl(path), {
    method: "GET",
    headers,
  });
}

async function resolveError(response: Response): Promise<Error> {
  const body = await response.text().catch(() => "");
  return new Error(body || `Download failed (${response.status})`);
}

async function fetchAuthorized(path: string): Promise<Response> {
  let response = await fetchDownload(path, getAccessToken());

  if (response.status === 401) {
    const refreshed = await refreshAccessToken();
    if (!refreshed) {
      throw new Error("Authentication expired.");
    }
    response = await fetchDownload(path, refreshed);
  }

  if (!response.ok) {
    throw await resolveError(response);
  }
  return response;
}

type SaveFilePicker = (options?: { suggestedName?: string }) => Promise<FileSystemFileHandle>;

function saveFilePicker(): SaveFilePicker | null {
  if (typeof window === "undefined") return null;
  const picker = (window as unknown as { showSaveFilePicker?: SaveFilePicker }).showSaveFilePicker;
  return typeof picker === "function" ? picker.bind(window) : null;
}

/** True when the browser can ask where to save (Chrome / Edge on desktop). */
export function canChooseSaveLocation(): boolean {
  return saveFilePicker() !== null;
}

/**
 * Fetches an authenticated file (image/PDF) and returns a temporary Object URL
 * for inline preview inside components (caller should revoke when finished).
 */
export async function fetchAuthenticatedBlobUrl(
  path: string
): Promise<{ url: string; contentType: string }> {
  const response = await fetchAuthorized(path);
  const contentType = response.headers.get("content-type") || "application/octet-stream";
  const rawBlob = await response.blob();
  const blob = new Blob([rawBlob], { type: contentType });
  return {
    url: URL.createObjectURL(blob),
    contentType,
  };
}

export async function fetchAuthenticatedFile(
  path: string,
  fallbackFilename: string
): Promise<File> {
  const response = await fetchAuthorized(path);
  const contentType = response.headers.get("content-type") || "application/pdf";
  const rawBlob = await response.blob();
  const filename = resolveFilename(
    response.headers.get("content-disposition"),
    fallbackFilename
  );
  return new File([rawBlob], filename, { type: contentType });
}

/**
 * Ask the user where to save (e.g. an external hard disk), then stream the
 * authenticated download straight into that file so large backups never sit
 * in browser memory. Falls back to a normal browser download when the
 * browser has no save picker. Must be called directly from a click handler:
 * the picker opens before any network await so the user gesture still counts.
 */
export async function saveAuthenticatedFileAs(
  path: string,
  suggestedName: string
): Promise<"saved" | "cancelled"> {
  const picker = saveFilePicker();
  if (!picker) {
    await downloadAuthenticatedFile(path, suggestedName);
    return "saved";
  }

  let handle: FileSystemFileHandle;
  try {
    handle = await picker({ suggestedName });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") return "cancelled";
    throw error;
  }

  const response = await fetchAuthorized(path);
  const writable = await handle.createWritable();
  if (response.body) {
    await response.body.pipeTo(writable);
  } else {
    await writable.write(await response.blob());
    await writable.close();
  }
  return "saved";
}

export async function downloadAuthenticatedFile(
  path: string,
  fallbackFilename: string
): Promise<void> {
  const response = await fetchAuthorized(path);
  const blob = await response.blob();
  const filename = resolveFilename(
    response.headers.get("content-disposition"),
    fallbackFilename
  );
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 15000);
}

export async function openAuthenticatedFile(
  path: string,
  fallbackFilename?: string
): Promise<void> {
  const isMobile =
    typeof navigator !== "undefined" &&
    /Android|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);

  // On mobile browsers, opening a blob URL in a new tab often shows a blank screen
  // or fails due to lack of an inline PDF viewer. Downloading directly gives the best UX.
  if (isMobile) {
    await downloadAuthenticatedFile(path, fallbackFilename || "document.pdf");
    return;
  }

  // Pre-open window synchronously to prevent browser popup blockers from intercepting
  // after the asynchronous fetch completes.
  let popup: Window | null = null;
  try {
    popup = window.open("about:blank", "_blank");
    if (popup) {
      popup.document.title = "Loading document...";
    }
  } catch {
    popup = null;
  }

  try {
    const response = await fetchAuthorized(path);
    const contentType = response.headers.get("content-type") || "application/pdf";
    const rawBlob = await response.blob();
    const blob = new Blob([rawBlob], { type: contentType });
    const url = URL.createObjectURL(blob);

    if (popup && !popup.closed) {
      popup.location.href = url;
    } else {
      // Fallback if popup was blocked or closed
      const filename = resolveFilename(
        response.headers.get("content-disposition"),
        fallbackFilename || "document.pdf"
      );
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
    }

    // We can't immediately revoke the URL because the new tab needs time to load it.
    setTimeout(() => URL.revokeObjectURL(url), 120000);
  } catch (error) {
    if (popup && !popup.closed) {
      popup.close();
    }
    throw error;
  }
}
