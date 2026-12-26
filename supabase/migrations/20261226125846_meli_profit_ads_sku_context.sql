create function public.get_profit_ads_context(p_start date,p_end date) returns jsonb
language sql stable set search_path='' as $$
with ads as materialized(select public.get_ads_dashboard_data(p_start,p_end) d),
active as materialized(select public.get_active_marketplace_account_id() account_id),
mapping as (
 select m.mlb_raw, count(distinct m.product_id) as candidates,min(m.product_id::text)::uuid product_id
 from public.ad_metrics m join active a on a.account_id=m.account_id
 where m.period_start>=p_start and m.period_end<=p_end and m.mlb_raw is not null
 group by m.mlb_raw
), mapped as (
 select p.sku,p.name,(r->>'investment')::numeric investment
 from ads cross join lateral jsonb_array_elements(coalesce(d->'listings','[]'::jsonb)) r
 cross join active a
 left join mapping m on m.mlb_raw=r->>'mlb'
 left join public.listings l on l.account_id=a.account_id and l.mlb=r->>'mlb'
 left join public.products p on p.account_id=a.account_id and p.id=case when m.candidates=1 then m.product_id when coalesce(m.candidates,0)=0 then l.product_id end
), skus as (
 select sku,max(name) name,sum(investment) investment
 from mapped where nullif(sku,'') is not null group by sku
)
select jsonb_build_object('summary',d->'summary','coverage',d->'coverage',
 'skuRows',coalesce((select jsonb_agg(to_jsonb(s) order by s.investment desc) from skus s),'[]'::jsonb),
 'unattributed',coalesce((d->'summary'->>'investment')::numeric,0)-coalesce((select sum(investment) from skus),0))
from ads;
$$;
revoke all on function public.get_profit_ads_context(date,date) from public,anon;
grant execute on function public.get_profit_ads_context(date,date) to authenticated;
notify pgrst,'reload schema';