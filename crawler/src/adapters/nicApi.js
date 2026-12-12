// NIC's new e-Procurement portals (since late Nov 2026; probes 103–117, 9–12 Dec). Every GePNIC portal (CPPP, states,
// PSUs) is now a single-page app over a JSON API at <origin>/nggepnic_home_service/. The old Tapestry pages answer
// "Your session in the client area has expired" whatever we do.
// - Free, no captcha: POST home/get-home-page-active-tenders {} → the portal's latest 10 tenders and latest 10
//   corrigenda (title, reference no., closing and opening time, and an id that stays the same between visits).
//   Read every 20 minutes by the document worker (nicLatestPass in docs.js), so the latest list is caught as it moves.
// - Full lists ("Tenders by Organisation") ask for a captcha: read in the admin's morning captcha session, where a
//   person types it (docs.js openSession → readFullList). Nothing here reads or solves a captcha.
import { parseIstDate, industryPack, stateFrom } from "../classify.js";

export const API = "/nggepnic_home_service";
export const nicOrigin = (site) => new URL(site.base).origin;
// the tender's key on Dhandha: NIC's own id from the new site (the same in the latest list and the full lists)
export const nicRef = (id) => `nic:${id}`;
const clean = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
// the latest list cuts long titles ("Construction of Boundary wa...")
const untrim = (s) => clean(s).replace(/\s*\.{3}$/, "");

// One NIC tender row (latest list or a full list) → a Dhandha tender. `extra` carries what a full list adds.
export function nicTender(site, item, extra = {}) {
  const id = clean(item.id || item.encId || item.tenderEncId);
  const title = untrim(item.tenderTitle || item.title || item.workDescription || item.tenderName);
  if (!id || !title) return null;
  const ref = clean(item.referenceNo || item.tenderRefNo || item.refNo);
  const tenderId = clean(item.tenderId || item.tenderID || "");
  const org = clean(extra.org || item.organisationName || item.orgName || item.organisationChain || "");
  const refs = [ref && ref.toLowerCase() !== title.toLowerCase() ? `Ref ${ref}` : "", /^\d{4}_[A-Z0-9]+_\d+_\d+$/.test(tenderId) ? tenderId : ""].filter(Boolean);
  return {
    portal: site.portal, tender_ref: nicRef(id),
    title: refs.length ? `${title} (${refs.join(", ")})` : title,
    // the latest list does not name the buyer; the full list (captcha session) does
    authority: org.split("||")[0].trim() || site.portal,
    department: org.split("||").slice(1).join(" / ").trim() || null,
    published_on: parseIstDate(item.publishedDate || item.ePublishedDate || item.epublishedDate)?.slice(0, 10) || null,
    due_at: parseIstDate(item.closingDate || item.bidSubmissionEndDate),
    opening_at: parseIstDate(item.BidOpeningDate || item.bidOpeningDate || item.openingDate),
    state: site.state || stateFrom(org) || null, industry_pack: industryPack(title), url: `${nicOrigin(site)}/#/`,
  };
}

// home/get-home-page-active-tenders → tenders (the corrigenda list names no tender, so it is only counted)
export function mapLatest(site, json) {
  const list = json?.latestTenders?.latestTendersList;
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  return list.map((it) => nicTender(site, it)).filter((t) => t && !seen.has(t.tender_ref) && seen.add(t.tender_ref));
}

// Any JSON answer from the full-list pages → the arrays of tender-like objects in it (the field names of those
// answers were not seen yet: they need a captcha). A tender-like object has an id and a title-like field.
export function tenderObjects(json) {
  const out = [];
  const walk = (v, depth) => {
    if (depth > 6 || !v || typeof v !== "object") return;
    if (Array.isArray(v)) {
      if (v.some((x) => x && typeof x === "object" && (x.id || x.encId) && (x.tenderTitle || x.title || x.workDescription || x.tenderName))) out.push(...v.filter((x) => x && typeof x === "object"));
      else v.forEach((x) => walk(x, depth + 1));
      return;
    }
    Object.values(v).forEach((x) => walk(x, depth + 1));
  };
  walk(json, 0);
  return out;
}

// Organisations on "Tenders by Organisation": objects with a name and a tender count
export function orgObjects(json) {
  const out = [];
  const walk = (v, depth) => {
    if (depth > 6 || !v || typeof v !== "object") return;
    if (Array.isArray(v)) {
      const orgs = v.filter((x) => x && typeof x === "object" && Object.keys(x).some((k) => /org.*name|organisation/i.test(k)) && Object.keys(x).some((k) => /count/i.test(k)));
      if (orgs.length) out.push(...orgs); else v.forEach((x) => walk(x, depth + 1));
      return;
    }
    Object.values(v).forEach((x) => walk(x, depth + 1));
  };
  walk(json, 0);
  return out;
}

// The free latest list of one portal, through the browser's request client (a browser-like visit, no page drawn).
export async function fetchLatest(request, site, { timeout = 30000 } = {}) {
  const r = await request.post(`${nicOrigin(site)}${API}/home/get-home-page-active-tenders`, {
    data: {}, timeout, headers: { "content-type": "application/json", accept: "application/json, text/plain, */*", referer: `${nicOrigin(site)}/` },
  });
  if (!r.ok()) throw new Error(`latest tenders ${r.status()}`);
  const json = await r.json();
  return { tenders: mapLatest(site, json), corrigenda: json?.latestCorregendum?.latestCorregendumList?.length || 0 };
}

// One portal's latest list in a fresh browser context (closed afterwards).
export async function crawlNicLatest(browser, site, opts) {
  const ctx = await browser.newContext({ locale: "en-IN" });
  try { return await fetchLatest(ctx.request, site, opts); } finally { await ctx.close().catch(() => {}); }
}

// Is this response one of the full-list data calls ("Tenders by Organisation")?
export const isListCall = (url) => url.includes(API) && /organi[sz]ation|rightmenu|tenderSearch/i.test(url);
