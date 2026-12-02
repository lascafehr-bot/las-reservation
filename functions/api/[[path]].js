// LAS Cafe booking API (Cloudflare Pages Functions + D1).
//
// Public:  GET /api/public            GET /api/ticket/:token        POST /api/ticket/:token/cancel
//          POST /api/bookings
// Staff:   everything under /api/staff/* (cookie session, see _lib/auth.js)

import {
  HttpError, json, readJson, nowSec, clientIp, randomToken, checkOrigin,
  rateAllowed, rateRecord, normalizePhone, cleanName, parseGuests, PARTIES, PREFERENCES,
} from "../_lib/core.js";
import { getSettings, validateSettings } from "../_lib/settings.js";
import { authConfigured, pinMatches, sessionCookie, clearCookie, sessionExp, needsRefresh } from "../_lib/auth.js";

const TZ_OFFSET = 3 * 3600; // Asia/Riyadh (UTC+3, no DST)
const DAY = 86400;

export async function onRequest({ request, env, params }) {
  const path = (Array.isArray(params.path) ? params.path : [params.path]).filter(Boolean);
  try {
    if (!env.DB) throw new HttpError(503, "قاعدة البيانات غير مهيأة");
    if (request.method !== "GET" && request.method !== "HEAD") checkOrigin(request);
    return await route(request, env, path);
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message, ...(e.extra || {}) }, e.status);
    console.error(e);
    return json({ error: "حدث خطأ غير متوقع" }, 500);
  }
}

async function route(request, env, path) {
  const m = request.method;
  const [a, b, c] = path;
  const DB = env.DB;

  if (a === "public" && m === "GET" && !b) return publicInfo(DB);
  if (a === "bookings" && !b && m === "POST") return createBooking(request, env);
  if (a === "ticket" && b) {
    if (!c && m === "GET") return ticketGet(DB, b);
    if (c === "cancel" && m === "POST") return ticketCancel(DB, b);
  }
  if (a === "staff") return staffRoute(request, env, path.slice(1));
  throw new HttpError(404, "غير موجود");
}

// ------------------------------------------------------------------ public

async function publicInfo(DB) {
  const s = await getSettings(DB);
  const w = await DB.prepare("SELECT COUNT(*) AS c FROM bookings WHERE status = 'waiting'").first();
  return json({ accepting: s.accepting, waiting: w?.c ?? 0, session_minutes: s.session_minutes });
}

const ticketRow = (DB, token) =>
  DB.prepare(
    `SELECT b.*, t.number AS table_number, t.label AS table_label, t.location AS table_location
       FROM bookings b LEFT JOIN cafe_tables t ON t.id = b.table_id
      WHERE b.token = ?`
  ).bind(token).first();

async function ticketView(DB, row, s) {
  let ahead = 0;
  if (row.status === "waiting") {
    const r = await DB.prepare(
      "SELECT COUNT(*) AS c FROM bookings WHERE status = 'waiting' AND (created_at < ? OR (created_at = ? AND id < ?))"
    ).bind(row.created_at, row.created_at, row.id).first();
    ahead = r?.c ?? 0;
  }
  return {
    code: row.id,
    name: row.name,
    guests: row.guests,
    party: row.party,
    preference: row.preference,
    status: row.status,
    ahead,
    position: ahead + 1,
    table_number: row.status === "seated" ? row.table_number : null,
    table_label: row.status === "seated" ? row.table_label : null,
    table_location: row.status === "seated" ? row.table_location : null,
    created_at: row.created_at,
    seated_at: row.seated_at,
    extra_minutes: row.extra_minutes,
    session_minutes: s.session_minutes,
    warn_minutes: s.warn_minutes,
    now: nowSec(),
  };
}

