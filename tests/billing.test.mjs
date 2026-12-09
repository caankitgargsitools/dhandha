import test from "node:test";
import assert from "node:assert/strict";
import { quote, planQuote, rupeesInWords, yearlyOffered, yearlySaving, freeAllowance, grantMonth, priceField } from "../lib/billing.js";

const MODULES = [
  { code: "platform", monthly_fee_inr: 499, included_credits: 100 },
  { code: "tenders", monthly_fee_inr: 999, included_credits: 300 },
  { code: "leads", monthly_fee_inr: 499, included_credits: 300 },
];

test("GST quote matches SQL rounding", () => {
  assert.deepEqual(quote(1000), { base: 1000, gst: 180, total: 1180 });
  assert.deepEqual(quote(1997), { base: 1997, gst: 359.46, total: 2356.46 });
});

test("plan always includes platform", () => {
  const q = planQuote(MODULES, ["tenders", "leads"]);
  assert.equal(q.base, 1997); assert.equal(q.credits, 700); assert.deepEqual(q.modules, ["platform", "tenders", "leads"]);
  assert.equal(planQuote(MODULES, []).base, 499);
  assert.equal(planQuote(MODULES, [], { suite: true }).total, 2948.82);
});

test("old modules (no new fields) quote exactly as before", () => {
  const q = planQuote(MODULES, ["tenders"]);
  assert.equal(q.base, 1498); assert.equal(q.credits, 400); assert.equal(q.days, 30); assert.equal(q.available, true);
  const s = planQuote(MODULES, [], { suite: true, suiteFee: 2499, suiteCredits: 1500 });
  assert.equal(s.base, 2499); assert.equal(s.credits, 1500); assert.deepEqual(s.modules, ["platform", "tenders", "leads"]);
  assert.equal(yearlyOffered(MODULES), false);
  assert.deepEqual(freeAllowance(MODULES), { credits: 0, modules: [] });
});

test("yearly: module yearly fees and 12 × credits; unavailable when one is missing", () => {
  const mods = [
    { code: "platform", monthly_fee_inr: 499, included_credits: 100, yearly_fee_inr: 4999 },
    { code: "tenders", monthly_fee_inr: 999, included_credits: 300, yearly_fee_inr: 9999 },
    { code: "leads", monthly_fee_inr: 499, included_credits: 300, yearly_fee_inr: null },
  ];
  const q = planQuote(mods, ["tenders"], { period: 365 });
  assert.equal(q.base, 14998); assert.equal(q.credits, 4800); assert.equal(q.days, 365); assert.equal(q.available, true);
  const bad = planQuote(mods, ["leads"], { period: 365 });
  assert.equal(bad.available, false); assert.deepEqual(bad.missing, ["leads"]);
  assert.equal(yearlyOffered(mods), true);
  assert.equal(planQuote(mods, ["leads"]).base, 998); // 30 days unaffected
});

test("yearly suite needs its own price", () => {
  assert.equal(planQuote(MODULES, [], { suite: true, period: 365 }).available, false);
  const s = planQuote(MODULES, [], { suite: true, period: 365, suiteYearlyFee: 24999, suiteCredits: 1500 });
  assert.equal(s.base, 24999); assert.equal(s.credits, 18000); assert.equal(s.available, true);
  assert.equal(yearlyOffered(MODULES, { suiteYearlyFee: 24999 }), true);
  assert.equal(yearlyOffered(MODULES, { suiteYearlyFee: "" }), false);
});

test("free modules are not sold and give a monthly allowance", () => {
  const mods = [
    { code: "platform", monthly_fee_inr: 499, included_credits: 100, is_free: true, free_monthly_credits: 50 },
    { code: "tenders", monthly_fee_inr: 999, included_credits: 300 },
    { code: "leads", monthly_fee_inr: 499, included_credits: 300, is_free: true, free_monthly_credits: 25 },
  ];
  const q = planQuote(mods, ["tenders", "leads"]);
  assert.equal(q.base, 999); assert.equal(q.credits, 300); assert.deepEqual(q.modules, ["tenders"]);
  assert.equal(planQuote(mods, []).available, false); // nothing paid picked
  assert.deepEqual(planQuote(mods, [], { suite: true }).modules, ["tenders"]);
  assert.deepEqual(freeAllowance(mods), { credits: 75, modules: ["platform", "leads"] });
});

test("yearly saving, grant month in India time, price inputs", () => {
  assert.equal(yearlySaving(999, 9999), 17);
  assert.equal(yearlySaving(999, 12000), 0);
  assert.equal(yearlySaving(0, 100), 0);
  assert.equal(grantMonth(new Date("2026-11-30T19:00:00Z")), "2026-12"); // 00:30 IST on 1 Dec
  assert.equal(grantMonth(new Date("2026-11-30T18:00:00Z")), "2026-11");
  assert.deepEqual(priceField(""), { value: null });
  assert.deepEqual(priceField("", { required: true }), { error: true });
  assert.deepEqual(priceField("24,999"), { value: 24999 });
  assert.deepEqual(priceField("-1"), { error: true });
  assert.deepEqual(priceField("abc"), { error: true });
});

test("amount in words, Indian system", () => {
  assert.equal(rupeesInWords(2356.46), "Rupees Two Thousand Three Hundred Fifty Six and Forty Six Paise Only");
  assert.equal(rupeesInWords(1180), "Rupees One Thousand One Hundred Eighty Only");
  assert.equal(rupeesInWords(235646.5), "Rupees Two Lakh Thirty Five Thousand Six Hundred Forty Six and Fifty Paise Only");
  assert.equal(rupeesInWords(123456789), "Rupees Twelve Crore Thirty Four Lakh Fifty Six Thousand Seven Hundred Eighty Nine Only");
  assert.equal(rupeesInWords(0), "Rupees Zero Only");
});
