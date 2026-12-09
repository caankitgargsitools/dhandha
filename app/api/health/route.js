import { anonClient } from "@/lib/supabase/anon";

export const maxDuration = 300;

// Live self-check, woken by the database (private.health_run) with the worker key. Tests the outside services the
// site depends on and reports to private.health_checks. Only names and yes/no go back — never a key's value.
const KEYS = ["GOOGLE_MAPS_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "RESEND_API_KEY", "OUTREACH_FROM_EMAIL", "RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "META_APP_ID", "META_APP_SECRET"];

async function routes(key) {
  if (!key) return { name: "google_routes", ok: false, detail: { error: "GOOGLE_MAPS_API_KEY is not set" } };
  const r = await fetch("https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix", {
    method: "POST",
    headers: { "content-type": "application/json", "X-Goog-Api-Key": key, "X-Goog-FieldMask": "originIndex,destinationIndex,duration,distanceMeters,condition" },
    body: JSON.stringify({ origins: [{ waypoint: { address: "Sector 3, Noida, Uttar Pradesh" } }], destinations: [{ waypoint: { address: "Connaught Place, New Delhi" } }], travelMode: "DRIVE", routingPreference: "TRAFFIC_UNAWARE", regionCode: "IN" }),
    signal: AbortSignal.timeout(15000),
  }).catch((e) => ({ ok: false, status: 0, json: async () => ({ error: { message: e.message } }) }));
  const j = await r.json().catch(() => null);
  const e = Array.isArray(j) ? j[0] : null;
  if (r.ok && e?.duration) return { name: "google_routes", ok: true, detail: { minutes: Math.round(parseInt(e.duration, 10) / 60), km: Math.round((e.distanceMeters || 0) / 1000) } };
  return { name: "google_routes", ok: false, detail: { status: r.status, error: (j?.error?.message || e?.error?.message || JSON.stringify(j)).slice(0, 400), reason: j?.error?.details?.find?.((d) => d.reason)?.reason || null } };
}

// Google Route Optimization is not tested: it accepts only OAuth, never an API key (Google's docs), so a key check
// could only ever fail. Field visits are planned by the free planner in lib/scheduling.js instead.

// Gemini free tier: which model each alias points to, and how fast a tiny JSON answer comes back with each
// "thinking" setting (so simple sorting jobs can skip the slow thinking step without a 400).
async function gemini(key) {
  if (!key) return { name: "gemini", ok: false, detail: { error: "GEMINI_API_KEY is not set" } };
  const out = {};
  for (const alias of [process.env.GEMINI_MODEL || "gemini-flash-latest", process.env.GEMINI_LITE_MODEL || "gemini-flash-lite-latest"]) {
    const info = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${alias}`, { headers: { "x-goog-api-key": key }, signal: AbortSignal.timeout(10000) }).then((r) => r.json()).catch((e) => ({ error: e.message }));
    const row = { model: info.name || null, version: info.version || null, thinking: info.thinking ?? null };
    for (const [label, cfg] of [["default", {}], ["budget0", { thinkingConfig: { thinkingBudget: 0 } }], ["levelLow", { thinkingConfig: { thinkingLevel: "low" } }]]) {
      const t0 = Date.now();
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${alias}:generateContent`, {
        method: "POST", headers: { "content-type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: 'Reply {"ok":true} as JSON.' }] }], generationConfig: { responseMimeType: "application/json", maxOutputTokens: 200, temperature: 0, ...cfg } }),
        signal: AbortSignal.timeout(40000),
      }).catch((e) => ({ ok: false, status: 0, text: async () => e.message }));
      row[label] = `${r.status} in ${Date.now() - t0} ms${r.ok ? "" : `: ${String(await r.text()).replace(/\s+/g, " ").slice(0, 120)}`}`;
    }
    out[alias] = row;
  }
  return { name: "gemini", ok: true, detail: out };
}

export async function POST(request) {
  const key = request.headers.get("x-worker-key") || "";
  if (!key) return new Response("forbidden", { status: 403 });
  const supabase = anonClient();
  const { error } = await supabase.rpc("health_report", { p_key: key, p_results: null });
  if (error) return new Response("forbidden", { status: 403 });
  const results = [
    { name: "env", ok: true, detail: Object.fromEntries(KEYS.map((k) => [k, !!process.env[k]])) },
    await routes(process.env.GOOGLE_MAPS_API_KEY),
    await gemini(process.env.GEMINI_API_KEY),
  ];
  await supabase.rpc("health_report", { p_key: key, p_results: results });
  return Response.json({ ok: true, checks: results.length });
}