async function createBooking(request, env) {
  const DB = env.DB;
  const body = await readJson(request);
  if (body.website) throw new HttpError(400, "طلب غير صالح"); // honeypot

  const s = await getSettings(DB);
  if (!s.accepting) throw new HttpError(403, "الحجز متوقف مؤقتاً، نعتذر عن ذلك. يرجى المحاولة لاحقاً.");

  const name = cleanName(body.name);
  const phone = normalizePhone(body.phone);
  const guests = parseGuests(body.guests);
  if (!name) throw new HttpError(400, "الاسم مطلوب (من حرفين إلى 40 حرفاً)");
  if (!phone) throw new HttpError(400, "رقم الجوال غير صحيح. مثال: 0512345678");
  if (!guests) throw new HttpError(400, "عدد الأشخاص من 1 إلى 5");
  if (!PARTIES.includes(body.party)) throw new HttpError(400, "اختر عوائل أو شباب");
  if (!PREFERENCES.includes(body.preference)) throw new HttpError(400, "اختر الموقع");

  const ip = clientIp(request);
  if (!(await rateAllowed(DB, `book:ip:${ip}`, 40, 3600)) || !(await rateAllowed(DB, `book:phone:${phone}`, 4, DAY))) {
    throw new HttpError(429, "محاولات كثيرة، يرجى المحاولة لاحقاً");
  }

  const dup = await DB.prepare("SELECT id FROM bookings WHERE phone = ? AND status IN ('waiting', 'seated') LIMIT 1")
    .bind(phone).first();
  if (dup) throw new HttpError(409, "لديك حجز قائم بهذا الرقم. إذا فقدت التذكرة فتواصل مع الموظف.");

  await rateRecord(DB, `book:ip:${ip}`);
  await rateRecord(DB, `book:phone:${phone}`);

  const token = randomToken();
  await DB.prepare(
    "INSERT INTO bookings (token, name, phone, guests, party, preference, status, source, created_at) VALUES (?, ?, ?, ?, ?, ?, 'waiting', 'web', ?)"
  ).bind(token, name, phone, guests, body.party, body.preference, nowSec()).run();

  if (Math.random() < 0.05) await purge(DB, s);

  const row = await ticketRow(DB, token);
  return json({ token, ticket: await ticketView(DB, row, s) }, 201);
}

async function ticketGet(DB, token) {
  const row = await ticketRow(DB, token);
  if (!row) throw new HttpError(404, "الحجز غير موجود");
  return json(await ticketView(DB, row, await getSettings(DB)));
}

async function ticketCancel(DB, token) {
  const row = await ticketRow(DB, token);
  if (!row) throw new HttpError(404, "الحجز غير موجود");
  if (row.status !== "waiting") throw new HttpError(409, "لا يمكن إلغاء هذا الحجز الآن");
  await DB.prepare("UPDATE bookings SET status = 'cancelled', cancelled_at = ? WHERE id = ? AND status = 'waiting'")
    .bind(nowSec(), row.id).run();
  return json({ ok: true });
}

async function purge(DB, s) {
  const cutoff = nowSec() - s.retention_days * DAY;
  await DB.batch([
    DB.prepare(
      "DELETE FROM bookings WHERE status IN ('finished', 'cancelled') AND COALESCE(finished_at, cancelled_at, created_at) < ?"
    ).bind(cutoff),
    DB.prepare("DELETE FROM rate_events WHERE ts < ?").bind(nowSec() - 2 * DAY),
  ]);
}

// ------------------------------------------------------------------- staff

async function staffRoute(request, env, path) {
  const DB = env.DB;
  const m = request.method;
  const [a, b, c] = path;

  if (a === "login" && m === "POST") return login(request, env);
  if (a === "logout" && m === "POST") {
    return json({ ok: true }, 200, { "set-cookie": clearCookie() });
  }
  const exp = await sessionExp(request, env);
  if (!exp) throw new HttpError(401, "يرجى تسجيل الدخول");
  const res = await staffAuthed(request, DB, path);
  if (needsRefresh(exp)) res.headers.append("set-cookie", await sessionCookie(env));
  return res;
}

async function staffAuthed(request, DB, path) {
  const m = request.method;
  const [a, b, c] = path;

  if (a === "me" && m === "GET") return json({ ok: true });
  if (a === "state" && m === "GET") return staffState(DB);
  if (a === "reports" && m === "GET") return reports(DB, new URL(request.url));
  if (a === "customers" && b === "rate" && m === "POST") return rateCustomer(request, DB);
  if (a === "customers" && !b && m === "GET") return customers(DB, new URL(request.url));

  if (a === "bookings") {
    if (!b && m === "GET") return listBookings(DB, new URL(request.url));
    if (!b && m === "POST") return walkIn(request, DB);
    const id = Number(b);
    if (!Number.isInteger(id) || m !== "POST") throw new HttpError(404, "غير موجود");
    return bookingAction(request, DB, id, c);
  }

  if (a === "tables") {
    if (!b && m === "GET") return listTables(DB);
    if (!b && m === "POST") return createTable(request, DB);
    if (b && m === "PATCH") return updateTable(request, DB, Number(b));
  }

  if (a === "settings") {
    if (m === "GET") return json(await getSettings(DB));
    if (m === "PUT") return putSettings(request, DB);
  }
  throw new HttpError(404, "غير موجود");
}

