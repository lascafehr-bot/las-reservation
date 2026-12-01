import { nowSec } from "./core.js";

const enc = new TextEncoder();
const COOKIE = "las_staff";
// One year (browsers cap cookies at ~400 days). The cookie is renewed while the app is used,
// so a staff iPad stays signed in for as long as it is used at least once a year.
export const SESSION_TTL = 60 * 60 * 24 * 365;

const key = (secret) =>
  crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);

const toB64u = (buf) => {
  let s = "";
  for (const b of new Uint8Array(buf)) s += String.fromCharCode(b);
  return btoa(s).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
};

const fromB64u = (s) => {
  const b = atob(s.replaceAll("-", "+").replaceAll("_", "/"));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
};

export const authConfigured = (env) => Boolean(env.STAFF_PIN && env.SESSION_SECRET);

export async function pinMatches(env, pin) {
  const k = await key(env.SESSION_SECRET);
  const a = new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode("pin:" + String(pin))));
  const b = new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode("pin:" + String(env.STAFF_PIN))));
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export async function sessionCookie(env) {
  const exp = nowSec() + SESSION_TTL;
  const sig = await crypto.subtle.sign("HMAC", await key(env.SESSION_SECRET), enc.encode(`staff.${exp}`));
  return `${COOKIE}=${exp}.${toB64u(sig)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_TTL}`;
}

export const clearCookie = () => `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;

// Returns the session expiry (unix seconds) when the cookie is valid, otherwise 0.
export async function sessionExp(request, env) {
  if (!authConfigured(env)) return 0;
  const match = (request.headers.get("Cookie") || "").match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
  if (!match) return 0;
  const [exp, sig] = match[1].split(".");
  if (!exp || !sig || Number(exp) < nowSec()) return 0;
  try {
    const ok = await crypto.subtle.verify("HMAC", await key(env.SESSION_SECRET), fromB64u(sig), enc.encode(`staff.${exp}`));
    return ok ? Number(exp) : 0;
  } catch {
    return 0;
  }
}

// Renew the cookie at most once a day.
export const needsRefresh = (exp) => exp - nowSec() < SESSION_TTL - 86400;
