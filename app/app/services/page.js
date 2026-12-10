import Link from "next/link";
import { getContext } from "@/lib/session";
import { readiness, priceLabel, latestByService, STATUS, OPEN } from "@/lib/services";
import { RequestForm, ReplyForm } from "./Forms";

export const metadata = { title: "GeM services" };

const when = (d) => new Date(d).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" });

// GeM done-for-you services (PENDING 32): a person from Dhandha does the GeM work — registration, catalogue, brand
// approval, vendor assessment, OEM panel, bid help. Each card checks the Vault for the papers it needs; requests show
// their status and messages here. Charged in credits only once the work is done.
export default async function Services() {
  const { supabase, company, role } = await getContext();
  const [{ data: catalog }, { data: reqs }, { data: docs }, { data: co }] = await Promise.all([
    supabase.from("service_catalog").select("*").eq("active", true).order("sort"),
    supabase.from("service_requests").select("*").eq("company_id", company.id).order("created_at", { ascending: false }).limit(100),
    supabase.from("documents").select("type_code, title, file_name, valid_until, status, archived_at").eq("company_id", company.id).is("archived_at", null).limit(1000),
    supabase.from("companies").select("legal_name, constitution, pan, gstin, registered_address, email, phone, signatory_name, bank_account, bank_ifsc, incorporation_date").eq("id", company.id).maybeSingle(),
  ]);
  const latest = latestByService(reqs || []);
  const canAsk = ["admin", "manager", "bid_preparer"].includes(role);
  const past = (reqs || []).filter((r) => !OPEN.includes(r.status));

  return (
    <div className="stack">
      <div className="page-head"><div><h1>GeM services</h1><p>Let Dhandha&apos;s team do the GeM work for {company.legal_name}. Each service checks your Vault for the papers it needs. You pay only when the work is done — in credits from <Link href="/app/wallet">Credits &amp; plan</Link>.</p></div></div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(340px, 100%), 1fr))", gap: 14 }}>
        {(catalog || []).map((s) => {
          const r = readiness(s.code, { documents: docs || [], company: co || {} });
          const req = latest[s.code];
          const open = req && OPEN.includes(req.status);
          return (
            <div key={s.code} id={s.code} className="panel stack-sm">
              <div className="row between" style={{ gap: 8 }}>
                <strong style={{ fontSize: 17 }}>{s.name}</strong>
                {req && <span className={`chip ${STATUS[req.status]?.tone || "mute"}`}>{STATUS[req.status]?.label}</span>}
              </div>
              <span className="small" style={{ fontWeight: 600 }}>{priceLabel(open ? req.price_inr : s.price_inr, open ? req.gst : s.gst)}</span>
              <p className="small muted" style={{ margin: 0 }}>{s.description}</p>
              {r.items.length > 0 && (
                <details>
                  <summary className="small" style={{ cursor: "pointer" }}>Papers needed — <span className={`chip ${r.ready ? "ok" : "warn"}`}>{r.ready ? "all in your Vault" : `${r.have} of ${r.need} ready`}</span></summary>
                  <ul className="small" style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                    {r.items.map((i, k) => (
                      <li key={k}>{i.ok ? "✓ " : "✗ "}{i.label}{i.optional ? " (if you have it)" : ""}{!i.ok && <> — <span className="muted">{i.why}</span> · <Link href={i.href}>Add</Link></>}</li>
                    ))}
                  </ul>
                </details>
              )}
              {open ? (
                <div className="stack-sm">
                  <div className="small muted">Asked {when(req.created_at)}{req.charged_at ? ` · charged ${req.charged_credits} credits` : ""}</div>
                  <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
                    {(req.timeline || []).filter((t) => t.note || t.price).slice(-6).map((t, k) => (
                      <li key={k}><span className="faint">{when(t.at)} · {t.by === "customer" ? "You" : "Dhandha"}:</span> {t.note}{t.price ? ` Price set: ${priceLabel(t.price, req.gst)}` : ""}</li>
                    ))}
                  </ul>
                  {req.status === "waiting_on_you" && <div className="notice small">Dhandha&apos;s team is waiting for you — answer below.</div>}
                  {canAsk && <ReplyForm id={req.id} waiting={req.status === "waiting_on_you"} />}
                </div>
              ) : canAsk ? (
                <RequestForm code={s.code} ready={r.ready} />
              ) : (
                <p className="small muted" style={{ margin: 0 }}>Ask your workspace admin to request this.</p>
              )}
            </div>
          );
        })}
      </div>
      {!catalog?.length && <div className="panel small muted">No services are offered right now.</div>}
      {past.length > 0 && (
        <div className="panel stack-sm">
          <h2 style={{ margin: 0 }}>Past requests</h2>
          {past.map((r) => (
            <div key={r.id} className="row between small" style={{ gap: 8 }}>
              <span><strong>{r.service_name}</strong> · {when(r.created_at)}</span>
              <span><span className={`chip ${STATUS[r.status]?.tone}`}>{STATUS[r.status]?.label}</span>{r.charged_at ? <span className="faint"> · {r.charged_credits} credits</span> : null}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