async function login(request, env) {
  const DB = env.DB;
  if (!authConfigured(env)) throw new HttpError(503, "لم يتم ضبط الرقم السري بعد");
  const ip = clientIp(request);
  if (!(await rateAllowed(DB, `login:ip:${ip}`, 5, 600)) || !(await rateAllowed(DB, "login:all", 100, 3600))) {
    throw new HttpError(429, "محاولات كثيرة. انتظر بضع دقائق ثم حاول مجدداً.");
  }
  const body = await readJson(request);
  if (!(await pinMatches(env, body.pin ?? ""))) {
    await rateRecord(DB, `login:ip:${ip}`);
    await rateRecord(DB, "login:all");
    throw new HttpError(401, "الرقم السري غير صحيح");
  }
  return json({ ok: true }, 200, { "set-cookie": await sessionCookie(env) });
}

async function staffState(DB) {
  const [s, tables, waiting] = await Promise.all([
    getSettings(DB),
    DB.prepare(
      `SELECT t.id, t.number, t.label, t.location,
              b.id AS booking_id, b.name, b.phone, b.guests, b.party, b.preference, b.seated_at, b.reminder_at, b.extra_minutes, r.rating
         FROM cafe_tables t
         LEFT JOIN bookings b ON b.table_id = t.id AND b.status = 'seated'
         LEFT JOIN customer_ratings r ON r.phone = b.phone
        WHERE t.active = 1 ORDER BY t.number`
    ).all(),
    DB.prepare(
      `SELECT b.id, b.name, b.phone, b.guests, b.party, b.preference, b.created_at, b.source, r.rating
         FROM bookings b LEFT JOIN customer_ratings r ON r.phone = b.phone
        WHERE b.status = 'waiting' ORDER BY b.created_at, b.id`
    ).all(),
  ]);
  return json({
    now: nowSec(),
    settings: {
      session_minutes: s.session_minutes,
      warn_minutes: s.warn_minutes,
      accepting: s.accepting,
      wa_warn: s.wa_warn,
      wa_end: s.wa_end,
    },
    tables: tables.results.map((t) => ({
      id: t.id,
      number: t.number,
      label: t.label,
      location: t.location,
      booking: t.booking_id
        ? {
            id: t.booking_id, name: t.name, phone: t.phone, guests: t.guests, party: t.party,
            preference: t.preference, seated_at: t.seated_at, reminder_at: t.reminder_at, extra_minutes: t.extra_minutes, rating: t.rating,
          }
        : null,
    })),
    waiting: waiting.results,
  });
}

const startOfToday = () => Math.floor((nowSec() + TZ_OFFSET) / DAY) * DAY - TZ_OFFSET;

async function listBookings(DB, url) {
  const q = url.searchParams;
  const range = q.get("range") || "today";
  const status = q.get("status") || "";
  const text = (q.get("q") || "").trim().slice(0, 40);
  const today = startOfToday();
  const since = range === "today" ? today : range === "7d" ? today - 6 * DAY : range === "30d" ? today - 29 * DAY : 0;

  const where = ["b.created_at >= ?"];
  const args = [since];
  if (["waiting", "seated", "finished", "cancelled"].includes(status)) {
    where.push("b.status = ?");
    args.push(status);
  }
  if (text) {
    where.push("(b.name LIKE ? OR b.phone LIKE ?)");
    args.push(`%${text}%`, `%${text}%`);
  }
  const rows = await DB.prepare(
    `SELECT b.id, b.name, b.phone, b.guests, b.party, b.preference, b.status, b.source,
            b.created_at, b.seated_at, b.finished_at, b.cancelled_at, t.number AS table_number, t.label AS table_label, r.rating
       FROM bookings b LEFT JOIN cafe_tables t ON t.id = b.table_id
       LEFT JOIN customer_ratings r ON r.phone = b.phone
      WHERE ${where.join(" AND ")} ORDER BY b.created_at DESC, b.id DESC LIMIT 500`
  ).bind(...args).all();
  return json({ now: nowSec(), bookings: rows.results });
}

