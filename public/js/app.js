// LAS Cafe: customer booking page + live ticket.

const STORAGE_KEY = "bookingFormData";
const TICKET_KEY = "lasTicketToken";
const PHONE_PATTERN = /^(05|5)[0-9]{8}$/;

const form = document.getElementById("bookingForm");
const success = document.getElementById("success");
const ticket = document.getElementById("ticket");
const statusCard = document.getElementById("statusCard");
const submitBtn = document.getElementById("submitBtn");
const lastUpdated = document.getElementById("lastUpdated");
const peopleInput = document.getElementById("number_of_people");
const formError = document.getElementById("formError");
const cancelBtn = document.getElementById("cancelBooking");
const newBtn = document.getElementById("newBooking");
const stageHead = document.querySelector(".stage-head");

const fields = {
  customer_name: document.getElementById("customer_name"),
  phone_number: document.getElementById("phone_number"),
  number_of_people: peopleInput,
  boys_or_families: () => form.querySelector('input[name="boys_or_families"]:checked'),
  internal_or_external: () => form.querySelector('input[name="internal_or_external"]:checked'),
  flexCheckDefault: document.getElementById("flexCheckDefault"),
};

const PARTY_AR = { families: "عوائل", guys: "شباب" };
const PLACE_AR = { inside: "داخل المقهى", outside: "خارج المقهى", any: "أي مكان", };

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/* ---------- form state ---------- */

function setUpdated() {
  lastUpdated.textContent = `آخر تحديث | Last updated: ${new Date().toLocaleTimeString("en-GB")}`;
}

function saveFormData() {
  const party = fields.boys_or_families();
  const place = fields.internal_or_external();
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({
      customer_name: fields.customer_name.value,
      phone_number: fields.phone_number.value,
      number_of_people: fields.number_of_people.value,
      boys_or_families: party ? party.value : "",
      internal_or_external: place ? place.value : "",
      flexCheckDefault: fields.flexCheckDefault.checked,
    })
  );
}

function restoreFormData() {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (!raw) return;
  try {
    const data = JSON.parse(raw);
    if (data.customer_name) fields.customer_name.value = data.customer_name;
    if (data.phone_number) fields.phone_number.value = data.phone_number;
    if (data.number_of_people) fields.number_of_people.value = data.number_of_people;
    for (const key of ["boys_or_families", "internal_or_external"]) {
      if (!data[key]) continue;
      const radio = form.querySelector(`input[name="${key}"][value="${CSS.escape(data[key])}"]`);
      if (radio) radio.checked = true;
    }
    if (data.flexCheckDefault) fields.flexCheckDefault.checked = true;
  } catch {
    localStorage.removeItem(STORAGE_KEY);
  }
}

function setError(name, message) {
  const node = document.querySelector(`[data-error-for="${name}"]`);
  if (node) node.textContent = message || "";
  const wrap =
    name === "boys_or_families" || name === "internal_or_external"
      ? document.querySelector(`input[name="${name}"]`)?.closest("fieldset")
      : name === "flexCheckDefault"
        ? fields.flexCheckDefault.closest("label")
        : fields[name]?.closest(".field");
  wrap?.classList.toggle("is-invalid", Boolean(message));
}

function validate() {
  let ok = true;
  const name = fields.customer_name.value.trim();
  const phone = fields.phone_number.value.trim();
  const people = Number(fields.number_of_people.value);

  setError("customer_name", name.length >= 2 ? "" : "هذا الحقل مطلوب | This field is required");
  if (name.length < 2) ok = false;

  if (!phone) {
    setError("phone_number", "هذا الحقل مطلوب | This field is required");
    ok = false;
  } else if (!PHONE_PATTERN.test(phone)) {
    setError("phone_number", "مثال: 0512345678");
    ok = false;
  } else {
    setError("phone_number", "");
  }

  if (!people || people < 1 || people > 5) {
    setError("number_of_people", "من 1 إلى 5 أشخاص | 1 to 5 guests");
    ok = false;
  } else {
    setError("number_of_people", "");
  }

  const party = fields.boys_or_families();
  setError("boys_or_families", party ? "" : "اختر عوائل أو شباب | Choose Families or Guys");
  if (!party) ok = false;

  const place = fields.internal_or_external();
  setError("internal_or_external", place ? "" : "اختر الموقع | Choose a location");
  if (!place) ok = false;

  const agreed = fields.flexCheckDefault.checked;
  setError("flexCheckDefault", agreed ? "" : "الموافقة مطلوبة | Agreement is required");
  if (!agreed) ok = false;

  return ok;
}

