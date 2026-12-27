-- Only account-owned metadata; the API snapshot itself remains private.
create function ml_performance_internal.catalog_sync_at()
returns timestamptz language sql stable security definer set search_path='' as $$
 select max(s.last_success_at) from public.mercado_livre_manual_syncs s
 join public.marketplace_accounts a on a.id=s.account_id and a.owner_user_id=auth.uid()
 where a.id=public.current_marketplace_account_id() and s.category='produtos'
$$;
revoke all on function ml_performance_internal.catalog_sync_at() from public,anon,authenticated;
grant execute on function ml_performance_internal.catalog_sync_at() to authenticated;

create function public.get_operational_alert_context()
returns jsonb language sql stable security invoker set search_path='' as $$
with active as (select public.current_marketplace_account_id() id),
ad_latest as materialized (select public.get_ads_dashboard_data(null::date,null::date) j),
period as (
 select least(b.max_date,(a.j->'period'->>'end')::date) end_day
 from ml_performance_internal.bounds() b cross join ad_latest a
),
ads as materialized (select public.get_ads_dashboard_data(p.end_day-6,p.end_day) j from period p),
perf as materialized (select s.* from period p cross join lateral ml_performance_internal.source(p.end_day-6,p.end_day) s),
coverage as (
 select coalesce((select sum(period_end-period_start+1) from (select distinct period_start,period_end from perf) q),0)::int perf_days,
 coalesce((select (j->'coverage'->>'sheetDays')::int+(j->'coverage'->>'detailDays')::int from ads),0) ads_days
),
catalog as (
 select l.mlb,l.title from public.listings l join active a on a.id=l.account_id
 where lower(btrim(coalesce(l.status,''))) in ('ativo','active')
),
ad_rows as materialized (
 select r->>'mlb' mlb,r->>'title' title,(r->>'impressions')::bigint impressions,(r->>'clicks')::bigint clicks,
 (r->>'investment')::numeric investment
 from ads cross join lateral jsonb_array_elements(coalesce(j->'listings','[]'::jsonb)) r where nullif(r->>'mlb','') is not null
),
active_ads as (
 select distinct m.mlb_raw mlb from public.ad_metrics m join active a on a.id=m.account_id cross join period p
 where m.period_end=p.end_day and m.period_start>=p.end_day-6 and lower(btrim(coalesce(m.status,''))) in ('ativo','active')
),
perf_by_mlb as (
 select p.mlb,max(c.title) title,sum(p.visits)::bigint visits,sum(p.sales_count)::bigint sales
 from perf p join catalog c on c.mlb=p.mlb group by p.mlb
)
select jsonb_build_object(
 'period',jsonb_build_object('start',p.end_day-6,'end',p.end_day),
 'coverage',jsonb_build_object('performanceDays',v.perf_days,'adsDays',v.ads_days),
 'catalogApiAt',ml_performance_internal.catalog_sync_at(),
 'campaigns',case when v.ads_days=7 then (select j->'campaigns' from ads) else '[]'::jsonb end,
 'ads',coalesce((select jsonb_agg(to_jsonb(r) order by r.impressions desc,r.mlb) from ad_rows r join catalog c using(mlb) join active_ads a using(mlb) where v.ads_days=7),'[]'::jsonb),
 'noSales',coalesce((select jsonb_agg(to_jsonb(r) order by r.visits desc,r.mlb) from perf_by_mlb r where v.perf_days=7 and r.visits>=20 and r.sales=0),'[]'::jsonb),
 'noAds',coalesce((select jsonb_agg(to_jsonb(r) order by r.visits desc,r.mlb) from perf_by_mlb r where v.perf_days=7 and v.ads_days=7 and r.visits>0 and not exists(select 1 from ad_rows ar where ar.mlb=r.mlb)),'[]'::jsonb)
) from period p cross join coverage v
$$;
revoke all on function public.get_operational_alert_context() from public,anon;
grant execute on function public.get_operational_alert_context() to authenticated;
-- New per-account conflict target is backwards compatible until legacy global constraints are removed.
alter table public.operational_tasks add constraint operational_tasks_account_alert_unique unique(account_id,alert_key);
alter table public.alert_resolutions add constraint alert_resolutions_account_alert_unique unique(account_id,alert_key);
