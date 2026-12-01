import { nowSec } from "./core.js";

const enc = new TextEncoder();
const COOKIE = "las_staff";
export const SESSION_TTL = 60 * 60 * 24 * 14; // 14 days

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

export async function isStaff(request, env) {
  if (!authConfigured(env)) return false;
  const match = (request.headers.get("Cookie") || "").match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
  if (!match) return false;
  const [exp, sig] = match[1].split(".");
  if (!exp || !sig || Number(exp) < nowSec()) return false;
  try {
    return await crypto.subtle.verify("HMAC", await key(env.SESSION_SECRET), fromB64u(sig), enc.encode(`staff.${exp}`));
  } catch {
    return false;
  }
}
