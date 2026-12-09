import Link from "next/link";
import { getContext, fmtDate } from "@/lib/session";
import FormState from "../../FormState";
import SubmitButton from "@/components/SubmitButton";
import { connectIndiamart, pullIndiamartNow, disconnectIndiamart } from "./actions";

// IndiaMART / JustDial / TradeIndia buyer enquiries → Leads (PENDING 40). IndiaMART by its CRM key (pulled every
// hour); JustDial and TradeIndia by their enquiry e-mails through the Email enquiries hook. Free.
export default async function Indiamart() {
  const { supabase, company, isAdmin, role } = await getContext();
  const [{ data: link }, { data: mail }, { data: leads }] = await Promise.all([
    supabase.from("indiamart_links").select("enabled, connected_at, last_pulled_at, last_try_at, last_ok_at, last_error, leads, repeats").eq("company_id", company.id).maybeSingle(),
    supabase.from("email_hooks").select("enabled, last_at").eq("company_id", company.id).maybeSingle(),
    supabase.from("leads").select("id, name, contact_person, phone, city, source, source_detail, created_at")
      .eq("company_id", company.id).or("source.eq.indiamart,source_detail.in.(justdial,tradeindia)").order("created_at", { ascending: false }).limit(15),
  ]);
  const on = !!(link?.enabled && link?.connected_at);
  const label = (l) => ({ justdial: "JustDial", tradeindia: "TradeIndia" })[l.source_detail] || "IndiaMART";
  return (
    <div className="stack">
      <Link href="/app/leads/generate" className="small">Generate leads</Link>
      <div className="page-head"><div><h1>IndiaMART, JustDial & TradeIndia</h1><p>Buyers who ask for your product or service on these portals land in your leads with a phone alert. Each enquiry comes once; a buyer who asks again gets a note on their lead. Free.</p></div></div>
      <div className="grid-2" style={{ alignItems: "start" }}>
        <div className="panel stack-sm">
          <div className="row between"><h3 style={{ margin: 0 }}>IndiaMART</h3><span className={`chip ${on && !link?.last_error ? "ok" : on ? "warn" : "mute"}`}>{on ? (link.last_ok_at ? `On · ${link.leads} lead${link.leads === 1 ? "" : "s"}` : "Connected · first pull on its way") : "Not connected"}</span></div>
          {on && <p className="small muted" style={{ margin: 0 }}>Checked every hour{link.last_ok_at ? ` · last ${fmtDate(link.last_ok_at)}` : ""}{link.repeats ? ` · ${link.repeats} repeat enquir${link.repeats === 1 ? "y" : "ies"} noted on existing leads` : ""}</p>}
          {on && link.last_error && <p className="error small" style={{ margin: 0 }}>{link.last_error}</p>}
          {isAdmin ? (
            <>
              <p className="small muted" style={{ margin: 0 }}>In IndiaMART Seller: <strong>Lead Manager → ⋮ → Import/Export Leads → Push/Pull API → Generate CRM key</strong> (needs an IndiaMART paid plan). Paste it here; it is stored encrypted and never shown again.</p>
              <FormState action={connectIndiamart} submit={on ? "Replace the key" : "Connect IndiaMART"}>
                <input name="key" type="password" autoComplete="off" required placeholder="IndiaMART CRM key" aria-label="IndiaMART CRM key" />
              </FormState>
            </>
          ) : !on && <p className="small">Ask your workspace admin to connect IndiaMART.</p>}
          {on && ["admin", "manager"].includes(role) && (
            <FormState action={pullIndiamartNow} submit="Check for new enquiries now" buttonClass="ghost sm" className="stack-sm"><span className="tiny faint">IndiaMART allows one check every 5 minutes.</span></FormState>
          )}
          {on && isAdmin && <form action={disconnectIndiamart}><SubmitButton className="ghost sm" confirm="Disconnect IndiaMART? New enquiries will stop coming in.">Disconnect IndiaMART</SubmitButton></form>}
        </div>
        <div className="panel stack-sm">
          <div className="row between"><h3 style={{ margin: 0 }}>JustDial & TradeIndia</h3><span className={`chip ${mail?.enabled ? "ok" : "mute"}`}>{mail?.enabled ? "On through Email enquiries" : "Not set up"}</span></div>
          <p className="small muted" style={{ margin: 0 }}>They send each enquiry by e-mail. Set up <Link href="/app/leads/email">Email enquiries</Link> on the Gmail that receives them: Dhandha reads the buyer&apos;s name, phone and need from the mail — the portal itself is never made a lead. IndiaMART enquiry e-mails work the same way when IndiaMART is not connected above.</p>
          <p className="small muted" style={{ margin: 0 }}>Set up Email enquiries before 9 Dec 2026? Press <strong>Create my Gmail script</strong> again and paste the new one, so portal mail outside the Primary tab is read too.</p>
          <p className="tiny faint" style={{ margin: 0 }}>JustDial and TradeIndia leads show as “Directory” in Results by source, with the portal named on each lead.</p>
        </div>
      </div>
      <div className="panel flush table-wrap">
        <div className="panel-head" style={{ padding: "14px 16px 0" }}><h3>Latest portal enquiries</h3></div>
        <table>
          <thead><tr><th>When</th><th>Lead</th><th>Contact</th><th>City</th><th>From</th></tr></thead>
          <tbody>
            {!leads?.length && <tr><td colSpan={5} className="small muted">None yet.</td></tr>}
            {(leads || []).map((l) => <tr key={l.id}><td>{fmtDate(l.created_at)}</td><td><Link href={`/app/leads/${l.id}`}>{l.name}</Link></td><td>{[l.contact_person, l.phone].filter(Boolean).join(" · ") || "—"}</td><td>{l.city || "—"}</td><td>{label(l)}</td></tr>)}
          </tbody>
        </table>
      </div>
    </div>
  );
}
