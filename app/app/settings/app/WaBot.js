"use client";
import { useState } from "react";
import Link from "next/link";
import { saveWaBotMe, setWaBot } from "./actions";

// Dhandha on WhatsApp (PENDING 29): the team asks the workspace's own WhatsApp number for tenders, bids closing,
// leads and tasks. The admin turns it on; each person saves their own mobile number and the morning summary choice.
export default function WaBot({ initial, isAdmin }) {
  const [on, setOn] = useState(initial.on);
  const [phone, setPhone] = useState(initial.phone);
  const [morning, setMorning] = useState(initial.morning);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState("");

  async function toggle() {
    setBusy("toggle"); setMsg("");
    const r = await setWaBot({ on: !on });
    setBusy("");
    if (r.error) return setMsg(r.error);
    setOn(r.on); setMsg(r.on ? "Dhandha on WhatsApp is on for your team." : "Dhandha on WhatsApp is off. Team messages go to the inbox again.");
  }

  async function save(e) {
    e.preventDefault();
    setBusy("save"); setMsg("");
    const r = await saveWaBotMe({ phone, morning });
    setBusy("");
    if (r.error) return setMsg(r.error);
    setPhone(r.phone || ""); setMorning(!!r.morning);
    setMsg(r.phone ? "Saved." : "Saved — no number, so Dhandha will not answer you on WhatsApp.");
  }

  return (
    <div className="panel stack-sm">
      <h3 style={{ margin: 0 }}>3. Dhandha on WhatsApp</h3>
      <p className="small muted" style={{ margin: 0 }}>
        Message your workspace's WhatsApp number{initial.number ? <> (<strong>{initial.number}</strong>)</> : null} from your own mobile and Dhandha answers. Free — no credits.
      </p>
      <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
        <li><strong>tenders</strong> (टेंडर) — today's new matching tenders, top 5 with closing date and link</li>
        <li><strong>closing</strong> — your bids closing in 7 days</li>
        <li><strong>search road repair</strong> (खोज …) — open matching tenders with these words</li>
        <li><strong>leads</strong> (लीड) — new leads today</li>
        <li><strong>tasks</strong> (काम) — your tasks due today</li>
        <li><strong>help</strong> (मदद) — the list</li>
      </ul>

      {!initial.ready && <p className="small" style={{ margin: 0 }}><span className="chip warn">Needs the WhatsApp inbox</span> Connect your WhatsApp number and switch on "Receive replies" first: <Link href="/app/outreach/settings">Outreach → Sender settings</Link>.</p>}

      <div className="row" style={{ gap: 8, alignItems: "center" }}>
        {on ? <span className="chip ok">On for this workspace</span> : <span className="chip mute">Off for this workspace</span>}
        {isAdmin ? <button className="ghost sm" aria-busy={busy === "toggle"} disabled={!!busy} onClick={toggle}>{busy === "toggle" ? "Saving…" : on ? "Turn off" : "Turn on"}</button>
          : !on && <span className="tiny faint">The workspace admin can turn it on.</span>}
      </div>

      <form onSubmit={save} className="stack-sm">
        <label className="small">Your WhatsApp mobile number
          <input type="tel" inputMode="tel" placeholder={initial.profilePhone || "98765 43210"} value={phone} onChange={(e) => setPhone(e.target.value)} style={{ maxWidth: 240 }} />
        </label>
        <span className="tiny faint">Messages from this number are read as your commands, not as a new lead.</span>
        <label className="row small" style={{ gap: 8 }}>
          <input type="checkbox" checked={morning} onChange={(e) => setMorning(e.target.checked)} style={{ width: "auto" }} />
          Send me the morning matches on WhatsApp at 9:10 am
        </label>
        <p className="tiny faint" style={{ margin: 0 }}>
          WhatsApp lets a business message you only within 24 hours of your last message to it. So the morning summary comes only if you wrote to the number in the last 24 hours (send "hi" in the evening to get it next morning). Otherwise you get the usual phone notification at 9.
        </p>
        <div><button type="submit" className="sm" aria-busy={busy === "save"} disabled={!!busy}>{busy === "save" ? "Saving…" : "Save"}</button></div>
      </form>
      {msg && <p className="small" style={{ margin: 0 }}>{msg}</p>}
    </div>
  );
}
