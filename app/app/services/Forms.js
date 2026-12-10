"use client";
import { useActionState } from "react";
import { requestService, replyService } from "./actions";

export function RequestForm({ code, ready }) {
  const [st, act, pending] = useActionState(requestService, {});
  return (
    <form action={act} className="stack-sm">
      <input type="hidden" name="code" value={code} />
      <div><label htmlFor={`n-${code}`}>Anything we should know? (optional)</label><textarea id={`n-${code}`} name="note" rows={2} placeholder="e.g. products to list, your GeM login status, a bid number" /></div>
      {!ready && <p className="small muted" style={{ margin: 0 }}>Some papers are missing — you can still ask; we will tell you what to add.</p>}
      {st?.error && <p className="error small" role="alert">{st.error}</p>}
      {st?.message && <p className="small" style={{ color: "var(--ok)", margin: 0 }}>{st.message}</p>}
      <div><button className="sm" disabled={pending} aria-busy={pending}>{pending ? "Sending…" : "Request this service"}</button></div>
    </form>
  );
}

export function ReplyForm({ id, waiting }) {
  const [st, act, pending] = useActionState(replyService, {});
  return (
    <form action={act} className="stack-sm">
      <input type="hidden" name="id" value={id} />
      <div><label htmlFor={`r-${id}`}>{waiting ? "Your answer to Dhandha's team" : "Message Dhandha's team"}</label><textarea id={`r-${id}`} name="note" rows={2} /></div>
      {st?.error && <p className="error small" role="alert">{st.error}</p>}
      {st?.message && <p className="small" style={{ color: "var(--ok)", margin: 0 }}>{st.message}</p>}
      <div className="row" style={{ gap: 8 }}>
        <button className="sm" disabled={pending} aria-busy={pending}>Send</button>
        <button className="sm ghost" name="cancel" value="1" disabled={pending} onClick={(e) => { if (!window.confirm("Cancel this request?")) e.preventDefault(); }}>Cancel request</button>
      </div>
    </form>
  );
}
