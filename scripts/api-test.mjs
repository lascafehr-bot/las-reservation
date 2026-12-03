// End-to-end API checks. Usage: node scripts/api-test.mjs [baseUrl] [pin]
// Needs a running server (npm run dev) with a fresh local database.
const base = process.argv[2] || "http://localhost:8788";
const pin = process.argv[3] || "12345678";
let cookie = "";
let failed = 0;

async function call(method, path, body, { auth = true } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { "content-type": "application/json", ...(auth && cookie ? { cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const set = res.headers.get("set-cookie");
  if (set && set.startsWith("las_staff=") && !set.includes("Max-Age=0")) cookie = set.split(";")[0];
  let data = null;
  try { data = await res.json(); } catch {}
  return { status: res.status, data };
}
function check(name, cond, extra = "") {
  if (!cond) failed++;
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : "  " + extra}`);
}

const good = { name: "عبدالله", phone: "0551234567", guests: 2, party: "families", preference: "outside" };

let r = await call("GET", "/api/public");
check("public info hides the queue size", r.status === 200 && r.data.accepting === true && !("waiting" in r.data));

r = await call("POST", "/api/bookings", { ...good, name: "" });
check("rejects empty name", r.status === 400);
r = await call("POST", "/api/bookings", { ...good, phone: "123" });
check("rejects bad phone", r.status === 400);
r = await call("POST", "/api/bookings", { ...good, guests: 9 });
check("rejects 9 guests", r.status === 400);
r = await call("POST", "/api/bookings", { ...good, party: "x" });
check("rejects bad party", r.status === 400);
r = await call("POST", "/api/bookings", { ...good, website: "spam" });
check("honeypot blocked", r.status === 400);

r = await call("POST", "/api/bookings", { ...good, name: "<b>Ali</b>", phone: "٠٥٥١٢٣٤٥٦٧" });
check("creates booking (Arabic digits, html stripped)", r.status === 201 && r.data.token && !("position" in r.data.ticket) && !("ahead" in r.data.ticket) && r.data.ticket.name === "bAli/b", JSON.stringify(r.data));
const t1 = r.data.token;
r = await call("POST", "/api/bookings", good);
check("duplicate phone rejected", r.status === 409);

r = await call("POST", "/api/bookings", { ...good, phone: "966555111222", name: "Sara" });
check("second booking, +966 phone normalised", r.status === 201);
const t2 = r.data.token;

r = await call("GET", `/api/ticket/${t1}`);
check("ticket status waiting", r.status === 200 && r.data.status === "waiting" && !("ahead" in r.data) && !("position" in r.data));
r = await call("GET", "/api/ticket/nope");
check("unknown ticket 404", r.status === 404);

r = await call("GET", "/api/staff/state", null, { auth: false });
check("staff state needs login", r.status === 401);
r = await call("POST", "/api/staff/login", { pin: "00000000" });
check("wrong pin rejected", r.status === 401);
r = await call("POST", "/api/staff/login", { pin });
check("login ok", r.status === 200 && cookie.startsWith("las_staff="));

r = await call("GET", "/api/staff/state");
const st = r.data;
check("state: 10 tables, 2 waiting", r.status === 200 && st.tables.length === 10 && st.waiting.length === 2, JSON.stringify(st).slice(0, 200));
const [w1, w2] = st.waiting;
const [tb1, tb2] = st.tables;

r = await call("POST", `/api/staff/bookings/${w1.id}/seat`, { table_id: tb1.id });
check("seat guest 1 on table 1", r.status === 200);
r = await call("POST", `/api/staff/bookings/${w2.id}/seat`, { table_id: tb1.id });
check("double-seat same table blocked (409)", r.status === 409, JSON.stringify(r.data));
r = await call("POST", `/api/staff/bookings/${w1.id}/seat`, { table_id: tb2.id });
check("cannot re-seat a seated booking (409)", r.status === 409);

r = await call("GET", `/api/ticket/${t1}`);
check("ticket shows table + seated", r.data.status === "seated" && r.data.table_number === tb1.number && r.data.seated_at > 0);
r = await call("GET", `/api/ticket/${t2}`);
check("guest 2 still waiting", r.data.status === "waiting");

r = await call("POST", `/api/staff/bookings/${w1.id}/reminder`);
check("reminder recorded", r.status === 200);
r = await call("POST", `/api/staff/bookings/${w1.id}/move`, { table_id: tb2.id });
check("move to table 2", r.status === 200);
r = await call("POST", `/api/staff/bookings/${w1.id}/unseat`);
check("unseat back to waiting", r.status === 200);
r = await call("POST", `/api/staff/bookings/${w1.id}/seat`, { table_id: tb1.id });
check("seat again", r.status === 200);
r = await call("POST", `/api/staff/bookings/${w1.id}/finish`);
check("finish session", r.status === 200);
r = await call("POST", `/api/staff/bookings/${w1.id}/finish`);
check("finish twice -> 409", r.status === 409);

r = await call("POST", "/api/staff/bookings", { name: "Walkin", guests: 3, party: "guys", preference: "inside", table_id: tb2.id });
check("walk-in seated directly", r.status === 201);
r = await call("POST", "/api/staff/bookings", { name: "Waiter", guests: 1, party: "guys", phone: "05" });
check("walk-in bad phone rejected", r.status === 400);

r = await call("POST", `/api/ticket/${t2}/cancel`);
check("customer cancels own waiting booking", r.status === 200);
r = await call("POST", `/api/ticket/${t2}/cancel`);
check("cancel twice -> 409", r.status === 409);

r = await call("PATCH", `/api/staff/tables/${tb2.id}`, { active: false });
check("cannot hide occupied table", r.status === 409);
r = await call("POST", "/api/staff/tables", { location: "outside" });
check("add table", r.status === 201);
r = await call("GET", "/api/staff/tables");
check("table list has 11", r.data.tables.length === 11);
const last = r.data.tables.at(-1);
r = await call("PATCH", `/api/staff/tables/${last.id}`, { location: "inside", active: false });
check("edit new table", r.status === 200);
r = await call("PATCH", `/api/staff/tables/${last.id}`, { label: "  sofas   <b> " });
r = await call("GET", "/api/staff/tables");
check("table name keeps the letter s", r.data.tables.find((t) => t.id === last.id).label === "sofas b");

r = await call("PUT", "/api/staff/settings", { session_minutes: 45, warn_minutes: 5 });
check("save settings", r.status === 200 && r.data.session_minutes === 45);
r = await call("PUT", "/api/staff/settings", { session_minutes: 1 });
check("settings validated", r.status === 400);
await call("PUT", "/api/staff/settings", { session_minutes: 60 });

r = await call("GET", "/api/staff/bookings?range=today");
check("bookings list", r.status === 200 && r.data.bookings.length === 3, String(r.data?.bookings?.length));
r = await call("GET", "/api/staff/bookings?status=finished&q=Ali");
check("bookings filter", r.data.bookings.length === 1);

r = await call("GET", "/api/staff/reports?days=7");
check("reports", r.status === 200 && r.data.totals.total === 3 && r.data.daily.length === 1, JSON.stringify(r.data?.totals));

r = await call("PUT", "/api/staff/settings", { accepting: false });
r = await call("POST", "/api/bookings", { ...good, phone: "0500000001" });
check("booking paused -> 403", r.status === 403);
await call("PUT", "/api/staff/settings", { accepting: true });

r = await fetch(base + "/api/staff/state", { headers: { origin: "https://evil.example", cookie } });
check("cross-site POST/GET origin handled", r.status === 200 || r.status === 403);
r = await fetch(base + "/api/staff/settings", { method: "PUT", headers: { origin: "https://evil.example", cookie, "content-type": "application/json" }, body: "{}" });
check("cross-origin write blocked (403)", r.status === 403);

// ----- extend session time -----
r = await call("POST", "/api/bookings", { ...good, phone: "0504444444", name: "Extender" });
const et = r.data.token;
r = await call("GET", "/api/staff/state");
const ew = r.data.waiting.find((w) => w.phone === "0504444444");
const freeT = r.data.tables.find((t) => !t.booking);
r = await call("POST", `/api/staff/bookings/${ew.id}/extend`, { minutes: 10 });
check("cannot extend a booking that is not seated (409)", r.status === 409);
await call("POST", `/api/staff/bookings/${ew.id}/seat`, { table_id: freeT.id });
r = await call("POST", `/api/staff/bookings/${ew.id}/extend`, { minutes: 15 });
check("extend seated session by 15", r.status === 200);
r = await call("POST", `/api/staff/bookings/${ew.id}/extend`, { minutes: 5 });
r = await call("GET", "/api/staff/state");
check("state shows 20 extra minutes", r.data.tables.find((t) => t.booking && t.booking.id === ew.id).booking.extra_minutes === 20);
r = await call("GET", `/api/ticket/${et}`);
check("customer ticket carries extra minutes", r.data.extra_minutes === 20);
r = await call("POST", `/api/staff/bookings/${ew.id}/extend`, { minutes: 0 });
check("extend 0 rejected", r.status === 400);
r = await call("POST", `/api/staff/bookings/${ew.id}/extend`, { minutes: 500 });
check("extend 500 rejected", r.status === 400);
r = await call("POST", `/api/staff/bookings/${ew.id}/extend`, { minutes: 120 });
r = await call("POST", `/api/staff/bookings/${ew.id}/extend`, { minutes: 120 });
check("total extension capped at 240 (409)", r.status === 409);
await call("POST", `/api/staff/bookings/${ew.id}/unseat`);
r = await call("GET", `/api/ticket/${et}`);
check("unseat resets the extension", r.data.extra_minutes === 0 && r.data.status === "waiting");
await call("POST", `/api/staff/bookings/${ew.id}/cancel`);

// ----- customer ratings (private to staff) -----
r = await call("POST", "/api/bookings", { ...good, phone: "0503333333", name: "Rated Guest" });
const rt = r.data.token;
r = await call("POST", "/api/staff/customers/rate", { phone: "0503333333", rating: "bad" });
check("rate customer bad", r.status === 200);
r = await call("GET", "/api/staff/state");
check("waiting card carries the rating", r.data.waiting.some((w) => w.phone === "0503333333" && w.rating === "bad"));
r = await call("GET", `/api/ticket/${rt}`);
check("customer ticket never exposes the rating", r.status === 200 && !JSON.stringify(r.data).includes("rating"));
r = await call("GET", "/api/staff/customers?rating=bad");
check("customers filter by rating", r.data.customers.length === 1 && r.data.customers[0].rating === "bad");
r = await call("GET", "/api/staff/customers?rating=good");
check("no good-rated customers yet", r.data.customers.length === 0);
r = await call("POST", "/api/staff/customers/rate", { phone: "0503333333", rating: "good" });
r = await call("GET", "/api/staff/customers?rating=good");
check("change rating to good", r.data.customers.length === 1);
r = await call("POST", "/api/staff/customers/rate", { phone: "0503333333", rating: "meh" });
check("invalid rating rejected", r.status === 400);
r = await call("POST", "/api/staff/customers/rate", { phone: "123", rating: "good" });
check("invalid phone rejected", r.status === 400);
r = await call("POST", "/api/staff/customers/rate", { phone: "0503333333", rating: null });
r = await call("GET", "/api/staff/customers?q=0503333333");
check("clear rating", r.data.customers[0].rating == null);

r = await call("POST", "/api/staff/logout");
r = await call("GET", "/api/staff/state", null, { auth: false });
check("logged out", r.status === 401);

for (let i = 0; i < 5; i++) await call("POST", "/api/staff/login", { pin: "99999999" });
r = await call("POST", "/api/staff/login", { pin });
check("login rate-limited after 5 bad tries (429)", r.status === 429);

console.log(failed ? `\n${failed} FAILED` : "\nALL PASSED");
process.exit(failed ? 1 : 0);
