import Link from "next/link";
import { getAdminContext } from "@/lib/admin";
import SideNav, { MenuButton } from "@/components/SideNav";
import Icon from "@/components/Icon";
import { signOut } from "../login/actions";
import CaptchaDesk from "./CaptchaDesk";

export const metadata = { title: "Dhandha Admin" };

export default async function AdminLayout({ children }) {
  const { user, supabase } = await getAdminContext();
  const [{ data: open }, { count: newTax }, { count: newLessons }, { count: newSvc }] = await Promise.all([
    supabase.from("tickets").select("id").in("status", ["open", "in_progress"]),
    supabase.from("taxonomy_custom").select("id", { count: "exact", head: true }).eq("status", "pending"),
    supabase.from("voice_lessons").select("id", { count: "exact", head: true }).is("tenant_id", null).eq("status", "proposed"),
    supabase.from("service_requests").select("id", { count: "exact", head: true }).eq("status", "new"),
  ]);
  const sections = [
    { items: [{ href: "/admin", label: "Overview", icon: "home" }, { href: "/admin/learning", label: "What Dhandha has learned", icon: "sparkle" }, { href: "/admin/eligibility", label: "Eligibility to learn", icon: "facts" }] },
    { title: "Customers", items: [
      { href: "/admin/tenants", label: "Workspaces", icon: "building" },
      { href: "/admin/tickets", label: "Ticket queue", icon: "ticket", tag: open?.length ? String(open.length) : undefined },
      { href: "/admin/services", label: "Services", icon: "briefcase", tag: newSvc ? String(newSvc) : undefined },
    ] },
    { title: "Platform", items: [
      { href: "/admin/crawler", label: "Crawler", icon: "tender" },
      { href: "/admin/captcha", label: "Captcha session", icon: "shield" },
      { href: "/admin/mca", label: "New companies", icon: "building" },
      { href: "/admin/data", label: "Data marketplace", icon: "people" },
      { href: "/admin/taxonomy", label: "Industries & services", icon: "briefcase", tag: newTax ? String(newTax) : undefined },
      { href: "/admin/formats", label: "Format catalogue", icon: "log" },
      { href: "/admin/ai", label: "AI engines", icon: "sparkle" },
      { href: "/admin/voice", label: "Dhandha AI lessons", icon: "sparkle", tag: newLessons ? String(newLessons) : undefined },
      { href: "/admin/pricing", label: "Pricing", icon: "rupee" },
      { href: "/admin/billing", label: "Billing", icon: "wallet" },
      { href: "/admin/outreach", label: "Outreach", icon: "mail" },
      { href: "/admin/audit", label: "Audit log", icon: "log" },
    ] },
    { title: "", items: [{ href: "/app", label: "Back to my workspace", icon: "arrow" }] },
  ];
  return (
    <div className="shell">
      <SideNav sections={sections} admin foot={<>Platform admin<br />Signed in as {user.email}</>} />
      <div className="main">
        <header className="topbar">
          <div className="row"><span className="chip info plain">Admin panel</span><span className="small muted">Changes here affect every customer.</span></div>
          <div className="row">
            <div className="user-pill">
              <span className="small muted">{user.email}</span>
              <form action={signOut}><button className="ghost sm" aria-label="Sign out" style={{ borderRadius: 99, padding: 6 }}><Icon name="logout" size={16} /></button></form>
            </div>
            <MenuButton />
          </div>
        </header>
        {children}
      </div>
      <CaptchaDesk />
    </div>
  );
}
