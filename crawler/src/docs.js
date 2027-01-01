// Tender document fetcher. The tender assistant in Dhandha queues a job; this worker claims it, finds the tender
// on its GePNIC portal (organisation list → organisation → tender), reads the detail page, and downloads the
// tender documents. Where the portal asks for a captcha, the picture goes to Dhandha's platform admins (captcha desk
// and a phone notification) and a person types it; nothing reads or solves captchas here. Shortlisted and strongly
// matching tenders are queued in advance (auto jobs). Files go back to Dhandha in chunks (doc_job_put_chunk).
//   node src/docs.js --until-idle [--wait 90]   process queued jobs, waiting up to 90 s for the first one
import { chromium } from "playwright";
import { readFile } from "node:fs/promises";
import { GEPNIC } from "./sources.js";
import { parseDetail, parseTitleCell, gotoPublic } from "./adapters/gepnic.js";
import { unzip } from "./unzip.js";
import { pdfLinks } from "./pdfLinks.js";
import { readResults, RESULTS_LIST } from "./adapters/gepnicResults.js";
import { sendAwards, sendTenders } from "./ingest.js";
import { nicOrigin, nicTender, tenderObjects, orgObjects, crawlNicLatest, isListCall, fetchDetail, nicId, openNicDetail, isNicRef, staleNicMessage } from "./adapters/nicApi.js";

const env = process.env;
for (const k of ["SUPABASE_URL", "SUPABASE_PUBLISHABLE_KEY", "INGEST_KEY"]) if (!env[k]) { console.error(`Missing ${k}`); process.exit(1); }
const log = (...a) => console.log(new Date().toISOString(), ...a);
// a stray promise rejection (a page wait left behind by a failed step) is logged instead of ending the worker
process.on("unhandledRejection", (e) => log("unhandled rejection:", e?.message || e));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const RUNNER = env.RUNNER_NAME || "docs";
const MAX_FILES = 15, MAX_BYTES = 25 * 1024 * 1024, CHUNK = 512 * 1024; // 512 KB pieces keep each database write well inside its time limit
const CAPTCHA_IMG = "img#captchaImage, img[id*=aptcha i], img[src*=aptcha i]";
const CAPTCHA_INPUT = "input#captchaText, input[name*=aptcha i]:not([type=hidden])";
const DOC_RX = /\.(pdf|xls|xlsx|doc|docx|zip|rar|dwg|jpg|jpeg)\b/i;
const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

