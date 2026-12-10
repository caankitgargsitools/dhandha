import Link from "next/link";
import { getContext } from "@/lib/session";
import Icon from "@/components/Icon";

// Source new business: tenders, GeM services done for you, and generating leads.
export default async function Source() {
  const { supabase, company } = await getContext();
  // start of tomorrow, India time: a follow-up before it is due
  const ist = new Date(Date.now() + 330 * 60000);
  const tomorrow = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate() + 1) - 330 * 60000).toISOString();
  const [{ data: matches }, { count: leadCount }, { count: due }, { count: svcOpen }] = await Promise.all([
    supabase.from("tender_matches").select("eligible, pending, status, unfit, ai_fit, tenders!inner(due_at)").eq("company_id", company.id).gt("tenders.due_at", new Date().toISOString()),
    supabase.from("leads").select("id", { count: "exact", head: true }).eq("company_id", company.id),
    supabase.from("leads").select("id", { count: "exact", head: true }).eq("company_id", company.id).not("status", "in", "(converted,junk,not_interested)").lt("next_follow_up_at", tomorrow),
    supabase.from("service_requests").select("id", { count: "exact", head: true }).eq("company_id", company.id).in("status", ["new", "in_progress", "waiting_on_you"]),
  ]);
  // same as the Tenders page: matches that no longer fit, or the AI check said are not your work, are hidden unless acted on
  const hidden = (m) => ["new", "skipped"].includes(m.status) && (m.unfit || m.ai_fit === "no");
  const open = (matches || []).filter((m) => m.eligible && !hidden(m) && !["skipped", "lost", "won"].includes(m.status));
  const cards = [
    { href: "/app/tenders", icon: "tender", title: "Tenders", text: "Government tenders from CPPP, GeM and state portals that fit what you do, scored against your Vault, prepared with the assistant.", status: `${open.length} worth bidding${open.some((m) => m.pending) ? ` · ${open.filter((m) => m.pending).length} need answers` : ""}`, ok: open.length > 0 },
    { href: "/app/services", icon: "briefcase", title: "GeM services", text: "Let Dhandha's team do the GeM work: seller registration, catalogue upload, brand approval, vendor assessment, OEM panel and bid help.", status: svcOpen ? `${svcOpen} request${svcOpen === 1 ? "" : "s"} in hand` : "Done for you", ok: true },
    { href: "/app/leads/generate", icon: "leads", title: "Generate leads", text: "Google Maps, Apollo, bought data, tender winners, new companies, Facebook & Instagram, LinkedIn and your own lists — all into one scored list.", status: `${leadCount || 0} leads${due ? ` · ${due} follow-ups due` : ""}`, ok: !due },
  ];
  return (
    <div className="stack">
      <div className="page-head"><div><h1>Source new business</h1><p>Where new work for {company.legal_name} comes from.</p></div></div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(300px, 100%), 1fr))", gap: 14 }}>
        {cards.map((x) => (
          <Link key={x.href} href={x.href} className="panel stack-sm" style={{ color: "inherit", textDecoration: "none" }}>
            <div className="row between" style={{ flexWrap: "nowrap" }}>
              <span className="row" style={{ gap: 8 }}><Icon name={x.icon} size={20} style={{ color: "var(--madder)" }} /><strong style={{ fontSize: 17 }}>{x.title}</strong></span>
              <Icon name="arrow" size={16} />
            </div>
            <p className="small muted" style={{ margin: 0 }}>{x.text}</p>
            <span className={`chip ${x.ok ? "ok" : "warn"}`} style={{ alignSelf: "flex-start" }}>{x.status}</span>
          </Link>
        ))}
      </div>
    </div>
  );
}
