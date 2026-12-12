import { test } from "node:test";
import assert from "node:assert/strict";
import { mapLatest, nicTender, tenderObjects, orgObjects, isListCall, nicRef } from "../src/adapters/nicApi.js";

const hry = { portal: "Haryana e-Procurement", state: "Haryana", base: "https://etenders.hry.nic.in/nicgep/app" };
const cppp = { portal: "CPPP Central e-Tenders", state: null, base: "https://etenders.gov.in/eprocure/app" };
// real answer of home/get-home-page-active-tenders (probe 112, 12 Dec), shortened
const latest = {
  latestTenders: { latestTendersList: [
    { tenderTitle: "DNIT for the work of Design...", referenceNo: "20261BB14778 2010 485A A6C2 92ACBF26B1EA1269HTC", id: "w7SyCSeqOk47n0bM1YyGvw", closingDate: "28-Dec-2026 05:00 PM", BidOpeningDate: "29-Dec-2026 03:00 PM" },
    { tenderTitle: "DNIT for the work of Design...", referenceNo: "x", id: "w7SyCSeqOk47n0bM1YyGvw", closingDate: "28-Dec-2026 05:00 PM" },
    { tenderTitle: "", id: "abc" },
  ] },
  latestCorregendum: { latestCorregendumList: [{ corrigendumType: "Date", referenceNo: "r", id: "c1" }] },
};

test("latest list → tenders keyed by NIC's id, cut titles cleaned, duplicates and blanks dropped", () => {
  const rows = mapLatest(hry, latest);
  assert.equal(rows.length, 1);
  const t = rows[0];
  assert.equal(t.tender_ref, nicRef("w7SyCSeqOk47n0bM1YyGvw"));
  assert.match(t.title, /^DNIT for the work of Design \(Ref 20261BB14778/);
  assert.ok(!t.title.includes("..."));
  assert.equal(t.authority, "Haryana e-Procurement");
  assert.equal(t.state, "Haryana");
  assert.equal(t.url, "https://etenders.hry.nic.in/#/");
  assert.ok(t.due_at.startsWith("2026-12-28"));
  assert.ok(t.opening_at.startsWith("2026-12-29"));
  assert.deepEqual(mapLatest(hry, {}), []);
});

test("full-list row: buyer from the organisation chain, tender id kept, state guessed for central portals", () => {
  const t = nicTender(cppp, { id: "Q1", title: "Annual audit of accounts", tenderId: "2026_NHAI_123456_1", referenceNo: "NHAI/AUD/2026" }, { org: "National Highways Authority of India||Finance Division" });
  assert.equal(t.authority, "National Highways Authority of India");
  assert.equal(t.department, "Finance Division");
  assert.match(t.title, /Ref NHAI\/AUD\/2026, 2026_NHAI_123456_1/);
  assert.equal(nicTender(cppp, { id: "Q2" }), null);
});

test("tender and organisation arrays are found anywhere in an answer", () => {
  const body = { data: { page: 1, list: [{ id: "a", tenderTitle: "Road work" }, { id: "b", tenderTitle: "Bridge" }] } };
  assert.equal(tenderObjects(body).length, 2);
  assert.equal(tenderObjects({ x: [{ id: 1 }] }).length, 0);
  const orgs = { result: [{ organisationName: "PWD", tenderCount: 12 }, { organisationName: "Irrigation", tenderCount: 3 }] };
  assert.equal(orgObjects(orgs).length, 2);
  assert.equal(orgObjects({ dropdownList: [{ name: "x" }] }).length, 0);
});

test("only the full-list data calls are watched", () => {
  assert.ok(isListCall("https://etenders.gov.in/nggepnic_home_service/rightmenu/tenders-organisation-list"));
  assert.ok(isListCall("https://etenders.gov.in/nggepnic_home_service/rightmenu/tender-list-by-organisation"));
  assert.ok(!isListCall("https://etenders.gov.in/nggepnic_home_service/captcha/generate"));
  assert.ok(!isListCall("https://etenders.gov.in/app.js"));
});