function shiftPeople(delta) {
  const current = Number(peopleInput.value) || 0;
  peopleInput.value = String(Math.min(5, Math.max(1, current + delta || 1)));
  saveFormData();
}

document.getElementById("people-minus").addEventListener("click", () => shiftPeople(-1));
document.getElementById("people-plus").addEventListener("click", () => shiftPeople(1));
form.addEventListener("input", onFormEdit);
form.addEventListener("change", onFormEdit);

function onFormEdit() {
  saveFormData();
  document.querySelectorAll(".error").forEach((el) => (el.textContent = ""));
  document.querySelectorAll(".is-invalid").forEach((el) => el.classList.remove("is-invalid"));
}

/* ---------- alerts (sound / vibration) ---------- */

let audioCtx = null;

function unlockAudio() {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === "suspended") audioCtx.resume();
  } catch {
    /* audio is optional */
  }
}

function beep(times = 2) {
  try {
    if (!audioCtx) return;
    for (let i = 0; i < times; i++) {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      const t = audioCtx.currentTime + i * 0.35;
      osc.frequency.value = 880;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.25, t + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.28);
      osc.connect(gain).connect(audioCtx.destination);
      osc.start(t);
      osc.stop(t + 0.3);
    }
  } catch {
    /* ignore */
  }
  if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
}

document.addEventListener("pointerdown", unlockAudio, { once: true });

/* ---------- live ticket ---------- */

let current = null; // last ticket payload from the server
let offset = 0; // server time minus local time (seconds)
let pollTimer = null;
let lastStage = null;

const serverNow = () => Math.floor(Date.now() / 1000) + offset;

