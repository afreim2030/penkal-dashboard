-- A partial refund is attributable to a SKU only if there is a single
-- order line and the payment, gross amount and paid balance agree exactly.
-- Never infer a returned quantity or a refunded fee from money alone.
create or replace function ml_sales_internal.confirmed_partial_refund(o jsonb)
returns numeric
language plpgsql immutable security invoker set search_path = ''
as $refund$
declare p jsonb; i jsonb; gross numeric; paid numeric; total numeric:=0; refunded numeric:=0; tx numeric; ref numeric; ids text[]:=array[]::text[];
begin
 if o->>'status'='paid' then return 0; end if;
 if o->>'status' is distinct from 'partially_refunded'
    or jsonb_typeof(o->'order_items') is distinct from 'array'
    or jsonb_typeof(o->'financial_payments') is distinct from 'array' then return null; end if;
 if jsonb_array_length(o->'order_items')<>1 or jsonb_array_length(o->'financial_payments')=0 then return null; end if;
 i:=o->'order_items'->0;
 if jsonb_typeof(i->'quantity') is distinct from 'number' or jsonb_typeof(i->'unit_price') is distinct from 'number'
    or jsonb_typeof(o->'total_amount') is distinct from 'number' or jsonb_typeof(o->'paid_amount') is distinct from 'number' then return null; end if;
 gross:=(i->>'quantity')::numeric*(i->>'unit_price')::numeric;
 paid:=(o->>'paid_amount')::numeric;
 if gross<=0 or gross<>(o->>'total_amount')::numeric or paid<=0 or paid>=gross then return null; end if;
 for p in select value from jsonb_array_elements(o->'financial_payments') loop
  if coalesce(p->>'id','') !~ '^[0-9]+$' or p->>'id'=any(ids)
     or coalesce(p->>'status','') not in ('approved','partially_refunded','refunded')
     or jsonb_typeof(p->'transactionAmount') is distinct from 'number'
     or jsonb_typeof(p->'refundedAmount') is distinct from 'number' then return null; end if;
  ids:=array_append(ids,p->>'id');
  tx:=(p->>'transactionAmount')::numeric; ref:=(p->>'refundedAmount')::numeric;
  if tx<=0 or ref<0 or ref>tx or tx<>trunc(tx) or ref<>trunc(ref) then return null; end if;
  total:=total+tx; refunded:=refunded+ref;
 end loop;
 if total<>gross*100 or total-refunded<>paid*100 or refunded<=0 then return null; end if;
 return refunded/100;
