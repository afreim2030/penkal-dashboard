-- Explicit date range for manually selected Product Ads dates. The legacy
-- planner stays available to older clients; all publication guards remain.
create or replace function public.plan_meli_ads_mlb_range(p_account uuid,p_from date,p_to date)
returns jsonb
language plpgsql stable security invoker set search_path to ''
as $function$
declare yesterday date:=(now() at time zone 'America/Sao_Paulo')::date-1; result jsonb;
begin
 if auth.uid() is null or p_account is distinct from public.current_marketplace_account_id() then raise exception 'Selecione a conta ativa.'; end if;
 if p_from is null or p_to is null or p_from>p_to or p_to>yesterday or p_from<yesterday-89 then raise exception 'Selecione datas encerradas nos últimos 90 dias.'; end if;
 with calendar as (select g::date as dday from generate_series(p_from::timestamp,p_to::timestamp,interval '1 day') g),
 missing as (
 select dday from calendar c
 where not exists(select 1 from public.ad_metrics m where m.account_id=p_account and c.dday between m.period_start and m.period_end)
 and not exists(select 1 from public.imports i where i.account_id=p_account and i.import_type='ad_metrics' and i.status='completed' and i.file_hash='meli-ads-mlb-v1:'||c.dday::text)
 ),
 next_days as (select dday from missing order by dday limit 7)
 select jsonb_build_object('days',coalesce((select jsonb_agg(dday order by dday) from next_days),'[]'::jsonb),'pending',(select count(*) from missing)) into result;
 return result;
end
$function$;
revoke all on function public.plan_meli_ads_mlb_range(uuid,date,date) from public,anon;
grant execute on function public.plan_meli_ads_mlb_range(uuid,date,date) to authenticated;
