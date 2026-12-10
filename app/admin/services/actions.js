"use server";
import { revalidatePath } from "next/cache";
import { getAdminContext } from "@/lib/admin";

const num = (v) => (v === null || v === undefined || String(v).trim() === "" ? null : Number(v));

// queue: move the status, set the agreed price (quote on request), write a note the customer sees
export async function updateRequest(prev, fd) {
  const { supabase } = await getAdminContext();
  const price = num(fd.get("price"));
  if (price !== null && !(price >= 0)) return { error: "Price must be a number." };
  const { error } = await supabase.rpc("service_request_update", { p_id: String(fd.get("id")), p_status: String(fd.get("status")), p_note: String(fd.get("note") || "").slice(0, 2000), p_price: price, p_assign: null });
  if (error) return { error: error.message };
  revalidatePath("/admin/services");
  return { message: "Saved — the customer has been told." };
}

// once done: charge credits (price + GST by default), only once per request
export async function chargeRequest(prev, fd) {
  const { supabase } = await getAdminContext();
  const amount = num(fd.get("amount"));
  if (!(amount > 0)) return { error: "Type the credits to charge." };
  const { data, error } = await supabase.rpc("service_request_charge", { p_id: String(fd.get("id")), p_amount: amount });
  if (error) return { error: /insufficient/.test(error.message) ? "The customer does not have enough credits. Ask them to top up, then charge." : error.message };
  revalidatePath("/admin/services");
  return { message: `Charged ${amount} credits. Their balance is now ${data}.` };
}

// price list: edit a service or add a new one (switch off instead of deleting)
export async function saveService(prev, fd) {
  const { supabase } = await getAdminContext();
  const code = String(fd.get("code") || "").trim().toLowerCase().replace(/[^a-z0-9_]+/g, "_").slice(0, 40);
  const name = String(fd.get("name") || "").trim().slice(0, 120);
  if (!code || name.length < 3) return { error: "Give the service a code and a name." };
  const row = { code, name, description: String(fd.get("description") || "").trim().slice(0, 1000), price_inr: Math.max(0, Number(fd.get("price_inr")) || 0), gst: Math.min(28, Math.max(0, Number(fd.get("gst")) || 0)), active: fd.get("active") === "on", sort: Number(fd.get("sort")) || 100, updated_at: new Date().toISOString() };
  const { error } = fd.get("new") === "1" ? await supabase.from("service_catalog").insert(row) : await supabase.from("service_catalog").update(row).eq("code", code);
  if (error) return { error: /duplicate/.test(error.message) ? "A service with this code exists." : error.message };
  revalidatePath("/admin/services");
  revalidatePath("/app/services");
  return { message: "Saved." };
}