end;
$refund$;
revoke all on function ml_sales_internal.confirmed_partial_refund(jsonb) from public, anon;
grant execute on function ml_sales_internal.confirmed_partial_refund(jsonb) to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_products_dashboard_data()
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO 'public', 'pg_temp'
AS $function$
with api_days as materialized (select * from ml_sales_internal.eligible_days()),
operational_coverage as (
 select coverage_date,coverage_status from public.sales_import_coverage
 union all select data_day,'complete'::text from api_days
), operational_sales as (
 select s.sale_date,s.record_type,s.sale_number,s.quantity,s.sku_raw,s.product_id,s.sale_status,s.cancelled,s.cancellations_refunds,s.gross_amount,s.product_revenue,s.unit_price from public.sales s
 union all
 select (o->>'date_closed')::timestamptz,'sale_item'::text,o->>'id',(i->>'quantity')::integer,
 coalesce(p.sku,nullif(i->'item'->>'seller_sku',''),nullif(i->'item'->>'seller_custom_field','')),
 l.product_id,case when o->>'status'='cancelled' then 'Venda cancelada. Não envie.' when o->>'status'='partially_refunded' then 'Reembolso parcial (API)' else 'Pago (API)' end,
 o->>'status'='cancelled',null::numeric,
 (i->>'unit_price')::numeric*(i->>'quantity')::integer,null::numeric,(i->>'unit_price')::numeric
 from api_days d cross join lateral jsonb_array_elements(d.snapshot) o cross join lateral jsonb_array_elements(o->'order_items') i
 left join public.listings l on l.account_id=d.account_id and l.mlb=i->'item'->>'id'
 left join public.products p on p.id=l.product_id and p.account_id=d.account_id
), effective_coverage as (
  select
    coverage_date,
    case
      when bool_or(coverage_status = 'complete') then 'complete'
      when bool_or(coverage_status = 'partial') then 'partial'
      else 'unknown'
    end as coverage_status
  from operational_coverage
  group by coverage_date
), bounds as (
  select
    max(coverage_date) filter (where coverage_status = 'complete') as max_complete_date,
    count(*) filter (
      where coverage_status = 'complete'
        and coverage_date between
          (select max(coverage_date) filter (where coverage_status = 'complete') from effective_coverage) - 6
          and (select max(coverage_date) filter (where coverage_status = 'complete') from effective_coverage)
    ) as current7_days,
    count(*) filter (
      where coverage_status = 'complete'
        and coverage_date between
          (select max(coverage_date) filter (where coverage_status = 'complete') from effective_coverage) - 13
          and (select max(coverage_date) filter (where coverage_status = 'complete') from effective_coverage) - 7
    ) as previous7_days,
    count(*) filter (
      where coverage_status = 'complete'
        and coverage_date between
          (select max(coverage_date) filter (where coverage_status = 'complete') from effective_coverage) - 29
          and (select max(coverage_date) filter (where coverage_status = 'complete') from effective_coverage)
    ) as available30_days
  from effective_coverage
), valid_sales as (
  select
    sales.product_id,
    sales.quantity,
    coalesce(
      sales.gross_amount,
      sales.product_revenue,
      case when sales.unit_price is not null and sales.quantity is not null
        then sales.unit_price * sales.quantity end,
      0
    )::numeric as revenue,
    (sales.sale_date at time zone 'America/Sao_Paulo')::date as business_date
  from operational_sales sales
  join effective_coverage coverage
    on coverage.coverage_date = (sales.sale_date at time zone 'America/Sao_Paulo')::date
   and coverage.coverage_status = 'complete'
  where sales.record_type = 'sale_item' and not coalesce(sales.cancelled,false)
    and (sales.sale_status is null or sales.sale_status not in (
      'Cancelada pelo comprador',
      'Venda cancelada. Não envie.',
      'Pacote cancelado pelo Mercado Livre'
    ))
    and coalesce(sales.cancellations_refunds, 0) >= 0
), sales_by_product as (
  select
    valid_sales.product_id,
    coalesce(sum(quantity) filter (
      where business_date between bounds.max_complete_date - 29 and bounds.max_complete_date
    ), 0)::bigint as units_period,
    coalesce(sum(revenue) filter (
      where business_date between bounds.max_complete_date - 29 and bounds.max_complete_date
    ), 0)::numeric as revenue_period,
    coalesce(sum(quantity) filter (
      where business_date between bounds.max_complete_date - 6 and bounds.max_complete_date
    ), 0)::bigint as units_current7,
    coalesce(sum(quantity) filter (
      where business_date between bounds.max_complete_date - 13 and bounds.max_complete_date - 7
    ), 0)::bigint as units_previous7,
    max(business_date) as last_sale_date
  from valid_sales
  cross join bounds
  group by valid_sales.product_id
), latest_full_date as (
  select max(snapshot_at) as snapshot_at
  from public.full_inventory_snapshots
), full_by_product as (
  select
    snapshots.product_id,
    sum(coalesce(snapshots.quantity_full, 0))::bigint as full_stock,
    sum(coalesce(snapshots.units_affect_stock_time, 0))::bigint as stock_time_affected
  from public.full_inventory_snapshots snapshots
  join latest_full_date latest on snapshots.snapshot_at = latest.snapshot_at
  group by snapshots.product_id
), listing_state as (
  select
    product_id,
    count(*)::bigint as listing_count,
    count(*) filter (where lower(coalesce(status, '')) = 'ativo')::bigint as active_listings,
    case
      when count(*) filter (where lower(coalesce(status, '')) = 'ativo') > 0 then 'Ativo'
      when count(*) > 0 then 'Inativo'
      else 'Sem anúncio'
    end as status
  from public.listings
  where product_id is not null
  group by product_id
), performance_bounds as (
  select max_date from ml_performance_internal.bounds()
), performance_by_product as (
  select
    l.product_id,
    sum(coalesce(performance.visits, 0))::bigint as visits,
    sum(coalesce(performance.sales_count, 0))::bigint as sales,
    case when sum(coalesce(performance.visits, 0)) > 0
      then sum(coalesce(performance.sales_count, 0))::numeric / sum(performance.visits)
      else null end as conversion
  from performance_bounds pb
  cross join lateral ml_performance_internal.source(pb.max_date-6,pb.max_date) performance
  join public.listings l on l.account_id=public.get_active_marketplace_account_id() and l.mlb=performance.mlb
  where l.product_id is not null
  group by l.product_id
), product_rows as (
  select
    products.id,
    products.sku,
    products.name,
    products.category,
    coalesce(listing_state.status, 'Sem anúncio') as status,
    coalesce(listing_state.listing_count, 0) as listing_count,
    coalesce(listing_state.active_listings, 0) as active_listings,
    coalesce(full_by_product.full_stock, 0) as full_stock,
    coalesce(full_by_product.stock_time_affected, 0) as stock_time_affected,
    coalesce(sales_by_product.units_period, 0) as units_period,
    coalesce(sales_by_product.revenue_period, 0) as revenue_period,
    case when bounds.current7_days = 7 then coalesce(sales_by_product.units_current7, 0) else null end as units_current7,
    case when bounds.previous7_days = 7 then coalesce(sales_by_product.units_previous7, 0) else null end as units_previous7,
    case
      when bounds.current7_days = 7 and bounds.previous7_days = 7
        and coalesce(sales_by_product.units_previous7, 0) > 0
      then (coalesce(sales_by_product.units_current7, 0) - sales_by_product.units_previous7)::numeric
        / sales_by_product.units_previous7
      else null
    end as trend7,
    sales_by_product.last_sale_date,
    case when sales_by_product.last_sale_date is not null
      then (now() at time zone 'America/Sao_Paulo')::date - sales_by_product.last_sale_date
      else null end as days_since_sale,
    performance_by_product.visits,
    performance_by_product.sales as performance_sales,
    performance_by_product.conversion
  from public.products products
  cross join bounds
  left join listing_state on listing_state.product_id = products.id
  left join full_by_product on full_by_product.product_id = products.id
  left join sales_by_product on sales_by_product.product_id = products.id
  left join performance_by_product on performance_by_product.product_id = products.id
)
select jsonb_build_object(
  'asOf', jsonb_build_object(
    'salesDate', bounds.max_complete_date,
    'salesDaysAvailable', bounds.available30_days,
    'fullSnapshotAt', latest_full_date.snapshot_at,
    'performanceDate', performance_bounds.max_date,
    'current7Complete', bounds.current7_days = 7,
    'previous7Complete', bounds.previous7_days = 7
  ),
  'summary', jsonb_build_object(
    'products', count(*),
    'activeProducts', count(*) filter (where status = 'Ativo'),
    'withFullStock', count(*) filter (where full_stock > 0),
    'stockTimeAffectedUnits', coalesce(sum(stock_time_affected), 0),
    'unitsPeriod', coalesce(sum(units_period), 0),
    'revenuePeriod', coalesce(sum(revenue_period), 0)
  ),
  'products', coalesce(jsonb_agg(jsonb_build_object(
    'sku', sku,
    'name', name,
    'category', category,
    'status', status,
    'listingCount', listing_count,
    'activeListings', active_listings,
    'fullStock', full_stock,
    'stockTimeAffected', stock_time_affected,
    'unitsPeriod', units_period,
    'revenuePeriod', revenue_period,
    'unitsCurrent7', units_current7,
    'unitsPrevious7', units_previous7,
    'trend7', trend7,
    'lastSaleDate', last_sale_date,
    'daysSinceSale', days_since_sale,
    'visits7', visits,
    'performanceSales7', performance_sales,
    'conversion7', conversion
  ) order by units_period desc, full_stock desc, sku), '[]'::jsonb)
)
from product_rows, bounds, latest_full_date, performance_bounds
cross join lateral (select 1) dummy
where true
group by bounds.max_complete_date, bounds.available30_days, bounds.current7_days, bounds.previous7_days,
  latest_full_date.snapshot_at, performance_bounds.max_date;