// A database that is briefly slow (statement timeout 57014, 502–504, a network hiccup) is tried twice more after a short
// pause, so a fetch that already has its documents is not failed by one slow moment (2 Nov: a restart's warm-up).
async function rpc(fn, body, tries = 3) {
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/${fn}`, { signal: AbortSignal.timeout(120000),
        method: "POST",
        headers: { apikey: env.SUPABASE_PUBLISHABLE_KEY, "content-type": "application/json" },
        body: JSON.stringify({ p_key: env.INGEST_KEY, ...body }),
      });
      if (!r.ok) {
        const text = (await r.text()).slice(0, 200);
        const e = new Error(`${fn} ${r.status} ${text}`);
        e.retry = /57014|statement timeout/.test(text) || [502, 503, 504].includes(r.status);
        throw e;
      }
      const t = await r.text();
      return t ? JSON.parse(t) : null;
    } catch (e) {
      const transient = e.retry || e.name === "TimeoutError" || e.name === "TypeError"; // TypeError = network failure
      if (!transient || i >= tries) throw e;
      await new Promise((ok) => setTimeout(ok, 3000 * i));
    }
  }
}
const update = (job, o) => rpc("doc_job_update", { p_job: job.id, p_status: o.status ?? null, p_step: o.step ?? null, p_captcha_image: o.image ?? null, p_detail: o.detail ?? null, p_files: o.files ?? null, p_error: o.error ?? null });

const visible = async (page, sel) => { for (const h of await page.$$(sel)) if (await h.isVisible()) return h; return null; };
const hasCaptcha = async (page) => !!(await visible(page, CAPTCHA_IMG)) && !!(await visible(page, CAPTCHA_INPUT));

// Where a captcha picture goes and its answer comes from: a document job (captcha desk) or a portal's captcha
// session (Admin → Captcha session). A person types it; nothing here reads or solves it.
const jobChannel = (job) => ({
  post: async (step, image) => (await update(job, { status: "captcha", step, image })).captcha_seq,
  poll: async () => { const s = await rpc("doc_job_poll", { p_job: job.id }); return { stop: ["cancelled", "failed", "collected"].includes(s.status), answer: s.captcha_answer, seq: s.captcha_seq }; },
  accepted: () => { job.asked = true; },
});
const sessionChannel = (portal) => ({
  post: async (step, image) => (await rpc("session_update", { p_portal: portal, p_state: "captcha", p_step: step, p_image: image })).captcha_seq,
  poll: async () => { const s = await rpc("session_poll", { p_portal: portal }); return { stop: s.state !== "captcha", answer: s.captcha_answer, seq: s.captcha_seq }; },
  accepted: () => {},
});

// Show the captcha picture to a person and wait for the answer; fill it and press the visible button.
// A person waits on their own fetch for up to 9 minutes; background fetches (prefetch, study) give up after 2, so one
// unanswered captcha does not hold the single worker — and every other waiting job — for long.
// The picture on the page goes to a person; returns what they typed (throws if nobody types it in time).
async function askPerson(page, img, channel, label, waitMs, attempt) {
  const png = await img.screenshot({ type: "png" });
  const seq = await channel.post(attempt === 1 ? `${label}; waiting for it to be typed` : `${label} — the portal did not accept that; a new picture is waiting`, `data:image/png;base64,${png.toString("base64")}`);
  const until = Date.now() + waitMs;
  while (Date.now() < until) {
    beat = Date.now(); // waiting on a person is not a stall
    await sleep(Date.now() - (until - waitMs) < 60000 ? 1000 : 3000); // within a second at first, then every 3 s
    const s = await channel.poll();
    if (s.stop) throw new Error("stopped");
    if (s.answer && s.seq === seq) return s.answer;
  }
  throw new Error("Nobody typed the captcha in time");
}

async function captchaFromPerson(page, job, channel = jobChannel(job), label = "The portal asked for a captcha", waitMs = job?.auto ? 2 * 60000 : 9 * 60000, { attempts = 3, beforeSubmit = null } = {}) {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const img = await visible(page, CAPTCHA_IMG), input = await visible(page, CAPTCHA_INPUT);
    if (!img || !input) return true;
    const answer = await askPerson(page, img, channel, label, waitMs, attempt);
    await input.fill(answer);
    if (beforeSubmit) await beforeSubmit(page).catch(() => {});
    const btn = await input.evaluateHandle((el) => {
      const f = el.closest("form") || document;
      const all = [...f.querySelectorAll("input[type=submit], button[type=submit], input[type=button][value*=Submit i], input#Search, input[name=Search], input[value*=Submit i], input[value*=Search i], input[value*=Download i]")];
      return all.find((b) => b.offsetParent !== null && getComputedStyle(b).visibility !== "hidden") || null;
    });
    const nav = page.waitForLoadState("domcontentloaded").catch(() => {});
    if (btn.asElement()) await btn.asElement().click(); else await input.press("Enter");
    await nav;
    await page.waitForTimeout(2000);
    if (!(await hasCaptcha(page))) { channel.accepted(); return true; }
  }
  throw new Error(attempts > 1 ? "The portal did not accept the captcha three times" : "The portal did not accept the captcha");
}

// Organisation list → this tender's organisation → the tender's row → its detail page.
async function openTender(page, site, job, say = (step) => update(job, { step })) {
  await gotoPublic(page, site.base, "?page=FrontEndTendersByOrganisation&service=page");
  const orgs = await page.$$eval("table.list_table tr, table#table tr", (trs) => trs
    .map((tr) => ({ name: tr.cells[1]?.innerText.trim(), href: tr.querySelector("td a")?.getAttribute("href") })).filter((r) => r.href && r.name));
  // An empty organisation list is the portal refusing us (session expired, captcha or error page), not a withdrawn
  // tender (29 Nov: 21 live tenders, seen by the crawler a day earlier, were all failed as "no longer listed").
  // Throwing marks the session broken, so the next job opens a fresh one.
  const seen = async () => (await page.evaluate(() => (document.title + " | " + (document.body?.innerText || "")).replace(/\s+/g, " ").slice(0, 120)).catch(() => ""));
  if (!orgs.length) {
    const page0 = await seen();
    // 29 Nov: NIC portals showed "Portal Under Maintenance" all day — say so; the next prefetch batch tries again
    if (/maintenance|temporarily unavailable/i.test(page0)) throw new Error(`The portal is under maintenance; Dhandha will fetch it again in the next batch. Page: ${page0}`);
    throw new Error(`The portal did not show its list of organisations (its session may have expired). Page: ${page0}`);
  }
  const want = norm(job.authority);
  const ordered = [...orgs.filter((o) => norm(o.name) === want), ...orgs.filter((o) => norm(o.name) !== want && (norm(o.name).includes(want) || want.includes(norm(o.name))))];
  let rowsSeen = 0;
  for (const o of ordered.length ? ordered : orgs) {
    await say(`Looking in ${o.name}`);
    await page.goto(new URL(o.href, site.base + "/").toString(), { waitUntil: "domcontentloaded", timeout: 60000 });
    // the row whose tender ID (last bracket of the title cell) is exactly this tender's, not one that merely contains it
    const rows = await page.$$eval("table.list_table tr, table#table tr", (trs) => trs
      .map((tr) => ({ title: tr.cells[4]?.innerText || "", href: tr.querySelector("td a")?.getAttribute("href") || null })));
    rowsSeen += rows.filter((r) => r.href).length;
    const href = rows.find((r) => r.href && parseTitleCell(r.title).tenderId === job.tender_ref)?.href;
    if (href) {
      await page.goto(new URL(href, site.base + "/").toString(), { waitUntil: "domcontentloaded", timeout: 60000 });
      return true;
    }
  }
  if (!rowsSeen) throw new Error(`The portal showed no tenders for this organisation (its session may have expired). Page: ${await seen()}`);
  return false;
}

// Everything worth reading on the detail page (value, EMD, dates, work description) for the assistant's brief.
async function readDetail(page) {
  const cells = await page.$$eval("table tr", (trs) => trs.map((tr) => [...tr.querySelectorAll("td")].map((td) => td.innerText)));
  const d = parseDetail(cells);
  const map = {};
  for (const r of cells) for (let i = 0; i + 1 < r.length; i += 2) map[r[i].replace(/\s+/g, " ").trim().toLowerCase()] = r[i + 1].replace(/\s+/g, " ").trim();
  const get = (...keys) => { for (const k of keys) for (const [mk, v] of Object.entries(map)) if (mk.startsWith(k) && v) return v.slice(0, 600); return null; };
  return {
    ...Object.fromEntries(Object.entries(d).filter(([, v]) => v !== null && v !== undefined)),
    work_description: get("work description", "title"), period_of_work: get("period of work"), bid_validity: get("bid validity"),
    tender_type: get("tender type"), form_of_contract: get("form of contract"), pincode: get("pincode"),
    nda_pre_qualification: get("pre qualification", "nda/ pre qualification"), independent_external_monitor: get("independent external monitor"),
    tender_inviting_authority: get("name"), address: get("address"),
  };
}

// Click each document link; a captcha on the way goes to the person. Returns [{name, data}].
// a downloaded file into the list; a zip is opened and its documents kept (nested zips dropped)
function addFile(files, name, data) {
  if (!data || data.length > MAX_BYTES) return;
  if (/\.zip$/i.test(name) || data.subarray(0, 2).toString() === "PK" && !/\.(xlsx|docx)$/i.test(name)) {
    try { for (const x of unzip(data, { maxBytes: MAX_BYTES })) if (x.data.length <= MAX_BYTES && DOC_RX.test(x.name) && !/\.zip$/i.test(x.name)) files.push({ name: x.name, data: x.data }); return; } catch {}
  }
  files.push({ name, data });
}

async function downloadDocs(page, job) {
  // NIT documents (named links), work item documents (unnamed links; the name is in their table row) and
  // "Download as zip file". The zip holds them all, so it goes first: one captcha for every document.
  const linkList = async () => page.$$eval("a", (as, rx) => as.map((a, i) => {
    const row = (a.closest("tr")?.innerText || "").replace(/\s+/g, " ");
    const name = (a.innerText.trim().match(new RegExp(`[^\\s/]+${rx}`, "i")) || row.match(new RegExp(`[^\\s/]+${rx}`, "i")) || [])[0] || "";
    return { i, t: a.innerText.trim(), name, zip: /download as zip/i.test(a.innerText), id: a.id || "", href: a.getAttribute("href") || "" };
  }).filter((a) => a.zip || (a.name && /docDownoad|DirectLink/i.test(a.id + a.href) && !/view more|back/i.test(a.t))), DOC_RX.source);
  let links = await linkList();
  const zip = links.find((l) => l.zip);
  const singles = links.filter((l) => !l.zip && !/zip$/i.test(l.name));
  const plan = [...(zip ? [zip] : []), ...singles].slice(0, MAX_FILES);
  log(`  ${plan.length} document link(s): ${plan.map((l) => l.zip ? "[zip]" : l.name).join(", ")}`);
  const files = [];
  // a zip is opened straight away, so the separate links below can skip what it already held
  const add = (name, data) => addFile(files, name, data);
  const seen = new Set();
  for (const [n, l] of plan.entries()) {
    if (!l.zip && (seen.has(l.name) || files.some((f) => f.name === l.name))) continue;
    seen.add(l.name);
    await update(job, { status: "running", step: l.zip ? "Downloading all documents (zip)" : `Downloading ${n + 1} of ${plan.length}: ${l.name.slice(0, 60)}` });
    for (let tryNo = 0; tryNo < 2; tryNo++) {
      const handle = (await page.$$("a"))[l.i];
      if (!handle) break;
      const dl = page.waitForEvent("download", { timeout: 25000 }).catch(() => null);
      await handle.click().catch(() => {});
      // either the file comes, or the portal asks for a captcha first
      let got = null;
      const until = Date.now() + 25000;
      while (Date.now() < until) {
        got = await Promise.race([dl, sleep(800).then(() => undefined)]);
        if (got !== undefined) break;
        if (await hasCaptcha(page)) break;
      }
      if (got) {
        const p = await got.path();
        const data = p ? await readFile(p) : null;
        await got.delete().catch(() => {}); // the copy on disk is no longer needed
        add(got.suggestedFilename() || l.name || l.t, data);
        break;
      }
      if (await hasCaptcha(page)) {
        const dl2 = page.waitForEvent("download", { timeout: 30000 }).catch(() => null);
        await captchaFromPerson(page, job);
        const d2 = await Promise.race([dl2, sleep(6000).then(() => null)]);
        if (d2) {
          const p = await d2.path();
          const data = p ? await readFile(p) : null;
          await d2.delete().catch(() => {});
          add(d2.suggestedFilename() || l.name || l.t, data);
          break;
        }
        // back on the detail page after the captcha: the link list may have moved
        links = await linkList();
        const again = links.find((x) => x.zip === l.zip && x.name === l.name && x.t === l.t);
        if (again) l.i = again.i; else break;
        continue;
      }
      break;
    }
  }
  log(`  got: ${files.map((f) => f.name).join(", ")}`);
  return files.slice(0, 30);
}

async function upload(job, files) {
  const list = [];
  for (const [no, f] of files.entries()) {
    const chunks = Math.ceil(f.data.length / CHUNK) || 1;
    for (let s = 0; s < chunks; s++) {
      const body = { p_job: job.id, p_file_no: no, p_seq: s, p_b64: f.data.subarray(s * CHUNK, (s + 1) * CHUNK).toString("base64") };
      // a busy database can time out one write: try each piece up to five times, waiting longer each time
      for (let tryNo = 1; ; tryNo++) {
        try { await rpc("doc_job_put_chunk", body); break; } catch (e) { if (tryNo >= 5) throw e; await sleep(3000 * tryNo); }
      }
    }
    list.push({ no, name: String(f.name).replace(/[^\w.\- ()]/g, "_").slice(0, 150), size: f.data.length, chunks });
  }
  return list;
}

// One browser session per portal, kept between jobs: after a person has typed a captcha, the portal often lets the
// same session download the next tenders without asking again. Where it does ask, the person is asked as usual.
// Idle sessions are kept alive (the portal's home page every few minutes, like an open browser tab) for 45 minutes,
// and the twice-daily pre-check batch runs portal by portal, so one typed captcha serves a run of tenders.
// A session opened by the admin's captcha session (or by a captcha typed in a fetch) is kept for the whole day; its
// cookies are saved so the next worker run carries on with it. How long each portal really keeps a session is
// learned from when it asks again or says the session ended (session_event → portal_session_log).
const SESSION_IDLE_MS = 45 * 60000, LIVE_IDLE_MS = 24 * 3600000;
const KEEPALIVE_MS = 4 * 60000;
const EXPIRED_RX = /session\s+(?:has\s+)?(?:expired|timed?\s*out)|session\s+time\s*out|invalid\s+session/i;
const MAX_OPEN_PAGES = Math.max(2, Number(env.MAX_OPEN_PAGES || 5)); // all portal pages, live or not
const sessions = new Map(); // portal -> { ctx, page, last, live, touched }
const event = (portal, e, cookies = null) => rpc("session_event", { p_portal: portal, p_event: e, p_runner: RUNNER, p_cookies: cookies }).catch((x) => log("session_event", x.message));
const saveCookies = async (portal, s) => event(portal, "cookies", await s.ctx.cookies().catch(() => null));
// Close sessions idle past their limit, then keep at most MAX_OPEN_PAGES pages open (non-live ones go first).
async function evictIdle(keep = null) {
  for (const [p, s] of sessions) {
    if (p !== keep && Date.now() - s.last > (s.live ? LIVE_IDLE_MS : SESSION_IDLE_MS)) {
      if (s.live) await event(p, "closed");
      await dropSession(p);
    }
  }
  // memory cap (the server is small and shared): at most MAX_OPEN_PAGES portal pages open at once. Non-live pages close
  // first; a live session past the cap is put away with its cookies saved, and sessionFor() restores them when needed.
  const open = [...sessions].filter(([p]) => p !== keep).sort((a, b) => (a[1].live - b[1].live) || (a[1].last - b[1].last));
  for (const [p, x] of open.slice(0, Math.max(0, open.length - (MAX_OPEN_PAGES - 1)))) {
    if (x.live) await saveCookies(p, x);
    await dropSession(p);
  }
}
async function sessionFor(browser, portal) {
  await evictIdle(portal);
  let s = sessions.get(portal);
  if (!s || s.page.isClosed()) {
    const ctx = await browser.newContext({ locale: "en-IN", acceptDownloads: true });
    // carry on with a session a previous worker run kept alive
    const cookies = await rpc("session_cookies", { p_portal: portal }).catch(() => null);
    if (Array.isArray(cookies) && cookies.length) await ctx.addCookies(cookies).catch(() => {});
    s = { ctx, page: await ctx.newPage(), last: Date.now(), live: Array.isArray(cookies) && cookies.length > 0 };
    sessions.set(portal, s);
  }
  s.last = Date.now();
  return s;
}

// Admin → Captcha session: open the portal, go where it asks for a captcha (a tender's page and its documents),
// let the admin type it, and keep the session. Where the portal asks nothing, the session is simply live.
async function openSession(browser, req) {
  const portal = req.portal;
  const site = GEPNIC.find((x) => x.portal === portal);
  const say = (step) => rpc("session_update", { p_portal: portal, p_step: step }).catch(() => {});
  if (!site || site.skip) { await rpc("session_update", { p_portal: portal, p_state: "failed", p_error: "Documents are not fetched from this portal yet" }); return; }
  await dropSession(portal);
  const s = await sessionFor(browser, portal);
  s.live = false;
  const ch = sessionChannel(portal);
  let asked = false;
  try {
    log(`session ${portal}`);
    if (env.NIC_OLD !== "1") {
      // NIC's new site: the session's job is the full tender list, which asks for a captcha
      const n = await readFullList(s, site, ch, say);
      await rpc("session_update", { p_portal: portal, p_state: "live", p_step: `Live — ${n} tender${n === 1 ? "" : "s"} read from the full list` });
      s.live = true;
      await saveCookies(portal, s);
      return;
    }
    if (req.tender_ref && await openTender(s.page, site, { tender_ref: req.tender_ref, authority: req.authority }, say)) {
      if (await hasCaptcha(s.page)) { await captchaFromPerson(s.page, null, ch); asked = true; }
      // the documents usually ask for the captcha: click the first one (the file itself is not kept)
      const link = await s.page.$("a[id*=docDownoad], a[id*=DirectLink], a:has-text('Download as zip')");
      if (link) {
        await say("Checking the documents page");
        const dl = s.page.waitForEvent("download", { timeout: 20000 }).catch(() => null);
        dl.then((d) => d?.delete().catch(() => {})); // whenever it comes, the file is not kept
        await link.click().catch(() => {});
        const until = Date.now() + 20000;
        while (Date.now() < until && !(await hasCaptcha(s.page))) { if (await Promise.race([dl, sleep(800).then(() => undefined)]) !== undefined) break; }
        if (await hasCaptcha(s.page)) { await captchaFromPerson(s.page, null, ch); asked = true; }
      }
    } else {
      await s.page.goto(site.base, { timeout: 60000, waitUntil: "domcontentloaded" });
      if (await hasCaptcha(s.page)) { await captchaFromPerson(s.page, null, ch); asked = true; }
    }
    await rpc("session_update", { p_portal: portal, p_state: "live", p_step: asked ? "Live — fetches go through without a captcha while the portal keeps the session" : "Live — the portal did not ask for a captcha" });
    s.live = true;
    await saveCookies(portal, s);
    winnersQueue.add(portal); // tender winners come after every portal of the session is live
  } catch (e) {
    log(`session ${portal} failed: ${e.message}`);
    await rpc("session_update", { p_portal: portal, p_state: "failed", p_error: e.message === "stopped" ? "Stopped." : e.message.split("\n")[0] }).catch(() => {});
    await dropSession(portal);
    return;
  }
}

// ---- NIC's new site (late Nov 2026) ----
// Free: every portal's latest 10 tenders, every 20 minutes (the list moves through the day).
// Each tender's details (buyer, full title, value, EMD — free, no captcha) are read too, plus up to NIC_DETAIL_MORE
// (default 30) older open tenders per portal that still show the portal as buyer (RPC nic_unenriched).
let lastLatest = 0;
const nicKnown = new Set();
async function nicLatestPass(browser) {
  if (env.NIC_LATEST === "0" || Date.now() - lastLatest < 20 * 60000) return false;
  lastLatest = Date.now();
  let total = 0, detailed = 0, failed = 0;
  const more = Number(env.NIC_DETAIL_MORE ?? 30);
  if (nicKnown.size > 50000) nicKnown.clear();
  for (const site of GEPNIC) {
    if (site.skip) continue;
    beat = Date.now();
    try {
      const older = more > 0 ? ((await rpc("nic_unenriched", { p_portal: site.portal, p_limit: more }).catch(() => [])) || []).map((x) => x.tender_ref || x) : [];
      const { tenders } = await crawlNicLatest(browser, site, { timeout: 20000, known: nicKnown, more: older });
      const rows = tenders.map(({ docs, ...t }) => t);
      if (rows.length) await sendTenders(site.portal, rows);
      total += rows.length; detailed += rows.filter((t) => t.detail).length;
    } catch (e) { failed++; log(`latest ${site.portal}: ${e.message.split("\n")[0]}`); }
  }
  log(`NIC latest lists: ${total} tender(s), ${detailed} with details, ${failed} portal(s) failed`);
  return true;
}

// Captcha session: "Tenders by Organisation" asks a captcha; a person types it, then every organisation's tenders are
// read from the site's own data calls (watched, not guessed) and sent to Dhandha. Raw answers are kept as samples
// (nic_sample, a few a day) so the reader can be tuned to fields not seen before. At most 4 pictures a portal.
async function captchaPicture(page) {
  const img = await visible(page, CAPTCHA_IMG);
  if (img) return img;
  // the new site draws the picture from /captcha/generate (a blob or data URL): the image next to the box
  const near = page.locator("input[name=captcha]").locator("xpath=ancestor::*[.//img][1]").locator("img").first();
  return (await near.count()) ? near : page.locator("input[name=captcha]").locator("xpath=..");
}
async function readFullList(s, site, ch, say) {
  const page = s.page, portal = site.portal, origin = nicOrigin(site);
  const calls = [];
  const onResponse = async (r) => {
    if (!isListCall(r.url())) return;
    const body = await r.json().catch(() => null);
    if (body) calls.push({ url: r.url(), post: r.request().postData() || "", body });
  };
  page.on("response", onResponse);
  const sample = (kind, body) => rpc("nic_sample", { p_portal: portal, p_kind: kind, p_body: body }).catch(() => {});
  const rows = new Map();
  const take = (from, org) => { for (const c of from) for (const it of tenderObjects(c.body)) { const t = nicTender(site, it, { org }); if (t) rows.set(t.tender_ref, t); } };
  const waitCall = async (since, ms = 20000) => { const until = Date.now() + ms; while (Date.now() < until && calls.length === since) await sleep(400); return calls.length > since; };
  try {
    await say("Opening Tenders by Organisation");
    await page.goto(`${origin}/#/TendersByOrganisation`, { timeout: 60000, waitUntil: "domcontentloaded" });
    await page.waitForSelector("input[name=captcha]", { state: "visible", timeout: 45000 });
    let ok = false;
    for (let attempt = 1; attempt <= 4 && !ok; attempt++) {
      const answer = await askPerson(page, await captchaPicture(page), ch, `${portal}: Tenders by Organisation asks for a captcha`, 9 * 60000, attempt);
      const before = calls.length;
      await page.fill("input[name=captcha]", answer);
      const btn = page.locator("button[name=btn_Search], button:has-text('Search')").first();
      await btn.click({ timeout: 10000 }).catch(() => page.press("input[name=captcha]", "Enter"));
      ok = await waitCall(before) && orgObjects(calls[calls.length - 1].body).length + tenderObjects(calls[calls.length - 1].body).length > 0;
      if (!ok) { await sample("search_refused", { calls: calls.slice(before).map((c) => ({ url: c.url, post: c.post, body: c.body })) }); await sleep(1500); }
    }
    if (!ok) throw new Error("The portal did not accept the captcha");
    const first = calls[calls.length - 1];
    await sample("org_list", { url: first.url, post: first.post, body: first.body });
    take([first]);
    const orgs = orgObjects(first.body);
    await say(`Live — reading ${orgs.length} organisation${orgs.length === 1 ? "" : "s"}`);
    // each organisation's count is a link on the page; click it, collect its list, go back
    const until = Date.now() + 15 * 60000;
    let opened = 0;
    for (let i = 0; i < orgs.length && Date.now() < until; i++) {
      beat = Date.now();
      const rowsWithLink = page.locator("table tbody tr:has(a)");
      if (await rowsWithLink.count() <= i) break;
      const before = calls.length;
      await rowsWithLink.nth(i).locator("a").last().click({ timeout: 10000 }).catch(() => {});
      if (!(await waitCall(before, 15000))) continue;
      const got = calls.slice(before);
      if (opened++ < 2) await sample("org_tenders", { org: orgs[i], calls: got.map((c) => ({ url: c.url, post: c.post, body: c.body })) });
      const org = Object.entries(orgs[i]).find(([k]) => /org.*name|organisation/i.test(k))?.[1];
      take(got, org);
      if (i % 10 === 9) await say(`Live — ${rows.size} tenders from ${i + 1} of ${orgs.length} organisations`);
      // back to the organisation list (the site keeps it while the session lasts); a new captcha there ends the round
      const back = page.locator("button:has-text('Back'), a:has-text('Back')").first();
      if (await back.count()) await back.click({ timeout: 10000 }).catch(() => {}); else await page.goBack({ timeout: 20000 }).catch(() => {});
      await sleep(1500);
      if (await page.locator("input[name=captcha]").isVisible().catch(() => false) && !(await page.locator("table tbody tr:has(a)").count())) break;
    }
    const list = [...rows.values()];
    if (list.length) await sendTenders(portal, list);
    log(`full list ${portal}: ${list.length} tender(s) from ${orgs.length} organisation(s)`);
    return list.length;
  } finally {
    page.off("response", onResponse);
    s.last = Date.now();
  }
}

