import { test } from "node:test";
import assert from "node:assert/strict";
import { parseFrom, isAutomated, phoneIn, bodyText, companyFromDomain, leadFromEmail, appsScript, portalOf, labelledFields, portalSubject } from "../lib/emailLead.js";

test("sender name and address", () => {
  assert.deepEqual(parseFrom('"Ravi Kumar" <Ravi@Acme.in>'), { name: "Ravi Kumar", email: "ravi@acme.in" });
  assert.deepEqual(parseFrom("ravi@acme.in"), { name: "", email: "ravi@acme.in" });
  assert.equal(parseFrom("not an email").email, "");
});

test("automatic mail is skipped", () => {
  assert.equal(isAutomated({ email: "no-reply@bank.com", subject: "Statement" }), "automatic sender");
  assert.equal(isAutomated({ email: "a@b.com", subject: "Out of office: back Monday" }), "automatic reply");
  assert.equal(isAutomated({ email: "a@b.com", subject: "Hi", headers: { "List-Unsubscribe": "<mailto:x>" } }), "mailing list");
  assert.equal(isAutomated({ email: "me@myfirm.in", subject: "Hi" }, ["myfirm.in"]), "your own domain");
  assert.equal(isAutomated({ email: "ravi@acme.in", subject: "Need GST audit quote" }), "");
});

test("phone numbers in Indian formats", () => {
  assert.equal(phoneIn("Call me on +91 98765 43210 today"), "9876543210");
  assert.equal(phoneIn("Mob: 09876543210"), "9876543210");
  assert.equal(phoneIn("919876543210"), "9876543210");
  assert.equal(phoneIn("Order 123456789012 and PIN 110001"), "");
});

test("quoted replies are cut and company comes from a business domain", () => {
  assert.equal(bodyText("Please quote.\n\nOn Mon, 1 Jan 2026 at 10:00, X <x@y.in> wrote:\n> old"), "Please quote.");
  assert.equal(companyFromDomain("acme-infra.co.in"), "Acme Infra");
  assert.equal(companyFromDomain("gmail.com"), "");
});

test("lead row from an email", () => {
  const r = leadFromEmail({ from: "Ravi Kumar <ravi@acme-infra.co.in>", subject: "Statutory audit for FY 25-26", text: "Hello, please share your fee. 98765-43210", message_id: "m1" });
  assert.equal(r.row.name, "Acme Infra");
  assert.equal(r.row.contact_person, "Ravi Kumar");
  assert.equal(r.row.phone, "9876543210");
  assert.equal(r.row.website, "https://acme-infra.co.in");
  assert.match(r.row.notes, /^Email enquiry: Statutory audit/);
  const g = leadFromEmail({ from: "Sita <sita@gmail.com>", subject: "Hi", text: "" });
  assert.equal(g.row.name, "Sita");
  assert.equal(g.row.website, null);
  assert.equal(leadFromEmail({ from: "noreply@x.com", subject: "x" }).skip, "automatic sender");
});

test("apps script carries the address and key as strings", () => {
  const s = appsScript({ url: "https://d.app/api/email/lead/abc", key: 'k"1' });
  assert.ok(s.includes('var URL = "https://d.app/api/email/lead/abc";'));
  assert.ok(s.includes('var KEY = "k\\"1";'));
  assert.ok(s.includes("everyMinutes(5)"));
});

test("portal enquiry mail: the buyer, not the portal, becomes the lead", () => {
  assert.equal(portalOf("buyleads@indiamart.com").code, "indiamart");
  assert.equal(portalOf("enquiry@mail.justdial.com").code, "justdial");
  assert.equal(portalOf("ravi@acme.in"), null);
  assert.deepEqual(portalSubject("Enquiry for GST Audit Services from Ravi Kumar"), { need: "GST Audit Services", name: "Ravi Kumar" });
  assert.deepEqual(portalSubject("Ravi Kumar is looking for Tally accountant"), { name: "Ravi Kumar", need: "Tally accountant" });
  const f = labelledFields("Name: Ravi Kumar\nMobile: +91-98765 43210\nCity: Jaipur\nRequirement: Audit for 3 years\nEmail: ravi@acme.in");
  assert.equal(f.name, "Ravi Kumar");
  assert.equal(f.city, "Jaipur");
  assert.deepEqual(f.need, ["Requirement: Audit for 3 years"]);

  const jd = leadFromEmail({ from: "JD Enquiry <noreply@justdial.com>", subject: "Enquiry for Chartered Accountants from Sunita Sharma",
    text: "Dear Business Owner,\nYou have a new enquiry.\nCaller Name: Sunita Sharma\nCaller Number: 09812345678\nArea: Malviya Nagar\nSearched For: Chartered Accountants\n\nCall 8888888888 for JD support",
    message_id: "m1", headers: { "List-Unsubscribe": "<mailto:x>" } });
  assert.equal(jd.portal, "justdial");
  assert.equal(jd.row.contact_person, "Sunita Sharma");
  assert.equal(jd.row.phone, "9812345678");
  assert.equal(jd.row.email, null);
  assert.equal(jd.row.city, "Malviya Nagar");
  assert.match(jd.row.notes, /^JustDial enquiry: Chartered Accountants/);

  const ti = leadFromEmail({ from: "TradeIndia <inquiry@tradeindia.com>", subject: "Inquiry for Steel Pipes from Mohan",
    text: "Buyer Name: Mohan Lal\nCompany Name: Lal Traders\nEmail ID: mohan@laltraders.in\nMessage: Need 200 pipes", headers: { "Reply-To": "Mohan Lal <mohan@laltraders.in>" } });
  assert.equal(ti.portal, "tradeindia");
  assert.equal(ti.row.name, "Lal Traders");
  assert.equal(ti.row.email, "mohan@laltraders.in");
  assert.equal(ti.row.contact_person, "Mohan Lal");

  assert.match(leadFromEmail({ from: "IndiaMART <news@indiamart.com>", subject: "Grow your business this Diwali", text: "Upgrade your plan today!" }).skip, /without a buyer/);
  // a promotion with the portal's helpline in it is not a lead
  assert.match(leadFromEmail({ from: "JustDial <offers@justdial.com>", subject: "Get 3x more calls this Diwali", text: "Upgrade now. Call 08888888888 for JD support" }).skip, /without a buyer/);
  assert.match(leadFromEmail({ from: "IndiaMART <news@indiamart.com>", subject: "Your plan expires soon", text: "Renew today: 096-9696-9696" }).skip, /without a buyer/);
});