$function$;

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
 where o->>'status' in ('paid','partially_refunded')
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
$function$;

CREATE OR REPLACE FUNCTION public.get_profit_operational_context(p_start date, p_end date)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
with days as materialized (
 select * from ml_sales_internal.eligible_days() where data_day between p_start and p_end
), collected as materialized (
 select d.account_id,d.data_day,f.result,f.complete
 from days d join public.mercado_livre_financial_days f on f.account_id=d.account_id and f.data_day=d.data_day and f.source_snapshot=d.snapshot
), financial_lines as (
 select c.account_id,c.data_day,r->>'orderId' order_id,(r->>'index')::int line_index,
 (r->>'fees')::numeric/100 fees,(r->>'freight')::numeric/100 freight,(r->>'coupons')::numeric/100 coupons,
 coalesce((r->>'ready')::boolean,false) ready
 from collected c cross join lateral jsonb_array_elements(c.result) r
), items as (
 select d.data_day,coalesce(p.sku,nullif(i->'item'->>'seller_sku',''),nullif(i->'item'->>'seller_custom_field','')) sku,
 coalesce(p.name,l.title,i->'item'->>'id') name,
 (i->>'quantity')::int units,(i->>'quantity')::int*(i->>'unit_price')::numeric revenue,
 case when pc.unit_cost>0 then pc.unit_cost*(i->>'quantity')::int end costs,
 f.fees,f.freight,f.coupons,ml_sales_internal.confirmed_partial_refund(o) refund,coalesce(f.ready,false) and o->>'status'='paid' ready
 from days d cross join lateral jsonb_array_elements(d.snapshot) o cross join lateral jsonb_array_elements(o->'order_items') with ordinality as items(i,idx)
 left join public.listings l on l.account_id=d.account_id and l.mlb=i->'item'->>'id'
 left join public.products p on p.account_id=d.account_id and p.id=l.product_id
 left join public.product_costs pc on pc.account_id=d.account_id and pc.product_id=p.id
 left join financial_lines f on f.account_id=d.account_id and f.data_day=d.data_day and f.order_id=o->>'id' and f.line_index=idx-1
 where o->>'status' in ('paid','partially_refunded')
), sku_rows as (
 select coalesce(sku,'Sem SKU') sku,max(name) name,sum(units) units,sum(revenue) revenue,
 case when count(costs)=count(*) then sum(costs) end costs,
 case when count(fees)=count(*) then sum(fees) end fees,
 case when count(freight)=count(*) then sum(freight) end freight,
 case when count(coupons)=count(*) then sum(coupons) end coupons,
 case when count(refund)=count(*) then sum(refund) end refunds,
 case when bool_and(ready) and count(costs)=count(*) then sum(revenue-costs-fees-freight-coupons) end contribution,
 count(*) filter(where not ready) pending
 from items group by coalesce(sku,'Sem SKU'),case when sku is null then name else null end
), day_status as (
 select d.data_day,exists(select 1 from collected c where c.data_day=d.data_day and c.complete)
 and not exists(select 1 from items i where i.data_day=d.data_day and not i.ready) ready from days d
), ads_days as (
 select d.data_day,(
   exists(select 1 from public.ad_metrics m where m.account_id=d.account_id and m.period_start=d.data_day and m.period_end=d.data_day)
   or exists(select 1 from public.imports i where i.account_id=d.account_id and i.import_type='ad_metrics' and i.status='completed' and i.file_hash like 'meli-ads-mlb-v1:%' and i.period_start=d.data_day and i.period_end=d.data_day and i.row_count=0)
 ) and not exists(select 1 from public.ad_metrics m where m.account_id=d.account_id and m.period_start=d.data_day and m.period_end=d.data_day and m.product_id is null and m.investment<>0) known
 from days d
), ads_by_sku as (
 select p.sku,sum(m.investment) investment
 from public.ad_metrics m join days d on m.account_id=d.account_id and m.period_start=d.data_day and m.period_end=d.data_day
 join public.products p on p.id=m.product_id and p.account_id=m.account_id group by p.sku
)
select jsonb_build_object(
 'financialDays',(select count(*) from day_status where ready),
 'pendingLines',(select count(*) from items where not ready),
 'missingCosts',(select count(*) from items where costs is null),
 'contribution',case when not exists(select 1 from items where not ready or costs is null) and not exists(select 1 from day_status where not ready) then coalesce((select sum(revenue-costs-fees-freight-coupons) from items),0) end,
 'rows',coalesce((select jsonb_agg(to_jsonb(s)||jsonb_build_object('adsInvestment',case when not exists(select 1 from ads_days where not known) and s.sku<>'Sem SKU' then coalesce(a.investment,0) end) order by s.revenue desc) from sku_rows s left join ads_by_sku a on a.sku=s.sku),'[]'::jsonb)
);
$function$;

