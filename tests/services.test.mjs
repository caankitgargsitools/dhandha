import test from "node:test";
import assert from "node:assert/strict";
import { NEEDS, readiness, liveDocs, priceLabel, withGst, latestByService, chargeFor, queueSummary } from "../lib/services.js";

const NOW = "2026-12-09T10:00:00Z";
const company = { legal_name: "Garg & Co", constitution: "Partnership", pan: "AAAFG1234A", gstin: "24AAAFG1234A1Z5", registered_address: "Ahmedabad", email: "a@b.in", phone: "98", signatory_name: "Ankit", bank_account: "123", bank_ifsc: "SBIN0000001" };
const docs = [
  { type_code: "REG-PAN", title: "PAN" },
  { type_code: "REG-GST", title: "GST" },
  { type_code: "REG-INC", title: "Deed" },
  { type_code: "BANK-CHEQUE", title: "Cheque", valid_until: "2026-01-01" }, // expired
  { type_code: "FIN-ITR", title: "ITR old", archived_at: "2026-10-01" }, // archived
  { type_code: "OTHER", title: "Trademark certificate - ACME" },
];

test("readiness marks fields and documents, expired and archived count as missing", () => {
  const r = readiness("gem_registration", { documents: docs, company }, NOW);
  const by = Object.fromEntries(r.items.map((i) => [i.label, i]));
  assert.equal(by["PAN card"].ok, true);
  assert.equal(by["Cancelled cheque"].ok, false);
  assert.equal(by["Cancelled cheque"].why, "expired");
  assert.equal(by["Latest ITR (turnover on the seller profile)"].why, "not in the Vault");
  assert.match(by["Cancelled cheque"].href, /type=BANK-CHEQUE#add$/);
  assert.equal(by["GSTIN"].ok, true);
  assert.equal(r.ready, false);
  assert.equal(r.missing.length, 2);
  assert.ok(!r.missing.some((m) => m.optional)); // Udyam optional, not counted
  assert.equal(r.need, NEEDS.gem_registration.filter((n) => !n.optional).length);
});

test("title patterns pick the right 'Other' document; missing company field links to the profile", () => {
  const r = readiness("gem_brand", { documents: docs, company: { ...company, gstin: "" } }, NOW);
  assert.equal(r.items.find((i) => /Trademark/.test(i.label)).ok, true);
  const g = r.items.find((i) => i.key === "gstin");
  assert.equal(g.ok, false);
  assert.equal(g.href, "/app/vault/profile");
  const b = readiness("gem_bid_help", { documents: [], company: {} }, NOW);
  assert.equal(b.pct, 0);
  assert.equal(readiness("nope", {}).ready, true);
  assert.equal(liveDocs(docs, NOW).length, 4);
});

test("prices, latest request and charge", () => {
  assert.equal(priceLabel(0), "Quote on request");
  assert.equal(withGst(4999, 18), 5899);
  assert.equal(priceLabel(4999, 18), "₹4,999 + 18% GST (₹5,899)");
  assert.equal(priceLabel(1000, 0), "₹1,000");
  const reqs = [
    { id: 1, service_code: "gem_va", status: "done", created_at: "2026-11-01" },
    { id: 2, service_code: "gem_va", status: "in_progress", created_at: "2026-10-01" },
    { id: 3, service_code: "gem_registration", status: "cancelled", created_at: "2026-12-01" },
  ];
  const l = latestByService(reqs);
  assert.equal(l.gem_va.id, 2);
  assert.equal(l.gem_registration.id, 3);
  assert.equal(chargeFor({ status: "done", price_inr: 4999, gst: 18 }), 5899);
  assert.equal(chargeFor({ status: "done", price_inr: 4999, gst: 18, charged_at: "x" }), 0);
  assert.equal(chargeFor({ status: "in_progress", price_inr: 4999 }), 0);
  const s = queueSummary([...reqs, { status: "done", price_inr: 100 }]);
  assert.equal(s.done, 2);
  assert.equal(s.to_charge, 1);
});
