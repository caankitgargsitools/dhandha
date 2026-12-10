// GeM done-for-you services (PENDING 32): what each service needs from the Vault, readiness (✓ / missing), prices and
// request statuses. Pure — the pages load documents / the company record and pass them in.

// What each service needs. kind "doc": a Vault document type (optionally a title pattern, e.g. a trademark filed as
// "Other"); kind "field": a company record field. optional items are shown but do not block "ready".
export const NEEDS = {
  gem_registration: [
    { kind: "field", key: "legal_name", label: "Legal name" },
    { kind: "field", key: "constitution", label: "Constitution (proprietor, partnership, company…)" },
    { kind: "field", key: "pan", label: "PAN" },
    { kind: "field", key: "gstin", label: "GSTIN" },
    { kind: "field", key: "registered_address", label: "Registered address" },
    { kind: "field", key: "email", label: "Office email" },
    { kind: "field", key: "phone", label: "Office phone" },
    { kind: "field", key: "signatory_name", label: "Authorised signatory" },
    { kind: "field", key: "bank_account", label: "Bank account no." },
    { kind: "field", key: "bank_ifsc", label: "Bank IFSC" },
    { kind: "doc", code: "REG-PAN", label: "PAN card" },
    { kind: "doc", code: "REG-GST", label: "GST certificate" },
    { kind: "doc", code: "REG-INC", label: "Incorporation certificate / partnership deed" },
    { kind: "doc", code: "BANK-CHEQUE", label: "Cancelled cheque" },
    { kind: "doc", code: "FIN-ITR", label: "Latest ITR (turnover on the seller profile)" },
    { kind: "doc", code: "REG-UDYAM", label: "Udyam certificate (for MSE benefits)", optional: true },
  ],
  gem_catalogue: [
    { kind: "field", key: "gstin", label: "GSTIN" },
    { kind: "doc", code: "REG-GST", label: "GST certificate" },
    { kind: "doc", code: "OTHER", match: /catalog|brochure|price ?list|spec/i, label: "Product brochure / specifications" },
    { kind: "doc", code: "OTHER", match: /trade ?mark|brand/i, label: "Brand / trademark papers (own brand)", optional: true },
    { kind: "doc", code: "CERT-ISO", label: "ISO / BIS certificate", optional: true },
  ],
  gem_brand: [
    { kind: "field", key: "legal_name", label: "Legal name" },
    { kind: "field", key: "gstin", label: "GSTIN" },
    { kind: "doc", code: "REG-GST", label: "GST certificate" },
    { kind: "doc", code: "REG-PAN", label: "PAN card" },
    { kind: "doc", code: "OTHER", match: /trade ?mark|brand/i, label: "Trademark certificate / application" },
    { kind: "doc", code: "OTHER", match: /catalog|brochure|spec/i, label: "Product brochure", optional: true },
  ],
  gem_va: [
    { kind: "field", key: "registered_address", label: "Registered address" },
    { kind: "field", key: "incorporation_date", label: "Date of incorporation" },
    { kind: "doc", code: "REG-INC", label: "Incorporation certificate / partnership deed" },
    { kind: "doc", code: "REG-GST", label: "GST certificate" },
    { kind: "doc", code: "REG-PAN", label: "PAN card" },
    { kind: "doc", code: "FIN-AUDIT", label: "Audited balance sheet and P&L" },
    { kind: "doc", code: "FIN-ITR", label: "ITR acknowledgement" },
    { kind: "doc", code: "BANK-CHEQUE", label: "Cancelled cheque" },
    { kind: "doc", code: "CERT-ISO", label: "ISO certificate", optional: true },
    { kind: "doc", code: "REG-UDYAM", label: "Udyam certificate", optional: true },
  ],
  gem_oem: [
    { kind: "field", key: "legal_name", label: "Legal name" },
    { kind: "field", key: "gstin", label: "GSTIN" },
    { kind: "doc", code: "REG-INC", label: "Incorporation certificate" },
    { kind: "doc", code: "REG-GST", label: "GST certificate" },
    { kind: "doc", code: "OTHER", match: /trade ?mark|brand/i, label: "Trademark certificate" },
    { kind: "doc", code: "FIN-AUDIT", label: "Audited balance sheet and P&L" },
    { kind: "doc", code: "CERT-ISO", label: "ISO / BIS certificate", optional: true },
  ],
  gem_bid_help: [
    { kind: "field", key: "gstin", label: "GSTIN" },
    { kind: "field", key: "pan", label: "PAN" },
    { kind: "doc", code: "DSC", label: "Class 3 DSC (details only)" },
    { kind: "doc", code: "REG-GST", label: "GST certificate" },
    { kind: "doc", code: "FIN-CA-CERT", label: "CA certificate of turnover", optional: true },
    { kind: "doc", code: "EXP-CC", label: "Completion certificates", optional: true },
  ],
};