CREATE OR REPLACE FUNCTION public.get_sales_dashboard_data()
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO 'public', 'pg_temp'
AS $function$
with api_days as materialized (select * from ml_sales_internal.eligible_days()),
operational_coverage as (
 select coverage_date,coverage_status from public.sales_import_coverage
 union all select data_day,'complete'::text from api_days
), operational_sales as (
 select s.sale_date,s.record_type,s.sale_number,s.quantity,s.sku_raw,s.product_id,s.sale_status,s.cancelled,s.cancellations_refunds,s.gross_amount,s.product_revenue,s.unit_price from public.sales s
 union all
 select (o->>'date_closed')::timestamptz,'sale_item'::text,o->>'id',(i->>'quantity')::integer,
 coalesce(p.sku,nullif(i->'item'->>'seller_sku',''),nullif(i->'item'->>'seller_custom_field','')),
 l.product_id,case when o->>'status'='cancelled' then 'Venda cancelada. Não envie.' when o->>'status'='partially_refunded' then 'Reembolso parcial (API)' else 'Pago (API)' end,
 o->>'status'='cancelled',null::numeric,
 (i->>'unit_price')::numeric*(i->>'quantity')::integer,null::numeric,(i->>'unit_price')::numeric
 from api_days d cross join lateral jsonb_array_elements(d.snapshot) o cross join lateral jsonb_array_elements(o->'order_items') i
 left join public.listings l on l.account_id=d.account_id and l.mlb=i->'item'->>'id'
 left join public.products p on p.id=l.product_id and p.account_id=d.account_id
), effective_coverage as (
  select
    coverage_date,
    case
      when bool_or(coverage_status = 'complete') then 'complete'
      when bool_or(coverage_status = 'partial') then 'partial'
      else 'unknown'
    end as coverage_status
  from operational_coverage
  group by coverage_date
), bounds as (
  select
    min(coverage_date) filter (where coverage_status = 'complete') as min_complete_date,
    max(coverage_date) filter (where coverage_status = 'complete') as max_complete_date,
    max(coverage_date) as max_covered_date
  from effective_coverage
), sale_rows as (
  select
    sales.sale_date, sales.record_type, sales.sale_number, sales.quantity, sales.sku_raw, sales.product_id,
    (sales.sale_date at time zone 'America/Sao_Paulo')::date as business_date,
    (
      sales.record_type = 'sale_item'
      and (sales.sale_status is null or sales.sale_status not in (
        'Cancelada pelo comprador',
        'Venda cancelada. Não envie.',
        'Pacote cancelado pelo Mercado Livre'
      ))
      and coalesce(sales.cancellations_refunds, 0) >= 0
    ) as is_valid,
    coalesce(
      sales.gross_amount,
      sales.product_revenue,
      case
        when sales.unit_price is not null and sales.quantity is not null
          then sales.unit_price * sales.quantity
      end,
      0
    )::numeric as revenue_value
  from operational_sales sales
), daily_agg as (
  select
    business_date,
    coalesce(sum(quantity) filter (where is_valid), 0)::bigint as units,
    count(distinct sale_number) filter (where is_valid)::bigint as orders,
    coalesce(sum(revenue_value) filter (where is_valid), 0)::numeric as revenue,
    count(distinct sale_number) filter (
      where record_type = 'sale_item' and not is_valid
    )::bigint as cancelled_orders
  from sale_rows
  group by business_date
), daily as (
  select
    coverage.coverage_date as date,
    coverage.coverage_status,
    coalesce(daily_agg.units, 0) as units,
    coalesce(daily_agg.orders, 0) as orders,
    coalesce(daily_agg.revenue, 0) as revenue,
    coalesce(daily_agg.cancelled_orders, 0) as cancelled_orders
  from effective_coverage as coverage
  left join daily_agg on daily_agg.business_date = coverage.coverage_date
  cross join bounds
  where coverage.coverage_date >= greatest(
    coalesce(bounds.min_complete_date, coverage.coverage_date),
    coalesce(bounds.max_complete_date - 44, coverage.coverage_date)
  )
  order by coverage.coverage_date
), latest_dates as (
  select
    bounds.*,
    (
      select max(coverage_date)
      from effective_coverage
      where coverage_status = 'complete'
        and coverage_date < bounds.max_complete_date
    ) as previous_complete_date,
    case
      when exists (
        select 1 from effective_coverage
        where coverage_status = 'complete'
          and coverage_date = bounds.max_complete_date - 7
      ) then bounds.max_complete_date - 7
      else null
    end as same_weekday_previous_week
  from bounds
), latest_metrics as (
  select coalesce(jsonb_build_object(
    'date', d.date,
    'units', d.units,
    'orders', d.orders,
    'revenue', d.revenue,
    'ticket', case when d.orders > 0 then d.revenue / d.orders else 0 end,
    'cancelledOrders', d.cancelled_orders
  ), '{}'::jsonb) as value
  from latest_dates
  left join daily d on d.date = latest_dates.max_complete_date
), previous_metrics as (
  select coalesce(jsonb_build_object(
    'date', d.date,
    'units', d.units,
    'orders', d.orders,
    'revenue', d.revenue,
    'ticket', case when d.orders > 0 then d.revenue / d.orders else 0 end,
    'cancelledOrders', d.cancelled_orders
  ), '{}'::jsonb) as value
  from latest_dates
  left join daily d on d.date = latest_dates.previous_complete_date
), weekday_metrics as (
  select coalesce(jsonb_build_object(
    'date', d.date,
    'units', d.units,
    'orders', d.orders,
    'revenue', d.revenue,
    'ticket', case when d.orders > 0 then d.revenue / d.orders else 0 end,
    'cancelledOrders', d.cancelled_orders
  ), '{}'::jsonb) as value
  from latest_dates
  left join daily d on d.date = latest_dates.same_weekday_previous_week
), period_defs as (
  select
    max_complete_date,
    max_complete_date - 6 as last7_start,
    max_complete_date - 13 as previous7_start,
    max_complete_date - 7 as previous7_end,
    date_trunc('month', max_complete_date)::date as month_start,
    (date_trunc('month', max_complete_date) - interval '1 month')::date as previous_month_start,
    least(
      (date_trunc('month', max_complete_date) - interval '1 month')::date
        + (max_complete_date - date_trunc('month', max_complete_date)::date),
      (date_trunc('month', max_complete_date)::date - 1)
    )::date as previous_month_end
  from bounds
), period_stats as (
  select
    defs.*,
    (select count(*) from effective_coverage where coverage_status='complete' and coverage_date between defs.last7_start and defs.max_complete_date) as last7_complete_days,
    (select count(*) from effective_coverage where coverage_status='complete' and coverage_date between defs.previous7_start and defs.previous7_end) as previous7_complete_days,
    (select count(*) from effective_coverage where coverage_status='complete' and coverage_date between defs.month_start and defs.max_complete_date) as month_complete_days,
    (select count(*) from effective_coverage where coverage_status='complete' and coverage_date between defs.previous_month_start and defs.previous_month_end) as previous_month_complete_days
  from period_defs defs
), period_metrics as (
  select jsonb_build_object(
    'last7', case when stats.last7_complete_days = 7 then (
      select jsonb_build_object(
        'start', stats.last7_start,
        'end', stats.max_complete_date,
        'units', coalesce(sum(quantity) filter (where is_valid), 0),
        'orders', count(distinct sale_number) filter (where is_valid),
        'revenue', coalesce(sum(revenue_value) filter (where is_valid), 0),
        'days', 7
      ) from sale_rows where business_date between stats.last7_start and stats.max_complete_date
    ) else null end,
    'previous7', case when stats.previous7_complete_days = 7 then (
      select jsonb_build_object(
        'start', stats.previous7_start,
        'end', stats.previous7_end,
        'units', coalesce(sum(quantity) filter (where is_valid), 0),
        'orders', count(distinct sale_number) filter (where is_valid),
        'revenue', coalesce(sum(revenue_value) filter (where is_valid), 0),
        'days', 7
      ) from sale_rows where business_date between stats.previous7_start and stats.previous7_end
    ) else null end,
    'monthToDate', case when stats.month_complete_days = (stats.max_complete_date - stats.month_start + 1) then (
      select jsonb_build_object(
        'start', stats.month_start,
        'end', stats.max_complete_date,
        'units', coalesce(sum(quantity) filter (where is_valid), 0),
        'orders', count(distinct sale_number) filter (where is_valid),
        'revenue', coalesce(sum(revenue_value) filter (where is_valid), 0),
        'days', stats.month_complete_days
      ) from sale_rows where business_date between stats.month_start and stats.max_complete_date
    ) else null end,
    'previousMonthToDate', case when stats.previous_month_complete_days = (stats.previous_month_end - stats.previous_month_start + 1) then (
      select jsonb_build_object(
        'start', stats.previous_month_start,
        'end', stats.previous_month_end,
        'units', coalesce(sum(quantity) filter (where is_valid), 0),
        'orders', count(distinct sale_number) filter (where is_valid),
        'revenue', coalesce(sum(revenue_value) filter (where is_valid), 0),
        'days', stats.previous_month_complete_days
      ) from sale_rows where business_date between stats.previous_month_start and stats.previous_month_end
    ) else null end
  ) as value
  from period_stats stats
), top_skus as (
  select coalesce(jsonb_agg(jsonb_build_object(
    'sku', ranked.sku,
    'productName', ranked.product_name,
    'units', ranked.units,
    'orders', ranked.orders,
    'revenue', ranked.revenue
  ) order by ranked.units desc, ranked.revenue desc), '[]'::jsonb) as value
  from (
    select
      coalesce(sales.sku_raw, 'SEM SKU') as sku,
      max(products.name) as product_name,
      sum(sales.quantity)::bigint as units,
      count(distinct sales.sale_number)::bigint as orders,
      sum(sales.revenue_value)::numeric as revenue
    from sale_rows sales
    join effective_coverage coverage
      on coverage.coverage_date = sales.business_date
     and coverage.coverage_status = 'complete'
    cross join bounds
    left join public.products products on products.id = sales.product_id
    where sales.is_valid
      and sales.business_date between bounds.max_complete_date - 29 and bounds.max_complete_date
    group by coalesce(sales.sku_raw, 'SEM SKU')
    order by units desc, revenue desc
    limit 20
  ) ranked
), hourly as (
  select coalesce(jsonb_agg(jsonb_build_object(
    'hour', ranked.hour,
    'units', ranked.units,
    'orders', ranked.orders
  ) order by ranked.hour), '[]'::jsonb) as value
  from (
    select
      extract(hour from sales.sale_date at time zone 'America/Sao_Paulo')::integer as hour,
      sum(sales.quantity)::bigint as units,
      count(distinct sales.sale_number)::bigint as orders
    from sale_rows sales
    join effective_coverage coverage
      on coverage.coverage_date = sales.business_date
     and coverage.coverage_status = 'complete'
    cross join bounds
    where sales.is_valid
      and sales.business_date between bounds.max_complete_date - 29 and bounds.max_complete_date
    group by 1
  ) ranked
), weekdays as (
  select coalesce(jsonb_agg(jsonb_build_object(
    'weekday', ranked.weekday,
    'units', ranked.units,
    'orders', ranked.orders,
    'daysObserved', ranked.days_observed,
    'averageUnitsPerDay', case when ranked.days_observed > 0 then ranked.units::numeric / ranked.days_observed else 0 end
  ) order by ranked.weekday), '[]'::jsonb) as value
  from (
    select
      extract(isodow from coverage.coverage_date)::integer as weekday,
      coalesce(sum(sales.quantity) filter (where sales.is_valid), 0)::bigint as units,
      count(distinct sales.sale_number) filter (where sales.is_valid)::bigint as orders,
      count(distinct coverage.coverage_date)::bigint as days_observed
    from effective_coverage coverage
    cross join bounds
    left join sale_rows sales on sales.business_date = coverage.coverage_date
    where coverage.coverage_status = 'complete'
      and coverage.coverage_date between bounds.max_complete_date - 29 and bounds.max_complete_date
    group by 1
  ) ranked
)
select jsonb_build_object(
  'coverage', jsonb_build_object(
    'minCompleteDate', latest_dates.min_complete_date,
    'maxCompleteDate', latest_dates.max_complete_date,
    'maxCoveredDate', latest_dates.max_covered_date,
    'previousCompleteDate', latest_dates.previous_complete_date,
    'sameWeekdayPreviousWeek', latest_dates.same_weekday_previous_week
  ),
  'latestDay', latest_metrics.value,
  'previousDay', previous_metrics.value,
  'sameWeekdayPreviousWeek', weekday_metrics.value,
  'periods', period_metrics.value,
  'daily', coalesce((select jsonb_agg(jsonb_build_object(
    'date', daily.date,
    'coverageStatus', daily.coverage_status,
    'units', daily.units,
    'orders', daily.orders,
    'revenue', daily.revenue,
    'ticket', case when daily.orders > 0 then daily.revenue / daily.orders else 0 end,
    'cancelledOrders', daily.cancelled_orders
  ) order by daily.date) from daily), '[]'::jsonb),
  'topSkus', top_skus.value,
  'hourly', hourly.value,
  'weekdays', weekdays.value
)
from latest_dates, latest_metrics, previous_metrics, weekday_metrics, period_metrics, top_skus, hourly, weekdays;
$function$;

