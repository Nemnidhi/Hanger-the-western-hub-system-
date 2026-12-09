const timeFormat = new Intl.DateTimeFormat("en-IN", { hour: "numeric", minute: "2-digit" });
const dayFormat = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short" });

/** "4:05 pm" today, "Yesterday", or "3 Nov". */
export function shortTime(value: string | null | undefined): string {
  if (!value) return "";
  const date = new Date(value);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) return timeFormat.format(date);
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return "Yesterday";
  return dayFormat.format(date);
}

export function clockTime(value: string | null | undefined): string {
  return value ? timeFormat.format(new Date(value)) : "";
}

// Country codes seen most from India's customers abroad; anything else keeps its first digit as the code.
const CODES = ["971", "966", "974", "965", "968", "973", "977", "880", "44", "61", "65", "60", "94", "1"];

/** One way for every number: "+91 98000 00001" from "919800000001", "+971 50 123 4567" from "971501234567". */
export function phone(waId: string | undefined): string {
  const digits = String(waId || "").replace(/\D/g, "");
  if (!digits) return waId || "";
  if (digits.length === 10 && /^[6-9]/.test(digits)) return `+91 ${digits.slice(0, 5)} ${digits.slice(5)}`;
  if (digits.startsWith("91") && digits.length === 12) return `+91 ${digits.slice(2, 7)} ${digits.slice(7)}`;
  const code = CODES.find((cc) => digits.startsWith(cc)) || digits.slice(0, 1);
  const rest = digits.slice(code.length);
  if (rest.length < 8) return `+${code} ${rest}`;
  return `+${code} ${rest.slice(0, rest.length - 7)} ${rest.slice(-7, -4)} ${rest.slice(-4)}`;
}

/** How long a free reply is still allowed: "5 h 20 min left". */
export function timeLeft(until: string | null): string {
  if (!until) return "";
  const minutes = Math.max(0, Math.round((new Date(until).getTime() - Date.now()) / 60000));
  if (minutes >= 60) return `${Math.floor(minutes / 60)} h ${minutes % 60} min left`;
  return `${minutes} min left`;
}

export const roleLabel: Record<string, string> = { owner: "Owner", manager: "Manager", staff: "Store staff", packer: "Packer" };

/** "₹1,999" or "₹1,903.81" from paise. */
export function rupees(paise: number | null | undefined): string {
  const value = (paise || 0) / 100;
  return `${value < 0 ? "−" : ""}₹${Math.abs(value).toLocaleString("en-IN", { minimumFractionDigits: value % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;
}

const dateTime = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
export const when = (value: string | null | undefined) => (value ? dateTime.format(new Date(value)) : "");
export const dateOnly = (value: string | null | undefined) => (value ? new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric" }).format(new Date(value)) : "");

/** A stored word as a label: "co-ords" → "Co-ords", "in_review" → "In review". */
export function label(value: string | undefined | null): string {
  const text = String(value || "").replace(/_/g, " ").trim();
  return text ? text[0].toUpperCase() + text.slice(1) : "";
}
