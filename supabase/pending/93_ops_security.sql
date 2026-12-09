-- 93 · Operations and security fixes (9 Dec 2026). Additive only: grants, a policy, flags, two function bodies,
-- demo_seed rows and a status change on stale jobs. Nothing is deleted.

-- (1) SECURITY DEFINER functions that only signed-in people call (pages under /app and /admin, server actions with the
-- user's session) are no longer executable by the anonymous role. Signed-in users keep access (explicit grant).
-- Kept for anon (checked against the code, 9 Dec): every function taking a worker / crawler / ingest key (p_key —
-- crawler/src, voice/server.py, pg_net worker routes on the anon client), and the public token pages and webhooks:
-- booking_view, book_by_token, calendar_rows, feed_rows, invoice_view, quote_view, quote_respond, review_click,
-- referral_view, referral_submit, site_view, web_widget_view, web_widget_lead_form, outreach_unsubscribe,
-- email_lead, email_hook_domains, google_ads_lead, meta_webhook, razorpay_webhook, wa_hook_verify, wa_webhook,
-- mcp_call, mcp_tick, invite_info, confirm_invited_signup, password_reset_request / _check / _apply, push_public_key.
do $$
declare f text;
begin
  foreach f in array array[
    'public.ai_check_now(uuid)',
    'public.answer_captcha(uuid, text)',
    'public.answer_doc_captcha(uuid, text)',
    'public.answer_session_captcha(text, text)',
    'public.apollo_key(uuid)',
    'public.autopilot_run_now(uuid)',
    'public.broadcast_preview(uuid, jsonb)',
    'public.broadcast_send(uuid, text, text, text, jsonb)',
    'public.captcha_session_start(text[])',
    'public.disconnect_apollo(uuid)',
    'public.format_catalog_index()',
    'public.format_catalog_set(uuid, text, text, text, text[])',
    'public.format_catalog_used(uuid[])',
    'public.format_harvest_admin(integer, boolean)',
    'public.google_ads_hook_new(uuid)',
    'public.indiamart_connect(uuid, text)',
    'public.indiamart_disconnect(uuid)',
    'public.indiamart_pull_now(uuid)',
    'public.lead_routing_save(uuid, boolean, text, uuid[], jsonb)',
    'public.learning_stats()',
    'public.mark_doc_job(uuid, text, jsonb)',
    'public.portal_sessions_view()',
    'public.push_init_keys(text, text)',
    'public.push_test()',
    'public.quote_save(uuid, uuid, jsonb)',
    'public.quote_send(uuid)',
    'public.referral_link(uuid)',
    'public.request_tender_docs(uuid)',
    'public.review_taxonomy(uuid, text, text, text[])',
    'public.set_ai_fit(uuid, text)',
    'public.set_apollo_key(uuid, text)',
    'public.set_tender_conditions(uuid, jsonb)',
    'public.skip_captcha(uuid)',
    'public.voice_calls_for_learning(uuid, integer)',
    'public.voice_lesson_admin_save(uuid, text, text, text, text)',
    'public.voice_lesson_save(uuid, uuid, uuid, text, text, text, text, text, uuid, integer)',
    'public.voice_lesson_set(uuid, text)',
    'public.voice_session_start(uuid, integer, uuid)',
    'public.wa_inbox_setup(uuid, text, text, text, text)',
    'public.wa_reply(uuid, text, text, text)',
    'public.wa_thread_set(uuid, text, uuid)',
    'public.winback_save(uuid, boolean, integer, integer, uuid)'
  ] loop
    execute format('revoke execute on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated, service_role', f);
  end loop;
end $$;

-- (2) Tables with RLS on and no policy are server-only (read and written by SECURITY DEFINER functions / cron).
-- demo_seed is the exception: Admin → Go-live counts its rows as the signed-in platform admin, which RLS hid
-- (the checklist always said "Demo data removed"). Platform admins may now read it.
drop policy if exists demo_seed_platform_read on public.demo_seed;
create policy demo_seed_platform_read on public.demo_seed for select to authenticated using (public.is_platform_admin());

-- (3) Seed support tickets from 4–6 Oct (demo tenants, demo users, the seed's created_at fraction .552485) were not
-- registered, so the go-live clean-up would have missed them.
insert into public.demo_seed (table_name, row_id)
select 'tickets', t.id::text from public.tickets t
where t.id in ('68b380e6-c208-44c2-908a-61d51b7514b9', '873f12de-88d1-41dc-845b-07d630dd4b37', 'dd6c0260-f988-40be-ab19-bde8b9acf1aa',
               '86f49e09-4b77-4ada-baff-dc55034ab057', '495fd1ee-50a9-4a2e-9e2f-24e51d1f4a6f')
  and not exists (select 1 from public.demo_seed d where d.table_name = 'tickets' and d.row_id = t.id::text);

-- (4) Jobs queued more than 6 hours ago are never handed out (doc_job_claim); mark them failed so they stop
-- blocking a new fetch of the same tender. Status change only.
update public.tender_doc_jobs set status = 'failed', error = 'expired: never claimed', updated_at = now()
where status = 'queued' and created_at < now() - interval '6 hours';

-- (5) GePNIC prefetch switch: NIC portals now ask for a captcha before their lists. Until the fetcher is rebuilt,
-- automatic jobs are queued only for GeM. Set 'gepnic_prefetch' to 'on' to bring the NIC portals back.
insert into private.app_config (key, value, updated_at) values ('gepnic_prefetch', 'off', now())
on conflict (key) do nothing;

create or replace function private.gepnic_prefetch_on() returns boolean language sql stable security definer set search_path to '' as $$
  select coalesce((select value from private.app_config where key = 'gepnic_prefetch'), 'on') <> 'off';
$$;

create or replace function private.queue_prefetch(p_match uuid)
 returns void language plpgsql security definer set search_path to '' as $function$
declare m public.tender_matches; t public.tenders;
begin
  select * into m from public.tender_matches where id = p_match;
  if m.id is null or coalesce(m.unfit, false) or m.ai_fit = 'no' or m.status not in ('new', 'shortlisted', 'preparing') then return; end if;
  select * into t from public.tenders where id = m.tender_id;
  if t.id is null or t.status <> 'live' or t.due_at < now() + interval '2 days' or t.prechecked_at is not null then return; end if;
  if t.portal in ('SBI e-Procurement', 'IREPS', 'CPPP', 'HSVP e-Tender', 'Gujarat nProcure', 'Karnataka KPPP', 'AP eProcurement', 'Telangana eProcurement', 'Bihar eProc', 'NTPC Tenders', 'SAIL Tenders', 'World Bank') or t.state ilike 'Abroad:%' then return; end if; -- GeM included from 3 Dec (no captcha; NIC portals were down)
  -- 9 Dec: NIC (GePNIC) portals ask for a captcha before their lists; only GeM while app_config gepnic_prefetch = 'off'
  if t.portal <> 'GeM' and not private.gepnic_prefetch_on() then return; end if;
  if exists (select 1 from public.tender_files f where f.tender_id = t.id and f.file_name ~* '\.pdf$') then return; end if;
  -- one job at a time per tender; a failed one (e.g. nobody typed the captcha) may go again after an hour
  if exists (select 1 from public.tender_doc_jobs j where j.tender_id = t.id and (j.status in ('queued','running','captcha','fetched','collected') or (j.status = 'failed' and j.updated_at > now() - interval '1 hour'))) then return; end if;
  if (select count(*) from public.tender_doc_jobs j where j.company_id = m.company_id and j.auto and j.created_at > now() - interval '1 day') >= 40 then return; end if;
  insert into public.tender_doc_jobs (tenant_id, company_id, match_id, tender_id, step, auto, created_by)
  values (m.tenant_id, m.company_id, m.id, m.tender_id, 'Fetching in advance for the pre-check', true, null);
end $function$;

create or replace function private.prefetch_batch()
 returns integer language plpgsql security definer set search_path to '' as $function$
declare r record; before int := (select count(*) from public.tender_doc_jobs where auto and status = 'queued');
  nic boolean := private.gepnic_prefetch_on();
begin
  for r in select m.id from public.tender_matches m join public.tenders t on t.id = m.tender_id
           where m.status in ('new', 'shortlisted', 'preparing') and not coalesce(m.unfit, false) and m.ai_fit is distinct from 'no'
             and t.status = 'live' and t.due_at > now() + interval '2 days' and t.prechecked_at is null
             and (nic or t.portal = 'GeM') -- 9 Dec: GePNIC prefetch off (captcha before lists)
           order by t.portal, t.due_at loop
    perform private.queue_prefetch(r.id);
  end loop;
  return (select count(*) from public.tender_doc_jobs where auto and status = 'queued') - before;
end $function$;

-- (7) Tender-winner leads: a preferred city matched only when the award's bidder_city was exactly that word, so
-- "Delhi" never matched "New Delhi" and "Gurugram" never matched "Gurgaon" (lead autopilot added 0 winners a day).
-- Now the city is a whole-word match in the bidder's city or address (with old / new names), or the award's state.
create or replace function public.city_rx(p_city text) returns text language sql immutable set search_path to '' as $$
  select string_agg('(' || public.kw_rx(v) || ')', '|')
  from (select p_city as v
        union select x from (values ('gurugram','gurgaon'), ('gurgaon','gurugram'), ('bengaluru','bangalore'), ('bangalore','bengaluru'),
                                     ('mumbai','bombay'), ('kolkata','calcutta'), ('chennai','madras'), ('puducherry','pondicherry'),
                                     ('vadodara','baroda'), ('prayagraj','allahabad'), ('thiruvananthapuram','trivandrum'),
                                     ('mysuru','mysore'), ('kochi','cochin'), ('noida','gautam buddha nagar'), ('noida','gautam buddh nagar')) a(k, x)
              where k = lower(trim(p_city))) s(v)
  where coalesce(trim(p_city), '') <> '';
$$;

create or replace function public.winner_prospects(p_company uuid)
 returns table(award_id uuid, bidder_name text, bidder_address text, bidder_city text, state text, title text, authority text, industry_pack text, awarded_value numeric, contract_date date, portal text, wins bigint, total_value numeric)
 language sql stable set search_path to '' as $function$
  with p as (select * from public.lead_preferences where company_id = p_company),
  w as (
    select a.*, count(*) over (partition by a.bidder_norm) as wins, sum(a.awarded_value) over (partition by a.bidder_norm) as total_value,
           row_number() over (partition by a.bidder_norm order by a.contract_date desc nulls last, a.awarded_value desc nulls last) as rn
    from public.tender_awards a, p
    where coalesce(a.contract_date, a.created_at::date) >= current_date - p.winner_days
      and (cardinality(p.winner_packs) = 0 or a.industry_pack = any (p.winner_packs))
      and coalesce(a.awarded_value, 0) >= coalesce(p.winner_min_value, 0)
      and ((cardinality(p.states) = 0 and cardinality(p.cities) = 0)
           or lower(a.state) in (select lower(x) from unnest(p.states) x)
           or exists (select 1 from unnest(p.cities) c
                      where concat_ws(' ', a.bidder_city, a.bidder_address) ~* public.city_rx(c)
                         or lower(a.state) = lower(trim(c))))
  )
  select w.id, w.bidder_name, w.bidder_address, w.bidder_city, w.state, w.title, w.authority, w.industry_pack,
         w.awarded_value, w.contract_date, w.portal, w.wins, w.total_value
  from w
  where w.rn = 1
    and w.bidder_norm <> (select public.norm_firm(legal_name) from public.companies where id = p_company)
    and not exists (select 1 from public.leads l where l.company_id = p_company and l.name_norm = w.bidder_norm)
  order by w.total_value desc nulls last, w.contract_date desc nulls last
  limit 300;
$function$;
