// Billing helpers with no database or network. SQL (billing_create_order) is the source of truth for
// amounts; these mirror it for display and are unit-tested in tests/billing.test.mjs.

export const TOPUP_PACKS = [500, 1000, 2500, 5000];

export function quote(base, gstRate = 18) {
  const b = Math.round(Number(base) || 0);
  const gst = Math.round(b * gstRate) / 100;
  return { base: b, gst, total: Math.round((b + gst) * 100) / 100 };
}

export const PERIODS = [30, 365];
const isSet = (v) => v != null && v !== "" && Number.isFinite(Number(v));

// Plan price (mirrors SQL billing_create_order): the platform module is always included; the suite has its own price.
// Free modules (is_free) are never sold — no fee, no included credits; they get the monthly free allowance instead.
// period 365: each module's yearly_fee_inr and 12 × its credits (suite: suiteYearlyFee and 12 × suiteCredits);
// `available` is false when a paid module picked (or the suite) has no yearly price.
// With the new fields empty this is exactly the old 30-day quote.
export function planQuote(modules, chosen, { suite = false, suiteFee = 2499, suiteCredits = 1500, suiteYearlyFee = null, period = 30, gstRate = 18 } = {}) {
  const yearly = Number(period) === 365;
  const mult = yearly ? 12 : 1;
  const days = yearly ? 365 : 30;
  const paid = modules.filter((m) => !m.is_free);
  if (suite) {
    const fee = yearly ? suiteYearlyFee : suiteFee;
    const available = isSet(fee) && Number(fee) > 0;
    return { ...quote(available ? fee : 0, gstRate), credits: Number(suiteCredits) * mult, modules: paid.map((m) => m.code), days, available, missing: [] };
  }
  const picked = paid.filter((m) => m.code === "platform" || chosen.includes(m.code));
  const missing = yearly ? picked.filter((m) => !isSet(m.yearly_fee_inr)).map((m) => m.code) : [];
  const base = picked.reduce((s, m) => s + Number((yearly ? m.yearly_fee_inr : m.monthly_fee_inr) || 0), 0);
  return {
    ...quote(base, gstRate), credits: picked.reduce((s, m) => s + Number(m.included_credits || 0) * mult, 0), modules: picked.map((m) => m.code),
    days, available: missing.length === 0 && base > 0, missing,
  };
}

// Show the 365-day choice only when the suite or some paid module has a yearly price.
export function yearlyOffered(modules, { suiteYearlyFee = null } = {}) {
  return (isSet(suiteYearlyFee) && Number(suiteYearlyFee) > 0) || modules.some((m) => !m.is_free && isSet(m.yearly_fee_inr));
}

// A year against twelve 30-day periods, as a whole-number % saved (0 when not cheaper).
export function yearlySaving(monthly, yearly) {
  const m = Number(monthly) * 12, y = Number(yearly);
  if (!(m > 0) || !(y > 0) || y >= m) return 0;
  return Math.round(((m - y) / m) * 100);
}

// Free tier: credits every workspace gets on the 1st (SQL private.free_credits_monthly).
export function freeAllowance(modules) {
  const free = modules.filter((m) => m.is_free && Number(m.free_monthly_credits) > 0);
  return { credits: free.reduce((s, m) => s + Number(m.free_monthly_credits), 0), modules: free.map((m) => m.code) };
}

// The grant month in India time, "YYYY-MM" (one grant per workspace per month).
export function grantMonth(date = new Date()) {
  const ist = new Date(new Date(date).getTime() + 330 * 60000);
  return `${ist.getUTCFullYear()}-${String(ist.getUTCMonth() + 1).padStart(2, "0")}`;
}

// Admin → Pricing inputs: "" → null (not set), else a number ≥ 0 (commas allowed); anything else is an error.
export function priceField(v, { required = false } = {}) {
  const s = String(v ?? "").trim().replace(/,/g, "");
  if (!s) return required ? { error: true } : { value: null };
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0) return { error: true };
  return { value: n };
}

const ONES = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
const two = (n) => (n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10)]}${n % 10 ? " " + ONES[n % 10] : ""}`);
const three = (n) => [n >= 100 ? `${ONES[Math.floor(n / 100)]} Hundred` : "", two(n % 100)].filter(Boolean).join(" ");

// Indian numbering for the invoice: 235646.5 -> "Rupees Two Lakh Thirty Five Thousand Six Hundred Forty Six and Fifty Paise Only"
export function rupeesInWords(amount) {
  const total = Math.round(Number(amount || 0) * 100);
  let r = Math.floor(total / 100);
  const p = total % 100;
  const parts = [];
  for (const [div, name] of [[1e7, "Crore"], [1e5, "Lakh"], [1e3, "Thousand"]]) {
    if (r >= div) { parts.push(`${div === 1e7 ? rupeesInWords(Math.floor(r / div)).replace(/^Rupees | Only$/g, "") : two(Math.floor(r / div))} ${name}`); r %= div; }
  }
  if (r) parts.push(three(r));
  const words = parts.join(" ") || "Zero";
  return `Rupees ${words}${p ? ` and ${two(p)} Paise` : ""} Only`;
}