// After the session's portals are open (nothing left to claim), the winners pages one portal at a time, each captcha
// waiting 2 minutes at most — so the session itself is not held up and an unattended one does not block fetching.
const winnersQueue = new Set();
const SESSION_PARALLEL = Math.max(1, Math.min(5, Number(env.SESSION_PARALLEL || 2)));
async function winnersPass(browser) {
  for (const portal of winnersQueue) {
    winnersQueue.delete(portal);
    const site = GEPNIC.find((x) => x.portal === portal);
    if (!site || site.skip) continue;
    // at most 5 portal pages stay open (memory), so a live portal is often put away with its cookies saved:
    // reopen it from those cookies (10 Nov: only 3 of 28 live portals ever reached the winners step)
    let s = sessions.get(portal);
    if ((!s || s.page.isClosed()) && browser) s = await sessionFor(browser, portal).catch(() => null);
    if (!s || !s.live || s.page.isClosed()) { winnersTried.set(portal, new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10)); continue; }
    const say = (step) => rpc("session_update", { p_portal: portal, p_step: step }).catch(() => {});
    await winnersInSession(site, s, sessionChannel(portal), say);
    return true; // one portal per turn: waiting jobs and new session requests go first
  }
  return false;
}

// Tender winners: a portal's "Results of Tenders" list only shows after its captcha is typed. The crawler's own runs
// came at times nobody was watching, so the results captcha is asked here, once a day per portal, while the admin is at
// the captcha session. Skipped (session stays live) if nobody types it.
// Done for the day only once the winners reached Dhandha (or there were none). If the person typed the captcha but
// reading or sending failed, a later session that day tries again only where the page does not ask again.
const winnersDone = new Map(); // portal -> India date
const winnersAsked = new Map(); // portal -> India date the results captcha was typed
const winnersTried = new Map(); // portal -> India date the winners step last ran
// The queue lives in memory and the worker restarts (hourly image update), so during the morning session hours
// (09:30–13:00 IST, when the admin is at the captcha desk) every live portal not yet tried today goes back on it.
function refillWinners() {
  if (env.NIC_OLD !== "1") return; // NIC's new site has no old results pages ("session expired"); winners come back with its new reader
  const ist = new Date(Date.now() + 330 * 60000), mins = ist.getUTCHours() * 60 + ist.getUTCMinutes(), today = ist.toISOString().slice(0, 10);
  if (mins < 570 || mins > 780) return;
  // every GePNIC portal, not only the pages open now: one with no saved session is skipped (and marked tried) in winnersPass
  for (const site of GEPNIC) if (!site.skip && winnersTried.get(site.portal) !== today && winnersDone.get(site.portal) !== today) winnersQueue.add(site.portal);
}
async function winnersInSession(site, s, ch, say) {
  const portal = site.portal, today = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
  if (winnersDone.get(portal) === today || winnersTried.get(portal) === today) return;
  winnersTried.set(portal, today); // one try a portal a day, so an unanswered results captcha is not asked again and again
  try {
    await say("Tender winners: opening the results page");
    await gotoPublic(s.page, site.base, RESULTS_LIST);
    if (await hasCaptcha(s.page)) {
      if (winnersAsked.get(portal) === today) { await rpc("session_update", { p_portal: portal, p_state: "live", p_step: "Live — tender winners could not be read today" }).catch(() => {}); s.last = Date.now(); return; }
      // the results form also has Tender ID / Keyword boxes; an empty search is refused and the captcha shown again
      // (probe 85, 2 Nov), which looked like a rejected captcha. "of" is in nearly every title, so all results come back.
      // One picture a portal a day: a refusal skips the winners rather than asking again.
      await captchaFromPerson(s.page, null, ch, "Tender winners (optional): the results page asks for a captcha", 2 * 60000, {
        attempts: 1,
        beforeSubmit: async (page) => {
          const kw = await page.$("input[name=Keyword]"), id = await page.$("input[name=TenderId]");
          if (kw && !(await kw.inputValue()) && !(id && (await id.inputValue()))) await kw.fill("of");
        },
      });
      winnersAsked.set(portal, today);
    }
    await rpc("session_update", { p_portal: portal, p_state: "live", p_step: "Live — reading tender winners" });
    const rows = await readResults(s.page, site, { maxPages: 10, maxAwards: 200, log });
    if (!rows.length) { // nothing read: say what the page showed, so the reader can be fixed
      const seen = await s.page.evaluate(() => (document.title + " | " + (document.body?.innerText || "").replace(/\s+/g, " ")).slice(0, 140)).catch(() => "");
      await rpc("session_update", { p_portal: portal, p_state: "live", p_step: `Live — 0 tender winners on the results page (${seen})` }).catch(() => {});
    }
    const sent = rows.length ? await sendAwards(`Results: ${portal}`, rows) : null;
    winnersDone.set(portal, today);
    log(`winners ${portal}: ${rows.length} award(s)`, sent ? JSON.stringify(sent) : "");
    if (rows.length) await rpc("session_update", { p_portal: portal, p_state: "live", p_step: `Live — ${rows.length} tender winner${rows.length === 1 ? "" : "s"} read today` });
  } catch (e) {
    log(`winners ${portal}: ${e.message}`);
    // the reason goes on the session row too (11 Nov: 15 portals said only "could not be read"; the cause sat in the server log)
    await rpc("session_update", { p_portal: portal, p_state: "live", p_step: e.message === "Nobody typed the captcha in time" ? "Live — tender winners skipped today (captcha not typed)" : `Live — tender winners could not be read today: ${String(e.message).split("\n")[0].slice(0, 160)}` }).catch(() => {});
  }
  s.last = Date.now();
}
async function keepAlive() {
  await evictIdle();
  for (const [portal, s] of sessions) {
    if (Date.now() - Math.max(s.touched || 0, s.last) < KEEPALIVE_MS || s.page.isClosed()) continue;
    if (!s.live && Date.now() - s.last > SESSION_IDLE_MS) continue; // past its idle time: not kept alive
    s.touched = Date.now();
    const site = GEPNIC.find((x) => x.portal === portal);
    if (site) await s.page.goto(site.base, { timeout: 30000, waitUntil: "domcontentloaded" }).catch(() => {});
    // the portal says the session ended: learn how long it lasted and tell the admin
    const text = await s.page.evaluate(() => document.body?.innerText.slice(0, 4000) || "").catch(() => "");
    if (s.live && EXPIRED_RX.test(text)) { await event(portal, "expired"); await dropSession(portal); }
  }
}
async function dropSession(portal) { const s = sessions.get(portal); if (s) { sessions.delete(portal); await s.ctx.close().catch(() => {}); } }

