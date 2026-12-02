// LAS Cafe staff board. Plain JS, no build step. All server text is escaped before rendering.
(() => {
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  const esc = (s) =>
    String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  const PARTY = { families: "عوائل", guys: "شباب" };
  const PLACE = { inside: "داخل", outside: "خارج", any: "أي مكان" };
  const STATUS = { waiting: "ينتظر", seated: "يجلس", finished: "انتهى", cancelled: "ملغي" };

  const S = {
    view: "board",
    data: null,
    offset: 0,
    selected: null, // waiting booking id picked for seating
    move: null, // booking being moved to another table
    sound: localStorage.getItem("las_sound") !== "0",
    showRatings: localStorage.getItem("las_ratings") !== "0",
    custRating: "",
    sig: "",
    knownWaiting: null,
    stageSeen: new Map(), // booking id -> highest stage alerted
    sheet: null,
    bookings: { range: "today", status: "", q: "", rows: [] },
    days: 7,
    pollTimer: null,
  };

  /* ---------------- helpers ---------------- */

  const nowSec = () => Math.floor(Date.now() / 1000) + S.offset;
  const clockFmt = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Riyadh" });
  const dayFmt = new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "2-digit", timeZone: "Asia/Riyadh" });
  const hm = (ts) => (ts ? clockFmt.format(new Date(ts * 1000)) : "-");
  const mmss = (sec) => {
    const s = Math.max(0, Math.floor(sec));
    return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  };
  const mins = (sec) => Math.max(0, Math.floor(sec / 60));
  const tname = (t) => (t.label ? t.label : `طاولة ${t.number}`);
  const tshort = (t) => t.label || t.number;
  // Waiting list / table window: only an UNRATED customer gets the two small buttons.
  // Once rated, a quiet marker is shown. Changing it (or back to normal) is done in the Customers page.
  const rateRow = (phone, rating) => {
    if (!phone) return "";
    if (rating) return `<span class="rate-mark rate-done" title="مقيَّم">${rating === "good" ? "⭐" : "✖"}</span>`;
    return `<span class="rate" role="group" aria-label="تقييم العميل">
      <button class="rate-btn" data-action="rate" data-phone="${esc(phone)}" data-value="good" aria-label="عميل مميز">⭐</button>
      <button class="rate-btn rate-x" data-action="rate" data-phone="${esc(phone)}" data-value="bad" aria-label="عميل مزعج">✖</button>
    </span>`;
  };
  // Customers page: change a rating here. "Normal" is simply no rating (like a new customer):
  // tapping the lit ⭐ or ✖ again removes it.
  const rateEdit = (phone, rating) => `<span class="rate rate-edit" role="group" aria-label="تقييم العميل">
      <button class="rate-btn ${rating === "good" ? "on-good" : ""}" data-action="rate-set" data-phone="${esc(phone)}" data-value="good" data-current="${esc(rating || "")}" aria-label="عميل مميز" aria-pressed="${rating === "good"}">⭐</button>
      <button class="rate-btn rate-x ${rating === "bad" ? "on-bad" : ""}" data-action="rate-set" data-phone="${esc(phone)}" data-value="bad" data-current="${esc(rating || "")}" aria-label="عميل مزعج" aria-pressed="${rating === "bad"}">✖</button>
    </span>`;
  const PLACE_FULL = { inside: "داخل المقهى", outside: "خارج المقهى" };
  const mismatch = (pref, table) => pref !== "any" && pref !== table.location;

  async function api(path, { method = "GET", body } = {}) {
    const res = await fetch(`/api/staff/${path}`, {
      method,
      headers: body ? { "content-type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      credentials: "same-origin",
      cache: "no-store",
    });
    let data = {};
    try { data = await res.json(); } catch { /* empty body */ }
    if (res.status === 401 && path !== "login") {
      showLogin();
      const err = new Error("انتهت الجلسة، سجّل الدخول من جديد");
      err.auth = true;
      throw err;
    }
    if (!res.ok) throw new Error(data.error || "تعذّر تنفيذ الطلب");
    return data;
  }

  function toast(message, { kind = "", action = null, ms = 4000 } = {}) {
    const el = document.createElement("div");
    el.className = `toast ${kind ? "is-" + kind : ""}`;
    el.innerHTML = `<span>${esc(message)}</span>`;
    if (action) {
      const b = document.createElement("button");
      b.textContent = action.label;
      b.addEventListener("click", () => { action.run(); el.remove(); });
      el.append(b);
    }
    $("#toasts").append(el);
    setTimeout(() => el.remove(), ms);
  }

  // Run an action, show errors as toasts, then refresh the board.
  async function act(fn, okMessage) {
    try {
      await fn();
      if (okMessage) toast(okMessage, { kind: "ok" });
    } catch (e) {
      toast(e.message, { kind: "error", ms: 6000 });
    }
    await loadState(true);
  }

  /* ---------------- sound ---------------- */

  let audio = null;
  function unlockAudio() {
    try {
      audio = audio || new (window.AudioContext || window.webkitAudioContext)();
      if (audio.state === "suspended") audio.resume();
    } catch { /* optional */ }
  }
  document.addEventListener("pointerdown", unlockAudio);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && S.sheet) closeSheet(); });

  function tone(freqs, step = 0.22) {
    if (!S.sound || !audio) return;
    freqs.forEach((f, i) => {
      const t = audio.currentTime + i * step;
      const o = audio.createOscillator();
      const g = audio.createGain();
      o.type = "sine";
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.3, t + 0.03);
      g.gain.exponentialRampToValueAtTime(0.0001, t + step - 0.02);
      o.connect(g).connect(audio.destination);
      o.start(t);
      o.stop(t + step);
    });
  }
  const chime = () => tone([660, 880, 1100]);
  const alertTone = (n) => tone(Array(n).fill(520), 0.3);

  function renderTools() {
    const d = S.data;
    const acc = $("#acceptBtn");
    const on = d ? d.settings.accepting : true;
    acc.className = `chip chip-btn ${on ? "is-on" : "is-off"}`;
    acc.textContent = on ? "الحجز: مفتوح" : "الحجز: متوقف";
    const snd = $("#soundBtn");
    snd.textContent = S.sound ? "الصوت: يعمل" : "الصوت: مغلق";
    $("#ratingBtn").textContent = S.showRatings ? "التقييم: ظاهر" : "التقييم: مخفي";
  }

  /* ---------------- login ---------------- */

  function showLogin() {
    clearInterval(S.pollTimer);
    $("#app").hidden = true;
    $("#login").hidden = false;
    $("#pin").value = "";
    setTimeout(() => $("#pin").focus(), 50);
  }

  $("#loginForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = $("#loginError");
    err.textContent = "";
    try {
      await api("login", { method: "POST", body: { pin: $("#pin").value } });
      await start();
    } catch (ex) {
      err.textContent = ex.message;
      $("#pin").select();
    }
  });

  async function start() {
    $("#login").hidden = true;
    $("#app").hidden = false;
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    await loadState(true);
    setView(S.view);
    clearInterval(S.pollTimer);
    S.pollTimer = setInterval(() => { if (!document.hidden) loadState(false); }, 4000);
  }

  async function logout() {
    try { await api("logout", { method: "POST" }); } catch { /* ignore */ }
    showLogin();
  }

  /* ---------------- state + board ---------------- */

  async function loadState(force) {
    let d;
    try {
      d = await api("state");
    } catch (e) {
      return;
    }
    S.offset = d.now - Math.floor(Date.now() / 1000);
    const sig = JSON.stringify([d.settings, d.tables, d.waiting, S.selected, S.move]);

    // New online bookings -> chime + toast.
    const ids = new Set(d.waiting.map((w) => w.id));
    if (S.knownWaiting) {
      const fresh = d.waiting.filter((w) => !S.knownWaiting.has(w.id));
      if (fresh.length) {
        chime();
        const f = fresh[fresh.length - 1];
        toast(`حجز جديد: ${f.name} (${f.guests} ${f.guests === 1 ? "شخص" : "أشخاص"})`, { ms: 6000 });
      }
    }
    S.knownWaiting = ids;
    S.data = d;
    renderTools();
    if (S.selected && !ids.has(S.selected)) S.selected = null;

    if (force || sig !== S.sig) {
      S.sig = sig;
      if (S.view === "board") renderBoard();
    }
    tick();
  }

  function renderBoard() {
    const d = S.data;
    if (!d) return;
    const busy = d.tables.filter((t) => t.booking).length;
    $("#waitCount").textContent = d.waiting.length;
    $("#summary").innerHTML = `
      <span class="stat"><b>${d.waiting.length}</b> ينتظر</span>
      <span class="stat"><b>${busy}</b> جالس</span>
      <span class="stat"><b>${d.tables.length - busy}</b> شاغرة</span>`;

    // queue
    $("#queueList").innerHTML = d.waiting.length
      ? d.waiting.map((w, i) => waitingCard(w, i)).join("")
      : `<p class="empty">لا أحد في الانتظار.<br />الحجوزات الجديدة تظهر هنا تلقائياً.</p>`;

    // banner
    const banner = $("#banner");
    if (S.move) {
      const b = bookingOnTables(S.move);
      banner.hidden = false;
      banner.innerHTML = `<span>اختر الطاولة الجديدة لـ ${esc(b ? b.name : "")}</span><button class="btn" data-action="clear-mode">إلغاء</button>`;
    } else if (S.selected) {
      const w = d.waiting.find((x) => x.id === S.selected);
      banner.hidden = false;
      banner.innerHTML = `<span>اضغط على طاولة شاغرة لإجلاس ${esc(w ? w.name : "")}</span><button class="btn" data-action="clear-mode">إلغاء</button>`;
    } else {
      banner.hidden = true;
    }

    // tables
    const picking = Boolean(S.selected || S.move);
    const zone = (loc, title) => {
      const list = d.tables.filter((t) => t.location === loc);
      if (!list.length) return "";
      const free = list.filter((t) => !t.booking).length;
      return `<section class="zone zone-${loc}">
        <h3 class="zone-title"><span>${title}</span><small>${free} شاغرة من ${list.length}</small></h3>
        <div class="tables-grid">${list.map((t) => tableCard(t, picking)).join("")}</div>
      </section>`;
    };
    $("#tablesGrid").innerHTML = zone("outside", "خارج المقهى") + zone("inside", "داخل المقهى");
  }

  const bookingOnTables = (id) => (S.data?.tables.find((t) => t.booking && t.booking.id === id) || {}).booking;

  function waitingCard(w, i) {
    return `
      <div class="wcard ${S.selected === w.id ? "is-selected" : ""}" data-action="select" data-id="${w.id}">
        <div class="wnum">${i + 1}</div>
        <div class="wname">${esc(w.name)}</div>
        <div class="wtime" data-since="${w.created_at}" dir="ltr">${mins(nowSec() - w.created_at)} د</div>
        <div class="wmeta">
          <span class="tag">${w.guests} ${w.guests === 1 ? "شخص" : "أشخاص"}</span>
          <span class="tag">${PARTY[w.party] || ""}</span>
          <span class="tag tag-taupe">${PLACE[w.preference] || ""}</span>
          ${w.source === "staff" ? `<span class="tag">يدوي</span>` : ""}
        </div>
        <div></div>
        <div class="wactions">
          ${w.phone ? `<a class="btn btn-secondary" href="tel:${esc(w.phone)}" data-action="noop">اتصال</a>` : ""}
          <button class="btn btn-danger" data-action="wcancel" data-id="${w.id}">إلغاء</button>
        </div>
        ${w.phone && S.showRatings ? `<div class="wrate">${rateRow(w.phone, w.rating)}</div>` : ""}
      </div>`;
  }

  function tableCard(t, picking) {
    const loc = t.location === "inside" ? "داخل" : "خارج";
    if (!t.booking) {
      return `
        <button class="tbl free ${picking ? "pickable" : ""}" data-action="table" data-id="${t.id}" aria-label="${esc(tname(t))} شاغرة">
          <div class="tbl-top"><span class="tbl-num ${String(tshort(t)).length > 3 ? "long" : ""}">${esc(tshort(t))}</span><span class="tbl-loc">${loc}</span></div>
          <div class="tbl-state">${picking ? "اضغط هنا للإجلاس" : "شاغرة"}</div>
        </button>`;
    }
    const b = t.booking;
    return `
      <button class="tbl busy" data-action="table" data-id="${t.id}" data-booking="${b.id}" data-seated="${b.seated_at}" data-extra="${b.extra_minutes || 0}" aria-label="${esc(tname(t))} مشغولة" data-name="${esc(tname(t))}">
        <div class="tbl-top"><span class="tbl-num ${String(tshort(t)).length > 3 ? "long" : ""}">${esc(tshort(t))}</span><span class="tbl-loc">${loc}</span></div>
        <div class="tbl-name">${esc(b.name)}</div>
        <div class="tbl-meta">${b.guests} ${b.guests === 1 ? "شخص" : "أشخاص"} · ${PARTY[b.party] || ""} · منذ ${hm(b.seated_at)}</div>
        <div class="tbl-timer" data-timer>--:--</div>
        <div class="tbl-state" data-tstate></div>
        ${b.reminder_at ? `<div class="tbl-note">تم تنبيه العميل ${hm(b.reminder_at)}</div>` : ""}
      </button>`;
  }

  /* ---------------- timers + alerts ---------------- */

  function stageFor(remaining, warnMin) {
    if (remaining <= 0) return "over";
    if (remaining <= warnMin * 60) return "warn";
    return "ok";
  }
  const RANK = { ok: 0, warn: 1, over: 2 };

  function tick() {
    const d = S.data;
    if ($("#clock")) $("#clock").textContent = clockFmt.format(new Date());
    if (!d) return;
    const total = d.settings.session_minutes * 60;
    const warnMin = d.settings.warn_minutes;
    const now = nowSec();

    $$("[data-since]").forEach((el) => (el.textContent = `${mins(now - Number(el.dataset.since))} د`));

    $$(".tbl.busy").forEach((card) => {
      const id = Number(card.dataset.booking);
      const remaining = Number(card.dataset.seated) + total + Number(card.dataset.extra || 0) * 60 - now;
      const stage = stageFor(remaining, warnMin);
      card.classList.toggle("stage-warn", stage === "warn");
      card.classList.toggle("stage-over", stage === "over");
      $("[data-timer]", card).textContent = remaining > 0 ? mmss(remaining) : `+${mmss(-remaining)}`;
      $("[data-tstate]", card).textContent =
        stage === "over" ? "انتهى الوقت" : stage === "warn" ? "قرب الانتهاء" : "الوقت المتبقي";

      let seen = S.stageSeen.get(id) ?? "ok";
      if (RANK[stage] < RANK[seen]) { S.stageSeen.set(id, stage); seen = stage; }
      if (RANK[stage] > RANK[seen]) {
        S.stageSeen.set(id, stage);
        const label = card.dataset.name;
        if (stage === "warn") { alertTone(1); toast(`${label}: باقي ${warnMin} دقائق`, { ms: 6000 }); }
        if (stage === "over") { alertTone(3); toast(`${label}: انتهى وقت الجلسة`, { kind: "error", ms: 8000 }); }
      }
    });

    // Live timer inside an open table sheet.
    if (S.sheet && S.sheet.type === "table") updateSheetTimer();
  }
  setInterval(tick, 1000);

  /* ---------------- sheets ---------------- */

  function openSheet(type, html, extra = {}) {
    S.sheet = { type, ...extra };
    $("#sheetPanel").innerHTML = html;
    $("#sheet").hidden = false;
  }
  function closeSheet() {
    S.sheet = null;
    $("#sheet").hidden = true;
    $("#sheetPanel").innerHTML = "";
  }
  const sheetHead = (title, sub) => `
    <div class="sheet-head">
      <div><h2>${title}</h2>${sub ? `<p>${sub}</p>` : ""}</div>
      <button class="sheet-close" data-action="close-sheet" aria-label="إغلاق">✕</button>
    </div>`;

  function waLink(b, remaining) {
    if (!b.phone) return null;
    const s = S.data.settings;
    const tpl = remaining <= 0 ? s.wa_end : s.wa_warn;
    const text = tpl
      .replaceAll("{name}", b.name)
      .replaceAll("{minutes}", String(s.session_minutes))
      .replaceAll("{remaining}", String(Math.max(1, Math.ceil(remaining / 60))));
    return `https://wa.me/966${b.phone.slice(1)}?text=${encodeURIComponent(text)}`;
  }

  function tableSheet(t) {
    const b = t.booking;
    const loc = t.location === "inside" ? "داخل المقهى" : "خارج المقهى";
    const total = (S.data.settings.session_minutes + (b.extra_minutes || 0)) * 60;
    const remaining = b.seated_at + total - nowSec();
    const wa = waLink(b, remaining);
    openSheet(
      "table",
      `${sheetHead(esc(tname(t)), loc)}
       <div class="sheet-timer" id="sheetTimer"><div class="t">--:--</div><div class="s"></div></div>
       <div class="info-grid">
         <div class="info"><small>الاسم</small><b>${esc(b.name)}</b></div>
         <div class="info"><small>الجوال</small>${b.phone ? `<a href="tel:${esc(b.phone)}" dir="ltr">${esc(b.phone)}</a>` : "<b>-</b>"}</div>
         <div class="info"><small>العدد والنوع</small><b>${b.guests} · ${PARTY[b.party] || ""}</b></div>
         <div class="info"><small>جلس الساعة</small><b dir="ltr">${hm(b.seated_at)}</b>${b.reminder_at ? `<small>تم التنبيه ${hm(b.reminder_at)}</small>` : ""}${b.extra_minutes ? `<small>تم التمديد ${b.extra_minutes} د</small>` : ""}</div>
         ${b.phone && S.showRatings ? `<div class="info"><small>تقييم العميل</small>${rateRow(b.phone, b.rating)}</div>` : ""}
       </div>
       <div class="extend">
         <div class="extend-title">تمديد الوقت <small>(بالدقائق)</small></div>
         <div class="extend-row">
           <div class="stepper"><button type="button" data-action="ext-step" data-d="-1" aria-label="إنقاص">−</button><output id="extVal">1</output><button type="button" data-action="ext-step" data-d="1" aria-label="زيادة">+</button></div>
           <button class="btn btn-primary" data-action="extend" data-id="${b.id}">تمديد</button>
         </div>
         <div class="chips">
           <button type="button" class="chip-q" data-action="ext-set" data-v="5">5</button>
           <button type="button" class="chip-q" data-action="ext-set" data-v="10">10</button>
           <button type="button" class="chip-q" data-action="ext-set" data-v="15">15</button>
           <button type="button" class="chip-q" data-action="ext-set" data-v="30">30</button>
         </div>
       </div>
       <div class="actions">
         ${wa
           ? `<a class="btn btn-wa full" id="waBtn" href="${wa}" target="_blank" rel="noopener" data-action="wa" data-id="${b.id}">إرسال تنبيه واتساب للعميل</a>`
           : `<span class="btn btn-ghost full is-disabled">لا يوجد رقم جوال للتنبيه</span>`}
         <button class="btn btn-ok" data-action="finish" data-id="${b.id}">إنهاء الجلسة</button>
         <button class="btn btn-primary" data-action="move" data-id="${b.id}">تغيير الطاولة</button>
         <button class="btn btn-secondary" data-action="unseat" data-id="${b.id}">إرجاع للانتظار</button>
         <button class="btn btn-danger" data-action="scancel" data-id="${b.id}">إلغاء الحجز</button>
       </div>`,
      { tableId: t.id }
    );
    updateSheetTimer();
  }

  function updateSheetTimer() {
    const t = S.data?.tables.find((x) => x.id === S.sheet.tableId);
    const box = $("#sheetTimer");
    if (!t || !t.booking || !box) return;
    const s = S.data.settings;
    const remaining = t.booking.seated_at + (s.session_minutes + (t.booking.extra_minutes || 0)) * 60 - nowSec();
    const stage = stageFor(remaining, s.warn_minutes);
    box.className = `sheet-timer ${stage === "ok" ? "" : "stage-" + stage}`;
    $(".t", box).textContent = remaining > 0 ? mmss(remaining) : `+${mmss(-remaining)}`;
    $(".s", box).textContent = stage === "over" ? "انتهى وقت الجلسة" : stage === "warn" ? "قرب الانتهاء" : "الوقت المتبقي";
  }

  function pickSheet(table) {
    const list = S.data.waiting;
    openSheet(
      "pick",
      `${sheetHead(`إجلاس على ${esc(tname(table))}`, table.location === "inside" ? "داخل المقهى" : "خارج المقهى")}
       ${list.length
         ? `<div class="pick-list">${list
             .map(
               (w, i) => `<button class="pick" data-action="seat-here" data-id="${w.id}" data-table="${table.id}">
                 <span class="wnum">${i + 1}</span>
                 <span><span class="wname">${esc(w.name)}</span><span class="wmeta"><span class="tag">${w.guests} ${w.guests === 1 ? "شخص" : "أشخاص"}</span> <span class="tag">${PARTY[w.party] || ""}</span> <span class="tag tag-taupe">${PLACE[w.preference] || ""}</span>${S.showRatings && w.rating ? ` <span class="rate-mark">${w.rating === "good" ? "⭐" : "✖"}</span>` : ""}</span></span>
                 <span class="wtime" dir="ltr">${mins(nowSec() - w.created_at)} د</span>
               </button>`
             )
             .join("")}</div>`
         : `<p class="empty">لا أحد في الانتظار.</p>`}
       <div class="actions" style="margin-top:14px">
         <button class="btn btn-secondary full" data-action="walkin" data-table="${table.id}">+ زبون جديد (بدون حجز) وإجلاسه</button>
       </div>`
    );
  }

  function walkinSheet(tableId) {
    const t = tableId ? S.data.tables.find((x) => x.id === Number(tableId)) : null;
    openSheet(
      "walkin",
      `${sheetHead(t ? `زبون جديد على ${esc(tname(t))}` : "إضافة زبون للانتظار", "للزبائن الذين لم يحجزوا من الموقع")}
       <form id="walkinForm" class="form-grid" data-table="${t ? t.id : ""}" autocomplete="off">
         <div class="field"><label for="wf-name">الاسم</label><input id="wf-name" type="text" maxlength="40" required /></div>
         <div class="field"><label for="wf-phone">الجوال (اختياري)</label><input id="wf-phone" type="tel" inputmode="numeric" placeholder="05xxxxxxxx" /><small>بدون رقم لا يمكن إرسال تنبيه واتساب.</small></div>
         <div class="field"><span class="lbl">عدد الأشخاص</span>
           <div class="stepper"><button type="button" data-action="step" data-d="-1">−</button><output id="wf-guests">2</output><button type="button" data-action="step" data-d="1">+</button></div></div>
         <div class="field"><span class="lbl">النوع</span>
           <div class="seg" id="wf-party"><button type="button" data-action="wf-party" data-value="families" class="is-active">عوائل</button><button type="button" data-action="wf-party" data-value="guys">شباب</button></div></div>
         ${t ? "" : `<div class="field"><span class="lbl">الموقع المفضّل</span>
           <div class="seg" id="wf-pref"><button type="button" data-action="wf-pref" data-value="any" class="is-active">أي مكان</button><button type="button" data-action="wf-pref" data-value="inside">داخل</button><button type="button" data-action="wf-pref" data-value="outside">خارج</button></div></div>`}
         <p class="form-error" id="wf-error" role="alert"></p>
         <button class="btn btn-primary btn-xl" type="submit">${t ? "إجلاس الآن" : "إضافة للانتظار"}</button>
       </form>`
    );
    setTimeout(() => $("#wf-name")?.focus(), 80);
  }

  // Shown when a guest asked for inside/outside and the chosen table is the other one.
  function confirmMismatch(name, pref, table, go) {
    S.pending = go;
    openSheet(
      "confirm",
      `<div class="confirm"><h3 class="warn-title">تنبيه: المكان مختلف</h3>
        <p>${esc(name)} طلب <b>${PLACE_FULL[pref]}</b>، وهذه الطاولة <b>${PLACE_FULL[table.location]}</b>.</p>
        <p>هل تريد المتابعة؟</p>
        <div class="actions">
          <button class="btn btn-primary" data-action="confirm-go">نعم، متابعة</button>
          <button class="btn btn-ghost" data-action="close-sheet">رجوع</button>
        </div></div>`
    );
  }

  function confirmSheet(title, text, okLabel, okAction, id) {
    openSheet(
      "confirm",
      `<div class="confirm"><h3>${esc(title)}</h3><p>${esc(text)}</p>
        <div class="actions">
          <button class="btn btn-danger" data-action="${okAction}" data-id="${id}">${esc(okLabel)}</button>
          <button class="btn btn-ghost" data-action="close-sheet">رجوع</button>
        </div></div>`
    );
  }

  /* ---------------- click handling ---------------- */

  document.addEventListener("click", async (e) => {
    const el = e.target.closest("[data-action]");
    if (!el) return;
    const a = el.dataset.action;
    const id = Number(el.dataset.id);

    switch (a) {
      case "noop": return;
      case "nav": return setView(el.dataset.view);
      case "close-sheet": return closeSheet();
      case "clear-mode": S.selected = null; S.move = null; S.sig = ""; return renderBoard();
      case "toggle-ratings":
        S.showRatings = !S.showRatings;
        localStorage.setItem("las_ratings", S.showRatings ? "1" : "0");
        S.sig = "";
        renderTools();
        if (S.view === "board") renderBoard();
        return;
      case "rate": {
        const val = el.dataset.value;
        const sheetTable = S.sheet && S.sheet.type === "table" ? S.sheet.tableId : null;
        await act(() => api("customers/rate", { method: "POST", body: { phone: el.dataset.phone, rating: val } }));
        if (sheetTable) {
          const t = S.data.tables.find((x) => x.id === sheetTable);
          if (t && t.booking) tableSheet(t);
        }
        if (S.view === "customers") loadCustomers();
        return;
      }
      case "rate-set": {
        // Tapping the lit one removes the rating (customer goes back to unrated).
        const val = el.dataset.value === el.dataset.current ? null : el.dataset.value;
        await act(
          () => api("customers/rate", { method: "POST", body: { phone: el.dataset.phone, rating: val } }),
          val === null ? "تمت إزالة التقييم" : "تم حفظ التقييم"
        );
        return loadCustomers();
      }
      case "ext-step": {
        const out = $("#extVal");
        out.textContent = String(Math.min(120, Math.max(1, Number(out.textContent) + Number(el.dataset.d))));
        return;
      }
      case "ext-set":
        $("#extVal").textContent = el.dataset.v;
        return;
      case "extend": {
        const minutes = Number($("#extVal").textContent);
        const tid = S.sheet && S.sheet.type === "table" ? S.sheet.tableId : null;
        await act(() => api(`bookings/${id}/extend`, { method: "POST", body: { minutes } }), `تم تمديد الجلسة ${minutes} دقيقة`);
        if (tid) {
          const t = S.data.tables.find((x) => x.id === tid);
          if (t && t.booking) tableSheet(t);
        }
        return;
      }
      case "cust-rating":
        S.custRating = el.dataset.value;
        [...document.querySelectorAll("#custRatingSeg button")].forEach((b) => b.classList.toggle("is-active", b === el));
        return loadCustomers();
      case "toggle-sound":
        S.sound = !S.sound;
        localStorage.setItem("las_sound", S.sound ? "1" : "0");
        unlockAudio();
        if (S.sound) chime();
        return renderTools();
      case "toggle-accepting": {
        const on = !S.data.settings.accepting;
        return act(() => api("settings", { method: "PUT", body: { accepting: on } }), on ? "تم فتح الحجز" : "تم إيقاف الحجز");
      }
      case "select":
        S.move = null;
        S.selected = S.selected === id ? null : id;
        S.sig = "";
        return renderBoard();
      case "wcancel": {
        const w = S.data.waiting.find((x) => x.id === id);
        return confirmSheet("إلغاء الحجز؟", `سيتم إلغاء حجز ${w ? w.name : ""} من الانتظار.`, "نعم، إلغاء الحجز", "do-cancel", id);
      }
      case "table": return onTable(Number(el.dataset.id));
      case "seat-here": {
        const w = S.data.waiting.find((x) => x.id === id);
        const tb = S.data.tables.find((x) => x.id === Number(el.dataset.table));
        const go = () => {
          closeSheet();
          return act(() => api(`bookings/${id}/seat`, { method: "POST", body: { table_id: Number(el.dataset.table) } }), "تم الإجلاس");
        };
        if (w && tb && mismatch(w.preference, tb)) return confirmMismatch(w.name, w.preference, tb, go);
        return go();
      }
      case "confirm-go": {
        const go = S.pending;
        S.pending = null;
        closeSheet();
        return go && go();
      }
      case "walkin": return walkinSheet(el.dataset.table);
      case "step": {
        const out = $("#wf-guests");
        out.textContent = String(Math.min(5, Math.max(1, Number(out.textContent) + Number(el.dataset.d))));
        return;
      }
      case "wf-party":
      case "wf-pref":
        $$("button", el.parentElement).forEach((b) => b.classList.toggle("is-active", b === el));
        return;
      case "wa":
        api(`bookings/${id}/reminder`, { method: "POST" }).then(() => loadState(true)).catch(() => {});
        return; // let the link open WhatsApp
      case "finish":
        closeSheet();
        return act(() => api(`bookings/${id}/finish`, { method: "POST" }), "تم إنهاء الجلسة وتفريغ الطاولة");
      case "unseat":
        closeSheet();
        return act(() => api(`bookings/${id}/unseat`, { method: "POST" }), "تم إرجاعه إلى قائمة الانتظار");
      case "scancel": {
        const b = bookingOnTables(id);
        return confirmSheet("إلغاء الحجز؟", `سيتم إلغاء حجز ${b ? b.name : ""} وتفريغ الطاولة.`, "نعم، إلغاء الحجز", "do-cancel", id);
      }
      case "do-cancel":
        closeSheet();
        return act(() => api(`bookings/${id}/cancel`, { method: "POST" }), "تم إلغاء الحجز");
      case "move":
        closeSheet();
        S.selected = null;
        S.move = id;
        S.sig = "";
        return renderBoard();
      case "range": return setBookingsFilter("range", el);
      case "status": return setBookingsFilter("status", el);
      case "days":
        S.days = Number(el.dataset.value);
        $$("#daysSeg button").forEach((b) => b.classList.toggle("is-active", b === el));
        return loadReports();
      case "export": return exportCsv();
      case "logout": return logout();
      case "add-table": return act(() => api("tables", { method: "POST", body: { location: el.dataset.value } }).then(loadSettings), "تمت إضافة الطاولة");
      case "tbl-loc": return act(() => api(`tables/${id}`, { method: "PATCH", body: { location: el.dataset.value } }).then(loadSettings));
      case "tbl-active": return act(() => api(`tables/${id}`, { method: "PATCH", body: { active: el.dataset.value === "1" } }).then(loadSettings));
      case "setting-step": return stepSetting(el);
      case "save-settings": return saveSettings();
      case "set-accepting": {
        $$("#setAccepting button").forEach((b) => b.classList.toggle("is-active", b === el));
        return;
      }
    }
  });

  function onTable(id) {
    const t = S.data.tables.find((x) => x.id === id);
    if (!t) return;
    if (S.move) {
      if (t.booking) return toast("هذه الطاولة مشغولة، اختر طاولة شاغرة", { kind: "error" });
      const bid = S.move;
      const b = bookingOnTables(bid);
      const go = () => {
        S.move = null;
        return act(() => api(`bookings/${bid}/move`, { method: "POST", body: { table_id: t.id } }), `تم النقل إلى ${tname(t)}`);
      };
      if (b && mismatch(b.preference, t)) return confirmMismatch(b.name, b.preference, t, go);
      return go();
    }
    if (t.booking) return tableSheet(t);
    if (S.selected) {
      const w = S.data.waiting.find((x) => x.id === S.selected);
      const bid = S.selected;
      const go = () => {
        S.selected = null;
        return act(() =>
          api(`bookings/${bid}/seat`, { method: "POST", body: { table_id: t.id } }).then(() =>
            toast(`تم إجلاس ${w ? w.name : ""} على ${tname(t)}`, {
              kind: "ok",
              ms: 8000,
              action: { label: "تراجع", run: () => act(() => api(`bookings/${bid}/unseat`, { method: "POST" })) },
            })
          )
        );
      };
      if (w && mismatch(w.preference, t)) return confirmMismatch(w.name, w.preference, t, go);
      return go();
    }
    pickSheet(t);
  }

  document.addEventListener("submit", async (e) => {
    if (e.target.id !== "walkinForm") return;
    e.preventDefault();
    const f = e.target;
    const err = $("#wf-error");
    err.textContent = "";
    const body = {
      name: $("#wf-name").value,
      phone: $("#wf-phone").value,
      guests: Number($("#wf-guests").textContent),
      party: $("#wf-party .is-active").dataset.value,
      preference: $("#wf-pref") ? $("#wf-pref .is-active").dataset.value : "any",
      table_id: f.dataset.table ? Number(f.dataset.table) : undefined,
    };
    try {
      await api("bookings", { method: "POST", body });
      closeSheet();
      toast(body.table_id ? "تم الإجلاس" : "تمت الإضافة إلى قائمة الانتظار", { kind: "ok" });
      await loadState(true);
    } catch (ex) {
      err.textContent = ex.message;
    }
  });

  /* ---------------- views ---------------- */

  function setView(view) {
    S.view = view;
    $$(".tab").forEach((t) => t.classList.toggle("is-active", t.dataset.view === view));
    $$(".view").forEach((v) => (v.hidden = v.id !== `view-${view}`));
    S.sig = "";
    if (view === "board") renderBoard();
    if (view === "bookings") loadBookings();
    if (view === "reports") loadReports();
    if (view === "customers") loadCustomers();
    if (view === "settings") loadSettings();
  }

  /* ---- bookings list ---- */

  function setBookingsFilter(key, el) {
    S.bookings[key] = el.dataset.value;
    $$("button", el.parentElement).forEach((b) => b.classList.toggle("is-active", b === el));
    loadBookings();
  }

  let searchTimer;
  $("#searchInput").addEventListener("input", (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { S.bookings.q = e.target.value; loadBookings(); }, 300);
  });

  async function loadBookings() {
    const { range, status, q } = S.bookings;
    try {
      const d = await api(`bookings?range=${range}&status=${status}&q=${encodeURIComponent(q)}`);
      S.bookings.rows = d.bookings;
      $("#bookingsEmpty").hidden = d.bookings.length > 0;
      $("#bookingsBody").innerHTML = d.bookings
        .map((b) => {
          const wait = b.seated_at ? `${mins(b.seated_at - b.created_at)} د` : b.status === "waiting" ? `${mins(d.now - b.created_at)} د` : "-";
          const stay = b.seated_at && b.finished_at ? `${mins(b.finished_at - b.seated_at)} د` : b.status === "seated" ? `${mins(d.now - b.seated_at)} د` : "-";
          return `<tr>
            <td class="num">${b.id}</td>
            <td><b>${esc(b.name)}</b>${S.showRatings && b.rating ? (b.rating === "good" ? " ⭐" : " ✖") : ""}</td>
            <td>${b.phone ? `<a href="tel:${esc(b.phone)}" dir="ltr">${esc(b.phone)}</a>` : "-"}</td>
            <td class="num">${b.guests}</td>
            <td>${PARTY[b.party] || ""}</td>
            <td>${PLACE[b.preference] || ""}</td>
            <td><span class="badge badge-${b.status}">${STATUS[b.status]}</span></td>
            <td class="num">${esc(b.table_label ?? b.table_number ?? "-")}</td>
            <td class="num" dir="ltr">${dayFmt.format(new Date(b.created_at * 1000))} ${hm(b.created_at)}</td>
            <td class="num" dir="ltr">${wait}</td>
            <td class="num" dir="ltr">${stay}</td>
          </tr>`;
        })
        .join("");
    } catch (e) {
      toast(e.message, { kind: "error" });
    }
  }

  function exportCsv() {
    const rows = S.bookings.rows;
    if (!rows.length) return toast("لا توجد بيانات للتصدير");
    const head = ["id", "name", "phone", "guests", "party", "preference", "status", "table", "created", "seated", "finished"];
    const cell = (v) => `"${String(v ?? "").replaceAll('"', '""')}"`;
    const iso = (t) => (t ? new Date(t * 1000).toISOString() : "");
    const lines = [head.join(",")].concat(
      rows.map((b) => [b.id, b.name, b.phone, b.guests, b.party, b.preference, b.status, b.table_number, iso(b.created_at), iso(b.seated_at), iso(b.finished_at)].map(cell).join(","))
    );
    const blob = new Blob(["﻿" + lines.join("\n")], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `las-bookings-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  setInterval(() => { if (S.view === "bookings" && !document.hidden && !S.sheet) loadBookings(); }, 15000);

  /* ---- reports ---- */

  async function loadReports() {
    try {
      const d = await api(`reports?days=${S.days}`);
      const t = d.totals;
      const maxDaily = Math.max(1, ...d.daily.map((x) => x.total));
      const hours = Array.from({ length: 24 }, (_, h) => ({ hour: h, total: (d.hourly.find((x) => x.hour === h) || {}).total || 0 }));
      const maxHour = Math.max(1, ...hours.map((x) => x.total));
      const active = hours.filter((x) => x.hour >= 8 || x.total > 0);
      const split = (rows, labels) => {
        const sum = rows.reduce((s, r) => s + r.total, 0) || 1;
        return Object.keys(labels)
          .map((k) => {
            const n = (rows.find((r) => r.k === k) || {}).total || 0;
            return `<div class="split-row"><span>${labels[k]}</span><div class="split-bar"><i style="width:${(n / sum) * 100}%"></i></div><b>${n}</b></div>`;
          })
          .join("");
      };
      const dash = (v, unit) => (v == null ? "-" : `${v} ${unit}`);
      const rn = (k) => (d.rated.find((x) => x.k === k) || {}).total || 0;
      $("#reportBody").innerHTML = `
        <div class="kpis">
          <div class="kpi"><small>إجمالي الحجوزات</small><b>${t.total}</b><span>${t.guests} ضيف</span></div>
          <div class="kpi"><small>انتهت جلساتهم</small><b>${t.finished}</b><span>جالسون الآن: ${t.seated}</span></div>
          <div class="kpi"><small>ملغية</small><b>${t.cancelled}</b></div>
          <div class="kpi"><small>متوسط الانتظار</small><b>${t.avg_wait ?? "-"}</b><span>${t.avg_wait == null ? "" : "دقيقة"}</span></div>
          <div class="kpi"><small>متوسط مدة الجلوس</small><b>${t.avg_session ?? "-"}</b><span>${t.avg_session == null ? "" : "دقيقة"}</span></div>
          <div class="kpi ${t.over_limit ? "is-alert" : ""}"><small>جلسات تجاوزت ${d.session_minutes} دقيقة</small><b>${t.over_limit}</b></div>
          <div class="kpi"><small>عملاء ⭐ في الفترة</small><b>${rn("good")}</b></div>
          <div class="kpi"><small>عملاء ✖ في الفترة</small><b>${rn("bad")}</b></div>
        </div>
        <div class="charts">
          <div class="card"><h3>الحجوزات حسب اليوم</h3><p>آخر ${d.days === 1 ? "يوم" : d.days + " يوماً"}</p>
            ${d.daily.length ? `<div class="bars">${d.daily.map((x) => `<div class="bar" title="${x.day}: ${x.total}"><em>${x.total}</em><i style="height:${(x.total / maxDaily) * 100}%"></i><span>${x.day.slice(5)}</span></div>`).join("")}</div>` : `<p class="empty">لا توجد بيانات بعد.</p>`}
          </div>
          <div class="card"><h3>أوقات الذروة</h3><p>عدد الحجوزات في كل ساعة (الأعلى بلون مميّز)</p>
            <div class="bars">${active.map((x) => `<div class="bar ${x.total === maxHour && x.total > 0 ? "is-peak" : ""}" title="${x.hour}:00 → ${x.total}"><em>${x.total || ""}</em><i style="height:${(x.total / maxHour) * 100}%"></i><span>${x.hour}</span></div>`).join("")}</div>
          </div>
          <div class="card"><h3>عوائل وشباب</h3><p>&nbsp;</p><div class="split">${split(d.party, PARTY)}</div></div>
          <div class="card"><h3>الموقع المفضّل</h3><p>&nbsp;</p><div class="split">${split(d.preference, PLACE)}</div></div>
          <div class="card"><h3>الأكثر تجاوزاً للوقت</h3><p>عدد المرات في الفترة</p>${d.overstay.length ? d.overstay.map((o) => `<div class="ov-row"><span>${esc(o.name)} ${o.rating === "good" ? "⭐" : o.rating === "bad" ? "✖" : ""}</span><b>${o.times}</b></div>`).join("") : `<p class="empty">لا توجد جلسات تجاوزت الوقت.</p>`}</div>
        </div>`;
    } catch (e) {
      toast(e.message, { kind: "error" });
    }
  }

  /* ---- settings ---- */

  async function loadSettings() {
    try {
      const [s, tb] = await Promise.all([api("settings"), api("tables")]);
      const stepper = (key, val, step, lo, hi) =>
        `<div class="stepper" data-key="${key}" data-lo="${lo}" data-hi="${hi}" data-step="${step}"><button data-action="setting-step" data-d="-1">−</button><output>${val}</output><button data-action="setting-step" data-d="1">+</button></div>`;
      $("#settingsBody").innerHTML = `
        <div class="card">
          <h3>الجلسة والحجز</h3>
          <div class="setting-row"><div class="lbl">استقبال الحجوزات<small>عند الإيقاف لا يستطيع العملاء الحجز من الموقع</small></div>
            <div class="seg" id="setAccepting"><button data-action="set-accepting" data-value="1" class="${s.accepting ? "is-active" : ""}">مفتوح</button><button data-action="set-accepting" data-value="0" class="${s.accepting ? "" : "is-active"}">متوقف</button></div></div>
          <div class="setting-row"><div class="lbl">مدة الجلسة (دقيقة)</div>${stepper("session_minutes", s.session_minutes, 5, 15, 240)}</div>
          <div class="setting-row"><div class="lbl">التنبيه قبل النهاية (دقيقة)<small>تتلوّن الطاولة ويصدر صوت</small></div>${stepper("warn_minutes", s.warn_minutes, 1, 1, 30)}</div>
          <div class="setting-row"><div class="lbl">حفظ بيانات العملاء (يوم)<small>بعدها تُحذف الحجوزات المنتهية تلقائياً</small></div>${stepper("retention_days", s.retention_days, 7, 7, 365)}</div>
        </div>
        <div class="card">
          <h3>رسائل واتساب</h3>
          <p>المتغيرات: <b dir="ltr">{name}</b> اسم العميل، <b dir="ltr">{minutes}</b> مدة الجلسة، <b dir="ltr">{remaining}</b> الدقائق المتبقية.</p>
          <div class="form-grid">
            <div class="field"><label for="wa_warn">رسالة قرب الانتهاء</label><textarea id="wa_warn">${esc(s.wa_warn)}</textarea></div>
            <div class="field"><label for="wa_end">رسالة انتهاء الوقت</label><textarea id="wa_end">${esc(s.wa_end)}</textarea></div>
          </div>
        </div>
        <div class="save-bar"><button class="btn btn-primary" data-action="save-settings">حفظ الإعدادات</button><span class="form-error" id="setMsg"></span></div>
        <div class="card">
          <h3>الطاولات</h3>
          <p>التغييرات هنا تُحفظ مباشرة. الطاولة المخفية لا تظهر في اللوحة.</p>
          ${tb.tables
            .map(
              (t) => `<div class="tbl-row ${t.active ? "" : "is-hidden"}">
                <span class="n">طاولة ${t.number}</span>
                <input class="label-input" type="text" maxlength="12" value="${esc(t.label || "")}" placeholder="اسم اختياري" data-id="${t.id}" aria-label="اسم الطاولة ${t.number}" />
                <div class="seg"><button data-action="tbl-loc" data-id="${t.id}" data-value="inside" class="${t.location === "inside" ? "is-active" : ""}">داخل</button><button data-action="tbl-loc" data-id="${t.id}" data-value="outside" class="${t.location === "outside" ? "is-active" : ""}">خارج</button></div>
                <div class="seg"><button data-action="tbl-active" data-id="${t.id}" data-value="1" class="${t.active ? "is-active" : ""}">ظاهرة</button><button data-action="tbl-active" data-id="${t.id}" data-value="0" class="${t.active ? "" : "is-active"}">مخفية</button></div>
                ${t.occupied ? `<span class="tag">مشغولة الآن</span>` : ""}
              </div>`
            )
            .join("")}
          <div class="save-bar"><button class="btn btn-secondary" data-action="add-table" data-value="inside">+ طاولة داخلية</button><button class="btn btn-secondary" data-action="add-table" data-value="outside">+ طاولة خارجية</button></div>
        </div>
        <div class="card"><h3>الحساب</h3><div class="save-bar"><button class="btn btn-ghost" data-action="logout">تسجيل الخروج</button></div></div>`;
    } catch (e) {
      toast(e.message, { kind: "error" });
    }
  }

  function stepSetting(btn) {
    const box = btn.closest(".stepper");
    const out = $("output", box);
    const step = Number(box.dataset.step);
    const v = Number(out.textContent) + step * Number(btn.dataset.d);
    out.textContent = String(Math.min(Number(box.dataset.hi), Math.max(Number(box.dataset.lo), v)));
  }

  async function saveSettings() {
    const body = { accepting: $("#setAccepting .is-active").dataset.value === "1", wa_warn: $("#wa_warn").value, wa_end: $("#wa_end").value };
    $$("#settingsBody .stepper[data-key]").forEach((b) => (body[b.dataset.key] = Number($("output", b).textContent)));
    const msg = $("#setMsg");
    msg.textContent = "";
    try {
      await api("settings", { method: "PUT", body });
      toast("تم حفظ الإعدادات", { kind: "ok" });
      await loadState(true);
    } catch (e) {
      msg.textContent = e.message;
    }
  }

  document.addEventListener("change", (e) => {
    const inp = e.target.closest(".label-input");
    if (!inp) return;
    act(() => api(`tables/${inp.dataset.id}`, { method: "PATCH", body: { label: inp.value } }), "تم حفظ اسم الطاولة");
  });

  /* ---- customers ---- */

  let custTimer;
  $("#custSearch").addEventListener("input", () => {
    clearTimeout(custTimer);
    custTimer = setTimeout(loadCustomers, 300);
  });

  async function loadCustomers() {
    try {
      const d = await api(`customers?q=${encodeURIComponent($("#custSearch").value.trim())}&rating=${S.custRating}`);
      $("#custEmpty").hidden = d.customers.length > 0;
      $("#customersBody").innerHTML = d.customers
        .map(
          (c) => `<tr>
            <td><b>${esc(c.name)}</b></td>
            <td><a href="tel:${esc(c.phone)}" dir="ltr">${esc(c.phone)}</a></td>
            <td class="num">${c.total}</td>
            <td class="num">${c.visits}</td>
            <td class="num">${c.cancelled}</td>
            <td class="num">${c.over_limit ? `<span class="badge badge-cancelled">${c.over_limit}</span>` : 0}</td>
            <td class="num" dir="ltr">${dayFmt.format(new Date(c.last_at * 1000))} ${hm(c.last_at)}</td>
            <td>${rateEdit(c.phone, c.rating)}</td>
          </tr>`
        )
        .join("");
    } catch (e) {
      toast(e.message, { kind: "error" });
    }
  }

  /* ---------------- boot ---------------- */

  // Only a real "not signed in" answer shows the login screen. A dropped connection
  // (iPad Wi-Fi hiccup) keeps the session and simply retries.
  async function boot() {
    try {
      await api("me");
      $("#offline").hidden = true;
      await start();
    } catch (e) {
      if (e.auth) return showLogin();
      $("#offline").hidden = false;
      setTimeout(boot, 4000);
    }
  }
  boot();
})();
