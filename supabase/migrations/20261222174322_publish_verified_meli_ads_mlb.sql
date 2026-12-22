create table public.mercado_livre_ads_mlb_runs (
 account_id uuid not null references public.marketplace_accounts(id) on delete cascade,
 day date not null,
 id uuid not null unique default gen_random_uuid(),
 status text not null check(status in ('pending','empty','complete','error','preserved')),
 groups jsonb not null default '[]', rows jsonb not null default '[]', campaigns jsonb not null default '[]',
 cursor integer not null default 0 check(cursor>=0), requests integer not null default 0 check(requests>=0),
 published_count integer not null default 0 check(published_count>=0), unlinked_count integer not null default 0 check(unlinked_count>=0),
 error_message text, updated_at timestamptz not null default now(),
 primary key(account_id,day)
);
alter table public.mercado_livre_ads_mlb_runs enable row level security;
revoke all on public.mercado_livre_ads_mlb_runs from public,anon,authenticated;
grant select,insert,update,delete on public.mercado_livre_ads_mlb_runs to service_role;
-- Only the user's own RLS-scoped account is readable/writable; no elevated functions.
create function public.plan_meli_ads_mlb(p_account uuid) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare yesterday date:=(now() at time zone 'America/Sao_Paulo')::date-1; first_day date; result jsonb;
begin
 if auth.uid() is null or p_account is distinct from public.current_marketplace_account_id() then raise exception 'Selecione a conta ativa.'; end if;
 select greatest(yesterday-89,least(yesterday-6,coalesce(min(period_start),yesterday-6))) into first_day
 from public.imports where account_id=p_account and import_type='ad_metrics' and status='completed' and file_hash like 'meli-ads-mlb-v1:%';
 with calendar as (select g::date as dday from generate_series(first_day::timestamp,yesterday::timestamp,interval '1 day') g),
 missing as (select dday from calendar c where not exists(select 1 from public.ad_metrics m where m.account_id=p_account and c.dday between m.period_start and m.period_end) and not exists(select 1 from public.imports i where i.account_id=p_account and i.import_type='ad_metrics' and i.status='completed' and i.file_hash='meli-ads-mlb-v1:'||c.dday::text)),
 next_days as (select dday from missing order by dday limit 7)
 select jsonb_build_object('days',coalesce((select jsonb_agg(dday order by dday) from next_days),'[]'::jsonb),'pending',(select count(*) from missing)) into result;
 return result;
end $$;
revoke all on function public.plan_meli_ads_mlb(uuid) from public,anon;
grant execute on function public.plan_meli_ads_mlb(uuid) to authenticated;
-- Serialize API publication with manual imports, and stop any overlapping source.
create function public.guard_meli_ads_overlap() returns trigger language plpgsql security invoker set search_path='' as $$
declare account uuid; is_api boolean;
begin
 if tg_op='DELETE' then
  if old.source_file='API Mercado Livre Product Ads' then raise exception 'Dados de publicidade sincronizados pela API não podem ser removidos pela importação manual.'; end if;
  if old.account_id is not null then perform pg_advisory_xact_lock(hashtextextended('meli-ads:'||old.account_id::text,0)); end if;
  return old;
 end if;
 account:=new.account_id;
 if account is null then return new; end if;
 perform pg_advisory_xact_lock(hashtextextended('meli-ads:'||account::text,0));
 is_api:=new.source_file='API Mercado Livre Product Ads';
 if not is_api and exists(select 1 from public.imports i where i.account_id=account and i.import_type='ad_metrics' and i.status='completed' and i.file_hash like 'meli-ads-mlb-v1:%' and new.period_start<=i.period_end and new.period_end>=i.period_start) then
  raise exception 'Período já sincronizado pela API. Importe apenas datas sem sincronização para evitar duplicidades.';
 end if;
 if tg_op='UPDATE' and old.source_file='API Mercado Livre Product Ads' and (not is_api or old.account_id is distinct from new.account_id or old.period_start<>new.period_start or old.period_end<>new.period_end) then raise exception 'Dados de publicidade da API preservados.'; end if;
 return new;