export const STATUS = {
  new: { label: "Received", tone: "info" },
  in_progress: { label: "In progress", tone: "info" },
  waiting_on_you: { label: "Waiting on you", tone: "warn" },
  done: { label: "Done", tone: "ok" },
  cancelled: { label: "Cancelled", tone: "mute" },
};
export const OPEN = ["new", "in_progress", "waiting_on_you"];

const today = (now) => (now ? new Date(now) : new Date()).toISOString().slice(0, 10);

// a Vault document counts when it is not archived / superseded and not expired
export function liveDocs(documents = [], now) {
  const d = today(now);
  return (documents || []).filter((x) => x && !x.archived_at && x.status !== "superseded" && (!x.valid_until || String(x.valid_until).slice(0, 10) >= d));
}

function docFor(need, docs) {
  return docs.find((x) => x.type_code === need.code && (!need.match || need.match.test(`${x.title || ""} ${x.file_name || ""}`)));
}

function expiredFor(need, documents, now) {
  const d = today(now);
  return (documents || []).some((x) => x && !x.archived_at && x.type_code === need.code && x.valid_until && String(x.valid_until).slice(0, 10) < d && (!need.match || need.match.test(`${x.title || ""} ${x.file_name || ""}`)));
}

// readiness(code, {documents, company}) → items with ok / why / href, plus counts; expired documents are missing
export function readiness(code, { documents = [], company = {} } = {}, now) {
  const needs = NEEDS[code] || [];
  const docs = liveDocs(documents, now);
  const items = needs.map((n) => {
    if (n.kind === "field") {
      const ok = String(company?.[n.key] ?? "").trim() !== "";
      return { ...n, ok, why: ok ? "" : "not in the company record", href: "/app/vault/profile" };
    }
    const found = docFor(n, docs);
    const expired = !found && expiredFor(n, documents, now);
    return { ...n, ok: !!found, why: found ? "" : expired ? "expired" : "not in the Vault", href: `/app/vault/documents?type=${encodeURIComponent(n.code)}#add` };
  });
  const required = items.filter((i) => !i.optional);
  const have = required.filter((i) => i.ok).length;
  return { items, have, need: required.length, missing: required.filter((i) => !i.ok), ready: have === required.length, pct: required.length ? Math.round((100 * have) / required.length) : 100 };
}

export const withGst = (price, gst = 18) => Math.round(Number(price || 0) * (1 + Number(gst || 0) / 100));
const rs = (n) => `₹${Math.round(Number(n) || 0).toLocaleString("en-IN")}`;

// "₹4,999 + GST (₹5,899)" or "Quote on request"
export function priceLabel(price, gst = 18) {
  if (!(Number(price) > 0)) return "Quote on request";
  return Number(gst) > 0 ? `${rs(price)} + ${Number(gst)}% GST (${rs(withGst(price, gst))})` : rs(price);
}

// latest request per service code (open ones win over closed ones)
export function latestByService(requests = []) {
  const out = {};
  for (const r of [...(requests || [])].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))) {
    const cur = out[r.service_code];
    if (!cur || (!OPEN.includes(cur.status) && OPEN.includes(r.status))) out[r.service_code] = r;
  }
  return out;
}

// what the admin is offered to charge: the agreed price + GST, only once and only when done
export function chargeFor(r) {
  if (!r || r.status !== "done" || r.charged_at) return 0;
  return withGst(r.price_inr, r.gst);
}

export function queueSummary(requests = []) {
  const s = { new: 0, in_progress: 0, waiting_on_you: 0, done: 0, cancelled: 0, to_charge: 0 };
  for (const r of requests || []) {
    if (s[r.status] !== undefined) s[r.status] += 1;
    if (r.status === "done" && !r.charged_at && Number(r.price_inr) > 0) s.to_charge += 1;
  }
  return s;
}
