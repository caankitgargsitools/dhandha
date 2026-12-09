-- 97 · Pricing tiers (9 Dec): yearly prices, free modules with a monthly credit allowance, suite price on Admin → Pricing.
-- Additive only. With the new fields empty everything behaves as before (30-day plans, no free credits).

-- (a) yearly price per module and for the suite; each order remembers its period
alter table public.modules add column if not exists yearly_fee_inr numeric check (yearly_fee_inr is null or yearly_fee_inr >= 0);
alter table public.modules add column if not exists is_free boolean not null default false;
alter table public.modules add column if not exists free_monthly_credits numeric not null default 0 check (free_monthly_credits >= 0);
alter table public.billing_settings add column if not exists suite_yearly_fee_inr numeric check (suite_yearly_fee_inr is null or suite_yearly_fee_inr >= 0);
alter table public.billing_orders add column if not exists period_days int not null default 30 check (period_days in (30, 365));

-- Plan price in SQL (source of truth; lib/billing.js planQuote mirrors it).
-- Free modules are never sold: no fee, no included credits (they get the monthly allowance instead).
-- 365 days: each module's yearly fee and 12 × its credits; offered only when every paid module picked has a yearly fee
-- (the suite: when suite_yearly_fee_inr is set).
create or replace function public.billing_create_order(p_company uuid, p_kind text, p_amount numeric, p_modules text[], p_suite boolean, p_period_days int)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare v_tenant uuid; s public.billing_settings; v_base numeric; v_credits numeric; v_mods text[] := '{}'; v_id uuid; v_gst numeric;
  v_days int := case when p_kind = 'plan' and p_period_days = 365 then 365 else 30 end; v_missing int;
begin
  select tenant_id into v_tenant from public.companies where id = p_company;
  if v_tenant is null or not public.is_tenant_admin(v_tenant) then raise exception 'only the workspace admin can pay'; end if;
  select * into s from public.billing_settings where id = 1;
  if s.seller_gstin is null or s.seller_state is null then raise exception 'billing is not configured yet'; end if;
  if p_period_days is not null and p_period_days not in (30, 365) then raise exception 'a plan runs for 30 or 365 days'; end if;
  if p_kind = 'topup' then
    v_base := round(coalesce(p_amount, 0));
    if v_base < s.min_topup_inr or v_base > 500000 then raise exception 'top-up must be between % and 5,00,000 rupees', s.min_topup_inr; end if;
    v_credits := v_base;  -- 1 credit = 1 rupee
  elsif p_kind = 'plan' then
    if coalesce(p_suite, false) then
      select array_agg(code order by sort) into v_mods from public.modules where not is_free;
      if v_days = 365 then
        if s.suite_yearly_fee_inr is null then raise exception 'the full suite has no yearly price yet'; end if;
        v_base := s.suite_yearly_fee_inr; v_credits := s.suite_credits * 12;
      else
        v_base := s.suite_fee_inr; v_credits := s.suite_credits;
      end if;
    else
      -- the platform module is always part of a plan (unless it is free)
      select array_agg(code order by sort),
             sum(case when v_days = 365 then yearly_fee_inr else monthly_fee_inr end),
             sum(included_credits * case when v_days = 365 then 12 else 1 end),
             count(*) filter (where yearly_fee_inr is null)
        into v_mods, v_base, v_credits, v_missing
      from public.modules where not is_free and (code = 'platform' or code = any (coalesce(p_modules, '{}')));
      if v_days = 365 and v_missing > 0 then raise exception 'some of these modules have no yearly price yet'; end if;
    end if;
    if coalesce(v_base, 0) <= 0 then raise exception 'pick at least one module'; end if;
  else
    raise exception 'unknown order kind';
  end if;
  v_gst := round(v_base * s.gst_rate / 100, 2);
  insert into public.billing_orders (tenant_id, company_id, kind, modules, suite, credits, base_inr, gst_inr, total_inr, period_days)
  values (v_tenant, p_company, p_kind, coalesce(v_mods, '{}'), coalesce(p_suite, false) and p_kind = 'plan', v_credits, v_base, v_gst, v_base + v_gst, v_days)
  returning id into v_id;
  return jsonb_build_object('id', v_id, 'amount_paise', ((v_base + v_gst) * 100)::bigint, 'base', v_base, 'gst', v_gst, 'credits', v_credits,
    'modules', v_mods, 'period_days', v_days);
end $$;
revoke all on function public.billing_create_order(uuid, text, numeric, text[], boolean, int) from public, anon;
grant execute on function public.billing_create_order(uuid, text, numeric, text[], boolean, int) to authenticated;

-- the old 5-argument call keeps working: a 30-day plan
create or replace function public.billing_create_order(p_company uuid, p_kind text, p_amount numeric, p_modules text[], p_suite boolean)
returns jsonb language sql security definer set search_path to '' as $$
  select public.billing_create_order(p_company, p_kind, p_amount, p_modules, p_suite, 30);
$$;