// Probe: open one public page (asked for by Dhandha's developer to see a portal from India) and report what is there —
// status, text, links, form fields and a small screenshot. Nothing is submitted; a captcha is only noted, never touched.
// one read-only call for a probe: {url (absolute or path on the page's site), method, body}; 15 s cap
async function probeRequest(page, r) {
  const url = new URL(r.url, page.url()).href;
  try {
    const res = await page.request.fetch(url, { method: r.method || "GET", timeout: 15000,
      ...(r.body !== undefined ? { data: r.body, headers: { "content-type": "application/json" } } : {}) });
    const buf = await res.body();
    return `${res.status()} ${res.headers()["content-type"] || ""} len ${buf.length} ${maskB64(buf.toString("utf8", 0, 2000)).slice(0, 1200)}`;
  } catch (e) { return `ERR ${e.message.split("\n")[0]}`; }
}
const maskB64 = (t) => String(t).replace(/[A-Za-z0-9+/=]{80,}/g, (m) => `<b64 ${m.length}>`);

async function runProbe(browser, pr) {
  const ctx = await browser.newContext({ locale: "en-IN", viewport: { width: 1280, height: 1600 } });
  // a frozen page must not hold the worker: after 3 minutes the context is closed and the probe reported as failed
  const cap = setTimeout(() => ctx.close().catch(() => {}), 180000);
  const page = await ctx.newPage();
  const out = {};
  // background data calls (XHR / fetch) the page makes — single-page portals load their tender lists this way
  const network = [];
  page.on("response", async (r) => {
    const q = r.request();
    if (!["xhr", "fetch"].includes(q.resourceType()) || network.length >= 60) return;
    const entry = { url: r.url().slice(0, 500), method: q.method(), post: (q.postData() || "").slice(0, 800), status: r.status(), type: r.headers()["content-type"] || "" };
    network.push(entry);
    if (/json|text|html|xml/.test(entry.type)) entry.body = (await r.text().catch(() => "")).slice(0, 5000);
  });
  try {
    const res = await page.goto(pr.url, { waitUntil: "domcontentloaded", timeout: 60000 });
    await page.waitForTimeout(4000);
    // optional steps: [{click:"Visible text"}, {css:"selector"}, {fill:{css, value}}, {js:"expression"}, {request:{url, method, body}}, {wait:ms}] — read-only browsing, nothing submitted
    for (const a of pr.actions || []) {
      try {
        if (a.click) await page.getByText(a.click, { exact: false }).first().click({ timeout: 10000 });
        else if (a.css) await page.locator(a.css).first().click({ timeout: 10000 });
        else if (a.fill) await page.locator(a.fill.css).first().fill(String(a.fill.value), { timeout: 10000 });
        // read-only look inside the page (e.g. the HTML around a link) — the developer's own expression, result kept
        // 30 s cap: a script awaiting a fetch that never answers held the whole worker for an hour (probe 108, 9 Dec)
        else if (a.js) network.push({ step: "js", result: String(await Promise.race([page.evaluate(a.js), new Promise((_, no) => setTimeout(() => no(new Error("script step took over 30 s")), 30000))])).slice(0, 8000) });
        // a data call made by the worker with the page's cookies, not inside the page: a call the page never finished froze
        // the whole page (probes 122–124, 22 Dec – 1 Jan). Long base64 runs (pictures) are cut, never read.
        else if (a.request) network.push({ step: "request", result: await probeRequest(page, a.request) });
        await page.waitForTimeout(a.wait || 3000);
      } catch (e) { network.push({ step: a, error: e.message.split("\n")[0] }); }
    }
    out.network = network;
    out.status = res?.status() ?? null;
    out.final_url = page.url();
    out.title = await page.title().catch(() => "");
    out.text = (await page.evaluate(() => document.body?.innerText || "").catch(() => "")).slice(0, 30000);
    out.links = await page.$$eval("a[href], a[onclick]", (as) => as.slice(0, 400).map((a) => ({ href: a.href, text: a.innerText.trim().slice(0, 120), ...(a.getAttribute("onclick") ? { onclick: a.getAttribute("onclick").slice(0, 300) } : {}), ...(a.id ? { id: a.id } : {}) }))).catch(() => []);
    out.forms = await page.$$eval("form", (fs) => fs.slice(0, 10).map((f) => ({ action: f.action, method: f.method,
      fields: [...f.querySelectorAll("input,select,textarea,button")].slice(0, 40).map((e) => ({ tag: e.tagName.toLowerCase(), type: e.type || "", name: e.name || e.id || "", value: e.tagName === "SELECT" ? [...e.options].slice(0, 15).map((o) => o.text).join(" | ") : (e.type === "hidden" ? "" : String(e.value || "").slice(0, 60)) })) }))).catch(() => []);
    // fields and buttons outside any form (filters on single-page portals), with their label text
    out.forms = [...(out.forms || []), { action: "(no form)", method: "", fields: await page.$$eval("input:not(form input), select:not(form select), button:not(form button)", (es) => es.slice(0, 80).map((e) => ({
      tag: e.tagName.toLowerCase(), type: e.type || "", name: e.name || e.id || "", value: e.tagName === "SELECT" ? [...e.options].slice(0, 15).map((o) => `${o.value}:${o.text}`).join(" | ") : String(e.value || "").slice(0, 60),
      label: (e.labels?.[0]?.innerText || e.closest("label")?.innerText || e.innerText || e.getAttribute("aria-label") || "").trim().slice(0, 60) }))).catch(() => []) }];
    out.captcha = await hasCaptcha(page).catch(() => false);
    out.screenshot = `data:image/jpeg;base64,${(await page.screenshot({ type: "jpeg", quality: 35 })).toString("base64")}`;
  } catch (e) {
    out.error = e.message.split("\n")[0];
  } finally {
    clearTimeout(cap);
    await ctx.close().catch(() => {});
  }
  await rpc("probe_report", { p_id: pr.id, p_result: out }).catch((e) => log("probe_report", e.message));
  log(`probe ${pr.id} ${pr.url}: ${out.error || out.status}`);
}

