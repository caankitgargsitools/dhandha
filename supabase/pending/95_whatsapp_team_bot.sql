-- 95. Dhandha on WhatsApp for the firm's own team (PENDING 29, 9 Dec 2026). Additive.
-- When the bot is on for a workspace and a WhatsApp message on its own Cloud API number comes from a team member's
-- phone (wa_bot_members.phone, saved on Settings → Phone app and checked there), it is a command, not a lead: it is queued in wa_bot_requests, the outreach worker
-- (/api/outreach/run → lib/waBot.js) reads the command, asks wa_bot_fetch for the rows and queues the answer as a
-- free-text WhatsApp message in the member's own thread (the 24-hour window is open: they just wrote).
-- Morning matches (09:10 IST) go only to members who opted in AND wrote in the last 24 hours (WhatsApp rule).

alter table public.outreach_settings add column if not exists wa_bot_on boolean not null default false;
alter table public.wa_threads add column if not exists bot_user uuid;   -- set = a team member's bot conversation (hidden from the inbox)

create table if not exists public.wa_bot_members (
  tenant_id uuid not null references public.tenants(id),
  user_id uuid not null,
  morning boolean not null default false,
  phone text,   -- 10 digits; only a number saved through wa_bot_me_save (checked, one member per number) is matched
  updated_at timestamptz not null default now(),
  primary key (tenant_id, user_id)
);
alter table public.wa_bot_members add column if not exists phone text;
create unique index if not exists wa_bot_members_phone on public.wa_bot_members (tenant_id, phone) where phone is not null;
alter table public.wa_bot_members enable row level security;
drop policy if exists wa_bot_members_read on public.wa_bot_members;
create policy wa_bot_members_read on public.wa_bot_members for select to authenticated
  using (public.is_tenant_member(tenant_id) and (user_id = auth.uid() or public.is_tenant_admin(tenant_id)));

create table if not exists public.wa_bot_requests (
  id bigint generated always as identity primary key,
  tenant_id uuid not null references public.tenants(id),
  user_id uuid not null,
  thread_id uuid references public.wa_threads(id),
  kind text not null default 'message' check (kind in ('message','morning')),
  body text,
  status text not null default 'queued' check (status in ('queued','working','done','failed')),
  reply text,
  error text,
  created_at timestamptz not null default now(),
  claimed_at timestamptz,
  done_at timestamptz
);
create index if not exists wa_bot_requests_queue on public.wa_bot_requests (status, id) where status in ('queued','working');
create index if not exists wa_bot_requests_user on public.wa_bot_requests (tenant_id, user_id, created_at desc);
alter table public.wa_bot_requests enable row level security;
drop policy if exists wa_bot_requests_read on public.wa_bot_requests;
create policy wa_bot_requests_read on public.wa_bot_requests for select to authenticated
  using (public.is_tenant_member(tenant_id) and (user_id = auth.uid() or public.is_tenant_admin(tenant_id)));

-- the team member behind a phone in this workspace (10 digits), if any. Matched on the number saved for the bot
-- (wa_bot_members.phone), not on profiles.phone: anyone can change their own profile row directly, which would
-- let a member claim a client's number and swallow the client's messages.
create or replace function private.wa_team_member(p_tenant uuid, p_phone text)
returns uuid language sql stable security definer set search_path to '' as $$
  select b.user_id from public.wa_bot_members b join public.tenant_members m on m.tenant_id = b.tenant_id and m.user_id = b.user_id
  where b.tenant_id = p_tenant and m.role <> 'disabled' and length(p_phone) = 10 and b.phone = p_phone
  limit 1
$$;
revoke all on function private.wa_team_member(uuid, text) from public;

-- the webhook (57) with one addition: team members' messages go to the bot when it is on
create or replace function public.wa_webhook(p_token uuid, p_body text, p_signature text)
returns integer language plpgsql security definer set search_path to '' as $function$
declare s public.outreach_settings; v_secret text; e jsonb; c jsonb; m jsonb; st jsonb; n int := 0;
  v_phone text; v_name text; v_text text; v_kind text; v_lead uuid; v_company uuid; t public.wa_threads; v_new boolean; v_hours boolean; seq public.sequences;
  v_member uuid;
