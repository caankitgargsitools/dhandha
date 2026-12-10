"use server";
import { revalidatePath } from "next/cache";
import { getContext } from "@/lib/session";

const CAN = ["admin", "manager", "bid_preparer"];
const plain = (m) => (/already requested/.test(m) ? "You have already asked for this — see its status below." : /not offered/.test(m) ? "This service is not offered right now." : /not allowed/.test(m) ? "Your role cannot ask for services. Ask your workspace admin." : /closed/.test(m) ? "This request is already closed." : m);

// "Request this service": pushes Dhandha's team; nothing is charged now
export async function requestService(prev, fd) {
  const { supabase, company, role } = await getContext();
  if (!CAN.includes(role)) return { error: plain("not allowed") };
  const { error } = await supabase.rpc("service_request_new", { p_company: company.id, p_code: String(fd.get("code") || ""), p_note: String(fd.get("note") || "").slice(0, 2000) });
  if (error) return { error: plain(error.message) };
  revalidatePath("/app/services");
  return { message: "Sent. Dhandha's team will get in touch — you will see the status here." };
}

// reply to Dhandha's team (also moves "waiting on you" back to in progress) or cancel
export async function replyService(prev, fd) {
  const { supabase, role } = await getContext();
  if (!CAN.includes(role)) return { error: plain("not allowed") };
  const cancel = fd.get("cancel") === "1";
  const note = String(fd.get("note") || "").trim();
  if (!cancel && !note) return { error: "Write a reply first." };
  const { error } = await supabase.rpc("service_request_reply", { p_id: String(fd.get("id")), p_note: note.slice(0, 2000), p_cancel: cancel });
  if (error) return { error: plain(error.message) };
  revalidatePath("/app/services");
  return { message: cancel ? "Request cancelled." : "Reply sent." };
}
