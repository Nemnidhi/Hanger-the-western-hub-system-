import { api } from "./api";

// This device and notifications: the service worker, turning push on and off, the install prompt, the
// chime, and the count on the tab and on the app's icon.

export interface PushView {
  enabled: boolean;
  publicKey: string;
  kinds: string[];
  notify: Record<string, boolean> & { quietFrom: string; quietTo: string };
  devices: { id: string; label: string; endpoint: string; createdAt: string; lastSentAt: string | null }[];
}

export const pushSupported = () => typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
export const isIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
export const isInstalled = () => window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;

/** "Chrome on Android", for the person's list of devices. */
export function deviceLabel() {
  const ua = navigator.userAgent;
  const browser = /SamsungBrowser/.test(ua) ? "Samsung Internet" : /Edg\//.test(ua) ? "Edge" : /Firefox|FxiOS/.test(ua) ? "Firefox" : /CriOS|Chrome/.test(ua) ? "Chrome" : /Safari/.test(ua) ? "Safari" : "Browser";
  const os = /Android/.test(ua) ? "Android" : /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) || isIos() ? "iPad" : /Windows/.test(ua) ? "Windows" : /Mac OS X/.test(ua) ? "Mac" : /Linux/.test(ua) ? "Linux" : "";
  return `${browser}${os ? ` on ${os}` : ""}${isInstalled() ? " (app)" : ""}`;
}

export function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  navigator.serviceWorker.register("/sw.js").catch(() => undefined);
}

function keyBytes(base64: string) {
  const padding = "=".repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (char) => char.charCodeAt(0));
}

async function registration() {
  registerServiceWorker();
  return navigator.serviceWorker.ready;
}

export async function currentSubscription() {
  if (!pushSupported()) return null;
  const reg = await navigator.serviceWorker.getRegistration();
  return (await reg?.pushManager.getSubscription()) || null;
}

/** Asks for permission (once), subscribes this browser and tells the server. */
export async function turnOn(publicKey: string): Promise<PushView> {
  const permission = await Notification.requestPermission();
  if (permission !== "granted") throw new Error(permission === "denied" ? "Notifications are blocked for this site in the browser's settings." : "Notifications were not allowed.");
  const reg = await registration();
  let subscription = await reg.pushManager.getSubscription();
  // A subscription made with another key (the server's key changed) cannot be used.
  if (subscription && subscription.options.applicationServerKey) {
    const old = new Uint8Array(subscription.options.applicationServerKey);
    const fresh = keyBytes(publicKey);
    if (old.length !== fresh.length || old.some((byte, index) => byte !== fresh[index])) {
      await subscription.unsubscribe();
      subscription = null;
    }
  }
  subscription ||= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
  const json = subscription.toJSON();
  return api<PushView>("/api/push/devices", { method: "POST", body: { endpoint: json.endpoint, keys: json.keys, label: deviceLabel() } });
}

/** Stops notifications on this browser (and forgets it on the server). */
export async function turnOff(): Promise<PushView | null> {
  const subscription = await currentSubscription();
  if (!subscription) return null;
  const view = await api<PushView>("/api/push/devices/remove", { method: "POST", body: { endpoint: subscription.endpoint } }).catch(() => null);
  await subscription.unsubscribe().catch(() => undefined);
  return view;
}

/** On opening the app: a browser already subscribed is filed under whoever is signed in now. */
export async function resyncDevice() {
  if (!pushSupported() || Notification.permission !== "granted") return;
  const subscription = await currentSubscription();
  if (!subscription) return;
  const json = subscription.toJSON();
  await api("/api/push/devices", { method: "POST", body: { endpoint: json.endpoint, keys: json.keys, label: deviceLabel() } }).catch(() => undefined);
}

// ---- Install ("Add to home screen"). Chrome and Edge offer a prompt; Safari needs the Share menu.
type InstallPrompt = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };
let deferred: InstallPrompt | null = null;
const installListeners = new Set<() => void>();
export function watchInstall() {
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    deferred = event as InstallPrompt;
    installListeners.forEach((listener) => listener());
  });
  window.addEventListener("appinstalled", () => {
    deferred = null;
    installListeners.forEach((listener) => listener());
  });
}
export const canPromptInstall = () => Boolean(deferred);
export function onInstallChange(listener: () => void) {
  installListeners.add(listener);
  return () => void installListeners.delete(listener);
}
export async function promptInstall() {
  if (!deferred) return false;
  await deferred.prompt();
  const { outcome } = await deferred.userChoice;
  deferred = null;
  installListeners.forEach((listener) => listener());
  return outcome === "accepted";
}

// ---- The chime (this device's own choice).
const SOUND_KEY = "hanger-sound";
export const soundOn = () => {
  try {
    return localStorage.getItem(SOUND_KEY) !== "off";
  } catch {
    return true;
  }
};
export function setSound(on: boolean) {
  try {
    localStorage.setItem(SOUND_KEY, on ? "on" : "off");
  } catch {
    /* this visit only */
  }
}
let audio: AudioContext | null = null;
/** Two soft notes. Browsers only allow sound after the page has been tapped once. */
export function chime() {
  if (!soundOn()) return;
  try {
    audio ||= new AudioContext();
    if (audio.state === "suspended") void audio.resume();
    const start = audio.currentTime + 0.01;
    [880, 1318.5].forEach((frequency, index) => {
      const oscillator = audio!.createOscillator();
      const gain = audio!.createGain();
      oscillator.type = "sine";
      oscillator.frequency.value = frequency;
      const at = start + index * 0.13;
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(0.13, at + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.5);
      oscillator.connect(gain).connect(audio!.destination);
      oscillator.start(at);
      oscillator.stop(at + 0.55);
    });
  } catch {
    /* no sound on this device */
  }
}

// ---- The count on the tab, its icon and the installed app's icon.
const baseIcon = () => document.querySelector<HTMLLinkElement>('link[rel="icon"]');
let plainIcon = "";
export function showCount(n: number, shopName: string) {
  document.title = `${n ? `(${n > 99 ? "99+" : n}) ` : ""}${shopName || "Shop"} · Staff`;
  const link = baseIcon();
  if (link) {
    plainIcon ||= link.href;
    link.href = n
      ? `data:image/svg+xml,${encodeURIComponent(
          `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#7a2e4f"/><text x="13" y="22" font-size="16" text-anchor="middle" fill="white" font-family="Georgia">H</text><circle cx="25" cy="7" r="6.5" fill="#e8b478" stroke="#fff" stroke-width="1.5"/></svg>`,
        )}`
      : plainIcon;
  }
  const nav = navigator as Navigator & { setAppBadge?: (n: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
  if (n) nav.setAppBadge?.(n).catch(() => undefined);
  else nav.clearAppBadge?.().catch(() => undefined);
}