begin
  select * into s from public.outreach_settings where wa_hook_token = p_token;
  if s.tenant_id is null then raise exception 'unknown webhook'; end if;
  select decrypted_secret into v_secret from vault.decrypted_secrets where id = s.wa_app_secret;
  if v_secret is null then raise exception 'app secret not set'; end if;
  if 'sha256=' || encode(extensions.hmac(convert_to(coalesce(p_body, ''), 'UTF8'), convert_to(v_secret, 'UTF8'), 'sha256'), 'hex') <> lower(coalesce(p_signature, '')) then
    raise exception 'bad signature';
  end if;
  for e in select * from jsonb_array_elements(coalesce(p_body::jsonb->'entry', '[]')) loop
    for c in select * from jsonb_array_elements(coalesce(e->'changes', '[]')) loop
      continue when c->>'field' <> 'messages';
      for st in select * from jsonb_array_elements(coalesce(c#>'{value,statuses}', '[]')) loop
        update public.wa_messages set status = case st->>'status' when 'failed' then 'failed' when 'read' then 'read' when 'delivered' then case when status = 'read' then status else 'delivered' end else status end,
          error = case when st->>'status' = 'failed' then left(coalesce(st#>>'{errors,0,title}', st#>>'{errors,0,message}', 'failed'), 300) else error end
        where wa_message_id = st->>'id' and tenant_id = s.tenant_id;
      end loop;
      for m in select * from jsonb_array_elements(coalesce(c#>'{value,messages}', '[]')) loop
        continue when exists (select 1 from public.wa_messages where wa_message_id = m->>'id');
        v_phone := right(regexp_replace(coalesce(m->>'from', ''), '\D', '', 'g'), 10);
        continue when length(v_phone) < 10;
        v_name := null; v_lead := null; v_company := null; v_member := null;
        select x->'profile'->>'name' into v_name from jsonb_array_elements(coalesce(c#>'{value,contacts}', '[]')) x where x->>'wa_id' = m->>'from' limit 1;
        v_kind := m->>'type';
        v_text := case v_kind when 'text' then m#>>'{text,body}' when 'button' then m#>>'{button,text}'
          when 'interactive' then coalesce(m#>>'{interactive,button_reply,title}', m#>>'{interactive,list_reply,title}')
          when 'image' then '[photo] ' || coalesce(m#>>'{image,caption}', '') when 'document' then '[document] ' || coalesce(m#>>'{document,filename}', '')
          when 'audio' then '[voice note]' when 'video' then '[video]' when 'location' then '[location]' else '[' || coalesce(v_kind, 'message') || ']' end;
        -- Dhandha on WhatsApp: a team member's message is a command for the bot, not a lead
        if s.wa_bot_on then
          v_member := private.wa_team_member(s.tenant_id, v_phone);
          if v_member is not null then
            select * into t from public.wa_threads where tenant_id = s.tenant_id and phone = v_phone;
            if t.id is null then
              insert into public.wa_threads (tenant_id, phone, wa_id, name, assigned_to, bot_user, status)
              values (s.tenant_id, v_phone, m->>'from', v_name, v_member, v_member, 'open') returning * into t;
            end if;
            insert into public.wa_messages (thread_id, tenant_id, direction, kind, body, status, wa_message_id)
            values (t.id, s.tenant_id, 'in', case when v_kind in ('text','button','interactive') then 'text' when v_kind in ('image','document','audio','video') then 'media' else 'other' end,
                    left(v_text, 4000), 'received', m->>'id');
            update public.wa_threads set bot_user = v_member, last_in_at = now(), last_at = now(), last_text = left(v_text, 200), unread = 0, status = 'open',
              wa_id = coalesce(m->>'from', wa_id) where id = t.id;
            insert into public.wa_bot_requests (tenant_id, user_id, thread_id, kind, body)
            values (s.tenant_id, v_member, t.id, 'message', left(v_text, 1000));
            n := n + 1;
            continue;
          end if;
        end if;
        select id, company_id into v_lead, v_company from public.leads where tenant_id = s.tenant_id and phone_norm = v_phone order by created_at limit 1;
        if v_lead is null then
          select id into v_company from public.companies where tenant_id = s.tenant_id order by created_at limit 1;
          insert into public.leads (tenant_id, company_id, name, contact_person, phone, source, wa_opt_in, notes)
          values (s.tenant_id, v_company, coalesce(nullif(v_name, ''), '+91 ' || v_phone), nullif(v_name, ''), v_phone, 'whatsapp', true, 'First message on WhatsApp')
          returning id into v_lead;
        else
          update public.leads set wa_opt_in = true, last_contacted_at = now() where id = v_lead;
        end if;
        select * into t from public.wa_threads where tenant_id = s.tenant_id and phone = v_phone;
        v_new := t.id is null;
        if v_new then
          insert into public.wa_threads (tenant_id, company_id, lead_id, phone, wa_id, name, assigned_to)
          values (s.tenant_id, v_company, v_lead, v_phone, m->>'from', v_name, private.wa_pick_assignee(s.tenant_id, v_lead, s.wa_assign))
          returning * into t;
        end if;
        insert into public.wa_messages (thread_id, tenant_id, direction, kind, body, status, wa_message_id)
        values (t.id, s.tenant_id, 'in', case when v_kind in ('text','button','interactive') then 'text' when v_kind in ('image','document','audio','video') then 'media' else 'other' end,
                left(v_text, 4000), 'received', m->>'id');
        update public.wa_threads set unread = unread + 1, last_in_at = now(), last_at = now(), last_text = left(v_text, 200), status = 'open',
          name = coalesce(nullif(v_name, ''), name), lead_id = coalesce(lead_id, v_lead), bot_user = null where id = t.id;
        update public.enrollments set status = 'replied', stopped_reason = 'Replied on WhatsApp' where lead_id = v_lead and status = 'active';
        -- "STOP" means no more WhatsApp from us (broadcasts, playbooks); replies from the team still work in the 24-hour window
        if v_text ~* '^\s*(stop|unsubscribe|stop all|band karo|बंद करो|बंद)\s*[.!]*\s*$' then
          update public.leads set wa_opt_in = false where id = v_lead;
        end if;
        insert into public.crm_activities (tenant_id, company_id, lead_id, kind, outcome, body)
        values (s.tenant_id, v_company, v_lead, 'whatsapp', 'connected', left('WhatsApp from the client: ' || v_text, 4000));
        insert into public.push_queue (user_id, title, body, url, tag)
        select u, 'WhatsApp: ' || coalesce(nullif(v_name, ''), '+91 ' || v_phone), left(v_text, 140), '/app/inbox?t=' || t.id, 'wa-' || t.id
        from (select coalesce(t.assigned_to, (select m2.user_id from public.tenant_members m2 where m2.tenant_id = s.tenant_id and m2.role = 'admin' order by m2.created_at limit 1)) u) x
        where u is not null;
        if s.wa_auto_reply is not null and s.wa_auto_when <> 'off' then
          select * into seq from public.sequences where company_id = v_company and trigger = 'new_lead' order by created_at limit 1;
          v_hours := (extract(isodow from now() at time zone 'Asia/Kolkata')::int = any (coalesce(seq.office_days, array[1,2,3,4,5,6])))
            and (now() at time zone 'Asia/Kolkata')::time between coalesce(seq.office_from, '09:30'::time) and coalesce(seq.office_to, '18:30'::time);
          if s.wa_auto_when = 'always' or (s.wa_auto_when = 'first' and v_new) or (s.wa_auto_when = 'outside_hours' and not v_hours) then
            if not exists (select 1 from public.wa_messages where thread_id = t.id and auto and created_at > now() - interval '12 hours') then
              insert into public.wa_messages (thread_id, tenant_id, direction, kind, body, status, auto)
              values (t.id, s.tenant_id, 'out', 'text', s.wa_auto_reply, 'queued', true);
            end if;
          end if;
        end if;
        n := n + 1;
      end loop;
    end loop;
  end loop;
  if n > 0 then perform public.worker_kick('/api/push/run'); perform public.outreach_kick(); end if;
  return n;
end $function$;
revoke all on function public.wa_webhook(uuid, text, text) from public;
grant execute on function public.wa_webhook(uuid, text, text) to anon;

-- worker: take the waiting commands (a run that died leaves 'working' rows; they are taken again after 5 minutes)
create or replace function public.wa_bot_claim(p_key text, p_limit int default 20)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare r jsonb;
begin
  if not private.outreach_key_ok(p_key) then raise exception 'bad worker key'; end if;
  with c as (
    update public.wa_bot_requests q set status = 'working', claimed_at = now() where q.id in (
      select id from public.wa_bot_requests
      where status = 'queued' or (status = 'working' and claimed_at < now() - interval '5 minutes')
      order by id limit greatest(1, least(p_limit, 50)) for update skip locked)
    returning q.*)
  select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'kind', c.kind, 'body', c.body)), '[]') into r from c;
  return r;
end $$;

-- worker: the rows one command needs, seen as that team member (telecallers / field see only their own leads)
create or replace function public.wa_bot_fetch(p_key text, p_id bigint, p_cmd text, p_words text[] default '{}')
returns jsonb language plpgsql security definer set search_path to '' as $$
declare q public.wa_bot_requests; v_role text; v_all boolean; v_url text; v_name text;
  sod timestamptz := date_trunc('day', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata';
  eod timestamptz := (date_trunc('day', now() at time zone 'Asia/Kolkata') + interval '1 day') at time zone 'Asia/Kolkata';
  v_words text[]; r jsonb := '{}'::jsonb; x jsonb; n int;
begin
  if not private.outreach_key_ok(p_key) then raise exception 'bad worker key'; end if;
  select * into q from public.wa_bot_requests where id = p_id;
  if q.id is null then raise exception 'unknown request'; end if;
  select role into v_role from public.tenant_members where tenant_id = q.tenant_id and user_id = q.user_id;
  if v_role is null or v_role = 'disabled' then return jsonb_build_object('blocked', true); end if;
  v_all := v_role in ('admin','manager','bid_preparer','viewer');
  select value into v_url from private.app_config where key = 'app_url';
  select full_name into v_name from public.profiles where id = q.user_id;
  r := jsonb_build_object('app_url', v_url, 'name', v_name, 'role', v_role);
  -- search words: letters and digits only, at most five
  select coalesce(array_agg(w), '{}') into v_words from (
    select lower(w) w from unnest(coalesce(p_words, '{}')) w where w ~ '^[[:alnum:]ऀ-ॿ]{2,40}$' limit 5) z;

  if p_cmd in ('tenders','morning') then
    with new_m as (
      select m.id, t.title, t.authority, t.due_at, t.value_inr, m.score from public.tender_matches m join public.tenders t on t.id = m.tender_id
      where m.tenant_id = q.tenant_id and m.created_at > now() - interval '1 day' and m.status = 'new'
        and not coalesce(m.unfit, false) and coalesce(m.ai_fit, 'yes') <> 'no' and (t.due_at is null or t.due_at > now()))
    select (select count(*) from new_m), coalesce((select jsonb_agg(to_jsonb(z) - 'score') from (select * from new_m order by score desc nulls last, due_at nulls last limit 5) z), '[]')
    into n, x;
    r := r || jsonb_build_object('tenders', x, 'total', n, 'tenders_total', n);
    if n = 0 and p_cmd = 'tenders' then
      select coalesce(jsonb_agg(to_jsonb(z) - 'score'), '[]') into x from (
        select m.id, t.title, t.authority, t.due_at, t.value_inr, m.score from public.tender_matches m join public.tenders t on t.id = m.tender_id
        where m.tenant_id = q.tenant_id and m.status = 'new' and not coalesce(m.unfit, false) and coalesce(m.ai_fit, 'yes') <> 'no' and t.due_at > now()
        order by m.score desc nulls last, t.due_at limit 3) z;
      r := r || jsonb_build_object('open', x);
    end if;
  end if;
  if p_cmd in ('closing','morning') then
    select count(*), coalesce(jsonb_agg(to_jsonb(z)) filter (where z.rn <= 8), '[]') into n, x from (
      select m.id, t.title, t.authority, t.due_at, t.value_inr, row_number() over (order by t.due_at) rn
      from public.tender_matches m join public.tenders t on t.id = m.tender_id
      where m.tenant_id = q.tenant_id and m.status in ('shortlisted','preparing') and t.due_at between now() and now() + interval '7 days') z;
    r := r || jsonb_build_object('closing', x, 'closing_total', n);
    if p_cmd = 'closing' then r := r || jsonb_build_object('total', n); end if;
  end if;
  if p_cmd = 'search' then
    if cardinality(v_words) = 0 then return r || jsonb_build_object('tenders', '[]'::jsonb, 'total', 0); end if;
    select count(*), coalesce(jsonb_agg(to_jsonb(z) - 'rn') filter (where z.rn <= 5), '[]') into n, x from (
      select m.id, t.title, t.authority, t.due_at, t.value_inr, row_number() over (order by m.score desc nulls last, t.due_at) rn
      from public.tender_matches m join public.tenders t on t.id = m.tender_id
      where m.tenant_id = q.tenant_id and m.status in ('new','shortlisted','preparing') and not coalesce(m.unfit, false)
        and (t.due_at is null or t.due_at > now())
        and (select bool_and(strpos(lower(t.title || ' ' || coalesce(t.authority, '')), w) > 0) from unnest(v_words) w)) z;
    r := r || jsonb_build_object('tenders', x, 'total', n);
  end if;
  if p_cmd in ('leads','morning') then
    select count(*), coalesce(jsonb_agg(to_jsonb(z) - 'rn') filter (where z.rn <= 5), '[]') into n, x from (
      select l.id, l.name, l.contact_person, l.phone, l.city, l.source, row_number() over (order by l.created_at desc) rn
      from public.leads l
      where l.tenant_id = q.tenant_id and l.created_at >= case when p_cmd = 'morning' then sod - interval '1 day' else sod end
        and (v_all or l.owner_id = q.user_id)) z;
    r := r || jsonb_build_object('leads', x, 'leads_total', n);
    if p_cmd = 'leads' then r := r || jsonb_build_object('total', n); end if;
  end if;
  if p_cmd in ('tasks','morning') then
    select count(*), coalesce(jsonb_agg(to_jsonb(z) - 'rn') filter (where z.rn <= 10), '[]') into n, x from (
      select k.id, k.title, k.due_at, row_number() over (order by k.due_at) rn from public.tasks k
      where k.tenant_id = q.tenant_id and k.assigned_to = q.user_id and k.status in ('todo','in_progress') and k.due_at < eod) z;
    r := r || jsonb_build_object('tasks', x, 'tasks_total', n);
    if p_cmd = 'tasks' then r := r || jsonb_build_object('total', n); end if;
  end if;
  return r;
end $$;

-- worker: queue the answer in the member's thread (free text; only inside WhatsApp's 24-hour window)
create or replace function public.wa_bot_answer(p_key text, p_id bigint, p_text text, p_error text default null)
returns void language plpgsql security definer set search_path to '' as $$
declare q public.wa_bot_requests; t public.wa_threads;
begin
  if not private.outreach_key_ok(p_key) then raise exception 'bad worker key'; end if;
  select * into q from public.wa_bot_requests where id = p_id;
  if q.id is null or q.status not in ('working','queued') then return; end if;
  select * into t from public.wa_threads where id = q.thread_id;
  if p_error is not null or nullif(trim(p_text), '') is null then
    update public.wa_bot_requests set status = 'failed', error = left(coalesce(p_error, 'empty answer'), 300), done_at = now() where id = p_id;
    return;
  end if;
  if t.id is null or t.last_in_at is null or t.last_in_at < now() - interval '24 hours' then
    update public.wa_bot_requests set status = 'failed', error = 'outside WhatsApp''s 24-hour window', done_at = now() where id = p_id;
    return;
  end if;
  insert into public.wa_messages (thread_id, tenant_id, direction, kind, body, status, auto)
  values (t.id, t.tenant_id, 'out', 'text', left(p_text, 4000), 'queued', true);
  update public.wa_threads set last_at = now(), last_text = left(p_text, 200) where id = t.id;
  update public.wa_bot_requests set status = 'done', reply = left(p_text, 4000), done_at = now() where id = p_id;
end $$;
revoke all on function public.wa_bot_claim(text, int), public.wa_bot_fetch(text, bigint, text, text[]), public.wa_bot_answer(text, bigint, text, text) from public;
grant execute on function public.wa_bot_claim(text, int), public.wa_bot_fetch(text, bigint, text, text[]), public.wa_bot_answer(text, bigint, text, text) to anon;

-- Settings → Phone app: my WhatsApp number and morning matches
create or replace function public.wa_bot_me_save(p_tenant uuid, p_phone text, p_morning boolean default false)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare v_phone text := right(regexp_replace(coalesce(p_phone, ''), '\D', '', 'g'), 10); v_other uuid;
begin
  if auth.uid() is null or not public.is_tenant_member(p_tenant) then raise exception 'not allowed'; end if;
  if coalesce(public.tenant_role(p_tenant), '') = 'disabled' then raise exception 'not allowed'; end if;
  if nullif(trim(coalesce(p_phone, '')), '') is null then
    v_phone := null;
  elsif v_phone !~ '^[6-9][0-9]{9}$' then
    raise exception 'Type a 10-digit Indian mobile number';
  else
    select user_id into v_other from public.wa_bot_members where tenant_id = p_tenant and phone = v_phone and user_id <> auth.uid() limit 1;
    if v_other is not null and v_other <> auth.uid() then raise exception 'Someone else in this workspace already uses this number'; end if;
  end if;
  -- the profile keeps the number as the person's contact phone too (a cleared bot number leaves the profile alone)
  if v_phone is not null then update public.profiles set phone = v_phone where id = auth.uid(); end if;
  insert into public.wa_bot_members (tenant_id, user_id, phone, morning, updated_at) values (p_tenant, auth.uid(), v_phone, coalesce(p_morning, false) and v_phone is not null, now())
  on conflict (tenant_id, user_id) do update set phone = excluded.phone, morning = excluded.morning, updated_at = now();
  return jsonb_build_object('phone', v_phone, 'morning', coalesce(p_morning, false) and v_phone is not null);
end $$;

-- Settings → Phone app: the workspace admin turns the bot on or off
create or replace function public.wa_bot_set(p_tenant uuid, p_on boolean)
returns boolean language plpgsql security definer set search_path to '' as $$
begin
  if not public.is_tenant_admin(p_tenant) then raise exception 'Only the workspace admin can turn this on or off'; end if;
  insert into public.outreach_settings (tenant_id) values (p_tenant) on conflict (tenant_id) do nothing;
  update public.outreach_settings set wa_bot_on = coalesce(p_on, false), updated_at = now() where tenant_id = p_tenant;
  insert into public.audit_log (tenant_id, user_id, action, entity, detail)
  values (p_tenant, auth.uid(), 'whatsapp_bot', 'outreach_settings', jsonb_build_object('on', coalesce(p_on, false)));
  return coalesce(p_on, false);
end $$;
revoke all on function public.wa_bot_me_save(uuid, text, boolean), public.wa_bot_set(uuid, boolean) from public;
grant execute on function public.wa_bot_me_save(uuid, text, boolean), public.wa_bot_set(uuid, boolean) to authenticated;

-- 09:10 IST: morning matches for members who opted in and wrote to the number in the last 24 hours
create or replace function private.wa_bot_morning()
returns integer language plpgsql security definer set search_path to '' as $$
declare n int;
begin
  insert into public.wa_bot_requests (tenant_id, user_id, thread_id, kind, body)
  select b.tenant_id, b.user_id, t.id, 'morning', null
  from public.wa_bot_members b
  join public.outreach_settings s on s.tenant_id = b.tenant_id and s.wa_bot_on
  join public.tenant_members m on m.tenant_id = b.tenant_id and m.user_id = b.user_id and m.role <> 'disabled'
  join lateral (select id from public.wa_threads x where x.tenant_id = b.tenant_id and x.bot_user = b.user_id
                and x.last_in_at > now() - interval '23 hours 45 minutes' order by x.last_in_at desc limit 1) t on true
  where b.morning
    and not exists (select 1 from public.wa_bot_requests r where r.tenant_id = b.tenant_id and r.user_id = b.user_id and r.kind = 'morning'
                    and r.created_at > now() - interval '20 hours');
  get diagnostics n = row_count;
  if n > 0 then perform public.outreach_kick(); end if;
  return n;
end $$;
revoke all on function private.wa_bot_morning() from public;

do $$ begin
  perform cron.unschedule(jobid) from cron.job where jobname in ('wa_bot_morning', 'wa_bot_kick');
  perform cron.schedule('wa_bot_morning', '40 3 * * *', 'select private.wa_bot_morning()');
  -- the outreach worker is woken at once by the webhook, but that wake-up is skipped within 20 s of the last one;
  -- this picks up anything still waiting a minute later
  perform cron.schedule('wa_bot_kick', '* * * * *', $c$select public.outreach_kick() where exists (select 1 from public.wa_bot_requests where status = 'queued')$c$);
end $$;