end $$;
revoke all on function public.guard_meli_ads_overlap() from public,anon;
grant execute on function public.guard_meli_ads_overlap() to authenticated;
create trigger guard_meli_ads_overlap before insert or update or delete on public.ad_metrics for each row execute function public.guard_meli_ads_overlap();
-- Atomic publication; original uploaded data is never replaced, including ranges.
create function public.publish_meli_ads_mlb_day(p_account uuid,p_day date,p_rows jsonb,p_confirm_empty boolean default false) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare n integer; imp uuid; inserted integer; unlinked integer;
begin
 if auth.uid() is null or p_account is distinct from public.current_marketplace_account_id() then raise exception 'Conta não autorizada.'; end if;
 if p_day is null or p_day>=(now() at time zone 'America/Sao_Paulo')::date or p_day<(now() at time zone 'America/Sao_Paulo')::date-90 then raise exception 'Data não encerrada ou fora do limite.'; end if;
 if jsonb_typeof(p_rows) is distinct from 'array' then raise exception 'Linhas inválidas.'; end if;
 n:=jsonb_array_length(p_rows);
 if n>10000 or (n=0 and not coalesce(p_confirm_empty,false)) then raise exception 'Resultado vazio não confirmado ou limite excedido.'; end if;
 perform pg_advisory_xact_lock(hashtextextended('meli-ads:'||p_account::text,0));
 if exists(select 1 from public.imports where account_id=p_account and file_hash='meli-ads-mlb-v1:'||p_day::text and status='completed') then return jsonb_build_object('status','already','count',0,'unlinked',0); end if;
 if exists(select 1 from public.ad_metrics where account_id=p_account and p_day between period_start and period_end) then return jsonb_build_object('status','preserved','count',0,'unlinked',0); end if;
 if exists(select 1 from jsonb_to_recordset(p_rows) r(mlb text,campaign_name text,impressions bigint,clicks bigint,investment numeric,revenue numeric,direct_sales integer,indirect_sales integer) where mlb is null or mlb !~ '^MLB[0-9]+$' or campaign_name is null or btrim(campaign_name)='' or impressions is null or clicks is null or investment is null or revenue is null or direct_sales is null or indirect_sales is null or least(impressions,clicks,investment,revenue,direct_sales,indirect_sales)<0) then raise exception 'Métricas inválidas.'; end if;
 if (select count(distinct (r->>'mlb',r->>'campaign_name')) from jsonb_array_elements(p_rows) r)<>n then raise exception 'Anúncios duplicados.'; end if;
 insert into public.imports(account_id,import_type,file_name,file_hash,period_start,period_end,status,row_count,error_count,source_exported_at,source_exported_at_source)
 values(p_account,'ad_metrics','API Mercado Livre Product Ads - '||p_day::text,'meli-ads-mlb-v1:'||p_day::text,p_day,p_day,'completed',n,0,clock_timestamp(),'import_time') returning id into imp;
 insert into public.ad_metrics(account_id,period_start,period_end,campaign_name,listing_id,product_id,mlb_raw,impressions,clicks,cpc,ctr,conversion,revenue,investment,acos,roas,direct_sales,indirect_sales,source_file,import_id,ad_title,status,source_row_hash)
 select p_account,p_day,p_day,r.campaign_name,l.id,l.product_id,r.mlb,r.impressions,r.clicks,
 r.investment/nullif(r.clicks,0),r.clicks::numeric/nullif(r.impressions,0),(r.direct_sales+r.indirect_sales)::numeric/nullif(r.clicks,0),
 r.revenue,r.investment,r.investment/nullif(r.revenue,0),r.revenue/nullif(r.investment,0),r.direct_sales,r.indirect_sales,'API Mercado Livre Product Ads',imp,l.title,l.status,
 md5(p_account::text||'|'||p_day::text||'|'||r.campaign_name||'|'||r.mlb)
 from jsonb_to_recordset(p_rows) r(mlb text,campaign_name text,impressions bigint,clicks bigint,investment numeric,revenue numeric,direct_sales integer,indirect_sales integer)
 left join public.listings l on l.account_id=p_account and l.mlb=r.mlb;
 get diagnostics inserted=row_count;
 if inserted<>n then raise exception 'Quantidade gravada divergente.'; end if;
 select count(*) into unlinked from public.ad_metrics where import_id=imp and product_id is null;
 return jsonb_build_object('status','complete','count',inserted,'unlinked',unlinked);
