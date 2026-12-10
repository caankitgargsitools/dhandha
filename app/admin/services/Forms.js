"use client";
import { useActionState } from "react";
import { updateRequest, chargeRequest, saveService } from "./actions";

const Msg = ({ st }) => (<>{st?.error && <p className="error small" role="alert">{st.error}</p>}{st?.message && <p className="small" style={{ color: "var(--ok)", margin: 0 }}>{st.message}</p>}</>);

export function UpdateForm({ r, statuses }) {
  const [st, act, pending] = useActionState(updateRequest, {});
  return (
    <form action={act} className="stack-sm">
      <input type="hidden" name="id" value={r.id} />
      <div className="form-grid">
        <div><label htmlFor={`s-${r.id}`}>Status</label><select id={`s-${r.id}`} name="status" defaultValue={r.status}>{Object.entries(statuses).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select></div>
        <div><label htmlFor={`p-${r.id}`}>Price ₹ (before GST)</label><input id={`p-${r.id}`} name="price" type="number" min="0" step="1" defaultValue={r.price_inr} disabled={!!r.charged_at} /></div>
      </div>
      <div><label htmlFor={`n-${r.id}`}>Note to the customer</label><textarea id={`n-${r.id}`} name="note" rows={2} placeholder="What was done, or what you need from them" /></div>
      <Msg st={st} />
      <div><button className="sm" disabled={pending} aria-busy={pending}>Save and tell them</button></div>
    </form>
  );
}

export function ChargeForm({ id, amount, firm }) {
  const [st, act, pending] = useActionState(chargeRequest, {});
  return (
    <form action={act} className="row" style={{ gap: 8, alignItems: "end", flexWrap: "wrap" }} onSubmit={(e) => { const v = e.currentTarget.amount.value; if (!window.confirm(`Charge ${v} credits to ${firm}? This cannot be undone here.`)) e.preventDefault(); }}>
      <input type="hidden" name="id" value={id} />
      <div><label htmlFor={`c-${id}`}>Credits to charge (price + GST)</label><input id={`c-${id}`} name="amount" type="number" min="1" step="1" defaultValue={amount || ""} style={{ width: 140 }} /></div>
      <button className="sm gold" disabled={pending} aria-busy={pending}>Charge credits</button>
      <Msg st={st} />
    </form>
  );
}

export function ServiceForm({ s = {}, isNew }) {
  const [st, act, pending] = useActionState(saveService, {});
  return (
    <form action={act} className="stack-sm">
      {isNew && <input type="hidden" name="new" value="1" />}
      <div className="form-grid">
        <div><label>Code</label><input name="code" defaultValue={s.code || ""} readOnly={!isNew} placeholder="gem_something" /></div>
        <div><label>Name</label><input name="name" defaultValue={s.name || ""} required /></div>
        <div><label>Price ₹ (0 = quote on request)</label><input name="price_inr" type="number" min="0" step="1" defaultValue={s.price_inr ?? 0} /></div>
        <div><label>GST %</label><input name="gst" type="number" min="0" max="28" defaultValue={s.gst ?? 18} /></div>
        <div><label>Order</label><input name="sort" type="number" defaultValue={s.sort ?? 100} /></div>
        <label className="small row" style={{ gap: 6, alignSelf: "end" }}><input type="checkbox" name="active" defaultChecked={isNew ? true : !!s.active} /> Offered to customers</label>
      </div>
      <div><label>Description</label><textarea name="description" rows={2} defaultValue={s.description || ""} /></div>
      <Msg st={st} />
      <div><button className="sm" disabled={pending} aria-busy={pending}>{isNew ? "Add service" : "Save"}</button></div>
    </form>
  );
}
