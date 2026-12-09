import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCommand, searchWords, formatReply, formatMorning, helpText, rupees, istWhen, leftText, cleanPhone } from "../lib/waBot.js";

test("commands in English and Hindi", () => {
  assert.equal(parseCommand("Tenders").cmd, "tenders");
  assert.equal(parseCommand("matches!").cmd, "tenders");
  assert.equal(parseCommand("टेंडर").cmd, "tenders");
  assert.equal(parseCommand("टेंडर").hi, true);
  assert.equal(parseCommand(" closing ").cmd, "closing");
  assert.equal(parseCommand("leads").cmd, "leads");
  assert.equal(parseCommand("लीड").cmd, "leads");
  assert.equal(parseCommand("tasks").cmd, "tasks");
  assert.equal(parseCommand("काम").cmd, "tasks");
  assert.equal(parseCommand("help").cmd, "help");
  assert.equal(parseCommand("मदद").cmd, "help");
  assert.equal(parseCommand("Hi").unknown, undefined);
});

test("search and unknown messages", () => {
  assert.deepEqual(parseCommand("search road repair work").words, ["road", "repair"]);
  assert.deepEqual(parseCommand("tender statutory audit").words, ["statutory", "audit"]);
  assert.equal(parseCommand("खोज सड़क निर्माण").cmd, "search");
  assert.deepEqual(parseCommand("खोज सड़क निर्माण").words, ["सड़क", "निर्माण"]);
  assert.equal(parseCommand("search").cmd, "help");
  assert.equal(parseCommand("what is the weather").unknown, true);
  assert.equal(parseCommand("[voice note]").cmd, "help");
  assert.deepEqual(searchWords("road%_; drop table x"), ["road", "drop", "table"]);
  assert.equal(searchWords("a b c d e f g h i j k").length, 0);
});

test("money, dates, time left, phones", () => {
  assert.equal(rupees(1250000), "₹12.5 lakh");
  assert.equal(rupees(32000000), "₹3.2 crore");
  assert.equal(rupees(25000), "₹25,000");
  assert.equal(rupees(null), "");
  assert.equal(istWhen("2026-12-12T09:30:00Z"), "12 Dec, 3:00 pm");
  const now = new Date("2026-12-09T00:00:00Z");
  assert.equal(leftText("2026-12-09T05:00:00Z", now), "5 hours left");
  assert.equal(leftText("2026-12-14T00:00:00Z", now), "5 days left");
  assert.equal(leftText("2026-12-08T00:00:00Z", now), "closed");
  assert.equal(cleanPhone("+91 98765 43210"), "9876543210");
  assert.equal(cleanPhone("09876543210"), "9876543210");
  assert.equal(cleanPhone("12345"), null);
});

test("tender replies with links", () => {
  const now = new Date("2026-12-09T00:00:00Z");
  const data = { app_url: "https://x.app/", total: 7, tenders: [{ id: "m1", title: "Statutory audit of the corporation", authority: "Gujarat Water Board", due_at: "2026-12-12T09:30:00Z", value_inr: 1250000 }] };
  const r = formatReply({ cmd: "tenders" }, data, now);
  assert.match(r, /New matching tenders\* \(7\)/);
  assert.match(r, /Closes 12 Dec, 3:00 pm \(3 days left\) · ₹12\.5 lakh/);
  assert.match(r, /https:\/\/x\.app\/app\/tenders\/m1/);
  assert.match(r, /and 6 more/);
  assert.match(formatReply({ cmd: "tenders", hi: true }, { tenders: [] }), /कोई नया/);
  assert.match(formatReply({ cmd: "tenders" }, { open: [{ id: "m2", title: "Open one" }] }), /Best open matches/);
  assert.match(formatReply({ cmd: "closing" }, {}), /No shortlisted/);
  assert.match(formatReply({ cmd: "search", words: ["road"] }, { tenders: [] }), /"road"/);
});

test("leads, tasks, help and length", () => {
  const now = new Date("2026-12-09T12:00:00Z");
  const l = formatReply({ cmd: "leads" }, { leads: [{ id: "l1", name: "Ravi Traders", contact_person: "Ravi", phone: "9876543210", city: "Surat", source: "google_maps" }] }, now);
  assert.match(l, /\*Ravi\* — Ravi Traders/);
  assert.match(l, /\+91 9876543210 · Surat · google maps/);
  const k = formatReply({ cmd: "tasks" }, { tasks: [{ title: "Call bank", due_at: "2026-12-09T04:00:00Z" }] }, now);
  assert.match(k, /Call bank — 9 Dec, 9:30 am \(overdue\)/);
  assert.match(formatReply({ cmd: "help" }, { name: "Neha Gupta" }), /Namaste Neha!/);
  assert.match(helpText({ unknown: true }), /did not get that/);
  const long = { tenders: Array.from({ length: 60 }, (_, i) => ({ id: `m${i}`, title: "x".repeat(200) })) };
  assert.ok(formatReply({ cmd: "tenders" }, long).length <= 3900);
});

test("morning summary", () => {
  const m = formatMorning({ name: "Ankit Garg", tenders: [{ id: "a", title: "Audit" }], tenders_total: 1, tasks: [], closing: [], leads_total: 2 });
  assert.match(m, /Good morning Ankit/);
  assert.match(m, /Audit/);
  assert.match(m, /New leads yesterday and today: 2/);
  assert.match(m, /24 hours/);
  assert.match(formatMorning({}), /No new matching tenders/);
});
