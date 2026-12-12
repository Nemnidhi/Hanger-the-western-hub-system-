// Every call to the server goes through here: same-origin cookie, the app header the server requires
// on changes (cross-site protection), and errors turned into readable messages.
export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public blockers?: string[]) {
    super(message);
  }
}

let inFlight = 0;
const busy = (by: number) => {
  inFlight = Math.max(0, inFlight + by);
  window.dispatchEvent(new CustomEvent("api-busy", { detail: inFlight }));
};

export async function api<T = unknown>(path: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
  // The live-events stream and quiet background checks do not move the loading bar.
  const counted = !path.startsWith("/api/events");
  if (counted) busy(1);
  try {
    return await call<T>(path, options);
  } finally {
    if (counted) busy(-1);
  }
}

async function call<T>(path: string, options: { method?: string; body?: unknown }): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: options.method || "GET",
      credentials: "same-origin",
      headers: { "x-hanger-app": "1", ...(options.body !== undefined ? { "content-type": "application/json" } : {}) },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
  } catch {
    throw new ApiError(0, "OFFLINE", "Cannot reach the server. Check the internet connection.");
  }
  const data = await response.json().catch(() => null);
  // Signed out elsewhere (owner disabled the account, password changed): back to the sign-in screen.
  if (response.status === 401 && !path.startsWith("/api/auth/")) window.dispatchEvent(new Event("session-expired"));
  if (!response.ok) {
    throw new ApiError(response.status, data?.error || "ERROR", data?.message || `Request failed (${response.status}).`, Array.isArray(data?.blockers) ? data.blockers : undefined);
  }
  return data as T;
}

export type NextStep = "two_factor" | "change_password" | "two_factor_setup" | null;
export type Role = "owner" | "manager" | "staff" | "packer";

export interface User {
  id: string;
  name: string;
  email: string;
  phone: string;
  role: Role;
  status: "active" | "disabled";
  mustChangePassword: boolean;
  twoFactorEnabled: boolean;
  lastLoginAt: string | null;
}

export interface Me {
  user: User;
  next: NextStep;
  permissions: string[];
}

export interface Conversation {
  id: string;
  contact: { id: string; name: string; waId: string } | null;
  status: "open" | "waiting" | "closed";
  assignedTo: string;
  unread: number;
  lastMessageAt: string | null;
  window: { open: boolean; closesAt: string | null };
  lastMessage: { direction: "in" | "out"; type: string; text: string; status: string } | null;
  // The WhatsApp stylist is quiet in this chat until then (handed over, or turned off), and why.
  stylistOffUntil?: string | null;
  stylistNote?: string;
  // The pieces the chat is about lately (the piece picker starts with them).
  contextCodes?: string[];
}

export interface Message {
  id: string;
  direction: "in" | "out";
  type: string;
  text: string;
  template: { name: string } | null;
  media: { mimeType: string; caption: string; filename: string } | null;
  location: { latitude: number; longitude: number; name: string; address: string } | null;
  status: string;
  purpose?: string;
  // A photo card or order link (a button that opens the website).
  link?: { url: string; title: string; image: string } | null;
  sentBy?: string;
  error: { code: number; text: string; action: string } | null;
  at: string;
  sentAt: string | null;
  transcript: "done" | "too_long" | "failed" | null;
}

export interface Template {
  name: string;
  language: string;
  category: string;
  status: string;
  bodyText: string;
  paramCount: number;
  rejectedReason: string;
}

export interface TeamMember {
  id: string;
  name: string;
  role: Role;
}

export const can = (me: Me | null, permission: string) => Boolean(me && (me.permissions.includes("*") || me.permissions.includes(permission)));