async function walkIn(request, DB) {
  const body = await readJson(request);
  const name = cleanName(body.name);
  const guests = parseGuests(body.guests);
  const phoneRaw = String(body.phone ?? "").trim();
  const phone = phoneRaw ? normalizePhone(phoneRaw) : "";
  if (!name) throw new HttpError(400, "الاسم مطلوب (من حرفين إلى 40 حرفاً)");
  if (phoneRaw && !phone) throw new HttpError(400, "رقم الجوال غير صحيح");
  if (!guests) throw new HttpError(400, "عدد الأشخاص من 1 إلى 5");
  const party = PARTIES.includes(body.party) ? body.party : "families";
  const preference = PREFERENCES.includes(body.preference) ? body.preference : "any";

  const tableId = body.table_id ? Number(body.table_id) : null;
  if (tableId) await assertTableActive(DB, tableId);
  const now = nowSec();
  try {
    await DB.prepare(
      `INSERT INTO bookings (token, name, phone, guests, party, preference, status, table_id, source, created_at, seated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'staff', ?, ?)`
    ).bind(
      randomToken(), name, phone, guests, party, preference,
      tableId ? "seated" : "waiting", tableId, now, tableId ? now : null
    ).run();
  } catch (e) {
    throw conflictOr(e);
  }
  return json({ ok: true }, 201);
}

const conflictOr = (e) =>
  String(e?.message || e).includes("UNIQUE") ? new HttpError(409, "هذه الطاولة مشغولة الآن") : e;

async function assertTableActive(DB, tableId) {
  const t = await DB.prepare("SELECT id FROM cafe_tables WHERE id = ? AND active = 1").bind(tableId).first();
  if (!t) throw new HttpError(404, "الطاولة غير موجودة");
}

async function bookingAction(request, DB, id, action) {
  const now = nowSec();
  const body = ["seat", "move", "extend"].includes(action) ? await readJson(request) : {};
  let res;
  try {
    if (action === "seat" || action === "move") {
      const tableId = Number(body.table_id);
      if (!Number.isInteger(tableId)) throw new HttpError(400, "اختر الطاولة");
      await assertTableActive(DB, tableId);
      res = action === "seat"
        ? await DB.prepare("UPDATE bookings SET status = 'seated', table_id = ?, seated_at = ? WHERE id = ? AND status = 'waiting'")
            .bind(tableId, now, id).run()
        : await DB.prepare("UPDATE bookings SET table_id = ? WHERE id = ? AND status = 'seated'")
            .bind(tableId, id).run();
    } else if (action === "finish") {
      res = await DB.prepare("UPDATE bookings SET status = 'finished', finished_at = ? WHERE id = ? AND status = 'seated'")
        .bind(now, id).run();
    } else if (action === "cancel") {
      res = await DB.prepare(
        "UPDATE bookings SET status = 'cancelled', cancelled_at = ? WHERE id = ? AND status IN ('waiting', 'seated')"
      ).bind(now, id).run();
    } else if (action === "unseat") {
      res = await DB.prepare(
        "UPDATE bookings SET status = 'waiting', table_id = NULL, seated_at = NULL, reminder_at = NULL, extra_minutes = 0 WHERE id = ? AND status = 'seated'"
      ).bind(id).run();
    } else if (action === "extend") {
      const minutes = Number(body.minutes);
      if (!Number.isInteger(minutes) || minutes < 1 || minutes > 120) {
        throw new HttpError(400, "مدة التمديد من 1 إلى 120 دقيقة");
      }
      res = await DB.prepare(
        "UPDATE bookings SET extra_minutes = extra_minutes + ?, reminder_at = NULL WHERE id = ? AND status = 'seated' AND extra_minutes + ? <= 240"
      ).bind(minutes, id, minutes).run();
    } else if (action === "reminder") {
      res = await DB.prepare("UPDATE bookings SET reminder_at = ? WHERE id = ? AND status = 'seated'")
        .bind(now, id).run();
    } else {
      throw new HttpError(404, "غير موجود");
    }
  } catch (e) {
    throw conflictOr(e);
  }
  if (!res.meta.changes) throw new HttpError(409, "تغيّرت حالة الحجز. حدّث الشاشة وحاول مجدداً.");
  return json({ ok: true });
}

// ------------------------------------------------------------------ tables

const TABLE_LOCATIONS = ["inside", "outside"];

async function listTables(DB) {
  const rows = await DB.prepare(
    `SELECT t.id, t.number, t.label, t.location, t.active,
            EXISTS (SELECT 1 FROM bookings b WHERE b.table_id = t.id AND b.status = 'seated') AS occupied
       FROM cafe_tables t ORDER BY t.number`
  ).all();
  return json({ tables: rows.results });
}