function fmt(sec) {
  const s = Math.max(0, sec);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

function stageOf(t) {
  if (t.status !== "seated") return t.status;
  const remaining = t.seated_at + (t.session_minutes + (t.extra_minutes || 0)) * 60 - serverNow();
  if (remaining <= 0) return "over";
  if (remaining <= t.warn_minutes * 60) return "warn";
  return "seated";
}

function renderTicketDetails(t) {
  ticket.innerHTML = `
    <dl>
      <div><dt>رقم الحجز | Booking</dt><dd>LAS-${escapeHtml(t.code)}</dd></div>
      <div><dt>الإسم | Name</dt><dd>${escapeHtml(t.name)}</dd></div>
      <div><dt>عدد الأشخاص | People</dt><dd>${escapeHtml(t.guests)}</dd></div>
      <div><dt>عوائل أو شباب</dt><dd>${escapeHtml(PARTY_AR[t.party] || t.party)}</dd></div>
      <div><dt>الموقع | Location</dt><dd>${escapeHtml(PLACE_AR[t.preference] || t.preference)}</dd></div>
    </dl>`;
  document.getElementById("rulesMinutes").textContent = t.session_minutes;
}

function renderStatus() {
  if (!current) return;
  const t = current;
  const stage = stageOf(t);
  const sessionMin = t.session_minutes + (t.extra_minutes || 0);
  const remaining = t.status === "seated" ? t.seated_at + sessionMin * 60 - serverNow() : 0;
  const total = sessionMin * 60;
  const pct = t.status === "seated" ? Math.max(0, Math.min(100, (remaining / total) * 100)) : 0;
  const where = t.table_location === "inside" ? "داخل المقهى" : t.table_location === "outside" ? "خارج المقهى" : "";

  let html = "";
  if (stage === "waiting") {
    html = `
      <p class="eyebrow">LAS CAFE</p>
      <h2>أنت في قائمة الانتظار</h2>
      <p class="big-number" aria-label="رقمك في الانتظار">${t.position}</p>
      <p class="status-sub">${t.ahead === 0 ? "أنت التالي! جهّز نفسك." : `قبلك ${t.ahead} ${t.ahead === 1 ? "ضيف" : "ضيوف"} في الانتظار`}</p>
      <p class="status-note">سنُحدّث هذه الصفحة تلقائياً عندما تُجهَّز طاولتك.<span class="en-line" dir="ltr">You are in the queue. This page updates by itself.</span></p>`;
  } else if (stage === "seated" || stage === "warn" || stage === "over") {
    const title =
      stage === "over"
        ? "انتهى وقت جلستك"
        : stage === "warn"
          ? `باقي ${Math.ceil(remaining / 60)} دقائق على انتهاء الجلسة`
          : "تفضّل، طاولتك جاهزة";
    const note =
      stage === "over"
        ? "شكراً لزيارتك لاس كافيه. نأمل منك التكرم بإخلاء الطاولة للضيوف المنتظرين. يسعدنا استقبالك دائماً."
        : stage === "warn"
          ? "نأمل منك التجهّز لإخلاء الطاولة لضيوفنا المنتظرين. شكراً لتعاونك."
          : "استمتع بوقتك. سيظهر هنا الوقت المتبقي من جلستك.";
    html = `
      <p class="eyebrow">LAS CAFE</p>
      <h2>${title}</h2>
      <p class="table-no"><span>طاولة</span> <b>${escapeHtml(t.table_label || t.table_number)}</b>${where ? ` <em>${where}</em>` : ""}</p>
      <p class="countdown" aria-live="off">${stage === "over" ? "00:00" : fmt(remaining)}</p>
      <div class="bar" aria-hidden="true"><span style="width:${pct}%"></span></div>
      <p class="status-note">${note}</p>
      ${t.extra_minutes ? `<p class="status-note">تم تمديد جلستك ${t.extra_minutes} دقيقة.</p>` : ""}`;
  } else if (stage === "finished") {
    html = `
      <p class="eyebrow">LAS CAFE</p>
      <h2>شكراً لزيارتك لاس كافيه</h2>
      <p class="status-note">يسعدنا استقبالك دائماً.<span class="en-line" dir="ltr">Thank you for visiting.</span></p>`;
  } else if (stage === "cancelled") {
    html = `
      <p class="eyebrow">LAS CAFE</p>
      <h2>تم إلغاء الحجز</h2>
      <p class="status-note">يمكنك إنشاء حجز جديد في أي وقت.</p>`;
  }

  statusCard.className = `status-card is-${stage}`;
  statusCard.innerHTML = html;
  cancelBtn.hidden = t.status !== "waiting";
  newBtn.hidden = !(t.status === "finished" || t.status === "cancelled");

  if (stage !== lastStage) {
    if (lastStage !== null && ["seated", "warn", "over"].includes(stage)) beep(stage === "seated" ? 2 : 3);
    lastStage = stage;
  }
}

function showTicket(payload) {
  current = payload;
  offset = payload.now - Math.floor(Date.now() / 1000);
  stageHead.hidden = true;
  form.hidden = true;
  success.hidden = false;
  renderTicketDetails(payload);
  renderStatus();
  schedulePolling();
}

async function fetchTicket() {
  const token = localStorage.getItem(TICKET_KEY);
  if (!token) return null;
  try {
    const res = await fetch(`/api/ticket/${encodeURIComponent(token)}`, { cache: "no-store" });
    if (res.status === 404) {
      localStorage.removeItem(TICKET_KEY);
      return null;
    }
    if (!res.ok) return current; // keep what we have on transient errors
    return await res.json();
  } catch {
    return current;
  }
}

async function poll() {
  const t = await fetchTicket();
  if (!t) {
    resetToForm();
    return;
  }
  if (t !== current) {
    current = t;
    offset = t.now - Math.floor(Date.now() / 1000);
    renderTicketDetails(t);
  }
  renderStatus();
  schedulePolling();
}

function schedulePolling() {
  clearTimeout(pollTimer);
  if (!current || ["finished", "cancelled"].includes(current.status)) return;
  pollTimer = setTimeout(poll, current.status === "waiting" ? 8000 : 15000);
}

setInterval(() => {
  if (current && current.status === "seated") renderStatus();
}, 1000);

document.addEventListener("visibilitychange", () => {
  if (!document.hidden && current) poll();
});

function resetToForm() {
  clearTimeout(pollTimer);
  current = null;
  lastStage = null;
  localStorage.removeItem(TICKET_KEY);
  success.hidden = true;
  form.hidden = false;
  stageHead.hidden = false;
  loadPublicInfo();
}

/* ---------- submit / cancel / new ---------- */

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  unlockAudio();
  formError.textContent = "";
  if (!validate()) {
    form.querySelector(".is-invalid, [required]:invalid")?.scrollIntoView({ behavior: "smooth", block: "center" });
    return;
  }

  submitBtn.classList.add("is-loading");
  submitBtn.querySelector("span").textContent = "جاري الحجز...";
  try {
    const res = await fetch("/api/bookings", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: fields.customer_name.value.trim(),
        phone: fields.phone_number.value.trim(),
        guests: Number(fields.number_of_people.value),
        party: fields.boys_or_families().value,
        preference: fields.internal_or_external().value,
        website: document.getElementById("website").value,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "تعذّر إتمام الحجز. حاول مرة أخرى.");
    localStorage.setItem(TICKET_KEY, data.token);
    localStorage.removeItem(STORAGE_KEY);
    lastStage = null;
    showTicket(data.ticket);
    window.scrollTo({ top: 0, behavior: "smooth" });
  } catch (err) {
    formError.textContent = err.message || "تعذّر الاتصال. تأكد من الإنترنت وحاول مرة أخرى.";
    formError.scrollIntoView({ behavior: "smooth", block: "center" });
  } finally {
    submitBtn.classList.remove("is-loading");
    submitBtn.querySelector("span").textContent = "احجز الآن | Book Now";
  }
});