CREATE OR REPLACE FUNCTION public.get_sales_time_reports()
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
with api_days as materialized (select * from ml_sales_internal.eligible_days()),
operational_coverage as (
 select coverage_date,coverage_status from public.sales_import_coverage
 union all select data_day,'complete'::text from api_days
), operational_sales as (
 select s.sale_date,s.record_type,s.sale_number,s.quantity,s.sku_raw,s.product_id,s.sale_status,s.cancelled,s.cancellations_refunds,s.gross_amount,s.product_revenue,s.unit_price from public.sales s
 union all
 select (o->>'date_closed')::timestamptz,'sale_item'::text,o->>'id',(i->>'quantity')::integer,
 coalesce(p.sku,nullif(i->'item'->>'seller_sku',''),nullif(i->'item'->>'seller_custom_field','')),
 l.product_id,case when o->>'status'='cancelled' then 'Venda cancelada. Não envie.' when o->>'status'='partially_refunded' then 'Reembolso parcial (API)' else 'Pago (API)' end,
 o->>'status'='cancelled',null::numeric,
 (i->>'unit_price')::numeric*(i->>'quantity')::integer,null::numeric,(i->>'unit_price')::numeric
 from api_days d cross join lateral jsonb_array_elements(d.snapshot) o cross join lateral jsonb_array_elements(o->'order_items') i
 left join public.listings l on l.account_id=d.account_id and l.mlb=i->'item'->>'id'
 left join public.products p on p.id=l.product_id and p.account_id=d.account_id
), effective_coverage as (
  select coverage_date
  from operational_coverage
  group by coverage_date
  having bool_or(coverage_status = 'complete')
), base as (
  select
    s.sale_number,
    p.sku,
    p.name,
    coalesce(s.quantity, 1)::int as quantity,
    coalesce(s.product_revenue, s.gross_amount, s.unit_price * s.quantity, 0)::numeric as revenue,
    extract(hour from s.sale_date at time zone 'America/Sao_Paulo')::int as hour,
    extract(isodow from s.sale_date at time zone 'America/Sao_Paulo')::int as weekday,
    (s.sale_date at time zone 'America/Sao_Paulo')::date as business_date
  from operational_sales s
  join effective_coverage coverage
    on coverage.coverage_date = (s.sale_date at time zone 'America/Sao_Paulo')::date
  join public.products p on p.id = s.product_id
  where s.record_type = 'sale_item'
    and not coalesce(s.cancelled, false)
    and s.sale_date is not null
    and nullif(btrim(p.sku), '') is not null
    and (s.sale_status is null or s.sale_status not in (
      'Cancelada pelo comprador',
      'Venda cancelada. Não envie.',
      'Pacote cancelado pelo Mercado Livre'
    ))
), bounds as (
  select min(business_date) start_date, max(business_date) end_date, count(distinct business_date)::int days
  from base
), periods as (
  select case when hour >= 12 then '12:00–23:59' else '00:00–11:59' end period,
    count(distinct sale_number)::int orders, sum(quantity)::int units, sum(revenue)::numeric revenue
  from base group by 1
), hours as (
  select hour, count(distinct sale_number)::int orders, sum(quantity)::int units, sum(revenue)::numeric revenue
  from base group by hour order by units desc, hour limit 24
), weekdays as (
  select weekday, count(distinct sale_number)::int orders, sum(quantity)::int units, sum(revenue)::numeric revenue,
    count(distinct business_date)::int days_observed,
    sum(quantity)::numeric / nullif(count(distinct business_date), 0) as average_units
  from base group by weekday order by weekday
), product_groups as (
  select case when hour >= 12 then 'evening' else 'morning' end group_key, sku, max(name) name,
    count(distinct sale_number)::int orders, sum(quantity)::int units, sum(revenue)::numeric revenue
  from base group by 1, sku
  union all
  select case weekday when 6 then 'saturday' else 'sunday' end, sku, max(name),
    count(distinct sale_number)::int, sum(quantity)::int, sum(revenue)::numeric
  from base where weekday in (6, 7) group by 1, sku
), ranked_products as (
  select *, row_number() over (partition by group_key order by units desc, revenue desc, sku) rank
  from product_groups
), products_json as (
  select group_key, jsonb_agg(jsonb_build_object(
    'rank', rank, 'sku', sku, 'name', name, 'orders', orders, 'units', units, 'revenue', revenue
  ) order by rank) value
  from ranked_products where rank <= 100 group by group_key
)
select jsonb_build_object(
  'coverage', jsonb_build_object('start', bounds.start_date, 'end', bounds.end_date, 'days', bounds.days),
  'periods', coalesce((select jsonb_agg(to_jsonb(periods) order by period) from periods), '[]'::jsonb),
  'hours', coalesce((select jsonb_agg(to_jsonb(hours) order by units desc, hour) from hours), '[]'::jsonb),
  'weekdays', coalesce((select jsonb_agg(to_jsonb(weekdays) order by weekday) from weekdays), '[]'::jsonb),
  'products', jsonb_build_object(
    'morning', coalesce((select value from products_json where group_key = 'morning'), '[]'::jsonb),
    'evening', coalesce((select value from products_json where group_key = 'evening'), '[]'::jsonb),
    'saturday', coalesce((select value from products_json where group_key = 'saturday'), '[]'::jsonb),
    'sunday', coalesce((select value from products_json where group_key = 'sunday'), '[]'::jsonb)
  )
)
from bounds;
$function$;

