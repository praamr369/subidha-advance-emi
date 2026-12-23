import { apiFetch } from "@/lib/api";

export type PushLanguage = "en" | "hi" | "bn";

export type PushStatusResponse = {
  configured: boolean;
  has_keys: boolean;
  has_pywebpush: boolean;
  public_key: string;
  subscribed_count: number;
};

export type PushTestResponse = {
  configured: boolean;
  has_pywebpush?: boolean;
  sent: number;
  failed: number;
  total: number;
  reason?: string;
};

export function getPushStatus() {
  return apiFetch<PushStatusResponse>("/reminders/push/status/");
}

export function savePushSubscriptionOnServer(payload: {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  language: PushLanguage;
}) {
  return apiFetch<{ id: number; created: boolean; is_active: boolean; language: string }>(
    "/reminders/push/subscribe/",
    {
      method: "POST",
      body: JSON.stringify(payload),
    }
  );
}

export function removePushSubscriptionOnServer(endpoint: string) {
  return apiFetch<{ deactivated: boolean }>("/reminders/push/unsubscribe/", {
    method: "POST",
    body: JSON.stringify({ endpoint }),
  });
}

export function sendTestPush(language: PushLanguage = "en") {
  return apiFetch<PushTestResponse>("/reminders/push/test/", {
    method: "POST",
    body: JSON.stringify({ language }),
  });
}

export function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export function isPushSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  );
}

export function isStandaloneMode(): boolean {
  if (typeof window === "undefined") return false;
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    (window.navigator as unknown as { standalone?: boolean }).standalone === true
  );
}

export function isIOSDevice(): boolean {
  if (typeof window === "undefined") return false;
  const ua = window.navigator.userAgent;
  return /iPad|iPhone|iPod/.test(ua) && !(window as unknown as { MSStream?: unknown }).MSStream;
}

export async function getActiveBrowserSubscription(): Promise<PushSubscription | null> {
  if (!isPushSupported()) return null;
  const registration = await navigator.serviceWorker.ready;
  return registration.pushManager.getSubscription();
}

export async function subscribeBrowserToPush(
  publicKey: string,
  language: PushLanguage = "en"
): Promise<PushSubscription> {
  if (!isPushSupported()) {
    throw new Error("Push notifications are not supported in this browser.");
  }
  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    throw new Error("Notification permission was not granted.");
  }

  const registration = await navigator.serviceWorker.ready;
  let subscription = await registration.pushManager.getSubscription();
  if (!subscription) {
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey),
    });
  }

  const json = subscription.toJSON();
  const p256dh = json.keys?.p256dh;
  const auth = json.keys?.auth;
  if (!json.endpoint || !p256dh || !auth) {
    throw new Error("Browser returned an incomplete push subscription.");
  }

  await savePushSubscriptionOnServer({
    endpoint: json.endpoint,
    keys: { p256dh, auth },
    language,
  });

  return subscription;
}

export async function unsubscribeBrowserFromPush(): Promise<boolean> {
  const subscription = await getActiveBrowserSubscription();
  if (!subscription) return false;
  const endpoint = subscription.endpoint;
  try {
    await removePushSubscriptionOnServer(endpoint);
  } catch {
    // Still unsubscribe locally so user choice is respected
  }
  return subscription.unsubscribe();
}