-- fulfil: the plan period comes from the order (30 or 365 days); everything else unchanged
create or replace function public.billing_fulfil(p_order uuid, p_payment text)
returns uuid language plpgsql security definer set search_path to '' as $$
declare o public.billing_orders; s public.billing_settings; c public.companies; v_bal numeric; v_fy text; v_no int; v_inv uuid;
  v_paid timestamptz := now(); v_ist date := (now() at time zone 'Asia/Kolkata')::date; v_intra boolean; v_desc text; m text; v_len interval;
begin
  select * into o from public.billing_orders where id = p_order for update;
  if o.id is null then raise exception 'order not found'; end if;
  if o.status = 'paid' then return o.invoice_id; end if;
  select * into s from public.billing_settings where id = 1;
  select * into c from public.companies where id = o.company_id;
  v_len := make_interval(days => coalesce(o.period_days, 30));

  if o.credits > 0 then
    insert into public.wallets (tenant_id, balance) values (o.tenant_id, 0) on conflict (tenant_id) do nothing;
    update public.wallets set balance = balance + o.credits, updated_at = now() where tenant_id = o.tenant_id returning balance into v_bal;
    insert into public.credit_ledger (tenant_id, delta, balance_after, reason, ref, created_by)
    values (o.tenant_id, o.credits, v_bal, case when o.kind = 'topup' then 'Credits purchased' else 'Credits included with plan' end, p_payment, o.created_by);
  end if;
  if o.kind = 'plan' then
    foreach m in array o.modules loop
      insert into public.subscriptions (tenant_id, module_code, status, current_period_end)
      values (o.tenant_id, m, 'active', now() + v_len)
      on conflict (tenant_id, module_code) do update set status = 'active',
        current_period_end = case when public.subscriptions.status = 'active' and public.subscriptions.current_period_end > now()
                                  then public.subscriptions.current_period_end + v_len else now() + v_len end;
    end loop;
  end if;

  -- invoice number runs per financial year (April–March, India time)
  v_fy := case when extract(month from v_ist) >= 4 then extract(year from v_ist)::int || '-' || lpad(((extract(year from v_ist)::int + 1) % 100)::text, 2, '0')
               else (extract(year from v_ist)::int - 1) || '-' || lpad((extract(year from v_ist)::int % 100)::text, 2, '0') end;
  insert into private.invoice_counters (fy, last) values (v_fy, 1) on conflict (fy) do update set last = private.invoice_counters.last + 1 returning last into v_no;
  v_intra := lower(coalesce(c.state, '')) = lower(coalesce(s.seller_state, '~'));
  v_desc := case when o.kind = 'topup' then 'Dhandha prepaid credits (' || o.credits || ')'
                 when o.suite then 'Dhandha full suite, ' || coalesce(o.period_days, 30) || ' days, incl. ' || o.credits || ' credits'
                 else 'Dhandha subscription, ' || coalesce(o.period_days, 30) || ' days: ' || array_to_string(o.modules, ', ') || ', incl. ' || o.credits || ' credits' end;
  insert into public.invoices (tenant_id, invoice_no, financial_year, customer_gstin, place_of_supply, taxable_value, cgst, sgst, igst, total,
    razorpay_payment_id, billing_order_id, customer_name, customer_address, description, sac_code, gst_rate, seller_name, seller_gstin, seller_state, seller_address)
  values (o.tenant_id, s.invoice_prefix || '/' || v_fy || '/' || lpad(v_no::text, 4, '0'), v_fy, c.gstin, coalesce(c.state, 'Not given'), o.base_inr,
    case when v_intra then round(o.gst_inr / 2, 2) else 0 end, case when v_intra then o.gst_inr - round(o.gst_inr / 2, 2) else 0 end,
    case when v_intra then 0 else o.gst_inr end, o.total_inr, p_payment, o.id,
    coalesce(c.legal_name, 'Customer'), concat_ws(', ', c.registered_address, c.city, c.state, c.pincode), v_desc, s.sac_code, s.gst_rate,
    s.seller_name, s.seller_gstin, s.seller_state, s.seller_address)
  returning id into v_inv;
  update public.billing_orders set status = 'paid', razorpay_payment_id = p_payment, paid_at = v_paid, invoice_id = v_inv where id = o.id;
  insert into public.audit_log (tenant_id, company_id, action, entity, entity_id, detail)
  values (o.tenant_id, o.company_id, 'payment', 'billing_order', o.id::text,
    jsonb_build_object('total', o.total_inr, 'kind', o.kind, 'payment', p_payment, 'period_days', coalesce(o.period_days, 30)));
  return v_inv;
end $$;