CREATE OR REPLACE FUNCTION ml_sales_internal.eligible_days()
 RETURNS TABLE(account_id uuid, data_day date, snapshot jsonb)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 select d.account_id,d.data_day,d.snapshot
 from public.mercado_livre_manual_days d
 join public.marketplace_accounts a on a.id=d.account_id and a.owner_user_id=auth.uid()
 where d.account_id=public.current_marketplace_account_id() and d.category='vendas' and not d.revalidation_required
 and d.data_day<(now() at time zone 'America/Sao_Paulo')::date
 and jsonb_typeof(d.snapshot)='array' and jsonb_array_length(d.snapshot)=d.record_count
 and not exists(select 1 from public.sales_import_coverage c where c.account_id=d.account_id and c.coverage_date=d.data_day)
 and not exists(select 1 from public.sales s where s.account_id=d.account_id and s.sale_date>=d.data_day::timestamp at time zone 'America/Sao_Paulo' and s.sale_date<(d.data_day+1)::timestamp at time zone 'America/Sao_Paulo')
 and not exists(
   select 1 from jsonb_array_elements(d.snapshot) o
   where coalesce(o->>'status','') not in ('paid','cancelled','partially_refunded')
     or coalesce(o->>'currency_id','')<>'BRL'
     or coalesce(o->>'id','') !~ '^[0-9]+$'
     or o->>'date_closed' is null
     or ((o->>'date_closed')::timestamptz at time zone 'America/Sao_Paulo')::date<>d.data_day
     or jsonb_typeof(o->'order_items') is distinct from 'array'
     or jsonb_array_length(o->'order_items')=0
     or exists(select 1 from jsonb_array_elements(o->'order_items') i where coalesce(i->'item'->>'id','') !~ '^MLB[0-9]+$' or jsonb_typeof(i->'quantity') is distinct from 'number' or (i->>'quantity')::numeric<=0 or (i->>'quantity')::numeric<>trunc((i->>'quantity')::numeric) or jsonb_typeof(i->'unit_price') is distinct from 'number' or (i->>'unit_price')::numeric<0)
     or exists(select 1 from public.sales s where s.account_id=d.account_id and s.sale_number in (o->>'id',o->>'pack_id'))
   )
$function$;
