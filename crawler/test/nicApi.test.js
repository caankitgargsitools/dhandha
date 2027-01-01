import { test } from "node:test";
import assert from "node:assert/strict";
import { mapLatest, nicTender, tenderObjects, orgObjects, isListCall, nicRef, nicDetail, withDetails } from "../src/adapters/nicApi.js";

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

// real answer of home/tender-details {workItemId} (probe 121, 22 Dec), shortened
const detail = {
  tenderDetails: { id: "TheyW21SSaWh17V8-BaIQg", tenderId: "2026_HRY_567156_1", tenderRefNo: "202603B3B99F A10F 41CB 9B23 3D8AFD29C1ED596PUH", tenderTitle: "Babain and Ram Saran Majra ...", orgChain: "Haryana Government||Engineer- in- Chief PHED Panchkula||Kaithal Circle||Kurukshetra PHED" },
  tenderOtherInfo: {
    tenderBasicDetails: { tenderType: "Open Tender", publishDate: "22-Dec-2026 06:30 PM" },
    tenderFeeDetails: { tenderFee: "1,000", processingFee: "1,000", totalTenderFee: "2,000" },
    tenderWorkItemDetails: { tenderTitle: "Babain and Ram Saran Majra ...", workDescription: "Augmentation of W/S Scheme Babain and Ram Saran Majra", preQualDetails: "NA", showTenderValue: "true", tenderValue: "9,47,250", productCategory: "Civil Works", bidValidity: 180, periodOfWork: "60", location: "BABAIN   RAM SARAN MAJRA ", pincode: 136118, preBidMeetingDate: "NA" },
    tenderCriticalDates: { publishDate: "22-Dec-2026 06:30 PM", bidSubEndDate: "29-Dec-2026 12:00 PM", bidOpeningDate: "29-Dec-2026 12:00 PM" },
    nitDocuments: [{ id: 1, documentName: "Tendernotice_1.pdf", description: "NITDOC", docSize: 775.0, docCode: "VpJl_l1UZyvi9JU-nNyO-Q" }],
    workItemDocuments: [{ id: 1, documentType: "BOQ", documentName: "BOQ_647432.xls", description: "BOQDOC", docSize: 300.0, docCode: "8P3kAZR1_xrgbgFNyKGviA", zipDocumentName: "work_647432.zip" }],
    emdfeeDetails: { emdAmount: "18,945", emdExemptionAllowed: "Yes" },
  },
};

test("tender details → buyer, full title, money, dates and documents", () => {
  const t = nicDetail(hry, detail);
  assert.equal(t.tender_ref, nicRef("TheyW21SSaWh17V8-BaIQg"));
  assert.equal(t.authority, "Haryana Government");
  assert.equal(t.department, "Engineer- in- Chief PHED Panchkula / Kaithal Circle / Kurukshetra PHED");
  assert.match(t.title, /^Augmentation of W\/S Scheme Babain and Ram Saran Majra \(Ref 202603B3B99F.*2026_HRY_567156_1\)$/);
  assert.equal(t.value_inr, 947250);
  assert.equal(t.emd_inr, 18945);
  assert.equal(t.fee_inr, 2000);
  assert.equal(t.category, "Civil Works");
  assert.equal(t.published_on, "2026-12-22");
  assert.equal(t.prebid_on, null);
  assert.ok(t.due_at.startsWith("2026-12-29T06:30"));
  assert.match(t.summary, /Location: BABAIN RAM SARAN MAJRA 136118/);
  assert.match(t.summary, /EMD exemption allowed: Yes/);
  assert.equal(t.detail, true);
  assert.deepEqual(t.docs.map((d) => d.code), ["VpJl_l1UZyvi9JU-nNyO-Q", "8P3kAZR1_xrgbgFNyKGviA"]);
  assert.equal(t.docs[1].zip, "work_647432.zip");
  assert.equal(nicDetail(hry, {}), null);
  assert.equal(nicDetail(hry, { tenderDetails: { id: "x" }, tenderOtherInfo: { tenderWorkItemDetails: { showTenderValue: "false", tenderValue: "5" } } }), null);
});

test("withDetails: details replace the plain row, failures keep it, known refs are skipped", async () => {
  const calls = [];
  const request = { post: async (url, { data }) => {
    calls.push(data.workItemId);
    if (data.workItemId === "bad") return { ok: () => false, status: () => 500 };
    return { ok: () => true, json: async () => ({ ...detail, tenderDetails: { ...detail.tenderDetails, id: data.workItemId } }) };
  } };
  const rows = [{ tender_ref: "nic:A", title: "a" }, { tender_ref: "nic:bad", title: "b" }, { tender_ref: "nic:K", title: "k" }];
  const out = await withDetails(request, hry, rows, { known: new Set(["nic:K"]), pause: 0 });
  assert.deepEqual(calls, ["A", "bad"]);
  assert.equal(out[0].detail, true);
  assert.equal(out[1].title, "b");
  assert.equal(out[2].title, "k");
});

test("isNicRef spots new-site refs; openNicDetail uses the site's store and router", async () => {
  const { nicId, isNicRef, openNicDetail } = await import("../src/adapters/nicApi.js");
  assert.equal(nicId("nic:Js6o_CAVAfL744sIrf3T2g"), "Js6o_CAVAfL744sIrf3T2g");
  assert.ok(isNicRef("nic:999"));
  assert.ok(!isNicRef("2026_HRY_12345_1"));
  assert.ok(!isNicRef("nic:"));
  assert.ok(!isNicRef(null));
  const store = {}; let pushed = "";
  globalThis.document = { querySelector: () => ({ __vue_app__: { config: { globalProperties: { $commonstore: store, $router: { push: async (p) => { pushed = p; } } } } } }) };
  assert.equal(await openNicDetail("abc"), true);
  delete globalThis.document;
  assert.equal(store.summaryID, "abc");
  assert.equal(store.sourcePath, "");
  assert.equal(pushed, "/TenderInfoDetails");
});

test("staleNicMessage names the portal and NIC's tender id when the title carries it", async () => {
  const { staleNicMessage } = await import("../src/adapters/nicApi.js");
  const m = staleNicMessage({ portal: "Punjab e-Procurement", title: "WTP at Dhuri (Ref BID NO.37, 2026_DLG_181878_1)" });
  assert.match(m, /^Punjab e-Procurement has changed its link/);
  assert.match(m, /tender ID 2026_DLG_181878_1/);
  assert.match(staleNicMessage({}), /search for the tender/);
});
