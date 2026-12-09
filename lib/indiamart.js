// IndiaMART buyer enquiries → leads (PENDING 40; pure, tested). The workspace admin pastes the IndiaMART CRM key
// (Lead Manager → Push/Pull API key); every hour /api/indiamart/run asks IndiaMART's pull API for enquiries since the
// last pull and each one becomes a lead (UNIQUE_QUERY_ID once). IndiaMART allows one call per key every 5 minutes and
// a window of at most 7 days; its times are India time.

export const PULL_URL = "https://mapi.indiamart.com/wservce/crm/crmListing/v2/";
export const MIN_GAP_MS = 5 * 60 * 1000;
export const MAX_WINDOW_MS = 7 * 24 * 3600 * 1000;
const OVERLAP_MS = 10 * 60 * 1000; // re-ask the last 10 minutes; repeats are dropped by UNIQUE_QUERY_ID

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const pad = (n) => String(n).padStart(2, "0");

// Date → "09-Dec-2026 14:05:00" in India time (IndiaMART's format)
export function imTime(d) {
  const t = new Date(new Date(d).getTime() + 330 * 60000);
  return `${pad(t.getUTCDate())}-${MON[t.getUTCMonth()]}-${t.getUTCFullYear()} ${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}:${pad(t.getUTCSeconds())}`;
}

// "2026-12-09 14:05:00" (India time, as IndiaMART sends QUERY_TIME) → ISO, else null
export function imParse(s) {
  const m = String(s || "").match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)) - 330 * 60000).toISOString();
}

// the window to ask for: from the last pull (minus a small overlap), at most 7 days back; first pull = last 24 hours
export function pullWindow(lastPulled, now = new Date()) {
  const end = new Date(now).getTime();
  let start = lastPulled ? new Date(lastPulled).getTime() - OVERLAP_MS : end - 24 * 3600 * 1000;
  if (!Number.isFinite(start) || start >= end) start = end - 24 * 3600 * 1000;
  start = Math.max(start, end - MAX_WINDOW_MS + 60000);
  return { start: new Date(start).toISOString(), end: new Date(end).toISOString() };
}

export function pullUrl(key, start, end) {
  const q = new URLSearchParams({ glusr_crm_key: key, start_time: imTime(start), end_time: imTime(end) });
  return `${PULL_URL}?${q}`;
}

// IndiaMART's answer → { rows } | { empty } | { wait } | { error }
export function readResponse(json) {
  if (!json || typeof json !== "object") return { error: "IndiaMART sent an empty answer." };
  const code = Number(json.CODE);
  const msg = String(json.MESSAGE || "").trim();
  if (code === 429 || /once in every 5 minutes|too many/i.test(msg)) return { wait: true, error: "IndiaMART asks to wait 5 minutes between pulls." };
  if (code === 204 || (code === 200 && !(json.RESPONSE || []).length)) return { empty: true, rows: [] };
  if (code === 200 && Array.isArray(json.RESPONSE)) return { rows: json.RESPONSE };
  if (/key/i.test(msg) && /invalid|expired|wrong|not/i.test(msg)) return { error: "IndiaMART did not accept the key — copy a fresh CRM key from Lead Manager.", badKey: true };
  return { error: msg ? `IndiaMART said: ${msg.slice(0, 160)}` : `IndiaMART answered code ${json.CODE ?? "?"}.` };
}

// "+91-9876543210" / "09876543210" → "9876543210"; foreign or short numbers kept as given
export function mobile10(s) {
  const raw = String(s || "").trim();
  const d = raw.replace(/\D/g, "");
  if (d.length === 10 && /^[6-9]/.test(d)) return d;
  if (d.length === 12 && d.startsWith("91")) return d.slice(2);
  if (d.length === 11 && d.startsWith("0")) return d.slice(1);
  return d.length >= 8 ? raw : "";
}

const clean = (s, n = 200) => String(s ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
const KIND = { W: "Direct enquiry", B: "Bought lead", P: "Call to your IndiaMART number", V: "Catalogue view", BIZ: "Enquiry" };

// one IndiaMART enquiry → { query_id, when, product, row } (row as private.import_core takes it), or null
export function mapEnquiry(r = {}) {
  const id = clean(r.UNIQUE_QUERY_ID, 60);
  if (!id) return null;
  const person = clean(r.SENDER_NAME, 120);
  const company = clean(r.SENDER_COMPANY, 200);
  const phone = mobile10(r.SENDER_MOBILE) || mobile10(r.SENDER_MOBILE_ALT) || mobile10(r.SENDER_PHONE);
  const emailRaw = clean(r.SENDER_EMAIL, 200).toLowerCase() || clean(r.SENDER_EMAIL_ALT, 200).toLowerCase();
  const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailRaw) ? emailRaw : "";
  const product = clean(r.QUERY_PRODUCT_NAME || r.SUBJECT, 200);
  const message = clean(r.QUERY_MESSAGE, 1200);
  const kind = KIND[String(r.QUERY_TYPE || "").toUpperCase()] || "Enquiry";
  const address = [clean(r.SENDER_ADDRESS, 200), clean(r.SENDER_PINCODE, 10)].filter(Boolean).join(" ");
  const notes = [`IndiaMART enquiry: ${product || "(no product named)"}`, `${kind} · ID ${id}`, message,
    r.CALL_DURATION ? `Call lasted ${clean(r.CALL_DURATION, 20)} s` : ""].filter(Boolean).join("\n\n").slice(0, 1800);
  return {
    query_id: id,
    when: imParse(r.QUERY_TIME),
    product,
    row: {
      name: company || person || phone || email || "IndiaMART buyer",
      contact_person: person || null,
      phone: phone || null,
      email: email || null,
      city: clean(r.SENDER_CITY, 80) || null,
      state: clean(r.SENDER_STATE, 80) || null,
      industry: clean(r.QUERY_MCAT_NAME, 120) || null,
      address: address || null,
      score: 65,
      score_reasons: ["Asked for your product on IndiaMART"],
      notes,
    },
  };
}

// many enquiries → mapped, without repeats in the same answer and without ones nobody can be reached on
export function mapEnquiries(list = []) {
  const seen = new Set();
  const out = [];
  for (const r of list || []) {
    const m = mapEnquiry(r);
    if (!m || seen.has(m.query_id)) continue;
    seen.add(m.query_id);
    out.push(m);
  }
  return out;
}

// the CRM key as pasted: trimmed, no spaces; null when it cannot be one
export function cleanKey(s) {
  const k = String(s || "").trim();
  return /^[A-Za-z0-9+/=_.-]{20,200}$/.test(k) ? k : null;
}
