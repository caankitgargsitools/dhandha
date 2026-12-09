import { getAdminContext } from "@/lib/admin";
import FormState from "@/app/app/FormState";
import { freeAllowance, yearlySaving } from "@/lib/billing";
import { savePrice, saveModule, saveSuite } from "../actions";

const val = (v) => (v == null ? "" : v);

export default async function AdminPricing() {
  const { supabase } = await getAdminContext();
  const [{ data: modules }, { data: prices }, { data: s }] = await Promise.all([
    supabase.from("modules").select("*").order("sort"),
    supabase.from("price_book").select("*").order("module_code"),
    supabase.from("billing_settings").select("suite_fee_inr, suite_credits, suite_yearly_fee_inr").eq("id", 1).maybeSingle(),
  ]);
  const free = freeAllowance(modules || []);
  const separately = (modules || []).filter((m) => !m.is_free).reduce((t, m) => t + Number(m.monthly_fee_inr), 0);
  return (
    <div className="stack">
      <div className="page-head"><div><h1>Pricing</h1><p>Changes apply immediately to every customer. Fees exclude GST; 1 credit = ₹1. A plan is prepaid for 30 days, or 365 days where a yearly fee is set.</p></div></div>

      <div className="panel">
        <h3>Full suite</h3>
        <p className="small muted" style={{ marginTop: 0 }}>All paid modules together. Bought separately they cost ₹{separately.toLocaleString("en-IN")} for 30 days.</p>
        <FormState action={saveSuite} submit="Save" className="row">
          <div style={{ width: 150 }}><label htmlFor="suite_fee">Fee ₹ / 30 days</label><input id="suite_fee" name="suite_fee" defaultValue={val(s?.suite_fee_inr ?? 2499)} inputMode="decimal" /></div>
          <div style={{ width: 150 }}><label htmlFor="suite_credits">Credits / 30 days</label><input id="suite_credits" name="suite_credits" defaultValue={val(s?.suite_credits ?? 1500)} inputMode="decimal" /></div>
          <div style={{ width: 150 }}><label htmlFor="suite_yearly">Fee ₹ / 365 days</label><input id="suite_yearly" name="suite_yearly" defaultValue={val(s?.suite_yearly_fee_inr)} inputMode="decimal" placeholder="No yearly option" /></div>
        </FormState>
        <p className="tiny faint" style={{ marginBottom: 0 }}>A yearly plan adds 12 × the credits.{s?.suite_yearly_fee_inr ? ` Saves ${yearlySaving(s.suite_fee_inr, s.suite_yearly_fee_inr)}% against 12 months.` : ""}</p>
      </div>

      <div className="panel">
        <h3>Module fees</h3>
        <p className="small muted" style={{ marginTop: 0 }}>
          Leave the yearly fee empty for 30-day only. A free module is not sold: every workspace gets its free credits on the 1st of each month
          {free.credits ? ` (now ${free.credits.toLocaleString("en-IN")} credits a month).` : "."}
        </p>
        <div className="stack-sm">
          {(modules || []).map((m) => (
            <FormState key={m.code} action={saveModule} submit="Save" className="row">
              <input type="hidden" name="code" value={m.code} />
              <strong style={{ width: 160 }}>{m.name}</strong>
              <div style={{ width: 130 }}><label>Fee ₹ / 30 days</label><input name="fee" defaultValue={m.monthly_fee_inr} inputMode="decimal" /></div>
              <div style={{ width: 130 }}><label>Credits included</label><input name="credits" defaultValue={m.included_credits} inputMode="decimal" /></div>
              <div style={{ width: 130 }}><label>Fee ₹ / 365 days</label><input name="yearly" defaultValue={val(m.yearly_fee_inr)} inputMode="decimal" placeholder="No yearly" /></div>
              <label className="row small" style={{ gap: 6, width: 80 }}><input type="checkbox" name="free" defaultChecked={!!m.is_free} style={{ width: "auto" }} /> Free</label>
              <div style={{ width: 130 }}><label>Free credits / month</label><input name="free_credits" defaultValue={Number(m.free_monthly_credits || 0)} inputMode="decimal" /></div>
            </FormState>
          ))}
        </div>
      </div>

      <div className="panel">
        <h3>Pay-as-you-go rates</h3>
        <div className="stack-sm">
          {(prices || []).map((p) => (
            <FormState key={p.action_code} action={savePrice} submit="Save" className="row">
              <input type="hidden" name="action_code" value={p.action_code} />
              <div style={{ flex: 1, minWidth: 220 }}><strong>{p.name}</strong><div className="tiny faint">{p.module_code} · per {p.unit}</div></div>
              <div style={{ width: 130 }}><label>Credits</label><input name="credits" defaultValue={p.credits} inputMode="decimal" /></div>
            </FormState>
          ))}
        </div>
      </div>
    </div>
  );
}
