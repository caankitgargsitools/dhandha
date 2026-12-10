import { test } from "node:test";
import assert from "node:assert/strict";
import { imTime, imParse, pullWindow, pullUrl, readResponse, mobile10, mapEnquiry, mapEnquiries, cleanKey } from "../lib/indiamart.js";

test("IndiaMART times are India time", () => {
  assert.equal(imTime("2026-12-09T08:35:00Z"), "09-Dec-2026 14:05:00");
  assert.equal(imParse("2026-12-09 14:05:00"), "2026-12-09T08:35:00.000Z");
  assert.equal(imParse("bad"), null);
});

test("pull window: since the last pull with overlap, first time a day, never over 7 days", () => {
  const now = new Date("2026-12-09T10:00:00Z");
  const w = pullWindow("2026-12-09T09:00:00Z", now);
  assert.equal(w.start, "2026-12-09T08:50:00.000Z");
  assert.equal(w.end, now.toISOString());
  assert.equal(pullWindow(null, now).start, "2026-12-08T10:00:00.000Z");
  const old = pullWindow("2026-11-01T00:00:00Z", now);
  assert.ok(new Date(old.end) - new Date(old.start) < 7 * 24 * 3600 * 1000);
  const url = pullUrl("KEY123", w.start, w.end);
  assert.match(url, /^https:\/\/mapi\.indiamart\.com\/wservce\/crm\/crmListing\/v2\/\?glusr_crm_key=KEY123&start_time=09-Dec-2026\+14%3A20%3A00&end_time=09-Dec-2026\+15%3A30%3A00$/);
});

test("answers: rows, none, wait, bad key", () => {
  assert.deepEqual(readResponse({ CODE: 200, STATUS: "SUCCESS", RESPONSE: [{ UNIQUE_QUERY_ID: "1" }] }).rows.length, 1);
  assert.ok(readResponse({ CODE: 204, STATUS: "SUCCESS", MESSAGE: "There are no leads in the given time duration" }).empty);
  assert.ok(readResponse({ CODE: 429, MESSAGE: "It is advised to hit this API once in every 5 minutes" }).wait);
  assert.ok(readResponse({ CODE: 401, MESSAGE: "Invalid key" }).badKey);
  assert.ok(readResponse(null).error);
});

test("mobile numbers", () => {
  assert.equal(mobile10("+91-9876543210"), "9876543210");
  assert.equal(mobile10("09876543210"), "9876543210");
  assert.equal(mobile10(""), "");
  assert.equal(mobile10("+1-415-555-0100"), "+1-415-555-0100");
});

test("an enquiry becomes a lead row", () => {
  const m = mapEnquiry({
    UNIQUE_QUERY_ID: "2756439921", QUERY_TYPE: "W", QUERY_TIME: "2026-12-09 11:20:05", SENDER_NAME: "Ravi Kumar",
    SENDER_MOBILE: "+91-9876543210", SENDER_EMAIL: "Ravi@Acme.in", SENDER_COMPANY: "Acme Infra Pvt Ltd", SENDER_CITY: "Gurugram",
    SENDER_STATE: "Haryana", SENDER_PINCODE: "122001", SENDER_ADDRESS: "Sector 44", QUERY_PRODUCT_NAME: "GST Audit Services",
    QUERY_MESSAGE: "I want to get GST audit done.<br>Turnover 5 crore", QUERY_MCAT_NAME: "Audit Services",
  });
  assert.equal(m.query_id, "2756439921");
  assert.equal(m.when, "2026-12-09T05:50:05.000Z");
  assert.equal(m.row.name, "Acme Infra Pvt Ltd");
  assert.equal(m.row.contact_person, "Ravi Kumar");
  assert.equal(m.row.phone, "9876543210");
  assert.equal(m.row.email, "ravi@acme.in");
  assert.equal(m.row.city, "Gurugram");
  assert.equal(m.row.address, "Sector 44 122001");
  assert.match(m.row.notes, /^IndiaMART enquiry: GST Audit Services\n\nDirect enquiry · ID 2756439921\n\nI want to get GST audit done. Turnover 5 crore/);
  assert.equal(mapEnquiry({ SENDER_NAME: "x" }), null);
  const p = mapEnquiry({ UNIQUE_QUERY_ID: "9", QUERY_TYPE: "P", SENDER_MOBILE: "9812345678", CALL_DURATION: "42" });
  assert.equal(p.row.name, "9812345678");
  assert.match(p.row.notes, /Call to your IndiaMART number/);
  assert.match(p.row.notes, /Call lasted 42 s/);
});

test("repeats in one answer are dropped; keys are checked", () => {
  assert.equal(mapEnquiries([{ UNIQUE_QUERY_ID: "1", SENDER_NAME: "A" }, { UNIQUE_QUERY_ID: "1", SENDER_NAME: "A" }, {}]).length, 1);
  assert.equal(cleanKey("  mRyzEb5q4n3HTvav4XGO7lqKp1HMnDA=  "), "mRyzEb5q4n3HTvav4XGO7lqKp1HMnDA=");
  assert.equal(cleanKey("short"), null);
  assert.equal(cleanKey("has spaces in the middle of it ok"), null);
});
