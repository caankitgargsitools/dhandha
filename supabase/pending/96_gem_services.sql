-- 96 (9 Dec): GeM done-for-you services (PENDING 32) — GeM seller registration, catalogue upload, brand approval,
-- vendor assessment help, OEM panel, bid participation help as paid service requests. The platform admin sets prices
-- (Admin → Services; 0 = quote on request), customers request at /app/services, the admin works the queue and, once
-- done, may charge credits = price + GST (1 credit = ₹1). Nothing deleted: requests are cancelled, services switched off.
create table if not exists public.service_catalog (
  code text primary key,
  name text not null,
  description text not null default '',
  price_inr numeric not null default 0 check (price_inr >= 0),
  gst numeric not null default 18 check (gst >= 0 and gst <= 28),
  active boolean not null default true,
  sort integer not null default 100,
  updated_at timestamptz not null default now()
);
alter table public.service_catalog enable row level security;
do $$ begin
  create policy service_catalog_read on public.service_catalog for select using (auth.uid() is not null);
  create policy service_catalog_admin_add on public.service_catalog for insert with check (public.is_platform_admin());
  create policy service_catalog_admin_edit on public.service_catalog for update using (public.is_platform_admin());
exception when duplicate_object then null; end $$;
grant select, insert, update on public.service_catalog to authenticated;

insert into public.service_catalog (code, name, description, price_inr, sort) values
  ('gem_registration', 'GeM seller registration', 'We register your firm as a seller on GeM: Aadhaar / PAN verification, company profile, bank account, office addresses and turnover on the seller profile.', 4999, 10),
  ('gem_catalogue', 'Catalogue / product upload', 'We list your products or services on GeM in the right category, with specifications, images, prices and stock, so they show in buyers'' searches.', 0, 20),
  ('gem_brand', 'Brand approval', 'We apply for your brand on GeM with the trademark papers and answer GeM''s queries until the brand is approved.', 0, 30),
  ('gem_va', 'Vendor assessment (VA) help', 'We prepare you for GeM''s vendor assessment (QCI): documents, factory / office photos, the online form and the inspection visit.', 0, 40),
  ('gem_oem', 'OEM panel', 'We set up your OEM panel on GeM: OEM details, authorisation of resellers, and the documents GeM asks from an OEM.', 0, 50),
  ('gem_bid_help', 'Bid participation help', 'A person from Dhandha helps you file a GeM bid: reading the ATC, documents, technical compliance, price and upload.', 0, 60)
on conflict (code) do nothing;

create table if not exists public.service_requests (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id),
  company_id uuid not null references public.companies(id),
  service_code text not null references public.service_catalog(code),
  service_name text not null,
  note text,
  status text not null default 'new' check (status in ('new','in_progress','waiting_on_you','done','cancelled')),
  assigned_to uuid,
  price_inr numeric not null default 0,
  gst numeric not null default 18,
  charged_credits numeric,
  charged_at timestamptz,
  timeline jsonb not null default '[]'::jsonb,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists service_requests_company on public.service_requests (company_id, created_at desc);
create index if not exists service_requests_status on public.service_requests (status, created_at desc);
alter table public.service_requests enable row level security;
do $$ begin
  create policy service_requests_read on public.service_requests for select using (public.is_tenant_member(tenant_id) or public.is_platform_admin());
exception when duplicate_object then null; end $$;
grant select on public.service_requests to authenticated; -- every change goes through the functions below

insert into public.price_book (action_code, module_code, name, credits, unit, note)
values ('gem_service', 'platform', 'GeM done-for-you service (charged by Dhandha when the work is done)', 1, 'rupee', 'Price + GST set per service at Admin → Services; 1 credit = ₹1')
on conflict (action_code) do nothing;

