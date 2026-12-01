export const DEFAULTS = {
  session_minutes: "60",
  warn_minutes: "5",
  accepting: "1",
  retention_days: "90",
  wa_warn:
    "السلام عليكم {name}، نذكّركم بأن وقت جلستكم في لاس كافيه ينتهي خلال {remaining} دقائق. شكراً لتعاونكم.",
  wa_end:
    "السلام عليكم {name}، شكراً لزيارتكم لاس كافيه. انتهى وقت جلستكم ({minutes} دقيقة)، ونأمل منكم التكرم بإخلاء الطاولة للضيوف المنتظرين. يسعدنا استقبالكم دائماً.",
};

export async function getSettings(DB) {
  const rows = await DB.prepare("SELECT key, value FROM settings").all();
  const m = { ...DEFAULTS };
  for (const r of rows.results ?? []) if (r.key in DEFAULTS) m[r.key] = r.value;
  return {
    session_minutes: parseInt(m.session_minutes, 10) || 60,
    warn_minutes: parseInt(m.warn_minutes, 10) || 5,
    accepting: m.accepting === "1",
    retention_days: parseInt(m.retention_days, 10) || 90,
    wa_warn: m.wa_warn,
    wa_end: m.wa_end,
  };
}

const intIn = (v, lo, hi, label) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < lo || n > hi) throw new Error(`${label}: ${lo} - ${hi}`);
  return String(n);
};

// Validate a partial settings update; returns {key: stringValue}.
export function validateSettings(body) {
  const out = {};
  if ("session_minutes" in body) out.session_minutes = intIn(body.session_minutes, 15, 240, "مدة الجلسة");
  if ("warn_minutes" in body) out.warn_minutes = intIn(body.warn_minutes, 1, 30, "التنبيه قبل النهاية");
  if ("retention_days" in body) out.retention_days = intIn(body.retention_days, 7, 365, "مدة حفظ البيانات");
  if ("accepting" in body) out.accepting = body.accepting ? "1" : "0";
  for (const k of ["wa_warn", "wa_end"]) {
    if (k in body) {
      const v = String(body[k]).trim();
      if (v.length < 5 || v.length > 600) throw new Error("نص الرسالة غير صالح");
      out[k] = v;
    }
  }
  return out;
}