// GeM: the bid document is a public PDF at the tender's own link (showbidDocument/<id>) — no captcha, no session.
// Used for customers' GeM tenders and for the format / tender study harvest.
async function runGemJob(browser, job) {
  current = job;
  const ctx = await browser.newContext({ acceptDownloads: true });
  try {
    await update(job, { status: "running", step: "Downloading the GeM bid document" });
    const url = await rpc("doc_job_url", { p_job: job.id });
    if (!url || !/^https:\/\/bidplus\.gem\.gov\.in\/show/i.test(url)) { await update(job, { status: "failed", error: "This GeM bid has no document link." }); return; }
    const get = async () => {
      const r = await ctx.request.get(url, { timeout: 60000 });
      if (Number(r.headers()["content-length"] || 0) > MAX_BYTES) return null; // too large: not read into memory
      const body = r.ok() ? await r.body() : null;
      return body && body.subarray(0, 4).toString() === "%PDF" ? body : null;
    };
    let data = await get();
    if (!data) { // GeM sometimes wants its own cookies first
      const page = await ctx.newPage();
      await page.goto("https://bidplus.gem.gov.in/all-bids", { waitUntil: "domcontentloaded", timeout: 60000 }).catch(() => {});
      await page.close().catch(() => {});
      data = await get();
    }
    if (!data) { await update(job, { status: "failed", error: "GeM did not give the bid document. Download it from GeM and upload here." }); return; }
    if (data.length > MAX_BYTES) { await update(job, { status: "failed", error: "The GeM bid document is too large to fetch here." }); return; }
    // the buyer's own terms, scope of work, payment terms, BOQ…: linked from the bid PDF, fetched with it (tender study F10)
    const files = [{ name: `${job.tender_ref || "GeM-bid"}.pdf`, data }];
    const links = pdfLinks(data, { hosts: /(^|\.)gem\.gov\.in$/i }).filter((u) => u !== url).slice(0, 12);
    let total = data.length;
    for (const [i, link] of links.entries()) {
      if (total > 40 * 1024 * 1024) break;
      await update(job, { step: `Downloading attachment ${i + 1} of ${links.length}` });
      try {
        const r = await ctx.request.get(link, { timeout: 60000 });
        if (!r.ok() || Number(r.headers()["content-length"] || 0) > MAX_BYTES) continue;
        const body = await r.body();
        const kind = body.subarray(0, 4).toString("latin1");
        const ext = kind === "%PDF" ? "pdf" : kind.startsWith("PK") ? (/xlsx|spreadsheet/i.test(r.headers()["content-type"] || link) ? "xlsx" : /docx|word/i.test(r.headers()["content-type"] || link) ? "docx" : "zip") : null;
        if (!ext || body.length > MAX_BYTES) continue; // web pages and images are not documents
        if (ext === "zip") { try { for (const x of unzip(body, { maxBytes: MAX_BYTES })) if (/\.pdf$/i.test(x.name)) files.push({ name: `attachment-${i + 1}-${x.name}`, data: x.data }); } catch {} }
        else files.push({ name: `attachment-${i + 1}.${ext}`, data: body });
        total += body.length;
      } catch (e) { log(`  GeM attachment ${i + 1}: ${e.message.split("\n")[0]}`); }
    }
    files.splice(MAX_FILES);
    const list = await upload(job, files); // upload() cleans the names
    await update(job, { status: "fetched", step: `Fetched the GeM bid document${files.length > 1 ? ` and ${files.length - 1} attachment${files.length === 2 ? "" : "s"}` : ""}`, files: list });
    log(`job ${job.id}: GeM ${job.tender_ref} ${Math.round(data.length / 1024)} KB + ${files.length - 1} attachment(s)`);
  } catch (e) {
    log(`job ${job.id} (GeM) failed: ${e.message}`);
    await update(job, { status: "failed", error: e.message.split("\n")[0] }).catch(() => {});
  } finally {
    current = null;
    await ctx.close().catch(() => {});
  }
}