-- customer: ask for a service (admins / managers / bid preparers); pushes every platform admin
create or replace function public.service_request_new(p_company uuid, p_code text, p_note text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare t uuid; s public.service_catalog; v uuid; a record;
begin
  select tenant_id into t from public.companies where id = p_company;
  if t is null or coalesce(public.tenant_role(t), '') not in ('admin','manager','bid_preparer') then raise exception 'not allowed'; end if;
  select * into s from public.service_catalog where code = p_code and active;
  if s.code is null then raise exception 'service not offered'; end if;
  if exists (select 1 from public.service_requests where company_id = p_company and service_code = p_code and status in ('new','in_progress','waiting_on_you')) then
    raise exception 'already requested';
  end if;
  insert into public.service_requests (tenant_id, company_id, service_code, service_name, note, price_inr, gst, timeline)
  values (t, p_company, s.code, s.name, nullif(left(trim(coalesce(p_note, '')), 2000), ''), s.price_inr, s.gst,
          jsonb_build_array(jsonb_build_object('at', now(), 'by', 'customer', 'status', 'new', 'note', nullif(left(trim(coalesce(p_note, '')), 2000), ''))))
  returning id into v;
  for a in select user_id from public.platform_admins loop
    perform private.push_to(a.user_id, 'New service request', s.name || ' — ' || coalesce((select legal_name from public.companies where id = p_company), 'a customer'), '/admin/services', 'svc:' || v);
  end loop;
  return v;
end $$;

-- customer: add a note / answer (e.g. while waiting on you), or cancel a request not yet done
create or replace function public.service_request_reply(p_id uuid, p_note text, p_cancel boolean default false) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.service_requests; a record;
begin
  select * into r from public.service_requests where id = p_id;
  if r.id is null or coalesce(public.tenant_role(r.tenant_id), '') not in ('admin','manager','bid_preparer') then raise exception 'not allowed'; end if;
  if r.status in ('done','cancelled') then raise exception 'request is closed'; end if;
  update public.service_requests set
    status = case when p_cancel then 'cancelled' when status = 'waiting_on_you' then 'in_progress' else status end,
    timeline = timeline || jsonb_build_object('at', now(), 'by', 'customer', 'status', case when p_cancel then 'cancelled' when status = 'waiting_on_you' then 'in_progress' else status end, 'note', nullif(left(trim(coalesce(p_note, '')), 2000), '')),
    updated_at = now()
  where id = p_id;
  for a in select user_id from public.platform_admins where user_id = coalesce(r.assigned_to, user_id) loop
    perform private.push_to(a.user_id, case when p_cancel then 'Service request cancelled' else 'Customer replied' end, r.service_name || ': ' || left(coalesce(p_note, ''), 120), '/admin/services', 'svc:' || p_id);
  end loop;
end $$;

-- platform admin: move the status, set the price (for quote-on-request), assign, note; pushes the customer's team
create or replace function public.service_request_update(p_id uuid, p_status text, p_note text, p_price numeric default null, p_assign uuid default null) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.service_requests; a record; lbl text;
begin
  if not public.is_platform_admin() then raise exception 'admins only'; end if;
  select * into r from public.service_requests where id = p_id;
  if r.id is null then raise exception 'not found'; end if;
  if p_status not in ('new','in_progress','waiting_on_you','done','cancelled') then raise exception 'bad status'; end if;
  if p_price is not null and p_price < 0 then raise exception 'bad price'; end if;
  update public.service_requests set
    status = p_status,
    price_inr = case when charged_at is null then coalesce(p_price, price_inr) else price_inr end,
    assigned_to = coalesce(p_assign, assigned_to, auth.uid()),
    timeline = timeline || jsonb_build_object('at', now(), 'by', 'dhandha', 'status', p_status, 'note', nullif(left(trim(coalesce(p_note, '')), 2000), ''),
                                             'price', case when p_price is not null and p_price <> r.price_inr and r.charged_at is null then p_price end),
    updated_at = now()
  where id = p_id;
  lbl := case p_status when 'in_progress' then 'In progress' when 'waiting_on_you' then 'Waiting on you' when 'done' then 'Done' when 'cancelled' then 'Cancelled' else 'Received' end;
  if p_status <> r.status or coalesce(trim(p_note), '') <> '' then
    for a in select distinct user_id from public.tenant_members where tenant_id = r.tenant_id and (role in ('admin','manager') or user_id = r.created_by) loop
      perform private.push_to(a.user_id, r.service_name || ': ' || lbl, coalesce(nullif(left(trim(coalesce(p_note, '')), 200), ''), 'Open GeM services to see it.'), '/app/services', 'svc:' || p_id);
    end loop;
  end if;
  insert into public.audit_log (tenant_id, action, entity, detail) values (r.tenant_id, 'update', 'service_request', jsonb_build_object('id', p_id, 'status', p_status, 'price', p_price));
end $$;

-- platform admin: once done, charge credits (price + GST, or the amount typed), once per request
create or replace function public.service_request_charge(p_id uuid, p_amount numeric) returns numeric
language plpgsql security definer set search_path = '' as $$
declare r public.service_requests; v_bal numeric;
begin
  if not public.is_platform_admin() then raise exception 'admins only'; end if;
  select * into r from public.service_requests where id = p_id for update;
  if r.id is null then raise exception 'not found'; end if;
  if r.status <> 'done' then raise exception 'mark it done first'; end if;
  if r.charged_at is not null then raise exception 'already charged'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'bad amount'; end if;
  v_bal := private.spend_sys(r.tenant_id, 'gem_service', p_amount, 'service:' || p_id);
  update public.service_requests set charged_credits = p_amount, charged_at = now(), updated_at = now(),
    timeline = timeline || jsonb_build_object('at', now(), 'by', 'dhandha', 'status', 'done', 'note', 'Charged ' || p_amount || ' credits')
  where id = p_id;
  insert into public.audit_log (tenant_id, action, entity, detail) values (r.tenant_id, 'charge', 'service_request', jsonb_build_object('id', p_id, 'credits', p_amount));
  return v_bal;
end $$;

revoke all on function public.service_request_new(uuid, text, text) from public, anon;
revoke all on function public.service_request_reply(uuid, text, boolean) from public, anon;
revoke all on function public.service_request_update(uuid, text, text, numeric, uuid) from public, anon;
revoke all on function public.service_request_charge(uuid, numeric) from public, anon;
grant execute on function public.service_request_new(uuid, text, text) to authenticated;
grant execute on function public.service_request_reply(uuid, text, boolean) to authenticated;
grant execute on function public.service_request_update(uuid, text, text, numeric, uuid) to authenticated;
grant execute on function public.service_request_charge(uuid, numeric) to authenticated;

-- 96b (review fix, 9 Dec): a request the customer cancelled cannot be moved on (and then charged) by an admin form
-- opened before the cancel; a charged request stays done; disabled members get no pushes; one open request per
-- company and service even when two people press "Request" at once.
create unique index if not exists service_requests_one_open on public.service_requests (company_id, service_code)
  where status in ('new','in_progress','waiting_on_you');

create or replace function public.service_request_new(p_company uuid, p_code text, p_note text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare t uuid; s public.service_catalog; v uuid; a record;
begin
  select tenant_id into t from public.companies where id = p_company;
  if t is null or coalesce(public.tenant_role(t), '') not in ('admin','manager','bid_preparer') then raise exception 'not allowed'; end if;
  select * into s from public.service_catalog where code = p_code and active;
  if s.code is null then raise exception 'service not offered'; end if;
  if exists (select 1 from public.service_requests where company_id = p_company and service_code = p_code and status in ('new','in_progress','waiting_on_you')) then
    raise exception 'already requested';
  end if;
  begin
    insert into public.service_requests (tenant_id, company_id, service_code, service_name, note, price_inr, gst, timeline)
    values (t, p_company, s.code, s.name, nullif(left(trim(coalesce(p_note, '')), 2000), ''), s.price_inr, s.gst,
            jsonb_build_array(jsonb_build_object('at', now(), 'by', 'customer', 'status', 'new', 'note', nullif(left(trim(coalesce(p_note, '')), 2000), ''))))
    returning id into v;
  exception when unique_violation then raise exception 'already requested';
  end;
  for a in select user_id from public.platform_admins loop
    perform private.push_to(a.user_id, 'New service request', s.name || ' — ' || coalesce((select legal_name from public.companies where id = p_company), 'a customer'), '/admin/services', 'svc:' || v);
  end loop;
  return v;
end $$;

create or replace function public.service_request_update(p_id uuid, p_status text, p_note text, p_price numeric default null, p_assign uuid default null) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.service_requests; a record; lbl text;
begin
  if not public.is_platform_admin() then raise exception 'admins only'; end if;
  select * into r from public.service_requests where id = p_id for update;
  if r.id is null then raise exception 'not found'; end if;
  if p_status not in ('new','in_progress','waiting_on_you','done','cancelled') then raise exception 'bad status'; end if;
  if p_price is not null and p_price < 0 then raise exception 'bad price'; end if;
  if r.status = 'cancelled' then raise exception 'request was cancelled — it cannot be changed'; end if;
  if r.charged_at is not null and p_status <> 'done' then raise exception 'already charged — it stays done'; end if;
  update public.service_requests set
    status = p_status,
    price_inr = case when charged_at is null then coalesce(p_price, price_inr) else price_inr end,
    assigned_to = coalesce(p_assign, assigned_to, auth.uid()),
    timeline = timeline || jsonb_build_object('at', now(), 'by', 'dhandha', 'status', p_status, 'note', nullif(left(trim(coalesce(p_note, '')), 2000), ''),
                                             'price', case when p_price is not null and p_price <> r.price_inr and r.charged_at is null then p_price end),
    updated_at = now()
  where id = p_id;
  lbl := case p_status when 'in_progress' then 'In progress' when 'waiting_on_you' then 'Waiting on you' when 'done' then 'Done' when 'cancelled' then 'Cancelled' else 'Received' end;
  if p_status <> r.status or coalesce(trim(p_note), '') <> '' then
    for a in select distinct user_id from public.tenant_members where tenant_id = r.tenant_id and role <> 'disabled' and (role in ('admin','manager') or user_id = r.created_by) loop
      perform private.push_to(a.user_id, r.service_name || ': ' || lbl, coalesce(nullif(left(trim(coalesce(p_note, '')), 200), ''), 'Open GeM services to see it.'), '/app/services', 'svc:' || p_id);
    end loop;
  end if;
  insert into public.audit_log (tenant_id, action, entity, detail) values (r.tenant_id, 'update', 'service_request', jsonb_build_object('id', p_id, 'status', p_status, 'price', p_price));
end $$;

-- customer reply / cancel: lock the row so a cancel and an admin "done" cannot cross
create or replace function public.service_request_reply(p_id uuid, p_note text, p_cancel boolean default false) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.service_requests; a record;
begin
  select * into r from public.service_requests where id = p_id for update;
  if r.id is null or coalesce(public.tenant_role(r.tenant_id), '') not in ('admin','manager','bid_preparer') then raise exception 'not allowed'; end if;
  if r.status in ('done','cancelled') then raise exception 'request is closed'; end if;
  update public.service_requests set
    status = case when p_cancel then 'cancelled' when status = 'waiting_on_you' then 'in_progress' else status end,
    timeline = timeline || jsonb_build_object('at', now(), 'by', 'customer', 'status', case when p_cancel then 'cancelled' when status = 'waiting_on_you' then 'in_progress' else status end, 'note', nullif(left(trim(coalesce(p_note, '')), 2000), '')),
    updated_at = now()
  where id = p_id;
  for a in select user_id from public.platform_admins where user_id = coalesce(r.assigned_to, user_id) loop
    perform private.push_to(a.user_id, case when p_cancel then 'Service request cancelled' else 'Customer replied' end, r.service_name || ': ' || left(coalesce(p_note, ''), 120), '/admin/services', 'svc:' || p_id);
  end loop;
end $$;

revoke all on function public.service_request_new(uuid, text, text) from public, anon;
revoke all on function public.service_request_reply(uuid, text, boolean) from public, anon;
revoke all on function public.service_request_update(uuid, text, text, numeric, uuid) from public, anon;
grant execute on function public.service_request_new(uuid, text, text) to authenticated;
grant execute on function public.service_request_reply(uuid, text, boolean) to authenticated;
grant execute on function public.service_request_update(uuid, text, text, numeric, uuid) to authenticated;
