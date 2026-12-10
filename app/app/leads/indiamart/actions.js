"use server";
import { revalidatePath } from "next/cache";
import { getContext } from "@/lib/session";
import { cleanKey } from "@/lib/indiamart";

// IndiaMART connector: the key goes straight to Supabase Vault (indiamart_connect) and is never shown again.
export async function connectIndiamart(prev, formData) {
  const { supabase, company, isAdmin } = await getContext();
  if (!isAdmin) return { error: "Only the workspace admin can connect IndiaMART." };
  const key = cleanKey(formData.get("key"));
  if (!key) return { error: "That does not look like an IndiaMART CRM key. Copy it again from Lead Manager." };
  const { error } = await supabase.rpc("indiamart_connect", { p_company: company.id, p_key: key });
  if (error) return { error: error.message };
  // first pull straight away (IndiaMART's last 24 hours); later ones every hour
  await supabase.rpc("indiamart_pull_now", { p_company: company.id });
  revalidatePath("/app/leads/indiamart");
  return { message: "IndiaMART connected. The last day's enquiries are being fetched now; new ones come every hour." };
}

export async function pullIndiamartNow() {
  const { supabase, company } = await getContext();
  const { error } = await supabase.rpc("indiamart_pull_now", { p_company: company.id });
  if (error) return { error: error.message };
  revalidatePath("/app/leads/indiamart");
  return { message: "Asked IndiaMART for new enquiries. They appear here in a minute." };
}

export async function disconnectIndiamart() {
  const { supabase, company, isAdmin } = await getContext();
  if (!isAdmin) return;
  await supabase.rpc("indiamart_disconnect", { p_company: company.id });
  revalidatePath("/app/leads/indiamart");
}
