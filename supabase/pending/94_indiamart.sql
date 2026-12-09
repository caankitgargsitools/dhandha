-- 94. IndiaMART / JustDial / TradeIndia buyer enquiries → Leads (PENDING 40, 9 Dec 2026). Free, no credits.
-- IndiaMART: each company's admin pastes the IndiaMART CRM key (Lead Manager → Push/Pull API key) → Supabase Vault
-- (never shown again); cron `indiamart_pull` (hourly) → private.indiamart_kick → /api/indiamart/run (worker key) →
-- indiamart_claim (keys of companies not tried in the last 5 minutes — IndiaMART's limit) → IndiaMART pull API →
-- lib/indiamart.js mapEnquiries → indiamart_report (each UNIQUE_QUERY_ID once via indiamart_seen; a buyer already in
-- Leads by phone / email gets a timeline note; new ones go through private.import_core source 'indiamart'; one push to
-- admins / managers). JustDial / TradeIndia (and IndiaMART) notification e-mails reach the existing email hook:
-- lib/emailLead.js leadFromPortalMail reads the buyer from the body and email_lead files it. The leads source check
-- cannot be widened without dropping it, so JustDial / TradeIndia leads are source 'directory' with
-- leads.source_detail = 'justdial' / 'tradeindia' (IndiaMART uses the existing 'indiamart' source).

alter table public.leads add column if not exists source_detail text;

create table if not exists public.indiamart_links (
  company_id uuid primary key references public.companies(id) on delete cascade,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  key_secret uuid,
  enabled boolean not null default true,
  connected_at timestamptz,
  connected_by uuid,
  last_pulled_at timestamptz,   -- end of the last window IndiaMART answered
  last_try_at timestamptz,      -- last call (5-minute limit)
  last_ok_at timestamptz,
  last_error text,
  leads int not null default 0,
  repeats int not null default 0,
  updated_at timestamptz not null default now()
);
alter table public.indiamart_links enable row level security;
create policy indiamart_links_read on public.indiamart_links for select using (public.is_tenant_member(tenant_id));
-- the Vault id of the key is not readable from the browser (only these columns are)
revoke select on public.indiamart_links from anon, authenticated;
grant select (company_id, tenant_id, enabled, connected_at, last_pulled_at, last_try_at, last_ok_at, last_error, leads, repeats, updated_at)
  on public.indiamart_links to authenticated;

create table if not exists public.indiamart_seen (
  company_id uuid not null references public.companies(id) on delete cascade,
  query_id text not null,
  lead_id uuid,
  repeat boolean not null default false,
  at timestamptz not null default now(),
  primary key (company_id, query_id)
);
alter table public.indiamart_seen enable row level security;
create policy indiamart_seen_read on public.indiamart_seen for select
  using (exists (select 1 from public.companies c where c.id = company_id and public.is_tenant_member(c.tenant_id)));

-- connect / replace the key (workspace admin only)
create or replace function public.indiamart_connect(p_company uuid, p_key text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_tenant uuid; v_id uuid; v_key text := trim(coalesce(p_key, ''));
begin
  select tenant_id into v_tenant from public.companies where id = p_company;
  if v_tenant is null or not public.is_tenant_admin(v_tenant) then raise exception 'only the workspace admin can connect IndiaMART'; end if;
  if v_key !~ '^[A-Za-z0-9+/=_.-]{20,200}$' then raise exception 'that does not look like an IndiaMART CRM key'; end if;
  insert into public.indiamart_links (company_id, tenant_id) values (p_company, v_tenant) on conflict do nothing;
  select key_secret into v_id from public.indiamart_links where company_id = p_company;
  if v_id is null then v_id := vault.create_secret(v_key, 'indiamart_key_' || p_company::text, 'IndiaMART CRM key');
  else perform vault.update_secret(v_id, v_key); end if;
  update public.indiamart_links set key_secret = v_id, enabled = true, connected_at = now(), connected_by = auth.uid(),
    last_error = null, last_try_at = null, updated_at = now() where company_id = p_company;
  insert into public.audit_log (tenant_id, company_id, action, entity) values (v_tenant, p_company, 'connect', 'indiamart');
end $$;

-- switch off: the key in Vault is overwritten, the row and its counts stay
create or replace function public.indiamart_disconnect(p_company uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_tenant uuid; v_id uuid;
begin
  select tenant_id, key_secret into v_tenant, v_id from public.indiamart_links where company_id = p_company;
  if v_tenant is null or not public.is_tenant_admin(v_tenant) then raise exception 'only the workspace admin can disconnect IndiaMART'; end if;
  if v_id is not null then perform vault.update_secret(v_id, 'disconnected'); end if;
  update public.indiamart_links set enabled = false, connected_at = null, updated_at = now() where company_id = p_company;
  insert into public.audit_log (tenant_id, company_id, action, entity) values (v_tenant, p_company, 'disconnect', 'indiamart');
end $$;

-- wake the worker (cron, or "Pull now")
create or replace function private.indiamart_kick(p_company uuid default null) returns bigint
language sql security definer set search_path = '' as $$
  select net.http_post(url := rtrim((select value from private.app_config where key = 'app_url'), '/') || '/api/indiamart/run',
    body := jsonb_build_object('company', p_company),
    headers := jsonb_build_object('content-type', 'application/json', 'x-worker-key', (select decrypted_secret from vault.decrypted_secrets where name = 'outreach_worker_key')),
    timeout_milliseconds := 60000);
$$;

create or replace function public.indiamart_pull_now(p_company uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare l public.indiamart_links;
begin
  select * into l from public.indiamart_links where company_id = p_company;
  if l.company_id is null or coalesce(public.tenant_role(l.tenant_id), '') not in ('admin', 'manager') then raise exception 'not allowed'; end if;
  if not l.enabled or l.connected_at is null then raise exception 'Connect IndiaMART first.'; end if;
  if l.last_try_at > now() - interval '5 minutes' then
    raise exception 'IndiaMART allows one pull every 5 minutes — try again after %', to_char((l.last_try_at + interval '5 minutes') at time zone 'Asia/Kolkata', 'HH24:MI');
  end if;
  perform private.indiamart_kick(p_company);
  return jsonb_build_object('ok', true);
end $$;

-- worker: companies due (not tried in 5 minutes), with their key and the last pull
create or replace function public.indiamart_claim(p_key text, p_company uuid default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare out jsonb := '[]'; l record;
begin
  if not private.outreach_key_ok(p_key) then raise exception 'bad worker key'; end if;
  for l in select i.company_id, i.tenant_id, i.last_pulled_at, s.decrypted_secret as k
           from public.indiamart_links i join vault.decrypted_secrets s on s.id = i.key_secret
           where i.enabled and i.connected_at is not null and (p_company is null or i.company_id = p_company)
             and (i.last_try_at is null or i.last_try_at < now() - interval '5 minutes')
           for update of i skip locked loop
    update public.indiamart_links set last_try_at = now() where company_id = l.company_id;
    out := out || jsonb_build_array(jsonb_build_object('company_id', l.company_id, 'tenant_id', l.tenant_id, 'last_pulled_at', l.last_pulled_at, 'key', l.k));
  end loop;
  return out;
end $$;

-- worker: file one company's enquiries; p_until moves the window only when IndiaMART answered
create or replace function public.indiamart_report(p_key text, p_company uuid, p_items jsonb, p_until timestamptz, p_error text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare l public.indiamart_links; it jsonb; r jsonb; v_id uuid; v_owner uuid; res jsonb; v_phone text; v_email text; v_u uuid;
  n_new int := 0; n_rep int := 0; v_first text; v_note text; v_owners uuid[] := '{}';
begin
  if not private.outreach_key_ok(p_key) then raise exception 'bad worker key'; end if;
  select * into l from public.indiamart_links where company_id = p_company;
  if l.company_id is null then raise exception 'not connected'; end if;
  if p_error is not null then
    update public.indiamart_links set last_error = left(p_error, 300), updated_at = now() where company_id = p_company;
    return jsonb_build_object('ok', false);
  end if;
  for it in select * from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) limit 500 loop
    r := it->'row';
    if coalesce(it->>'query_id', '') = '' or r is null then continue; end if;
    insert into public.indiamart_seen (company_id, query_id) values (p_company, left(it->>'query_id', 60)) on conflict do nothing;
    if not found then continue; end if;
    v_phone := case when length(regexp_replace(coalesce(r->>'phone', ''), '\D', '', 'g')) >= 10 then right(regexp_replace(r->>'phone', '\D', '', 'g'), 10) else '' end;
    v_email := lower(trim(coalesce(r->>'email', '')));
    v_note := left(coalesce(r->>'notes', ''), 1800);
    v_id := null;
    select id, owner_id into v_id, v_owner from public.leads where company_id = p_company
      and ((v_phone <> '' and phone_norm = v_phone) or (v_email <> '' and email_norm = v_email)) order by created_at limit 1;
    if v_id is not null then
      -- the same buyer asked again: a note on the lead, its owner told
      insert into public.crm_activities (tenant_id, company_id, lead_id, kind, body)
        values (l.tenant_id, p_company, v_id, 'note', 'Enquired again on IndiaMART' || E'\n\n' || v_note);
      update public.indiamart_seen set lead_id = v_id, repeat = true where company_id = p_company and query_id = it->>'query_id';
      update public.enrollments set status = 'replied', stopped_reason = 'Enquired again on IndiaMART' where lead_id = v_id and status = 'active';
      n_rep := n_rep + 1;
      if v_owner is not null then perform private.push_to(v_owner, 'IndiaMART: asked again', coalesce(r->>'contact_person', r->>'name') || ' — ' || coalesce(it->>'product', 'enquiry'), '/app/leads/' || v_id, 'im:' || v_id); end if;
      continue;
    end if;
    if v_phone = '' and v_email = '' then continue; end if;
    res := private.import_core(l.tenant_id, p_company, 'indiamart', null, jsonb_build_array(r), null, true);
    v_id := (res->'ids'->>0)::uuid;
    if v_id is null then continue; end if;
    update public.leads set source_detail = 'indiamart_api' where id = v_id;
    insert into public.crm_activities (tenant_id, company_id, lead_id, kind, body) values (l.tenant_id, p_company, v_id, 'note', 'Came in from IndiaMART' || E'\n\n' || v_note);
    update public.indiamart_seen set lead_id = v_id where company_id = p_company and query_id = it->>'query_id';
    select owner_id into v_owner from public.leads where id = v_id;
    if v_owner is not null then v_owners := v_owners || v_owner; end if;
    n_new := n_new + 1;
    if v_first is null then v_first := coalesce(r->>'contact_person', r->>'name') || ' — ' || coalesce(nullif(it->>'product', ''), 'enquiry'); end if;
  end loop;
  update public.indiamart_links set last_pulled_at = greatest(coalesce(last_pulled_at, p_until), p_until), last_ok_at = now(), last_error = null,
    leads = leads + n_new, repeats = repeats + n_rep, updated_at = now() where company_id = p_company;
  if n_new > 0 then
    -- admins / managers, and whoever lead routing gave a new lead to
    for v_u in select user_id from public.tenant_members where tenant_id = l.tenant_id and (role in ('admin', 'manager') or user_id = any(v_owners)) loop
      perform private.push_to(v_u, case when n_new = 1 then 'New IndiaMART enquiry' else n_new || ' new IndiaMART enquiries' end,
        v_first || case when n_new > 1 then ' and ' || (n_new - 1) || ' more' else '' end, '/app/leads?source=indiamart', 'im-batch:' || p_company);
    end loop;
  end if;
  return jsonb_build_object('ok', true, 'added', n_new, 'repeats', n_rep);
end $$;

-- Email hook: portal notification mail (p_mail.portal = indiamart / justdial / tradeindia) files the buyer
create or replace function public.email_lead(p_token uuid, p_key text, p_mail jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare h public.email_hooks; r jsonb := p_mail->'row'; res jsonb; v_id uuid; v_owner uuid; v_mid text := nullif(left(p_mail->>'message_id', 300), ''); v_u uuid;
  v_subject text := coalesce(nullif(left(p_mail->>'subject', 200), ''), '(no subject)');
  v_portal text := nullif(p_mail->>'portal', '');
  v_label text; v_src text; v_email text; v_phone text;
begin
  select * into h from public.email_hooks where token = p_token;
  if h.company_id is null or coalesce(p_key, '') = '' or encode(extensions.digest(p_key, 'sha256'), 'hex') <> h.key_hash then raise exception 'bad key'; end if;
  if not h.enabled then return jsonb_build_object('ok', true, 'skipped', 'switched off'); end if;
  if v_portal is not null and v_portal not in ('indiamart', 'justdial', 'tradeindia') then v_portal := null; end if;
  if v_portal = 'indiamart' and exists (select 1 from public.indiamart_links where company_id = h.company_id and enabled and connected_at is not null) then
    p_mail := p_mail || jsonb_build_object('skip', 'IndiaMART comes in by its key');
  end if;
  if p_mail ? 'skip' or r is null then
    update public.email_hooks set skipped = skipped + 1, last_skip = left(p_mail->>'skip', 60) where company_id = h.company_id;
    return jsonb_build_object('ok', true, 'skipped', p_mail->>'skip');
  end if;
  v_email := lower(nullif(trim(coalesce(r->>'email', '')), ''));
  if v_email is not null and v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then v_email := null; end if;
  v_phone := case when length(regexp_replace(coalesce(r->>'phone', ''), '\D', '', 'g')) >= 10 then right(regexp_replace(r->>'phone', '\D', '', 'g'), 10) else '' end;
  if v_portal is null and v_email is null then raise exception 'no sender address'; end if;
  if v_portal is not null and v_email is null and v_phone = '' then raise exception 'no sender address'; end if;
  v_label := case v_portal when 'indiamart' then 'IndiaMART' when 'justdial' then 'JustDial' when 'tradeindia' then 'TradeIndia' else 'email' end;
  v_src := case v_portal when 'indiamart' then 'indiamart' when 'justdial' then 'directory' when 'tradeindia' then 'directory' else 'website' end;
  if (select count(*) from public.email_lead_seen where company_id = h.company_id and at > now() - interval '1 day') >= 300 then raise exception 'too many emails today'; end if;
  if v_mid is not null then
    insert into public.email_lead_seen (company_id, message_id) values (h.company_id, v_mid) on conflict do nothing;
    if not found then return jsonb_build_object('ok', true, 'duplicate', true); end if;
  end if;
  select id, owner_id into v_id, v_owner from public.leads l where l.company_id = h.company_id
    and ((v_email is not null and l.email_norm = v_email) or (v_portal is not null and v_phone <> '' and l.phone_norm = v_phone)) order by created_at limit 1;
  if v_id is not null then
    -- already a lead: note the new email on it, stop its playbook (they wrote back) and tell its owner
    insert into public.crm_activities (tenant_id, company_id, lead_id, kind, body)
      values (h.tenant_id, h.company_id, v_id, 'note', case when v_portal is null then 'Wrote again by email: ' else 'Enquired again on ' || v_label || ': ' end || v_subject || E'\n\n' || left(coalesce(r->>'notes', ''), 1500));
    update public.enrollments set status = 'replied', stopped_reason = case when v_portal is null then 'Replied by email' else 'Enquired again on ' || v_label end where lead_id = v_id and status = 'active';
    update public.email_hooks set last_at = now(), repeats = repeats + 1 where company_id = h.company_id;
    if v_owner is not null then perform private.push_to(v_owner, case when v_portal is null then 'Email from a lead' else v_label || ': asked again' end, coalesce(r->>'contact_person', r->>'name') || ': ' || v_subject, '/app/leads/' || v_id, 'email:' || v_id); end if;
  else
    res := private.import_core(h.tenant_id, h.company_id, v_src, null,
      jsonb_build_array(jsonb_build_object('name', left(r->>'name', 200), 'contact_person', left(r->>'contact_person', 120), 'email', v_email,
        'phone', left(r->>'phone', 20), 'website', left(r->>'website', 200), 'city', left(r->>'city', 80), 'state', left(r->>'state', 80),
        'score', coalesce((r->>'score')::int, 55), 'score_reasons', coalesce(r->'score_reasons', '["Wrote to you by email"]'::jsonb),
        'notes', left(r->>'notes', 1800))), null, true);
    v_id := (res->'ids'->>0)::uuid;
    if v_id is not null and v_portal is not null then update public.leads set source_detail = v_portal where id = v_id; end if;
    if v_id is null then
      select id into v_id from public.leads where company_id = h.company_id and phone_norm = right(regexp_replace(coalesce(r->>'phone', 'x'), '\D', '', 'g'), 10) limit 1;
    end if;
    if v_id is not null then
      insert into public.crm_activities (tenant_id, company_id, lead_id, kind, body)
        values (h.tenant_id, h.company_id, v_id, 'note', case when v_portal is null then 'Came in by email: ' else 'Came in from ' || v_label || ': ' end || v_subject || E'\n\n' || left(coalesce(r->>'notes', ''), 1500));
      select owner_id into v_owner from public.leads where id = v_id;
    end if;
    update public.email_hooks set last_at = now(), leads = leads + case when (res->>'added')::int > 0 then 1 else 0 end where company_id = h.company_id;
    for v_u in select user_id from public.tenant_members where tenant_id = h.tenant_id and (role in ('admin','manager') or user_id = v_owner) loop
      perform private.push_to(v_u, case when v_portal is null then 'New email enquiry' else 'New ' || v_label || ' enquiry' end, coalesce(r->>'contact_person', r->>'name') || ': ' || v_subject, '/app/leads/' || coalesce(v_id::text, ''), 'email:' || coalesce(v_id::text, ''));
    end loop;
  end if;
  if v_mid is not null then update public.email_lead_seen set lead_id = v_id where company_id = h.company_id and message_id = v_mid; end if;
  return jsonb_build_object('ok', true, 'lead', v_id);
end $$;

revoke execute on function private.indiamart_kick(uuid) from public, anon, authenticated;
-- the browser only reads these tables (RLS has no write policy; this also takes away the default write grants)
revoke insert, update, delete, truncate, references, trigger on public.indiamart_links, public.indiamart_seen from anon, authenticated;
revoke select on public.indiamart_seen from anon;

select cron.schedule('indiamart_pull', '23 * * * *', $$select private.indiamart_kick(null)$$);
