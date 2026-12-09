// Dhandha on WhatsApp for the firm's own team (PENDING 29). A team member messages the workspace's own WhatsApp
// number; the database spots their phone and queues the message here instead of filing it as a lead. This file
// only reads the command and writes the answer — no AI, no database. Hindi words work too.

const HELP = ["help", "menu", "hi", "hello", "hey", "start", "namaste", "?", "commands", "मदद", "सहायता", "नमस्ते", "मेनू"];
const TENDERS = ["tenders", "tender", "matches", "match", "new tenders", "today", "टेंडर", "टेंडरों", "टेंडर्स", "निविदा", "निविदाएं", "नए टेंडर"];
const CLOSING = ["closing", "closing soon", "deadline", "deadlines", "due", "bids", "अंतिम तिथि", "बंद होने वाले", "आखिरी तारीख", "डेडलाइन"];
const LEADS = ["leads", "lead", "new leads", "enquiries", "enquiry", "लीड", "लीड्स", "नई लीड", "पूछताछ"];
const TASKS = ["tasks", "task", "todo", "to do", "my tasks", "काम", "कार्य", "मेरे काम", "टास्क"];
const SEARCH = ["search", "find", "s", "खोज", "खोजें", "खोजो", "ढूंढो", "ढूँढो", "सर्च"];
const STOP = new Set(["the", "a", "an", "of", "for", "and", "in", "on", "to", "at", "by", "with", "work", "works", "tender", "tenders", "टेंडर", "का", "की", "के", "में", "और"]);

export const COMMANDS = ["tenders", "closing", "search", "leads", "tasks", "help"];

