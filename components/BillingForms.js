"use client";
import { useState } from "react";
import PayButton from "./PayButton";
import { quote, planQuote, yearlyOffered, yearlySaving, PERIODS, TOPUP_PACKS } from "@/lib/billing";

const rs = (n) => `₹${Number(n).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

export function TopUp({ gstRate, minTopup, disabled }) {
  const [amount, setAmount] = useState(1000);
  const q = quote(amount, gstRate);
  const ok = amount >= minTopup && amount <= 500000;
  return (
    <div className="stack-sm">
      <div className="row" style={{ gap: 8 }}>
        {TOPUP_PACKS.map((p) => <button key={p} type="button" className={`sm ${amount === p ? "" : "ghost"}`} onClick={() => setAmount(p)}>{p.toLocaleString("en-IN")} credits</button>)}
      </div>
      <div><label htmlFor="topup">Or enter credits (1 credit = ₹1)</label>
        <input id="topup" inputMode="numeric" value={amount || ""} onChange={(e) => setAmount(Math.round(Number(e.target.value.replace(/\D/g, "")) || 0))} style={{ maxWidth: 200 }} /></div>
      <div className="small">{rs(q.base)} + {gstRate}% GST {rs(q.gst)} = <strong>{rs(q.total)}</strong></div>
      {!ok && <p className="tiny faint" style={{ margin: 0 }}>Between {rs(minTopup)} and ₹5,00,000.</p>}
      <PayButton label={`Pay ${rs(q.total)}`} disabled={disabled || !ok} getOrder={() => ({ kind: "topup", amount })} />
    </div>
  );
}

export function PlanPicker({ modules, active, gstRate, suiteFee, suiteCredits, suiteYearlyFee = null, disabled }) {
  const paid = modules.filter((m) => !m.is_free);
  const [chosen, setChosen] = useState(paid.filter((m) => m.code !== "platform" && active.includes(m.code)).map((m) => m.code));
  const [suite, setSuite] = useState(false);
  const [period, setPeriod] = useState(30);
  const yearly = period === 365;
  const opts = { suite, suiteFee, suiteCredits, suiteYearlyFee, period, gstRate };
  const q = planQuote(modules, chosen, opts);
  const toggle = (c) => setChosen((x) => (x.includes(c) ? x.filter((y) => y !== c) : [...x, c]));
  const all = planQuote(modules, paid.map((m) => m.code), { gstRate, period });
  const suiteNow = yearly ? suiteYearlyFee : suiteFee;
  const suiteOk = suiteNow != null && suiteNow !== "" && Number(suiteNow) > 0;
  const mult = yearly ? 12 : 1;
  return (
    <div className="stack-sm">
      {yearlyOffered(modules, { suiteYearlyFee }) && (
        <div className="row" style={{ gap: 8 }} role="group" aria-label="Plan length">
          {PERIODS.map((d) => <button key={d} type="button" className={`sm ${period === d ? "" : "ghost"}`} aria-pressed={period === d} onClick={() => setPeriod(d)}>{d === 365 ? "365 days" : "30 days"}</button>)}
        </div>
      )}
      {suiteOk && (
        <label className="row small" style={{ gap: 8, fontWeight: 700 }}>
          <input type="checkbox" checked={suite} onChange={(e) => setSuite(e.target.checked)} style={{ width: "auto" }} />
          Full suite: all modules and {(Number(suiteCredits) * mult).toLocaleString("en-IN")} credits for {rs(suiteNow)}
          {all.available && <span className="faint">(₹{all.base.toLocaleString("en-IN")} separately)</span>}
        </label>
      )}
      {(!suite || !suiteOk) && paid.map((m) => {
        const fee = yearly ? m.yearly_fee_inr : m.monthly_fee_inr;
        const has = fee != null && fee !== "";
        return (
          <label key={m.code} className="row small" style={{ gap: 8 }}>
            <input type="checkbox" checked={m.code === "platform" || chosen.includes(m.code)} disabled={m.code === "platform" || !has} onChange={() => toggle(m.code)} style={{ width: "auto" }} />
            <span><strong>{m.name}</strong> {has ? `${rs(fee)} · ${(Number(m.included_credits) * mult).toLocaleString("en-IN")} credits` : "30 days only"}
              {m.code === "platform" ? " (always included)" : ""}
              {yearly && has && yearlySaving(m.monthly_fee_inr, fee) > 0 && <span className="faint"> · saves {yearlySaving(m.monthly_fee_inr, fee)}%</span>}</span>
          </label>
        );
      })}
      {q.available ? (
        <div className="small">{q.days} days: {rs(q.base)} + {gstRate}% GST {rs(q.gst)} = <strong>{rs(q.total)}</strong>, with {q.credits.toLocaleString("en-IN")} credits added.</div>
      ) : (
        <div className="small muted">{q.missing.length ? "Some of these modules are sold for 30 days only — untick them or choose 30 days." : "Pick at least one module."}</div>
      )}
      <PayButton label={`Pay ${rs(q.total)}`} disabled={disabled || !q.available} getOrder={() => ({ kind: "plan", modules: chosen, suite: suite && suiteOk, period })} />
      <p className="tiny faint" style={{ margin: 0 }}>Paying again before the period ends adds {q.days} more days.</p>
    </div>
  );
}
