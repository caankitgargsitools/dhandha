import { getContext } from "@/lib/session";
import PhoneApp from "./PhoneApp";
import WaBot from "./WaBot";

export default async function PhoneAppPage() {
  const { supabase, user, tenant, isAdmin } = await getContext();
  const [{ data: devices }, { data: profile }, { data: me }, { data: s }] = await Promise.all([
    supabase.from("push_subscriptions").select("device, created_at").eq("user_id", user.id).is("revoked_at", null).order("created_at"),
    supabase.from("profiles").select("phone").eq("id", user.id).maybeSingle(),
    supabase.from("wa_bot_members").select("morning, phone").eq("tenant_id", tenant.id).eq("user_id", user.id).maybeSingle(),
    supabase.from("outreach_settings").select("*").eq("tenant_id", tenant.id).maybeSingle(),
  ]);
  const bot = {
    on: !!s?.wa_bot_on,
    ready: !!(s?.wa_connected_at && s?.wa_hook_token && s?.wa_app_secret),
    number: s?.wa_display_number || "",
    phone: me?.phone || "",
    profilePhone: profile?.phone || "",
    morning: !!me?.morning,
  };
  return (
    <div className="stack" style={{ maxWidth: 720 }}>
      <div><h1>Phone app</h1><p className="muted" style={{ margin: 0 }}>Use Dhandha like an app on your phone: its own icon, full screen, and notifications when something needs you.</p></div>
      <PhoneApp devices={devices || []} />
      <WaBot initial={bot} isAdmin={isAdmin} />
    </div>
  );
}