-- Admin → Pricing: module fees (monthly, yearly, free tier) and the suite price
create or replace function public.admin_set_module_tiers(p_code text, p_fee numeric, p_credits numeric, p_yearly numeric, p_free boolean, p_free_credits numeric)
returns void language plpgsql security definer set search_path to '' as $$
begin
  if not public.is_platform_admin() then raise exception 'admins only'; end if;
  if coalesce(p_fee, 0) < 0 or coalesce(p_credits, 0) < 0 or coalesce(p_free_credits, 0) < 0 then
    raise exception 'amounts must be zero or more';
  end if;
  -- a yearly fee of 0 would give the module away for a year inside any paid yearly plan
  if p_yearly is not null and p_yearly <= 0 then raise exception 'the yearly fee must be above zero, or empty for no yearly option'; end if;
  update public.modules set monthly_fee_inr = coalesce(p_fee, monthly_fee_inr), included_credits = coalesce(p_credits, included_credits),
    yearly_fee_inr = p_yearly, is_free = coalesce(p_free, false), free_monthly_credits = coalesce(p_free_credits, 0)
  where code = p_code;
  if not found then raise exception 'unknown module'; end if;
  insert into public.audit_log (action, entity, entity_id, detail)
  values ('update', 'module', p_code, jsonb_build_object('fee', p_fee, 'credits', p_credits, 'yearly', p_yearly, 'free', p_free, 'free_credits', p_free_credits));
end $$;
revoke all on function public.admin_set_module_tiers(text, numeric, numeric, numeric, boolean, numeric) from public, anon;
grant execute on function public.admin_set_module_tiers(text, numeric, numeric, numeric, boolean, numeric) to authenticated;

create or replace function public.admin_set_suite(p_fee numeric, p_credits numeric, p_yearly numeric)
returns void language plpgsql security definer set search_path to '' as $$
begin
  if not public.is_platform_admin() then raise exception 'admins only'; end if;
  if p_fee is null or p_fee <= 0 or p_credits is null or p_credits < 0 or coalesce(p_yearly, 1) <= 0 then
    raise exception 'the suite needs a fee above zero and credits of zero or more';
  end if;
  update public.billing_settings set suite_fee_inr = p_fee, suite_credits = p_credits, suite_yearly_fee_inr = p_yearly, updated_at = now() where id = 1;
  insert into public.audit_log (action, entity, detail)
  values ('update', 'billing_settings', jsonb_build_object('suite_fee_inr', p_fee, 'suite_credits', p_credits, 'suite_yearly_fee_inr', p_yearly));
end $$;
revoke all on function public.admin_set_suite(numeric, numeric, numeric) from public, anon;
grant execute on function public.admin_set_suite(numeric, numeric, numeric) to authenticated;

-- (b) free tier: every workspace gets the free modules' monthly credits on the 1st (India time), once a month
create table if not exists public.free_credit_grants (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  month text not null check (month ~ '^\d{4}-\d{2}$'),
  credits numeric not null,
  modules text[] not null default '{}',
  created_at timestamptz not null default now(),
  primary key (tenant_id, month)
);
alter table public.free_credit_grants enable row level security;
drop policy if exists free_credit_grants_read on public.free_credit_grants;
create policy free_credit_grants_read on public.free_credit_grants for select to authenticated
  using (public.is_tenant_member(tenant_id) or public.is_platform_admin());
-- written only by private.free_credits_monthly (security definer); no insert / update / delete policies or grants
revoke all on public.free_credit_grants from anon;
revoke insert, update, delete, truncate on public.free_credit_grants from authenticated;

create or replace function private.free_credits_monthly(p_month text default null)
returns int language plpgsql security definer set search_path to '' as $$
declare v_month text := coalesce(p_month, to_char(now() at time zone 'Asia/Kolkata', 'YYYY-MM'));
  v_total numeric; v_mods text[]; t record; v_bal numeric; n int := 0;
begin
  if v_month !~ '^\d{4}-\d{2}$' then raise exception 'month must be YYYY-MM'; end if;
  select coalesce(sum(free_monthly_credits), 0), coalesce(array_agg(code order by sort), '{}')
    into v_total, v_mods from public.modules where is_free and free_monthly_credits > 0;
  if v_total <= 0 then return 0; end if;
  -- demo workspaces (public.demo_seed) get nothing, so removing them before go-live leaves no grants behind
  for t in select x.id from public.tenants x
           where not exists (select 1 from public.demo_seed d where d.table_name = 'tenants' and d.row_id = x.id::text) loop
    -- one grant per workspace per month: a second run in the same month adds nothing
    insert into public.free_credit_grants (tenant_id, month, credits, modules) values (t.id, v_month, v_total, v_mods)
    on conflict (tenant_id, month) do nothing;
    if not found then continue; end if;
    insert into public.wallets (tenant_id, balance) values (t.id, 0) on conflict (tenant_id) do nothing;
    update public.wallets set balance = balance + v_total, updated_at = now() where tenant_id = t.id returning balance into v_bal;
    insert into public.credit_ledger (tenant_id, delta, balance_after, reason, ref, created_by)
    values (t.id, v_total, v_bal, 'Free monthly credits', 'free:' || v_month, null);
    n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function private.free_credits_monthly(text) from public, anon, authenticated;

-- 05:43 IST on the 1st (00:13 UTC)
select cron.unschedule('free_credits_monthly') where exists (select 1 from cron.job where jobname = 'free_credits_monthly');
select cron.schedule('free_credits_monthly', '13 0 1 * *', $$select private.free_credits_monthly()$$);
