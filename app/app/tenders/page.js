import Link from "next/link";
import { changeText, latestByTender } from "@/lib/tenderChanges";
import { getContext, daysLeft, lakh, fmtDate } from "@/lib/session";
import { ScoreRing, Donut } from "@/components/Charts";
import Icon from "@/components/Icon";
import StageButton from "./StageButton";
import { groupDuplicates } from "@/lib/dupes";
import { rescore, muteTenderWord, aiCheckNow, setAiFit } from "./bidActions";
import { muteSuggestions } from "@/lib/matchLearning";
import QuestionCards from "./QuestionCards";
import { openQuestions, mandatoryUnmet } from "@/lib/conditions";
import { prerequisiteList } from "@/lib/prereq";
import { parseFilters, applyFilters, activeCount, facets, STAGES, LEFT, WORK, SORTS, ELIG, KINDS } from "@/lib/tenderFilters";

const TABS = [["open", "Worth bidding"], ["shortlisted", "Shortlisted"], ["all", "All matches"], ["done", "Results"]];
const STATUS_CHIP = { new: ["info", "New"], shortlisted: ["warn", "Shortlisted"], preparing: ["warn", "Preparing bid"], submitted: ["info", "Submitted"], won: ["ok", "Won"], lost: ["bad", "Lost"], skipped: ["mute", "Skipped"] };

