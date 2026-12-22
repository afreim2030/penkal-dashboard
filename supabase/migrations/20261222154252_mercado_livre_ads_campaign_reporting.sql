create schema if not exists ml_ads_internal;
revoke all on schema ml_ads_internal from public, anon;
grant usage on schema ml_ads_internal to authenticated;
create or replace function ml_ads_internal.days()
returns table(data_day date, snapshot jsonb)
language sql stable security definer set search_path = ''
as $$
select d.data_day,d.snapshot
from public.mercado_livre_manual_days d
join public.marketplace_accounts a on a.id=d.account_id
where a.id=public.get_active_marketplace_account_id() and a.owner_user_id=auth.uid()
and d.category='publicidade' and not coalesce(d.revalidation_required,false)
and d.data_day < (now() at time zone 'America/Sao_Paulo')::date
and case when jsonb_typeof(d.snapshot)='array' then jsonb_array_length(d.snapshot)=d.record_count else false end
and not exists (select 1 from jsonb_array_elements(case when jsonb_typeof(d.snapshot)='array' then d.snapshot else '[]'::jsonb end) v where v->>'id' is null or v->>'name' is null or v->'metrics'->>'cost' is null or v->'metrics'->>'total_amount' is null or v->'metrics'->>'clicks' is null or v->'metrics'->>'prints' is null or v->'metrics'->>'units_quantity' is null)
and d.record_count=(select count(distinct v->>'id') from jsonb_array_elements(case when jsonb_typeof(d.snapshot)='array' then d.snapshot else '[]'::jsonb end) v);
$$;
revoke all on function ml_ads_internal.days() from public, anon;
grant execute on function ml_ads_internal.days() to authenticated;
CREATE OR REPLACE FUNCTION public.get_ads_dashboard_data(p_start date DEFAULT NULL::date, p_end date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO 'public', 'pg_temp'
AS $function$
with recursive active_account as (
  select public.get_active_marketplace_account_id() as account_id
),
sheet as (
  select m.* from public.ad_metrics m join active_account a on a.account_id=m.account_id
  where m.period_end < (now() at time zone 'America/Sao_Paulo')::date and m.period_start<=m.period_end
),
api as (select * from ml_ads_internal.days()),
latest_period as (
  select period_start,period_end from (
    select distinct period_start,period_end from sheet
    union select data_day,data_day from api
  ) p order by period_end desc, period_start asc limit 1
),
selected_period as (
  select coalesce(p_start,l.period_start) as period_start,
    least(coalesce(p_end,l.period_end),(now() at time zone 'America/Sao_Paulo')::date-1) as period_end
  from (select 1) seed left join latest_period l on true
),
ranked_periods as (
  select daterange(period_start,period_end,'[]') as span, row_number() over(order by period_end-period_start desc,period_end desc,period_start desc) as rn
  from (select distinct s.period_start,s.period_end from sheet s cross join selected_period p where s.period_start >= p.period_start and s.period_end <= p.period_end) r
),
picked as (
  select 0::bigint rn, array[]::daterange[] spans
  union all
  select r.rn,case when exists(select 1 from unnest(p.spans) s where s && r.span) then p.spans else array_append(p.spans,r.span) end
  from picked p join ranked_periods r on r.rn=p.rn+1
),
sheet_spans as (select unnest(spans) span from (select spans from picked order by rn desc limit 1) p),
api_selected as (
  select a.* from api a cross join selected_period p where a.data_day between p.period_start and p.period_end
  and not exists(select 1 from sheet_spans s where s.span @> a.data_day)
),
coverage as (
  select (select count(*) from api_selected)::int api_days,
    (select coalesce(sum(upper(span)-lower(span)),0) from sheet_spans)::int sheet_days,
    greatest(0,coalesce((select period_end-period_start+1 from selected_period),0))::int requested_days
),
scoped as (
  select s.campaign_name,s.mlb_raw,s.listing_id,s.ad_title,s.investment,s.revenue,s.impressions,s.clicks,s.direct_sales,s.indirect_sales,false as api_row,null::bigint as api_units
  from sheet s join sheet_spans sp on sp.span=daterange(s.period_start,s.period_end,'[]')
  union all
  select v->>'name',null::text,null::uuid,null::text,(v->'metrics'->>'cost')::numeric,(v->'metrics'->>'total_amount')::numeric,
  (v->'metrics'->>'prints')::bigint,(v->'metrics'->>'clicks')::bigint,null::integer,null::integer,true,(v->'metrics'->>'units_quantity')::bigint
  from api_selected a cross join lateral jsonb_array_elements(a.snapshot) v
),
summary as (
  select
    coalesce(sum(investment), 0)::numeric as investment,
    coalesce(sum(revenue), 0)::numeric as revenue,
    coalesce(sum(impressions), 0)::bigint as impressions,
    coalesce(sum(clicks), 0)::bigint as clicks,
    coalesce(sum(direct_sales), 0)::bigint as direct_sales,
    coalesce(sum(indirect_sales), 0)::bigint as indirect_sales,
    count(distinct campaign_name)::bigint as campaigns,
    count(*)::bigint as rows,
    coalesce(sum(api_units),0)::bigint as api_units
  from scoped
),
campaigns as (
  select coalesce(jsonb_agg(jsonb_build_object(
    'campaignName', r.campaign_name, 'investment', r.investment, 'revenue', r.revenue,
    'impressions', r.impressions, 'clicks', r.clicks, 'sales', r.sales, 'salesComplete', r.sales_complete, 'apiUnits', r.api_units,
    'ctr', case when r.impressions > 0 then r.clicks::numeric / r.impressions else 0 end,
    'cpc', case when r.clicks > 0 then r.investment / r.clicks else 0 end,
    'acos', case when r.revenue > 0 then r.investment / r.revenue else null end,
    'roas', case when r.investment > 0 then r.revenue / r.investment else null end
  ) order by r.investment desc, r.revenue desc), '[]'::jsonb) as value
  from (
    select campaign_name, coalesce(sum(investment),0)::numeric investment, coalesce(sum(revenue),0)::numeric revenue,
      coalesce(sum(impressions),0)::bigint impressions, coalesce(sum(clicks),0)::bigint clicks,
      (coalesce(sum(direct_sales),0)+coalesce(sum(indirect_sales),0))::bigint sales,
      not bool_or(api_row) as sales_complete, coalesce(sum(api_units),0)::bigint api_units
    from scoped group by campaign_name
  ) r
),
listings_rank as (
  select coalesce(jsonb_agg(jsonb_build_object(
    'mlb', r.mlb_raw, 'title', r.title, 'investment', r.investment, 'revenue', r.revenue,
    'impressions', r.impressions, 'clicks', r.clicks, 'sales', r.sales,
    'acos', case when r.revenue > 0 then r.investment / r.revenue else null end,
    'roas', case when r.investment > 0 then r.revenue / r.investment else null end
  ) order by r.investment desc, r.revenue desc), '[]'::jsonb) as value
  from (
    select scoped.mlb_raw,
      coalesce(max(listings.title), max(scoped.ad_title), max(scoped.mlb_raw), 'Sem anúncio') as title,
      coalesce(sum(scoped.investment),0)::numeric investment,
      coalesce(sum(scoped.revenue),0)::numeric revenue,
      coalesce(sum(scoped.impressions),0)::bigint impressions,
      coalesce(sum(scoped.clicks),0)::bigint clicks,
      (coalesce(sum(scoped.direct_sales),0)+coalesce(sum(scoped.indirect_sales),0))::bigint sales
    from scoped
    left join public.listings on listings.id = scoped.listing_id
    where not scoped.api_row
    group by scoped.mlb_raw
  ) r
)
select jsonb_build_object(
  'period', case when selected_period.period_start is null then null else jsonb_build_object('start', selected_period.period_start, 'end', selected_period.period_end) end,
  'coverage', jsonb_build_object('apiDays', coverage.api_days, 'sheetDays', coverage.sheet_days, 'requestedDays', coverage.requested_days),
  'summary', jsonb_build_object(
    'investment', summary.investment, 'revenue', summary.revenue, 'impressions', summary.impressions,
    'clicks', summary.clicks, 'sales', summary.direct_sales + summary.indirect_sales,
    'apiUnits', summary.api_units, 'salesComplete', coverage.api_days=0,
    'directSales', summary.direct_sales, 'indirectSales', summary.indirect_sales,
    'campaigns', summary.campaigns, 'rows', summary.rows,
    'ctr', case when summary.impressions > 0 then summary.clicks::numeric / summary.impressions else 0 end,
    'cpc', case when summary.clicks > 0 then summary.investment / summary.clicks else 0 end,
    'acos', case when summary.revenue > 0 then summary.investment / summary.revenue else null end,
    'roas', case when summary.investment > 0 then summary.revenue / summary.investment else null end
  ),
  'campaigns', campaigns.value,
  'listings', listings_rank.value
)
from summary cross join coverage cross join campaigns cross join listings_rank left join selected_period on true;
$function$
;