cancelBtn.addEventListener("click", async () => {
  if (!confirm("هل تريد إلغاء الحجز؟ | Cancel your booking?")) return;
  const token = localStorage.getItem(TICKET_KEY);
  try {
    await fetch(`/api/ticket/${encodeURIComponent(token)}/cancel`, { method: "POST" });
  } catch {
    /* the next poll shows the real state */
  }
  poll();
});

newBtn.addEventListener("click", () => {
  form.reset();
  peopleInput.value = "";
  document.querySelectorAll(".is-invalid").forEach((el) => el.classList.remove("is-invalid"));
  document.querySelectorAll(".error").forEach((el) => (el.textContent = ""));
  resetToForm();
});

/* ---------- queue note / paused ---------- */

async function loadPublicInfo() {
  try {
    const res = await fetch("/api/public", { cache: "no-store" });
    if (!res.ok) return;
    const info = await res.json();
    const note = document.getElementById("queueNote");
    note.hidden = !info.waiting;
    note.textContent = info.waiting ? `ينتظر الآن ${info.waiting} ${info.waiting === 1 ? "ضيف" : "ضيوف"}` : "";
    document.getElementById("paused").hidden = info.accepting;
    submitBtn.disabled = !info.accepting;
    document.getElementById("rulesMinutes").textContent = info.session_minutes;
  } catch {
    /* offline: the form still works and reports errors on submit */
  }
}

/* ---------- start ---------- */

restoreFormData();
setUpdated();
setInterval(setUpdated, 1000);
loadPublicInfo();

(async () => {
  const t = await fetchTicket();
  if (t && !["finished", "cancelled"].includes(t.status)) showTicket(t);
  else if (t) localStorage.removeItem(TICKET_KEY);
})();