// NIC's new site (1 Jan): the tender opens from its public link (#/FrontEndTenderDetailsExternal?tnid=<id> → the site's
// own #/TenderInfoDetails); each "Download as zip file" button opens the site's captcha dialog. The picture the page
// shows goes to a person (captcha desk); their answer is typed into the dialog and "Submit" pressed — the site then
// posts it and starts the file, caught as a download. The worker never calls the captcha service itself (calling
// /captcha/generate from outside the page froze the browser, probes 122–128).
async function runNicJob(browser, job, site) {
  const sess = await sessionFor(browser, job.portal);
  const { page } = sess;
  const files = [];
  let broken = false;
  current = job;
  try {
    log(`job ${job.id}: ${job.portal} ${job.tender_ref} (new site)`);
    await update(job, { status: "running", step: "Opening the tender on the portal" });
    const detail = await fetchDetail(page.request, site, job.tender_ref).catch((e) => ({ error: e.message }));
    if (detail?.error && /\b500\b/.test(detail.error)) {
      // some portals (Punjab, MP, …) give a tender a new id after a day or two; the old one answers 500 (probes 141–142)
      await update(job, { status: "failed", error: staleNicMessage(job) });
      return;
    }
    if (detail && !detail.error) await update(job, { detail: { title: detail.title, authority: detail.authority, docs: detail.docs } });
    // the site's public link refuses our stored id ("Unauthorized access", probe 133), so open the tender the way
    // the site's own lists do: put its id in the site's store and go to the detail page
    await page.goto(`${nicOrigin(site)}/#/`, { timeout: 60000, waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => document.querySelector("#app")?.__vue_app__?.config.globalProperties.$commonstore, null, { timeout: 45000 });
    await page.evaluate(openNicDetail, nicId(job.tender_ref));
    await page.waitForURL(/TenderInfoDetails|SessionTimeOut/, { timeout: 30000 }).catch(() => {});
    const docsPanel = page.locator(".v-expansion-panel-title", { hasText: "Tender Documents" }).first();
    const opened = /TenderInfoDetails/.test(page.url()) && await docsPanel.waitFor({ state: "visible", timeout: 30000 }).then(() => true, () => false);
    if (!opened) {
      await update(job, { status: "failed", error: "The portal did not open this tender (it may have closed or been withdrawn). Download the documents from the portal and upload here." });
      return;
    }
    // the documents sit in a collapsed section
    await docsPanel.click({ timeout: 10000 }).catch(() => {});
    const zips = page.locator(".zip-download-btn");
    await zips.first().waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    const count = Math.min(await zips.count(), 4);
    if (!count) { await update(job, { status: "failed", error: "The portal shows no zip download for this tender. Download the documents from the portal and upload here." }); return; }
    for (let i = 0; i < count; i++) {
      await update(job, { status: "running", step: count > 1 ? `Downloading documents (zip ${i + 1} of ${count})` : "Downloading all documents (zip)" });
      let got = null;
      for (let attempt = 1; attempt <= 3 && !got; attempt++) {
        const dl = page.waitForEvent("download", { timeout: 60000 }).catch(() => null);
        if (attempt === 1) await zips.nth(i).click({ timeout: 10000 }).catch(() => {});
        // the file may come straight away (the portal still trusts this session), else the captcha dialog opens
        const box = page.locator("input[name=captcha]").last();
        const first = await Promise.race([dl, box.waitFor({ state: "visible", timeout: 20000 }).then(() => "captcha", () => null)]);
        if (first && first !== "captcha") { got = first; break; }
        if (first !== "captcha") break;
        const answer = await askPerson(page, await captchaPicture(page), jobChannel(job), `${job.portal}: the tender's documents ask for a captcha`, job?.auto ? 2 * 60000 : 9 * 60000, attempt);
        await box.fill(answer);
        const submit = page.getByRole("button", { name: /submit/i }).last();
        if (await submit.count()) await submit.click({ timeout: 10000 }).catch(() => box.press("Enter")); else await box.press("Enter");
        got = await Promise.race([dl, sleep(25000).then(() => null)]);
        if (got) job.asked = true;
      }
      if (!got) throw new Error("The portal did not give the documents after the captcha");
      const p = await got.path();
      const data = p ? await readFile(p) : null;
      await got.delete().catch(() => {});
      addFile(files, got.suggestedFilename() || `documents-${i + 1}.zip`, data);
      // close the dialog if the site left it open, ready for the next section's button
      await page.keyboard.press("Escape").catch(() => {});
      await sleep(1500);
    }
    if (!files.length) { await update(job, { status: "failed", error: "The portal did not give any documents. Download them from the portal and upload here." }); return; }
    await update(job, { step: `Handing over ${files.length} document${files.length === 1 ? "" : "s"}` });
    const list = await upload(job, files.slice(0, MAX_FILES));
    await update(job, { status: "fetched", step: `Fetched ${list.length} document${list.length === 1 ? "" : "s"}`, files: list });
    log(`job ${job.id}: fetched ${list.length} (new site)`);
    if (job.asked) { await event(job.portal, sess.live ? "captcha_again" : "captcha_ok"); sess.live = true; await saveCookies(job.portal, sess); }
    else if (sess.live) await event(job.portal, "served");
  } catch (e) {
    broken = true;
    log(`job ${job.id} failed: ${e.message}`);
    await update(job, { status: "failed", error: e.message === "stopped" ? "Stopped." : e.message.split("\n")[0] }).catch(() => {});
  } finally {
    current = null;
    if (broken) await dropSession(job.portal); else if (sessions.get(job.portal)) sessions.get(job.portal).last = Date.now();
  }
}

async function runJob(browser, job) {
  if (/^gem$/i.test(job.portal)) return runGemJob(browser, job);
  const site = GEPNIC.find((s) => s.portal === job.portal);
  if (!site || site.skip) { await update(job, { status: "failed", error: `Fetching documents from ${job.portal} is not supported yet. Download them from the portal and upload here.` }); return; }
  if (isNicRef(job.tender_ref) && env.NIC_OLD !== "1") return runNicJob(browser, job, site);
  const sess = await sessionFor(browser, job.portal);
  const { page } = sess;
  let broken = false;
  current = job;
  try {
    log(`job ${job.id}: ${job.portal} ${job.tender_ref}`);
    if (!(await openTender(page, site, job))) {
      await update(job, { status: "failed", error: "This tender is no longer listed on the portal (it may have closed or been withdrawn)." });
      return;
    }
    if (await hasCaptcha(page)) await captchaFromPerson(page, job);
    await update(job, { step: "Reading the tender page", detail: await readDetail(page) });
    const files = await downloadDocs(page, job);
    if (!files.length) { await update(job, { status: "failed", error: "The portal did not give any documents. Download them from the portal and upload here." }); return; }
    await update(job, { step: `Handing over ${files.length} document${files.length === 1 ? "" : "s"}` });
    const list = await upload(job, files);
    await update(job, { status: "fetched", step: `Fetched ${list.length} document${list.length === 1 ? "" : "s"}`, files: list });
    log(`job ${job.id}: fetched ${list.length}`);
    // learning: a captcha on a live session means the portal ended it; none means the session carried this fetch
    if (job.asked) { await event(job.portal, sess.live ? "captcha_again" : "captcha_ok"); sess.live = true; await saveCookies(job.portal, sess); }
    else if (sess.live) await event(job.portal, "served");
  } catch (e) {
    broken = true;
    log(`job ${job.id} failed: ${e.message}`);
    await update(job, { status: "failed", error: e.message === "stopped" ? "Stopped." : e.message.split("\n")[0] }).catch(() => {});
  } finally {
    current = null;
    if (broken) await dropSession(job.portal); else if (sessions.get(job.portal)) sessions.get(job.portal).last = Date.now();
  }
}

const args = process.argv.slice(2);
const waitFirst = Number(args[args.indexOf("--wait") + 1]) || (args.includes("--wait") ? 90 : 0);
// --forever --hours 5.75: keep watching for jobs (checks every 3 s), then exit so the next run takes over
const stopAt = args.includes("--hours") ? Date.now() + Number(args[args.indexOf("--hours") + 1]) * 3600000 : Infinity;
// low-memory Chromium: the server also runs other services
const browser = await chromium.launch({ args: ["--disable-dev-shm-usage", "--disable-gpu", "--renderer-process-limit=4", "--js-flags=--max-old-space-size=256"] });
// docker stop / a new image: the job being fetched is marked failed with a clear reason (doc_job_update cannot put a
// job back in the queue) instead of waiting 10 minutes for "stopped responding"; then the browser closes.
let current = null, stopping = false;
for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, async () => {
  if (stopping) return;
  stopping = true;
  log(`${sig}: stopping${current ? ` (job ${current.id} given up)` : ""}`);
  if (current) await update(current, { status: "failed", error: "The document fetcher was restarted. Please ask for the documents again." }).catch(() => {});
  await browser.close().catch(() => {});
  process.exit(0);
});
// Self-watchdog (13 Nov): on 12 Nov 05:02 UTC the loop stopped on a browser call that never returned (the process stayed
// up, so server.js never restarted it, and jobs sat queued for 23 hours). If the loop has not come round for 45 minutes
// — longer than any real job (three 9-minute captchas plus downloads) — the job in hand is given back with a note and
// the process exits; server.js starts a fresh one in 30 s, and the portal sessions come back from their saved cookies.
let beat = Date.now();
const STALL_MS = Number(env.DOCS_STALL_MIN || 45) * 60000;
setInterval(async () => {
  if (stopping || Date.now() - beat < STALL_MS) return;
  stopping = true;
  log(`stalled for ${Math.round((Date.now() - beat) / 60000)} min${current ? ` in job ${current.id}` : ""}; exiting so it restarts`);
  if (current) await Promise.race([update(current, { status: "failed", error: "The document fetcher got stuck and restarted. Please ask for the documents again." }), sleep(10000)]).catch(() => {});
  await Promise.race([browser.close(), sleep(5000)]).catch(() => {});
  process.exit(1);
}, 60000).unref();
try {
  const start = Date.now();
  let did = 0, lastPortal = null, lastSessionCheck = 0, afterSession = false, errors = 0, lastWinners = 0, winnersJobNext = false;
  for (;;) {
    beat = Date.now();
    try {
      // the admin's captcha session comes first: open each portal that was asked for — but after each portal, one
      // waiting job (people's jobs are claimed first) runs, so customers are not held up for the whole session
      if (!afterSession && Date.now() - lastSessionCheck > 10000) {
        lastSessionCheck = Date.now();
        // several portals open at once (SESSION_PARALLEL, default 2): their captchas come together, so the person types
        // them one after another instead of waiting minutes for each slow portal to load
        const reqs = [];
        for (let k = 0; k < SESSION_PARALLEL; k++) {
          const req = await rpc("session_claim", { p_runner: RUNNER }).catch((e) => { log("session_claim", e.message); return null; });
          if (!req) break;
          reqs.push(req);
        }
        if (reqs.length) { await Promise.all(reqs.map((r) => openSession(browser, r).catch((e) => log("session", r.portal, e.message)))); lastSessionCheck = 0; lastPortal = reqs[reqs.length - 1].portal; afterSession = true; continue; }
        const pr = await rpc("probe_claim", { p_runner: RUNNER }).catch(() => null);
        // the loop never waits more than 4 minutes on a probe, even if closing a frozen page never returns (probe 128, 1 Jan)
        if (pr) {
          const gaveUp = await Promise.race([runProbe(browser, pr).then(() => false), sleep(240000).then(() => true)]);
          if (gaveUp) { log(`probe ${pr.id}: given up after 4 min`); await rpc("probe_report", { p_id: pr.id, p_result: { error: "The probe page froze; given up after 4 minutes" } }).catch(() => {}); }
          lastSessionCheck = 0; continue;
        }
      }
      const between = afterSession;
      afterSession = false;
      // tender winners: with hundreds of pre-check fetches queued there is always a job waiting, so the winners pages
      // (asked while the admin is at the captcha session) never got a turn (6 Nov: none from GePNIC since 2 Nov).
      // Now one portal's winners at most once a minute between jobs, once every session portal is open.
      if (!between && Date.now() - lastWinners > 60000) refillWinners();
      if (!between && !winnersJobNext && winnersQueue.size && Date.now() - lastWinners > 60000) {
        const ran = await winnersPass(browser);
        // counted from when the step ENDS: its captcha waits up to 2 minutes, and counting from the start let it run
        // portal after portal with no job in between (13 Nov: 28 jobs waited an hour behind unanswered winners captchas)
        lastWinners = Date.now();
        if (ran) { winnersJobNext = true; continue; }
      }
      if (!between && await nicLatestPass(browser)) continue;
      // jobs people wait for come first; otherwise stay on the portal whose session is already open
      const job = await rpc("doc_job_claim", { p_runner: RUNNER, p_portal: lastPortal });
      errors = 0;
      winnersJobNext = false; // a job had its turn (or none was waiting)
      if (job) { await runJob(browser, job); did++; lastPortal = job.portal; continue; }
      if (between) continue; // back to the next captcha-session portal
      if (Date.now() - lastWinners > 60000 && await winnersPass(browser)) { lastWinners = Date.now(); continue; }
      if (!did && Date.now() - start < waitFirst * 1000) { await sleep(5000); continue; }
      if (args.includes("--forever") && Date.now() < stopAt) { await keepAlive(); await sleep(3000); continue; }
      break;
    } catch (e) {
      // one database or browser blip must not end the worker
      log("loop:", e.message);
      if (++errors >= 5 && !args.includes("--forever")) break;
      await sleep(5000);
    }
  }
  log(`done: ${did} job(s)`);
} finally {
  await browser.close();
}
