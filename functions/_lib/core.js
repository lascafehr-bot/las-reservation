// Shared helpers for the LAS booking API.

export const nowSec = () => Math.floor(Date.now() / 1000);

export class HttpError extends Error {
  constructor(status, message, extra) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...headers,
    },
  });
}

export async function readJson(request) {
  const text = await request.text();
  if (text.length > 10000) throw new HttpError(413, "الطلب كبير جداً");
  try {
    const value = JSON.parse(text || "{}");
    if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("bad");
    return value;
  } catch {
    throw new HttpError(400, "بيانات غير صالحة");
  }
}

export const clientIp = (request) => request.headers.get("CF-Connecting-IP") || "unknown";

export function randomToken(bytes = 24) {
  const buf = crypto.getRandomValues(new Uint8Array(bytes));
  let s = "";
  for (const b of buf) s += String.fromCharCode(b);
  return btoa(s).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

// Reject cross-site writes (cookies are also SameSite=Strict).
export function checkOrigin(request) {
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) throw new HttpError(403, "طلب غير مسموح");
  const site = request.headers.get("Sec-Fetch-Site");
  if (site && site !== "same-origin" && site !== "none") throw new HttpError(403, "طلب غير مسموح");
}

// Sliding-window rate limit stored in D1. Returns true if the call is allowed.
export async function rateAllowed(DB, key, max, windowSec) {
  const since = nowSec() - windowSec;
  const row = await DB.prepare("SELECT COUNT(*) AS c FROM rate_events WHERE key = ? AND ts > ?").bind(key, since).first();
  return (row?.c ?? 0) < max;
}

export async function rateRecord(DB, key) {
  await DB.prepare("INSERT INTO rate_events (key, ts) VALUES (?, ?)").bind(key, nowSec()).run();
}

// ---------- input validation ----------

const ARABIC_DIGITS = /[٠-٩۰-۹]/g;

export function normalizePhone(raw) {
  let d = String(raw ?? "")
    .replace(ARABIC_DIGITS, (c) => String(c.charCodeAt(0) & 0xf))
    .replace(/[^\d]/g, "");
  if (d.startsWith("00966")) d = d.slice(5);
  else if (d.startsWith("966")) d = d.slice(3);
  if (/^5\d{8}$/.test(d)) d = "0" + d;
  return /^05\d{8}$/.test(d) ? d : null;
}

export function cleanName(raw) {
  const name = String(raw ?? "")
    .replace(/[\u0000-\u001f\u007f<>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return name.length >= 2 && name.length <= 40 ? name : null;
}

export const PARTIES = ["guys", "families"];
export const PREFERENCES = ["inside", "outside", "any"];

export function parseGuests(raw) {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= 5 ? n : null;
}
