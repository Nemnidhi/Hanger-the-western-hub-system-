// The staff app's service worker: it shows notifications sent by the server (new chats, handovers,
// orders) even when the app is closed, and a tap opens the right screen. It does not cache pages:
// the app always loads fresh from the server.

const APPLE = /iPhone|iPad|Macintosh/.test(self.navigator.userAgent) && !/Chrome|Android/.test(self.navigator.userAgent);

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

async function windows() {
  return self.clients.matchAll({ type: "window", includeUncontrolled: true });
}

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: "New", body: event.data ? event.data.text() : "" };
  }
  event.waitUntil(
    (async () => {
      const open = await windows();
      const watching = open.find((client) => client.focused && client.visibilityState === "visible");
      // Someone is looking at the app: it shows the news itself (a toast and a chime). Safari insists on
      // a notification for every push, so on Apple devices one is shown anyway.
      if (watching) {
        watching.postMessage({ type: "push", ...data });
        if (!APPLE) return;
      }
      await self.registration.showNotification(data.title || "New", {
        body: data.body || "",
        tag: data.tag || undefined,
        renotify: Boolean(data.tag),
        icon: "/icons/icon-192.png",
        badge: "/icons/badge-96.png",
        data: { url: data.url || "/#today" },
        timestamp: Date.now(),
      });
      if (self.navigator.setAppBadge) {
        const shown = await self.registration.getNotifications();
        self.navigator.setAppBadge(shown.length).catch(() => undefined);
      }
    })(),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || "/#today", self.location.origin).href;
  event.waitUntil(
    (async () => {
      const open = (await windows()).filter((client) => new URL(client.url).origin === self.location.origin);
      if (open.length) {
        const client = open[0];
        await client.focus();
        client.postMessage({ type: "open", url });
      } else {
        await self.clients.openWindow(url);
      }
      if (self.navigator.clearAppBadge) {
        const left = await self.registration.getNotifications();
        if (!left.length) self.navigator.clearAppBadge().catch(() => undefined);
      }
    })(),
  );
});

// The browser renewed this device's subscription by itself: tell the server the new address.
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(
    (async () => {
      const response = await fetch("/api/push", { credentials: "same-origin" });
      if (!response.ok) return;
      const { publicKey } = await response.json();
      if (!publicKey) return;
      const padding = "=".repeat((4 - (publicKey.length % 4)) % 4);
      const raw = atob((publicKey + padding).replace(/-/g, "+").replace(/_/g, "/"));
      const key = Uint8Array.from(raw, (char) => char.charCodeAt(0));
      const subscription = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      const json = subscription.toJSON();
      await fetch("/api/push/devices", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json", "x-hanger-app": "1" },
        body: JSON.stringify({ endpoint: json.endpoint, keys: json.keys, label: "Renewed" }),
      });
    })(),
  );
});
