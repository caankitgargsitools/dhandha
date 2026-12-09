import { anonClient } from "@/lib/supabase/anon";
import { pullWindow, pullUrl, readResponse, mapEnquiries } from "@/lib/indiamart";

export const maxDuration = 120;

// IndiaMART enquiries → leads (PENDING 40). Woken hourly by pg_cron (private.indiamart_kick) or "Pull now", with the
// worker key. For each connected company not tried in the last 5 minutes (IndiaMART's limit per key): ask the pull API
// for enquiries since the last pull, map them (lib/indiamart.js) and hand them to SQL, which files each one once.
export async function POST(request) {
  const key = request.headers.get("x-worker-key") || "";
  if (!key) return new Response("forbidden", { status: 403 });
  const body = await request.json().catch(() => ({}));
  const db = anonClient();
  const { data: due, error } = await db.rpc("indiamart_claim", { p_key: key, p_company: body.company || null });
  if (error) return new Response(/bad worker key/.test(error.message) ? "forbidden" : "error", { status: /bad worker key/.test(error.message) ? 403 : 500 });
  let added = 0;
  for (const c of due || []) {
    const win = pullWindow(c.last_pulled_at);
    const report = (items, err) => db.rpc("indiamart_report", { p_key: key, p_company: c.company_id, p_items: items, p_until: win.end, p_error: err || null });
    try {
      const res = await fetch(pullUrl(c.key, win.start, win.end), { headers: { accept: "application/json" }, signal: AbortSignal.timeout(30000), cache: "no-store" });
      const json = await res.json().catch(() => null);
      const r = readResponse(json || (res.status === 429 ? { CODE: 429 } : null));
      if (r.error) { await report([], r.error); continue; }
      const { data } = await report(mapEnquiries(r.rows));
      added += Number(data?.added || 0);
    } catch (e) {
      // one company failing (IndiaMART slow, a time-out) must not stop the others; the window stays for next time
      console.error("indiamart", c.company_id, e?.message);
      await report([], "Could not reach IndiaMART — will try again next hour.").catch(() => {});
    }
  }
  return Response.json({ companies: (due || []).length, added });
}