end $$;
revoke all on function public.publish_meli_ads_mlb_day(uuid,date,jsonb,boolean) from public,anon;
grant execute on function public.publish_meli_ads_mlb_day(uuid,date,jsonb,boolean) to authenticated;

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
detailed_imports as (
 select distinct i.period_start as data_day from public.imports i join active_account a on a.account_id=i.account_id
 where i.import_type='ad_metrics' and i.status='completed' and i.file_hash like 'meli-ads-mlb-v1:%'
 and i.period_start=i.period_end and i.period_end < (now() at time zone 'America/Sao_Paulo')::date
 and i.row_count=(select count(*) from public.ad_metrics m where m.account_id=i.account_id and m.import_id=i.id and m.source_file='API Mercado Livre Product Ads')
),
api as (select * from ml_ads_internal.days()),
latest_period as (
  select period_start,period_end from (
    select distinct period_start,period_end from sheet
    union select data_day,data_day from api
    union select data_day,data_day from detailed_imports
  ) p order by period_end desc, period_start asc limit 1
),
selected_period as (
  select coalesce(p_start,l.period_start) as period_start,
    least(coalesce(p_end,l.period_end),(now() at time zone 'America/Sao_Paulo')::date-1) as period_end
  from (select 1) seed left join latest_period l on true
),
ranked_periods as (
  select daterange(period_start,period_end,'[]') as span, row_number() over(order by period_end-period_start desc,period_end desc,period_start desc) as rn
  from (select distinct s.period_start,s.period_end from sheet s cross join selected_period p where s.period_start >= p.period_start and s.period_end <= p.period_end union select d.data_day,d.data_day from detailed_imports d cross join selected_period p where d.data_day between p.period_start and p.period_end) r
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
detail_selected as (select d.data_day from detailed_imports d join sheet_spans s on s.span=daterange(d.data_day,d.data_day,'[]')),
coverage as (
  select (select count(*) from api_selected)::int api_days,
    (select coalesce(sum(upper(span)-lower(span)),0) from sheet_spans)::int-(select count(*) from detail_selected)::int sheet_days,
    (select count(*) from detail_selected)::int detail_days,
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
  'coverage', jsonb_build_object('apiDays', coverage.api_days, 'sheetDays', coverage.sheet_days, 'detailDays', coverage.detail_days, 'requestedDays', coverage.requested_days),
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

CREATE OR REPLACE FUNCTION public.get_profit_api_context(p_start date, p_end date)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
with days as materialized (select * from ml_sales_internal.eligible_days() where data_day between p_start and p_end),
items as (
 select d.data_day,o->>'id' order_id,coalesce(p.sku,nullif(i->'item'->>'seller_sku',''),nullif(i->'item'->>'seller_custom_field','')) sku,
 coalesce(p.name,l.title,i->'item'->>'id') name,l.product_id,(i->>'quantity')::int units,(i->>'quantity')::int*(i->>'unit_price')::numeric revenue,
 case when pc.unit_cost>0 then pc.unit_cost*(i->>'quantity')::int end costs
 from days d cross join lateral jsonb_array_elements(d.snapshot) o cross join lateral jsonb_array_elements(o->'order_items') i
 left join public.listings l on l.account_id=d.account_id and l.mlb=i->'item'->>'id'
 left join public.products p on p.account_id=d.account_id and p.id=l.product_id
 left join public.product_costs pc on pc.account_id=d.account_id and pc.product_id=p.id
 where o->>'status'='paid'
),
sku_rows as (
 select coalesce(sku,'Sem SKU') sku,max(name) name,sum(units) units,sum(revenue) revenue,case when count(costs)=count(*) then sum(costs) end costs
 from items group by coalesce(sku,'Sem SKU'),case when sku is null then name else null end
),
ads_by_sku as (
 select p.sku,sum(m.investment) ads_investment
 from public.ad_metrics m join days d on m.account_id=d.account_id and m.period_start=d.data_day and m.period_end=d.data_day
 join public.products p on p.id=m.product_id and p.account_id=m.account_id
 group by p.sku
),
coverage as (
 select distinct coverage_date from public.sales_import_coverage where account_id=public.get_active_marketplace_account_id() and coverage_status='complete' and coverage_date between p_start and p_end
 union select data_day from days
)
select jsonb_build_object('apiDays',(select count(*) from days),'completeDays',(select count(*) from coverage),'revenue',coalesce((select sum(revenue) from items),0),'units',coalesce((select sum(units) from items),0),'orders',(select count(distinct order_id) from items),'rows',coalesce((select jsonb_agg(to_jsonb(s)||jsonb_build_object('adsInvestment',a.ads_investment) order by s.revenue desc) from sku_rows s left join ads_by_sku a on a.sku=s.sku),'[]'::jsonb));
$function$
;
CREATE OR REPLACE FUNCTION public.get_profit_by_product(p_start date, p_end date)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
with active as (
  select public.get_active_marketplace_account_id() as account_id
),
package_values as (
  select
    child.id as item_id,
    (
      coalesce(child.product_revenue, child.gross_amount, child.unit_price * child.quantity, 0)
      / nullif(
        sum(coalesce(child.product_revenue, child.gross_amount, child.unit_price * child.quantity, 0))
          over (partition by parent.id),
        0
      )
    ) as item_share,
    parent.net_amount as parent_net_amount,
    abs(coalesce(parent.sale_fee_tax, parent.fees, 0)) + abs(coalesce(parent.installment_fee, 0)) as parent_fees,
    greatest(0, abs(coalesce(parent.shipping_fee, 0)) - greatest(coalesce(parent.shipping_revenue, 0), 0))
      + abs(coalesce(parent.exchange_shipping_cost, 0))
      + abs(coalesce(parent.declared_dimensions_shipping_cost, 0))
      + abs(coalesce(parent.dimensions_difference_cost, 0)) as parent_shipping,
    abs(coalesce(parent.discounts_bonuses, 0)) + abs(coalesce(parent.cancellations_refunds, 0)) as parent_adjustments
  from public.sales parent
  join public.sales child
    on child.account_id = parent.account_id
   and child.package_parent_sale_number = parent.sale_number
   and child.record_type = 'sale_item'
  where parent.record_type = 'package_summary'
    and parent.net_amount is not null
),
complete_days as (
  select distinct c.coverage_date
  from public.sales_import_coverage c
  cross join active a
  where c.account_id = a.account_id
    and c.coverage_status = 'complete'
    and c.coverage_date between p_start and p_end
),
items as (
  select
    s.product_id,
    s.quantity,
    coalesce(s.product_revenue, s.gross_amount, s.unit_price * s.quantity, 0) as gross_revenue,
    coalesce(
      package_values.parent_net_amount * package_values.item_share,
      s.net_amount,
      coalesce(s.product_revenue, s.gross_amount, s.unit_price * s.quantity, 0)
        - abs(coalesce(s.sale_fee_tax, s.fees, 0))
        - abs(coalesce(s.installment_fee, 0))
        - greatest(0, abs(coalesce(s.shipping_fee, 0)) - greatest(coalesce(s.shipping_revenue, 0), 0))
        - abs(coalesce(s.exchange_shipping_cost, 0))
        - abs(coalesce(s.declared_dimensions_shipping_cost, 0))
        - abs(coalesce(s.dimensions_difference_cost, 0))
        - abs(coalesce(s.discounts_bonuses, 0))
        - abs(coalesce(s.cancellations_refunds, 0))
    ) as net_received,
    abs(coalesce(s.sale_fee_tax, s.fees, 0))
      + abs(coalesce(s.installment_fee, 0))
      + coalesce(package_values.parent_fees * package_values.item_share, 0) as fees,
    greatest(0, abs(coalesce(s.shipping_fee, 0)) - greatest(coalesce(s.shipping_revenue, 0), 0))
      + abs(coalesce(s.exchange_shipping_cost, 0))
      + abs(coalesce(s.declared_dimensions_shipping_cost, 0))
      + abs(coalesce(s.dimensions_difference_cost, 0))
      + coalesce(package_values.parent_shipping * package_values.item_share, 0) as shipping_costs,
    abs(coalesce(s.discounts_bonuses, 0))
      + abs(coalesce(s.cancellations_refunds, 0))
      + coalesce(package_values.parent_adjustments * package_values.item_share, 0) as adjustments,
    coalesce(pc.unit_cost, 0) * s.quantity as product_costs
  from public.sales s
  cross join active a
  join complete_days d on d.coverage_date = (s.sale_date at time zone 'America/Sao_Paulo')::date
  left join package_values on package_values.item_id = s.id
  left join public.product_costs pc on pc.product_id = s.product_id and pc.account_id = s.account_id
  where s.account_id = a.account_id
    and s.record_type = 'sale_item'
    and not coalesce(s.cancelled, false)
),
sales_data as (
  select
    i.product_id,
    max(p.sku) as sku,
    max(p.name) as name,
    sum(i.quantity) as units,
    sum(i.gross_revenue) as revenue,
    sum(i.net_received) as net_received,
    sum(i.product_costs) as product_costs,
    sum(i.fees) as fees,
    sum(i.shipping_costs) as shipping_costs,
    sum(i.adjustments) as adjustments,
    sum(i.gross_revenue - i.net_received - i.fees - i.shipping_costs - i.adjustments) as coupon_costs
  from items i
  left join public.products p on p.id = i.product_id
  group by i.product_id
),
ads as (
  select m.product_id, sum(m.investment) as investment
  from public.ad_metrics m
  cross join active a
  where m.account_id = a.account_id
    and m.period_start = m.period_end
    and m.period_start between p_start and p_end
    and exists(select 1 from complete_days d where d.coverage_date=m.period_start)
    and m.product_id is not null
  group by m.product_id
)
select coalesce(
  jsonb_agg(
    jsonb_build_object(
      'sku', coalesce(s.sku, 'Sem SKU'),
      'name', coalesce(s.name, 'Produto não vinculado'),
      'units', s.units,
      'revenue', s.revenue,
      'netReceived', s.net_received,
      'productCosts', s.product_costs,
      'fees', s.fees,
      'shippingCosts', s.shipping_costs,
      'adjustments', s.adjustments,
      'couponCosts', s.coupon_costs,
      'operationalCosts', s.fees + s.shipping_costs + s.adjustments + s.coupon_costs,
      'adsInvestment', coalesce(a.investment, 0),
      'afterAds', s.net_received - s.product_costs - coalesce(a.investment, 0)
    )
    order by (s.net_received - s.product_costs - coalesce(a.investment, 0)) asc
  ),
  '[]'::jsonb
)
from sales_data s
left join ads a on a.product_id = s.product_id;
$function$
;

create function public.get_meli_product_ads_7d() returns jsonb language sql stable security invoker set search_path='' as $$
with active as (select public.current_marketplace_account_id() account_id),
period as (select (now() at time zone 'America/Sao_Paulo')::date-7 start_day,(now() at time zone 'America/Sao_Paulo')::date-1 end_day),
rows as (select m.* from public.ad_metrics m join active a on a.account_id=m.account_id cross join period p where m.period_start=m.period_end and m.period_start between p.start_day and p.end_day),
coverage as (select period_start as covered_day from rows union select i.period_start from public.imports i join active a on a.account_id=i.account_id cross join period p where i.import_type='ad_metrics' and i.status='completed' and i.file_hash like 'meli-ads-mlb-v1:%' and i.row_count=0 and i.period_start=i.period_end and i.period_start between p.start_day and p.end_day),
products as (select p.sku,sum(r.investment) investment,sum(r.revenue) revenue from rows r join public.products p on p.id=r.product_id and p.account_id=r.account_id group by p.sku)
select jsonb_build_object('days',(select count(*) from coverage),'unlinkedInvestment',coalesce((select sum(investment) from rows where product_id is null),0),'rows',coalesce((select jsonb_agg(to_jsonb(p)) from products p),'[]'::jsonb));
$$;
revoke all on function public.get_meli_product_ads_7d() from public,anon;
grant execute on function public.get_meli_product_ads_7d() to authenticated;
