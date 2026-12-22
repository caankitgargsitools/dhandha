-- 99 · NIC tender details (22 Dec 2026). NIC's new site gives each tender's details free (home/tender-details:
-- buyer, full title, value, EMD, fee, location). The crawler sends them with detail = true.
-- (1) ingest_tenders: a detail row fills the buyer, department, fee, category, location and summary of a tender that
--     still shows the portal as its buyer; that first fill (full title in place of the list's cut one) is not logged
--     as a corrigendum. Other rows behave as before.
-- (2) nic_unenriched(key, portal, limit): open NIC tenders of a portal still without a buyer, soonest closing first.
create or replace function public.ingest_tenders(p_key text, p_source text, p_rows jsonb)
 returns jsonb language plpgsql security definer set search_path to '' as $function$
declare
  v_key uuid; r jsonb; v_old public.tenders; v_id uuid; v_hash text;
  n_in int := 0; n_new int := 0; n_chg int := 0; n_match int := 0; c record; v_run bigint;
  v_due timestamptz; v_open timestamptz; v_val numeric; v_emd numeric; v_status text; v_first boolean;
begin
  select id into v_key from private.ingest_keys where key_hash = encode(extensions.digest(coalesce(p_key, ''), 'sha256'), 'hex') and revoked_at is null;
  if v_key is null and not private.outreach_key_ok(p_key) then raise exception 'invalid ingest key'; end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 500 then raise exception 'send an array of at most 500 tenders'; end if;
  perform 1 from private.ingest_keys where id = v_key and coalesce(last_used_at, '-infinity') < now() - interval '5 minutes' for update skip locked;
  if found then update private.ingest_keys set last_used_at = now() where id = v_key; end if;
  insert into public.crawl_runs (source) values (left(coalesce(p_source, 'unknown'), 80)) returning id into v_run;

  for r in select * from jsonb_array_elements(p_rows) loop
    n_in := n_in + 1;
    if coalesce(r->>'portal', '') = '' or coalesce(r->>'tender_ref', '') = '' or coalesce(r->>'title', '') = '' or coalesce(r->>'authority', '') = '' then continue; end if;
    v_hash := md5(concat_ws('|', r->>'title', r->>'value_inr', r->>'emd_inr', r->>'due_at', r->>'opening_at', r->>'status'));
    v_due := nullif(r->>'due_at', '')::timestamptz; v_open := nullif(r->>'opening_at', '')::timestamptz;
    v_val := nullif(r->>'value_inr', '')::numeric; v_emd := nullif(r->>'emd_inr', '')::numeric; v_status := nullif(r->>'status', '');
    select * into v_old from public.tenders where portal = r->>'portal' and tender_ref = r->>'tender_ref';
    if v_old.id is null then
      insert into public.tenders (portal, tender_ref, title, authority, department, state, district, category, industry_pack,
        value_inr, emd_inr, fee_inr, published_on, prebid_on, due_at, opening_at, url, summary, source_hash, status)
      values (r->>'portal', r->>'tender_ref', left(r->>'title', 600), left(r->>'authority', 300), r->>'department', r->>'state', r->>'district',
        r->>'category', nullif(r->>'industry_pack', ''), v_val, v_emd, nullif(r->>'fee_inr', '')::numeric,
        nullif(r->>'published_on', '')::date, nullif(r->>'prebid_on', '')::date, v_due, v_open,
        r->>'url', r->>'summary', v_hash, coalesce(v_status, 'live'))
      returning id into v_id;
      n_new := n_new + 1;
    else
      v_id := v_old.id;
      -- the first detail row for a tender listed without its buyer (NIC latest list)
      v_first := coalesce((r->>'detail')::boolean, false) and v_old.authority = v_old.portal;
      if v_old.source_hash is distinct from v_hash then
        if v_due is not null and v_old.due_at is not null and v_old.due_at <> v_due then
          insert into public.tender_changes (tender_id, field, old_value, new_value) values (v_id, 'due_at', v_old.due_at::text, v_due::text); end if;
        if v_open is not null and v_old.opening_at is not null and v_old.opening_at <> v_open then
          insert into public.tender_changes (tender_id, field, old_value, new_value) values (v_id, 'opening_at', v_old.opening_at::text, v_open::text); end if;
        if v_val is not null and v_old.value_inr is not null and v_old.value_inr <> v_val then
          insert into public.tender_changes (tender_id, field, old_value, new_value) values (v_id, 'value_inr', v_old.value_inr::text, v_val::text); end if;
        if v_emd is not null and v_old.emd_inr is not null and v_old.emd_inr <> v_emd then
          insert into public.tender_changes (tender_id, field, old_value, new_value) values (v_id, 'emd_inr', v_old.emd_inr::text, v_emd::text); end if;
        if v_status is not null and v_status <> v_old.status then
          insert into public.tender_changes (tender_id, field, old_value, new_value) values (v_id, 'status', v_old.status, v_status); end if;
        if not v_first and lower(regexp_replace(left(r->>'title', 600), '\W', '', 'g')) <> lower(regexp_replace(v_old.title, '\W', '', 'g')) then
          insert into public.tender_changes (tender_id, field, old_value, new_value) values (v_id, 'title', v_old.title, left(r->>'title', 600)); end if;
        update public.tenders set title = left(r->>'title', 600), value_inr = coalesce(v_val, value_inr),
          emd_inr = coalesce(v_emd, emd_inr), due_at = coalesce(v_due, due_at),
          opening_at = coalesce(v_open, opening_at), prebid_on = coalesce(nullif(r->>'prebid_on', '')::date, prebid_on),
          status = coalesce(v_status, status), url = coalesce(r->>'url', url), source_hash = v_hash, last_seen_at = now(),
          authority = case when v_first then left(r->>'authority', 300) else authority end,
          department = case when v_first then coalesce(r->>'department', department) else department end,
          fee_inr = coalesce(fee_inr, nullif(r->>'fee_inr', '')::numeric),
          category = coalesce(category, nullif(r->>'category', '')),
          district = coalesce(district, nullif(r->>'district', '')),
          state = coalesce(state, nullif(r->>'state', '')),
          published_on = coalesce(published_on, nullif(r->>'published_on', '')::date),
          industry_pack = case when v_first then coalesce(nullif(r->>'industry_pack', ''), industry_pack) else industry_pack end,
          summary = case when v_first or summary is null then coalesce(r->>'summary', summary) else summary end
        where id = v_id;
        n_chg := n_chg + 1;
      else
        update public.tenders set last_seen_at = now() where id = v_id;
        continue;
      end if;
    end if;
    for c in select p.company_id from public.tender_preferences p loop
      if public.tender_fits(v_id, c.company_id) then
        perform public.upsert_match(v_id, c.company_id); n_match := n_match + 1;
      else
        update public.tender_matches set unfit = true, matched_on = '{}' where company_id = c.company_id and tender_id = v_id and not unfit;
      end if;
    end loop;
  end loop;
  update public.crawl_runs set received = n_in, inserted = n_new, changed = n_chg, matched = n_match where id = v_run;
  return jsonb_build_object('received', n_in, 'inserted', n_new, 'changed', n_chg, 'matched', n_match);
end $function$;

create or replace function public.nic_unenriched(p_key text, p_portal text, p_limit int default 30)
 returns table(tender_ref text) language plpgsql stable security definer set search_path to '' as $function$
begin
  if not exists (select 1 from private.ingest_keys where key_hash = encode(extensions.digest(coalesce(p_key, ''), 'sha256'), 'hex') and revoked_at is null)
    then raise exception 'invalid ingest key'; end if;
  return query select t.tender_ref from public.tenders t
    where t.portal = p_portal and t.tender_ref like 'nic:%' and t.authority = t.portal and t.due_at > now()
    order by t.due_at limit least(greatest(coalesce(p_limit, 30), 0), 200);
end $function$;
revoke all on function public.nic_unenriched(text, text, int) from public;
grant execute on function public.nic_unenriched(text, text, int) to anon, authenticated, service_role;
