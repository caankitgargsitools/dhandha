-- 98 (12 Dec): NIC's new portals — samples of the full-list answers (they need a captcha, so their field names could
-- only be seen in the admin's captcha session). The document worker keeps the first few of each kind a day, so the
-- reader can be tuned. Platform admins read them with SQL; nothing customer-facing.
create table if not exists private.nic_samples (
  id bigserial primary key,
  portal text not null,
  kind text not null,
  body jsonb,
  created_at timestamptz not null default now()
);
create index if not exists nic_samples_portal_kind on private.nic_samples (portal, kind, created_at desc);

create or replace function public.nic_sample(p_key text, p_portal text, p_kind text, p_body jsonb)
returns void language plpgsql security definer set search_path to '' as $$
begin
  perform private.check_ingest_key(p_key);
  -- at most 3 a portal and kind a day, each cut to about 60 KB
  if (select count(*) from private.nic_samples where portal = p_portal and kind = left(p_kind, 60) and created_at > now() - interval '1 day') >= 3 then return; end if;
  insert into private.nic_samples (portal, kind, body)
  values (left(p_portal, 80), left(p_kind, 60), case when length(p_body::text) > 60000 then to_jsonb(left(p_body::text, 60000)) else p_body end);
end $$;
revoke all on function public.nic_sample(text, text, text, jsonb) from public;
grant execute on function public.nic_sample(text, text, text, jsonb) to anon, authenticated;
