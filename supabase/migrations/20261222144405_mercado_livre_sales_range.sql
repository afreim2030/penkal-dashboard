-- Range-specific sales planner. Existing publicity planner stays unchanged.
create function public.plan_mercado_livre_sales_range(p_account uuid,p_owner uuid,p_run uuid,p_from date,p_to date)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare pending integer; awaiting integer; days jsonb;
begin
 if p_from is null or p_to is null or p_from>p_to or p_to>=(now() at time zone 'America/Sao_Paulo')::date or p_to-p_from>365 then return null; end if;
 if not exists(select 1 from public.marketplace_accounts a where a.id=p_account and a.owner_user_id=p_owner) then return null; end if;
 perform 1 from public.mercado_livre_manual_locks where account_id=p_account and run_id=p_run and category='vendas' and expires_at>clock_timestamp() for update;
 if not found then return null; end if;
 update public.mercado_livre_manual_syncs set coverage_start=least(coalesce(coverage_start,p_from),p_from)
 where account_id=p_account and category='vendas';
 if not found then return null; end if;
 with missing as (
  select g.d::date as day from pg_catalog.generate_series(p_from::timestamp,p_to::timestamp,interval '1 day') g(d)
  where not exists(select 1 from public.mercado_livre_manual_days m where m.account_id=p_account and m.category='vendas' and m.data_day=g.d::date and not m.revalidation_required)
 ), eligible as (select day from missing where not exists(
  select 1 from public.mercado_livre_manual_empty_pending e where e.account_id=p_account and e.category='vendas' and e.data_day=missing.day
 )), next_days as (select day from eligible order by day limit 7)
 select (select count(*)::integer from missing),(select count(*)::integer from missing)-(select count(*)::integer from eligible),
 coalesce((select jsonb_agg(to_char(day,'YYYY-MM-DD') order by day) from next_days),'[]'::jsonb)
 into pending,awaiting,days;
 return jsonb_build_object('days',days,'pending',pending,'awaiting',awaiting,'start',to_char(p_from,'YYYY-MM-DD'),'end',to_char(p_to,'YYYY-MM-DD'));
end $$;
revoke all on function public.plan_mercado_livre_sales_range(uuid,uuid,uuid,date,date) from public,anon,authenticated;
grant execute on function public.plan_mercado_livre_sales_range(uuid,uuid,uuid,date,date) to service_role;