export default async function Tenders({ searchParams }) {
  const params = await searchParams;
  const tab = TABS.some(([k]) => k === params?.tab) ? params.tab : "open";
  const { supabase, company, role } = await getContext();
  const { data: all } = await supabase.from("tender_matches")
    .select("id, score, eligible, pending, reasons, status, matched_on, unfit, forced_at, ai_fit, ai_reason, ai_by, tenders(*)").eq("company_id", company.id).order("score", { ascending: false });
  // matches that no longer fit the search are hidden unless someone already acted on them
  const kept = (all || []).filter((m) => m.tenders && !(m.unfit && ["new", "skipped"].includes(m.status)));
  // the AI check hides tenders whose work is not yours (unless someone already acted on them); they can be brought back
  const aiHidden = kept.filter((m) => m.ai_fit === "no" && ["new", "skipped"].includes(m.status));
  const showAiHidden = params?.ai === "hidden";
  const rows = showAiHidden ? aiHidden : kept.filter((m) => !aiHidden.includes(m));
  const { data: pref } = await supabase.from("tender_preferences").select("services, custom_keywords, ai_check, muted").eq("company_id", company.id).maybeSingle();
  // learned from what this firm skips: words whose tenders it always drops
  const learned = muteSuggestions(all || [], pref?.muted || []);
  const noPrefs = !pref || (!(pref.services || []).length && !(pref.custom_keywords || []).length);
  const live = (m) => daysLeft(m.tenders.due_at) >= 0;
  const f = parseFilters(params);
  const nf = activeCount(f);
  // a stage or "closed" filter looks across every tab
  const wide = f.stage.length || f.left === "closed";
  const tabbed = rows.filter((m) =>
    // a tender that misses a mandatory condition stays in the list with a warning; the person decides
    wide ? true
    : tab === "open" ? live(m) && !["skipped", "won", "lost"].includes(m.status)
    : tab === "shortlisted" ? ["shortlisted", "preparing"].includes(m.status)
    : tab === "done" ? ["won", "lost", "submitted"].includes(m.status) : true);
  // the same notice on two portals shows once, with "Also on: …" (brief §3.6)
  const list = groupDuplicates(applyFilters(tabbed.map((m) => ({ ...m, unmet: mandatoryUnmet(m.reasons).length > 0 })), f));
  const fc = facets(rows);
  const byPack = ["construction", "it_services", "ca_audit", "goods_supply"].map((p, i) => ({
    label: { construction: "Construction", it_services: "IT / services", ca_audit: "CA / audit", goods_supply: "Goods supply" }[p],
    value: rows.filter((m) => m.tenders.industry_pack === p).length,
    color: ["var(--madder)", "var(--sky)", "var(--marigold)", "var(--leaf)"][i],
  }));
  const won = rows.filter((m) => m.status === "won").length, lost = rows.filter((m) => m.status === "lost").length;
  const canWrite = role !== "viewer";
  // pre-check state of the open tenders shown: fetching / waiting for a captcha / done
  const openIds = list.filter((m) => live(m) && !m.tenders.prechecked_at).map((m) => m.tenders.id).slice(0, 150);
  const shownIds = list.filter(live).map((m) => m.tenders.id).slice(0, 200);
  const [{ data: facts }, { data: jobs }, { data: recentChanges }] = await Promise.all([
    supabase.from("company_facts").select("key, value").eq("company_id", company.id).eq("period", ""),
    openIds.length ? supabase.from("tender_doc_jobs").select("tender_id, status").in("tender_id", openIds).order("created_at", { ascending: false }) : { data: [] },
    shownIds.length ? supabase.from("tender_changes").select("tender_id, field, old_value, new_value, seen_at").in("tender_id", shownIds)
      .gte("seen_at", new Date(Date.now() - 7 * 864e5).toISOString()).order("seen_at", { ascending: false }).limit(600) : { data: [] },
  ]);
  const changesOf = latestByTender(recentChanges);
  const jobOf = {};
  for (const j of jobs || []) jobOf[j.tender_id] ||= j.status;
  const answers = Object.fromEntries((facts || []).map((f) => [f.key, f.value]));
  const questions = openQuestions(rows.filter((m) => live(m) && !["skipped", "lost"].includes(m.status)), answers);

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Tenders</h1>
          <p>Every tender from GeM, CPPP and state portals that fits {company.legal_name}, scored out of 100 against your Vault.</p>
        </div>
        <div className="row">
          <Link href="/app/tenders/preferences" className="btn ghost">What to look for</Link>
          {pref?.ai_check && canWrite && <form action={aiCheckNow}><button className="ghost">Run AI check now</button></form>}
          <form action={rescore}><button className="gold">Re-score now</button></form>
        </div>
      </div>
      <nav aria-label="Bid tools" className="row small" style={{ gap: 6, marginTop: -6 }}>
        {[["/app/tenders/closing", "Closing soon"], ["/app/tenders/compare", "Compare"], ["/app/tenders/results", "Past results"], ["/app/tenders/rivals", "Rivals"], ["/app/tenders/partners", "Partners"], ["/app/tenders/deposits", "EMD & BGs"], ["/app/tenders/outcomes", "Our results"], ["/app/tenders/calendar", "Calendar"], ["/app/services", "GeM services"]].map(([h, l]) => <Link key={h} href={h} className="btn sm ghost">{l}</Link>)}
      </nav>
      {noPrefs && <div className="notice bad"><Icon name="briefcase" /><span><strong>Tell Dhandha what you do</strong> — pick your industry, sub-industry and services so only relevant tenders reach you. <Link href="/app/tenders/preferences">Choose services</Link></span></div>}
      {canWrite && learned.length > 0 && (
        <div className="notice small" style={{ display: "block" }}>
          <strong>Dhandha learned from your choices:</strong> you never take up tenders matched on these words.
          <div className="row" style={{ gap: 6, marginTop: 6 }}>
            {learned.map((w) => <form key={w.word} action={muteTenderWord}><input type="hidden" name="word" value={w.word} /><button className="sm ghost" title={`${w.dropped} skipped, none taken`}>Stop showing &ldquo;{w.word}&rdquo; ({w.dropped} skipped)</button></form>)}
          </div>
        </div>
      )}
      {questions.length > 0 && <QuestionCards questions={questions} canAnswer={canWrite} />}

      <div className="grid-3">
        <div className="panel ledger"><div className="kpi-label">Worth bidding now</div><div className="kpi">{rows.filter((m) => live(m) && m.eligible && !["skipped"].includes(m.status)).length}</div><div className="faint small">eligible and still open{rows.some((m) => live(m) && m.eligible && m.pending) ? ` · ${rows.filter((m) => live(m) && m.eligible && m.pending).length} need your answers` : ""}</div></div>
        <div className="panel ledger"><div className="kpi-label">Win rate</div><div className="kpi">{won + lost ? Math.round((won / (won + lost)) * 100) : 0}%</div><div className="faint small">{won} won · {lost} lost</div></div>
        <div className="panel row" style={{ flexWrap: "nowrap" }}>
          <Donut parts={byPack} size={96} center={String(rows.length)} />
          <div className="tiny" style={{ display: "grid", gap: 4 }}>
            {byPack.map((p) => <span key={p.label} className="row" style={{ gap: 6 }}><span style={{ width: 9, height: 9, borderRadius: 2, background: p.color }} />{p.label} · {p.value}</span>)}
          </div>
        </div>
      </div>

      {(aiHidden.length > 0 || showAiHidden) && (
        <div className="notice info"><span>{showAiHidden
          ? <>Showing the <strong>{aiHidden.length}</strong> tenders the AI check hid because the work is not yours. Bring back any it got wrong. <Link href="/app/tenders">Back to your tenders</Link></>
          : <>The AI check hid <strong>{aiHidden.length}</strong> tender{aiHidden.length === 1 ? "" : "s"} whose work is not yours. <Link href="/app/tenders?ai=hidden&tab=all">See them</Link></>}</span></div>
      )}
      <div className="row" role="tablist">
        {TABS.map(([k, label]) => (
          <Link key={k} href={`/app/tenders?${new URLSearchParams({ ...Object.fromEntries(Object.entries(params || {}).filter(([x]) => x !== "tab").map(([x, v]) => [x, String(v)])), tab: k })}`} role="tab" aria-selected={tab === k} className={`btn sm ${tab === k ? "" : "ghost"}`}>{label}</Link>
        ))}
      </div>

      <details className="panel" open={nf > 0}>
        <summary className="row between" style={{ cursor: "pointer" }}>
          <strong>Filter and sort {nf ? <span className="chip info">{nf} on</span> : null}</strong>
          <span className="tiny faint">{list.length} tender{list.length === 1 ? "" : "s"} shown</span>
        </summary>
        <form className="stack-sm" style={{ marginTop: 12 }}>
          <input type="hidden" name="tab" value={tab} />
          <div className="form-grid">
            <div><label htmlFor="f-q">Search</label><input id="f-q" name="q" defaultValue={f.q} placeholder="Title, authority or tender no." /></div>
            <div><label htmlFor="f-stage">Stage</label><select id="f-stage" name="stage" defaultValue={f.stage[0] || ""}><option value="">Any</option>{STAGES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
            <div><label htmlFor="f-left">Time left</label><select id="f-left" name="left" defaultValue={f.left}><option value="">Any</option>{LEFT.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
            <div><label htmlFor="f-work">Type of work</label><select id="f-work" name="work" defaultValue={f.work}><option value="">Any</option>{WORK.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
            <div><label htmlFor="f-kind">Kind of notice</label><select id="f-kind" name="kind" defaultValue={f.kind}><option value="">Any</option>{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
            <div><label htmlFor="f-vmin">Value from (₹ lakh)</label><input id="f-vmin" name="vmin" type="number" min={0} step="any" defaultValue={f.vmin ?? ""} /></div>
            <div><label htmlFor="f-vmax">Value up to (₹ lakh)</label><input id="f-vmax" name="vmax" type="number" min={0} step="any" defaultValue={f.vmax ?? ""} /></div>
            <div><label htmlFor="f-elig">Eligibility</label><select id="f-elig" name="elig" defaultValue={f.elig}><option value="">Any</option>{ELIG.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
            <div><label htmlFor="f-cat">Category</label><select id="f-cat" name="cat" defaultValue={f.cat}><option value="">Any</option>{fc.cats.map((c) => <option key={c} value={c}>{c}</option>)}</select></div>
            <div><label htmlFor="f-portal">Portal</label><select id="f-portal" name="portal" defaultValue={f.portal}><option value="">Any</option>{fc.portals.map((c) => <option key={c} value={c}>{c}</option>)}</select></div>
            <div><label htmlFor="f-state">State</label><select id="f-state" name="state" defaultValue={f.state}><option value="">Any</option>{fc.states.map((c) => <option key={c} value={c}>{c}</option>)}</select></div>
            <div><label htmlFor="f-sort">Sort by</label><select id="f-sort" name="sort" defaultValue={f.sort}>{SORTS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
          </div>
          <div className="row" style={{ gap: 8 }}><button className="sm">Apply</button>{nf > 0 && <Link className="btn sm ghost" href={`/app/tenders?tab=${tab}`}>Clear filters</Link>}</div>
        </form>
      </details>

      <div className="panel flush">
        {!list.length && <p className="muted" style={{ padding: 22 }}>{nf ? "No tenders match these filters." : "Nothing here yet."}</p>}
        {list.map((m) => {
          const t = m.tenders, left = daysLeft(t.due_at), [cls, label] = STATUS_CHIP[m.status];
          return (
            <article key={m.id} className="tender">
              <ScoreRing score={m.score} size={56} />
              <div>
                <div className="row" style={{ gap: 8, marginBottom: 4 }}>
                  <span className={`chip ${cls}`}>{label}</span>
                  {m.unfit && <span className="chip mute" title="Kept because someone already acted on it. Skip it to hide it.">No longer matches what you do</span>}
                  {m.ai_fit === "yes" && <span className="chip ok plain" title={m.ai_reason || ""}>{m.ai_by === "you" ? "Kept by you" : "✓ AI: your kind of work"}</span>}
                  {m.ai_fit === "maybe" && <span className="chip warn plain" title={m.ai_reason || ""}>AI unsure{m.ai_reason ? `: ${m.ai_reason}` : ""}</span>}
                  {m.ai_fit === "no" && <span className="chip mute" title={m.ai_reason || ""}>AI: not your work{m.ai_reason ? ` — ${m.ai_reason}` : ""}</span>}
                  {m.ai_fit === "no" && canWrite && <form action={setAiFit} style={{ display: "inline" }}><input type="hidden" name="id" value={m.id} /><input type="hidden" name="fit" value="yes" /><button className="sm ghost" style={{ padding: "2px 8px" }}>Bring back</button></form>}
                  {m.ai_fit !== "no" && m.ai_fit && canWrite && m.status === "new" && <form action={setAiFit} style={{ display: "inline" }}><input type="hidden" name="id" value={m.id} /><input type="hidden" name="fit" value="no" /><button className="sm ghost" style={{ padding: "2px 8px" }} title="Hide it and tell the AI check it was wrong">Not my work</button></form>}
                  {mandatoryUnmet(m.reasons).length ? <span className="chip warn" title={mandatoryUnmet(m.reasons).join("; ")}>{m.forced_at ? "Filing despite a warning" : "⚠ Mandatory condition not met"}</span> : !m.eligible ? <span className="chip mute">Outside your preferences</span> : m.pending ? <Link href={`/app/tenders/${m.id}/assistant`} className="chip warn">Qualifies if you answer {m.pending}</Link> : <span className="chip ok">Qualified</span>}
                  {t.prechecked_at ? <span className="chip ok plain" title="Documents fetched and checked in advance">✓ Pre-checked</span>
                    : ["queued", "running"].includes(jobOf[t.id]) ? <span className="chip info plain">Pre-check: fetching documents…</span>
                    : jobOf[t.id] === "captcha" ? <span className="chip warn plain">Pre-check: waiting for the portal's captcha</span> : null}
                  {changesOf[t.id] && <Link href={`/app/tenders/${m.id}`} className="chip warn plain" title={changesOf[t.id].map(changeText).join("; ")}>Changed: {changeText(changesOf[t.id][0])}</Link>}
                  <span className="tiny faint">{t.portal} · {t.tender_ref}{m.also?.length ? <> · also on {m.also.map((x, i) => <span key={x.id}>{i ? ", " : ""}<Link href={`/app/tenders/${x.id}`}>{x.portal}</Link></span>)}</> : null}</span>
                </div>
                <h4><Link href={`/app/tenders/${m.id}`} style={{ color: "inherit" }}>{t.title}</Link></h4>
                <div className="small muted">{t.authority}{t.district ? `, ${t.district}` : ""} · value {t.value_inr ? lakh(t.value_inr) : "not stated"} · EMD {t.emd_inr ? lakh(t.emd_inr) : "nil"}</div>
                {(() => {
                  const ready = t.prereq ? prerequisiteList({ found: t.prereq, tender: t, unmet: mandatoryUnmet(m.reasons) }).filter((x) => x.key !== "dsc") : [];
                  return ready.length > 0 && (
                    <div className="tiny" style={{ marginTop: 4 }}><span className="faint">Get ready: </span>{ready.slice(0, 4).map((x) => x.label.split(" — ")[0]).join(" · ")}{ready.length > 4 ? ` · +${ready.length - 4} more` : ""}</div>
                  );
                })()}
                {m.matched_on?.length > 0 && (
                  <div className="row tiny" style={{ gap: 6, marginTop: 6 }}>
                    <span className="faint">Matched on:</span>
                    {m.matched_on.map((w) => (
                      <span key={w} className="chip mute" style={{ gap: 4 }}>{w}
                        {canWrite && <form action={muteTenderWord} style={{ display: "inline" }}><input type="hidden" name="word" value={w} /><button className="link" title={`Never match "${w}" again`} aria-label={`Never match ${w} again`} style={{ padding: 0, border: 0, background: "none", color: "inherit", cursor: "pointer", fontSize: 13 }}>×</button></form>}
                      </span>
                    ))}
                  </div>
                )}
                <ul className="reasons">
                  {(m.reasons || []).map((r, i) => (
                    <li key={i}><Icon name={r.ok ? "check" : r.ask ? "alert" : "cross"} size={14} style={{ color: r.ok ? "var(--leaf)" : r.ask ? "var(--marigold)" : "var(--blood)" }} />{r.text}</li>
                  ))}
                </ul>
                {canWrite && left >= 0 && (
                  <div className="row" style={{ marginTop: 12, gap: 8 }}>
                    {m.status !== "shortlisted" && m.status !== "preparing" && (
                      <StageButton id={m.id} status="shortlisted" className="sm gold">Shortlist</StageButton>
                    )}
                    {m.status !== "skipped" && (
                      <StageButton id={m.id} status="skipped" className="sm ghost">Skip</StageButton>
                    )}
                    {m.status === "skipped" && (
                      <StageButton id={m.id} status="new" className="sm ghost">Restore</StageButton>
                    )}
                    <Link className="btn sm ghost" href={`/app/tasks?link_type=tender&link_id=${t.id}&link_label=${encodeURIComponent(t.title.slice(0, 80))}&title=${encodeURIComponent("Prepare bid: " + t.title.slice(0, 120))}`}>Assign to someone</Link>
                    <Link className="btn sm" href={`/app/tenders/${m.id}/assistant`}>Prepare with assistant</Link>
                    <Link className="btn sm ghost" href={`/app/tenders/${m.id}`}>Details</Link>
                  </div>
                )}
              </div>
              <div className="due">
                {left == null ? <span className="tiny faint">Closing date not known</span>
                  : left >= 0 ? (<><span className="tiny faint">Closes in</span><strong className={left <= 5 ? "error" : ""}>{left} day{left === 1 ? "" : "s"}</strong><span className="tiny faint">{fmtDate(t.due_at)}</span></>)
                  : (<><span className="tiny faint">Closed</span><strong>{fmtDate(t.due_at)}</strong></>)}
                {t.prebid_on && left >= 0 && <div className="tiny faint" style={{ marginTop: 6 }}>Pre-bid {fmtDate(t.prebid_on)}</div>}
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}