const clean = (s) => String(s || "").toLowerCase().replace(/[“”"'`*_~]/g, "").replace(/[!?.,;:।]+$/u, "").replace(/\s+/g, " ").trim();
const hindi = (s) => /[ऀ-ॿ]/.test(String(s || ""));

// Up to five search words: letters and digits only (so nothing odd reaches a database pattern), stop words dropped.
export function searchWords(s) {
  return String(s || "").toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter((w) => w.length >= 2 && !STOP.has(w)).slice(0, 5);
}

// "tenders" → { cmd: "tenders" }, "search road repair" / "tender road" / "खोज सड़क" → { cmd: "search", words },
// anything else → help (unknown: true). hi = the message was written in Hindi (answer headings in Hindi).
export function parseCommand(text) {
  const raw = String(text || "");
  const t = clean(raw);
  const hi = hindi(raw);
  if (!t || /^\[(photo|document|voice note|video|location|[a-z_]+)\]/.test(t)) return { cmd: "help", words: [], hi, unknown: !!t };
  if (HELP.includes(t)) return { cmd: "help", words: [], hi };
  if (TENDERS.includes(t)) return { cmd: "tenders", words: [], hi };
  if (CLOSING.includes(t)) return { cmd: "closing", words: [], hi };
  if (LEADS.includes(t)) return { cmd: "leads", words: [], hi };
  if (TASKS.includes(t)) return { cmd: "tasks", words: [], hi };
  const [first, ...rest] = t.split(" ");
  if ((SEARCH.includes(first) || TENDERS.includes(first)) && rest.length) {
    const words = searchWords(rest.join(" "));
    return words.length ? { cmd: "search", words, hi } : { cmd: "help", words: [], hi, unknown: true };
  }
  return { cmd: "help", words: [], hi, unknown: true };
}

// ₹ in lakh / crore, like the rest of Dhandha
export function rupees(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return "";
  if (v >= 1e7) return `₹${(v / 1e7).toFixed(v >= 1e9 ? 0 : 2).replace(/\.?0+$/, "")} crore`;
  if (v >= 1e5) return `₹${(v / 1e5).toFixed(2).replace(/\.?0+$/, "")} lakh`;
  return `₹${Math.round(v).toLocaleString("en-IN")}`;
}

// "12 Dec, 3:00 pm" in India time
export function istWhen(d) {
  if (!d) return "";
  const x = new Date(d);
  if (Number.isNaN(x.getTime())) return "";
  const day = x.toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" });
  const time = x.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" }).toLowerCase();
  return `${day}, ${time}`;
}

// "2 days left" / "5 hours left"
export function leftText(d, now = new Date()) {
  if (!d) return "";
  const h = (new Date(d) - now) / 36e5;
  if (!(h > 0)) return "closed";
  if (h < 48) return `${Math.max(1, Math.round(h))} hour${Math.round(h) === 1 ? "" : "s"} left`;
  return `${Math.round(h / 24)} days left`;
}

const cut = (s, n) => { const t = String(s || "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t; };
const link = (base, path) => (base ? `${String(base).replace(/\/+$/, "")}${path}` : "");

const T = {
  en: { tenders: "New matching tenders", noTenders: "No new matching tenders in the last 24 hours.", bestOpen: "No new ones today. Best open matches:",
    closing: "Bids closing in 7 days", noClosing: "No shortlisted or preparing bids close in the next 7 days.",
    search: "Open tenders for", noSearch: "No open matching tender has these words in its title:", leads: "New leads today", noLeads: "No new leads today.",
    tasks: "Your tasks due today", noTasks: "Nothing due today. 👍", overdue: "overdue", more: (n) => `…and ${n} more in Dhandha:`, closes: "Closes" },
  hi: { tenders: "नए मिलते टेंडर", noTenders: "पिछले 24 घंटे में कोई नया मिलता टेंडर नहीं।", bestOpen: "आज कोई नया नहीं। खुले टेंडरों में सबसे अच्छे:",
    closing: "7 दिन में बंद होने वाली बोलियाँ", noClosing: "अगले 7 दिन में कोई चुनी हुई / तैयार हो रही बोली बंद नहीं हो रही।",
    search: "खुले टेंडर:", noSearch: "शीर्षक में ये शब्द वाला कोई खुला टेंडर नहीं:", leads: "आज की नई लीड", noLeads: "आज कोई नई लीड नहीं।",
    tasks: "आज के आपके काम", noTasks: "आज कोई काम बाकी नहीं। 👍", overdue: "देर", more: (n) => `…और ${n} Dhandha में:`, closes: "बंद" },
};

export function helpText({ hi = false, unknown = false, name = "" } = {}) {
  const head = unknown ? (hi ? "यह समझ नहीं आया। आप ये लिख सकते हैं:" : "Sorry, I did not get that. You can send:")
    : `${name ? `Namaste ${name}! ` : "Namaste! "}${hi ? "Dhandha से WhatsApp पर पूछें:" : "Ask Dhandha on WhatsApp:"}`;
  return [head, "",
    "*tenders* (टेंडर) — today's new matching tenders",
    "*closing* — your bids closing in 7 days",
    "*search road repair* (खोज …) — open tenders with these words",
    "*leads* (लीड) — new leads today",
    "*tasks* (काम) — your tasks due today",
    "*help* (मदद) — this list"].join("\n");
}

function tenderLines(rows, base, L, now) {
  return rows.map((r, i) => {
    const bits = [r.due_at ? `${L.closes} ${istWhen(r.due_at)} (${leftText(r.due_at, now)})` : "", rupees(r.value_inr)].filter(Boolean).join(" · ");
    return [`${i + 1}. *${cut(r.title, 110)}*`, r.authority ? `   ${cut(r.authority, 70)}` : "", bits ? `   ${bits}` : "", r.id ? `   ${link(base, `/app/tenders/${r.id}`)}` : ""]
      .filter((x) => x.trim()).join("\n");
  }).join("\n\n");
}

function moreLine(total, shown, base, path, L) {
  return total > shown ? `\n\n${L.more(total - shown)} ${link(base, path)}`.trimEnd() : "";
}

// The answer to one command. data comes from the database (wa_bot_fetch); now is for tests.
export function formatReply(parsed, data = {}, now = new Date()) {
  const p = parsed || { cmd: "help" };
  const L = p.hi ? T.hi : T.en;
  const base = data.app_url || "";
  const first = String(data.name || "").split(/\s+/)[0] || "";
  let out;
  if (p.cmd === "tenders") {
    const rows = data.tenders || [];
    if (rows.length) out = `*${L.tenders}* (${data.total || rows.length})\n\n${tenderLines(rows, base, L, now)}${moreLine(data.total || rows.length, rows.length, base, "/app/tenders", L)}`;
    else if ((data.open || []).length) out = `${L.noTenders}\n${L.bestOpen}\n\n${tenderLines(data.open, base, L, now)}`;
    else out = L.noTenders;
  } else if (p.cmd === "closing") {
    const rows = data.closing || [];
    out = rows.length ? `*${L.closing}* (${data.total || rows.length})\n\n${tenderLines(rows, base, L, now)}${moreLine(data.total || rows.length, rows.length, base, "/app/tenders/closing", L)}` : L.noClosing;
  } else if (p.cmd === "search") {
    const rows = data.tenders || [];
    const q = (p.words || []).join(" ");
    out = rows.length ? `*${L.search} "${q}"* (${data.total || rows.length})\n\n${tenderLines(rows, base, L, now)}${moreLine(data.total || rows.length, rows.length, base, `/app/tenders?q=${encodeURIComponent(q)}`, L)}`
      : `${L.noSearch} "${q}".`;
  } else if (p.cmd === "leads") {
    const rows = data.leads || [];
    out = rows.length ? `*${L.leads}* (${data.total || rows.length})\n\n${rows.map((l, i) => [`${i + 1}. *${cut(l.contact_person || l.name, 60)}*${l.contact_person && l.name && l.name !== l.contact_person ? ` — ${cut(l.name, 50)}` : ""}`,
      [l.phone ? `+91 ${l.phone}` : "", l.city, l.source ? l.source.replace(/_/g, " ") : ""].filter(Boolean).join(" · "), l.id ? link(base, `/app/leads/${l.id}`) : ""]
      .filter(Boolean).join("\n   ")).join("\n\n")}${moreLine(data.total || rows.length, rows.length, base, "/app/leads", L)}` : L.noLeads;
  } else if (p.cmd === "tasks") {
    const rows = data.tasks || [];
    out = rows.length ? `*${L.tasks}* (${data.total || rows.length})\n\n${rows.map((k, i) => `${i + 1}. ${cut(k.title, 100)}${k.due_at ? ` — ${istWhen(k.due_at)}${new Date(k.due_at) < now ? ` (${L.overdue})` : ""}` : ""}`).join("\n")}${moreLine(data.total || rows.length, rows.length, base, "/app/tasks", L)}` : L.noTasks;
  } else {
    out = helpText({ hi: p.hi, unknown: p.unknown, name: first });
  }
  return out.length > 3900 ? `${out.slice(0, 3890).trimEnd()}…` : out;
}

// The 09:10 IST summary for members who opted in (and wrote to the number in the last 24 hours).
export function formatMorning(data = {}, now = new Date()) {
  const first = String(data.name || "").split(/\s+/)[0];
  const parts = [`Good morning${first ? ` ${first}` : ""} — your Dhandha day`];
  const t = data.tenders || [], c = data.closing || [], k = data.tasks || [];
  parts.push(t.length ? formatReply({ cmd: "tenders" }, { app_url: data.app_url, tenders: t, total: data.tenders_total }, now) : "No new matching tenders since yesterday.");
  if (c.length) parts.push(formatReply({ cmd: "closing" }, { app_url: data.app_url, closing: c, total: data.closing_total }, now));
  if (k.length) parts.push(formatReply({ cmd: "tasks" }, { app_url: data.app_url, tasks: k, total: data.tasks_total }, now));
  if (data.leads_total > 0) parts.push(`New leads yesterday and today: ${data.leads_total} — send *leads*`);
  parts.push("Send *help* for more. (WhatsApp lets us message you only within 24 hours of your last message — reply anything to keep these coming.)");
  const out = parts.join("\n\n");
  return out.length > 3900 ? `${out.slice(0, 3890).trimEnd()}…` : out;
}

// a phone typed on the settings page → 10 digits, or null
export function cleanPhone(s) {
  const d = String(s || "").replace(/\D/g, "");
  const ten = d.length === 12 && d.startsWith("91") ? d.slice(2) : d.length === 11 && d.startsWith("0") ? d.slice(1) : d;
  return /^[6-9]\d{9}$/.test(ten) ? ten : null;
}