async function createTable(request, DB) {
  const body = await readJson(request);
  if (!TABLE_LOCATIONS.includes(body.location)) throw new HttpError(400, "اختر داخل أو خارج");
  const max = await DB.prepare("SELECT COALESCE(MAX(number), 0) AS n, COUNT(*) AS c FROM cafe_tables").first();
  if (max.c >= 60) throw new HttpError(400, "الحد الأقصى 60 طاولة");
  await DB.prepare("INSERT INTO cafe_tables (number, location, active) VALUES (?, ?, 1)")
    .bind(max.n + 1, body.location).run();
  return json({ ok: true }, 201);
}

async function updateTable(request, DB, id) {
  if (!Number.isInteger(id)) throw new HttpError(404, "غير موجود");
  const body = await readJson(request);
  const t = await DB.prepare(
    `SELECT t.id, t.active, EXISTS (SELECT 1 FROM bookings b WHERE b.table_id = t.id AND b.status = 'seated') AS occupied
       FROM cafe_tables t WHERE t.id = ?`
  ).bind(id).first();
  if (!t) throw new HttpError(404, "الطاولة غير موجودة");

  const sets = [];
  const args = [];
  if ("location" in body) {
    if (!TABLE_LOCATIONS.includes(body.location)) throw new HttpError(400, "اختر داخل أو خارج");
    sets.push("location = ?");
    args.push(body.location);
  }
  if ("active" in body) {
    if (!body.active && t.occupied) throw new HttpError(409, "لا يمكن إخفاء طاولة مشغولة");
    sets.push("active = ?");
    args.push(body.active ? 1 : 0);
  }
  if ("label" in body) {
    const label = String(body.label ?? "").replace(/[ -<>]/g, "").replace(/s+/g, " ").trim();
    if (label.length > 12) throw new HttpError(400, "اسم الطاولة حتى 12 حرفاً");
    sets.push("label = ?");
    args.push(label || null);
  }
  if (!sets.length) throw new HttpError(400, "لا يوجد تغيير");
  await DB.prepare(`UPDATE cafe_tables SET ${sets.join(", ")} WHERE id = ?`).bind(...args, id).run();
  return json({ ok: true });
}

async function putSettings(request, DB) {
  const body = await readJson(request);
  let values;
  try {
    values = validateSettings(body);
  } catch (e) {
    throw new HttpError(400, e.message);
  }
  const entries = Object.entries(values);
  if (!entries.length) throw new HttpError(400, "لا يوجد تغيير");
  await DB.batch(
    entries.map(([k, v]) =>
      DB.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(k, v)
    )
  );
  return json(await getSettings(DB));
}

// --------------------------------------------------------------- customers

async function customers(DB, url) {
  const text = (url.searchParams.get("q") || "").trim().slice(0, 40);
  const s = await getSettings(DB);
  const where = ["b.phone != ''"];
  const args = [s.session_minutes * 60];
  const rating = url.searchParams.get("rating");
  if (rating === "none") {
    where.push("NOT EXISTS (SELECT 1 FROM customer_ratings r WHERE r.phone = b.phone)");
  } else if (rating === "good" || rating === "bad") {
    where.push("EXISTS (SELECT 1 FROM customer_ratings r WHERE r.phone = b.phone AND r.rating = ?)");
    args.push(rating);
  }
  if (text) {
    where.push("(b.phone LIKE ? OR b.name LIKE ?)");
    args.push(`%${text}%`, `%${text}%`);
  }
  const rows = await DB.prepare(
    `SELECT b.phone,
            (SELECT x.name FROM bookings x WHERE x.phone = b.phone ORDER BY x.created_at DESC, x.id DESC LIMIT 1) AS name,
            COUNT(*) AS total,
            COALESCE(SUM(b.status = 'finished'), 0) AS visits,
            COALESCE(SUM(b.status = 'cancelled'), 0) AS cancelled,
            COALESCE(SUM(CASE WHEN b.status = 'finished' AND b.seated_at IS NOT NULL AND b.finished_at - b.seated_at > ? + b.extra_minutes * 60 THEN 1 ELSE 0 END), 0) AS over_limit,
            MAX(b.created_at) AS last_at,
            (SELECT r.rating FROM customer_ratings r WHERE r.phone = b.phone) AS rating
       FROM bookings b WHERE ${where.join(" AND ")}
      GROUP BY b.phone ORDER BY last_at DESC LIMIT 300`
  ).bind(...args).all();
  return json({ now: nowSec(), customers: rows.results });
}

