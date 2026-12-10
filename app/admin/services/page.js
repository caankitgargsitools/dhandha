import { getAdminContext } from "@/lib/admin";
import { STATUS, OPEN, priceLabel, chargeFor, queueSummary } from "@/lib/services";
import { UpdateForm, ChargeForm, ServiceForm } from "./Forms";

export const metadata = { title: "Services" };

const when = (d) => new Date(d).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" });

// GeM done-for-you services (PENDING 32): the request queue (status, price, notes the customer sees, charge once done)
// and the price list customers see at /app/services.
export default async function AdminServices({ searchParams }) {
  const sp = await searchParams;
  const tab = ["open", "done", "cancelled", "prices"].includes(sp?.t) ? sp.t : "open";
  const { supabase } = await getAdminContext();
  const [{ data: reqs }, { data: catalog }] = await Promise.all([
    supabase.from("service_requests").select("*").order("created_at", { ascending: false }).limit(300),
    supabase.from("service_catalog").select("*").order("sort"),
  ]);
  const all = reqs || [];
  const ids = [...new Set(all.map((r) => r.company_id))];
  const { data: cos } = ids.length ? await supabase.from("companies").select("id, legal_name, city, phone, email").in("id", ids) : { data: [] };
  const co = Object.fromEntries((cos || []).map((c) => [c.id, c]));
  const sum = queueSummary(all);
  const shown = all.filter((r) => (tab === "open" ? OPEN.includes(r.status) : r.status === tab));
  const tabs = [["open", `Open (${sum.new + sum.in_progress + sum.waiting_on_you})`], ["done", `Done (${sum.done}${sum.to_charge ? ` · ${sum.to_charge} to charge` : ""})`], ["cancelled", `Cancelled (${sum.cancelled})`], ["prices", "Services & prices"]];

  return (
    <div className="stack">
      <div className="page-head"><div><h1>Services</h1><p>GeM done-for-you requests from customers. Each change of status or note reaches the customer&apos;s phone. Charge credits once the work is done.</p></div></div>
      <div className="row" style={{ gap: 6 }}>{tabs.map(([k, l]) => <a key={k} href={`?t=${k}`} className={`btn sm ${tab === k ? "" : "ghost"}`}>{l}</a>)}</div>

      {tab === "prices" ? (
        <>
          {(catalog || []).map((s) => (
            <div key={s.code} className="panel stack-sm">
              <div className="row between"><strong>{s.name}</strong><span className="small muted">{priceLabel(s.price_inr, s.gst)}{s.active ? "" : " · switched off"}</span></div>
              <ServiceForm s={s} />
            </div>
          ))}
          <div className="panel stack-sm"><strong>Add a service</strong><ServiceForm isNew /></div>
        </>
      ) : (
        <>
          {!shown.length && <div className="panel small muted">Nothing here.</div>}
          {shown.map((r) => {
            const c = co[r.company_id] || {};
            const due = chargeFor(r);
            return (
              <div key={r.id} className="panel stack-sm">
                <div className="row between" style={{ gap: 8 }}>
                  <span><strong>{r.service_name}</strong> · {c.legal_name || "Company"}{c.city ? `, ${c.city}` : ""}</span>
                  <span><span className={`chip ${STATUS[r.status]?.tone}`}>{STATUS[r.status]?.label}</span> <span className="small muted">{priceLabel(r.price_inr, r.gst)}</span></span>
                </div>
                <div className="tiny faint">Asked {when(r.created_at)}{c.phone ? ` · ${c.phone}` : ""}{c.email ? ` · ${c.email}` : ""}{r.charged_at ? ` · charged ${r.charged_credits} credits on ${when(r.charged_at)}` : ""}</div>
                <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
                  {(r.timeline || []).map((t, k) => <li key={k}><span className="faint">{when(t.at)} · {t.by === "customer" ? "Customer" : "Dhandha"} · {STATUS[t.status]?.label || t.status}:</span> {t.note || ""}{t.price ? ` (price ₹${t.price})` : ""}</li>)}
                </ul>
                {r.status !== "cancelled" && !r.charged_at && <UpdateForm r={r} statuses={STATUS} />}
                {r.status === "done" && !r.charged_at && <ChargeForm id={r.id} amount={due} firm={c.legal_name || "this customer"} />}
              </div>
            );
          })}
        </>
      )}
    </div>
  );
}