async function rateCustomer(request, DB) {
  const body = await readJson(request);
  const phone = normalizePhone(body.phone);
  if (!phone) throw new HttpError(400, "رقم الجوال غير صحيح");
  if (body.rating === null || body.rating === "") {
    await DB.prepare("DELETE FROM customer_ratings WHERE phone = ?").bind(phone).run();
  } else if (body.rating === "good" || body.rating === "bad") {
    await DB.prepare(
      "INSERT INTO customer_ratings (phone, rating, updated_at) VALUES (?, ?, ?) ON CONFLICT(phone) DO UPDATE SET rating = excluded.rating, updated_at = excluded.updated_at"
    ).bind(phone, body.rating, nowSec()).run();
  } else {
    throw new HttpError(400, "تقييم غير صالح");
  }
  return json({ ok: true });
}

// ----------------------------------------------------------------- reports

async function reports(DB, url) {
  const days = Math.min(90, Math.max(1, parseInt(url.searchParams.get("days") || "7", 10) || 7));
  const since = startOfToday() - (days - 1) * DAY;
  const s = await getSettings(DB);
  const limit = s.session_minutes * 60;
  const off = TZ_OFFSET;

  const [totals, daily, hourly, party, pref, rated, overstay] = await Promise.all([
    DB.prepare(
      `SELECT COUNT(*) AS total,
              COALESCE(SUM(status = 'finished'), 0) AS finished,
              COALESCE(SUM(status = 'seated'), 0) AS seated,
              COALESCE(SUM(status = 'cancelled'), 0) AS cancelled,
              COALESCE(SUM(guests), 0) AS guests,
              AVG(CASE WHEN seated_at IS NOT NULL THEN seated_at - created_at END) AS avg_wait,
              AVG(CASE WHEN status = 'finished' AND seated_at IS NOT NULL THEN finished_at - seated_at END) AS avg_session,
              COALESCE(SUM(CASE WHEN status = 'finished' AND seated_at IS NOT NULL AND finished_at - seated_at > ? + extra_minutes * 60 THEN 1 ELSE 0 END), 0) AS over_limit
         FROM bookings WHERE created_at >= ?`
    ).bind(limit, since).first(),
    DB.prepare(
      `SELECT strftime('%Y-%m-%d', created_at + ?, 'unixepoch') AS day, COUNT(*) AS total
         FROM bookings WHERE created_at >= ? GROUP BY day ORDER BY day`
    ).bind(off, since).all(),
    DB.prepare(
      `SELECT CAST(strftime('%H', created_at + ?, 'unixepoch') AS INTEGER) AS hour, COUNT(*) AS total
         FROM bookings WHERE created_at >= ? GROUP BY hour ORDER BY hour`
    ).bind(off, since).all(),
    DB.prepare("SELECT party AS k, COUNT(*) AS total FROM bookings WHERE created_at >= ? GROUP BY party").bind(since).all(),
    DB.prepare("SELECT preference AS k, COUNT(*) AS total FROM bookings WHERE created_at >= ? GROUP BY preference").bind(since).all(),
    DB.prepare(
      "SELECT r.rating AS k, COUNT(DISTINCT b.phone) AS total FROM bookings b JOIN customer_ratings r ON r.phone = b.phone WHERE b.created_at >= ? GROUP BY r.rating"
    ).bind(since).all(),
    DB.prepare(
      `SELECT b.phone,
              (SELECT x.name FROM bookings x WHERE x.phone = b.phone ORDER BY x.created_at DESC, x.id DESC LIMIT 1) AS name,
              COUNT(*) AS times,
              (SELECT r.rating FROM customer_ratings r WHERE r.phone = b.phone) AS rating
         FROM bookings b
        WHERE b.created_at >= ? AND b.phone != '' AND b.status = 'finished' AND b.seated_at IS NOT NULL
          AND b.finished_at - b.seated_at > ? + b.extra_minutes * 60
        GROUP BY b.phone ORDER BY times DESC LIMIT 5`
    ).bind(since, limit).all(),
  ]);

  return json({
    days,
    session_minutes: s.session_minutes,
    totals: {
      ...totals,
      avg_wait: totals.avg_wait == null ? null : Math.round(totals.avg_wait / 60),
      avg_session: totals.avg_session == null ? null : Math.round(totals.avg_session / 60),
    },
    daily: daily.results,
    hourly: hourly.results,
    party: party.results,
    preference: pref.results,
    rated: rated.results,
    overstay: overstay.results,
  });
}
