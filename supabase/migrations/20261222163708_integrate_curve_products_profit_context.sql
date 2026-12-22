CREATE OR REPLACE FUNCTION public.get_abc_curve_dashboard_data(p_start date DEFAULT NULL::date, p_end date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
with active as (
  select public.get_active_marketplace_account_id() as account_id
),
latest as (
  select max_date as last_day from ml_performance_internal.bounds()
),
period_seed as (
  select
    coalesce(p_start, date_trunc('month', last_day)::date) as current_start,
    least(coalesce(p_end, last_day),(now() at time zone 'America/Sao_Paulo')::date-1) as current_end
  from latest
),
periods as (
  select
    current_start,
    current_end,
    (current_start - (current_end - current_start + 1))::date as previous_start,
    (current_start - 1)::date as previous_end
  from period_seed
),
combined as materialized (
 select s.*,l.id listing_id,l.product_id from periods pr cross join lateral (
  select * from ml_performance_internal.source(pr.current_start,pr.current_end)
  union all select * from ml_performance_internal.source(pr.previous_start,pr.previous_end)
 ) s left join public.listings l on l.account_id=public.get_active_marketplace_account_id() and l.mlb=s.mlb
),
coverage as (
 select coalesce(sum(period_end-period_start+1) filter(where period_end between pr.current_start and pr.current_end),0) current_days,
 coalesce(sum(period_end-period_start+1) filter(where period_end between pr.previous_start and pr.previous_end),0) previous_days,
 pr.current_end-pr.current_start+1 expected_days
 from periods pr left join (select distinct period_start,period_end from combined) c on true group by pr.current_start,pr.current_end,pr.previous_start,pr.previous_end
),
excluded as (
  select
    coalesce(array_agg(l.id), array[]::uuid[]) as listing_ids,
    coalesce(array_agg(l.mlb) filter (where l.mlb is not null), array[]::text[]) as mlbs
  from public.listings l
  cross join active a
  where l.account_id = a.account_id
    and lower(coalesce(l.status, '')) in ('excluído', 'excluido', 'deleted','closed')
),
performance_base as (
  select
    case
      when nullif(trim(lp.sku), '') is not null then 'sku:' || trim(lp.sku) || ':mlb:' || coalesce(nullif(trim(lp.mlb), ''), 'sem-mlb')
      when nullif(trim(lp.mlb), '') is not null then 'mlb:' || trim(lp.mlb)
      when lp.product_id is not null then 'product:' || lp.product_id::text
      else 'sem-id'
    end as product_key,
    max(nullif(trim(lp.sku), '')) as sku,
    max(nullif(trim(lp.mlb), '')) as mlb,
    coalesce(max(p.name), max(current_listing.title), max(lp.title), max(nullif(trim(lp.sku), '')), max(nullif(trim(lp.mlb), '')), 'Produto sem vínculo') as product_name,
    sum(coalesce(lp.visits, 0)) filter (where lp.period_end between pr.current_start and pr.current_end)::bigint as current_visits,
    sum(coalesce(lp.sales_count, 0)) filter (where lp.period_end between pr.current_start and pr.current_end)::bigint as current_sales,
    sum(coalesce(lp.units_sold, 0)) filter (where lp.period_end between pr.current_start and pr.current_end)::bigint as current_units,
    sum(coalesce(lp.gross_sales, 0)) filter (where lp.period_end between pr.current_start and pr.current_end)::numeric as current_revenue,
    sum(coalesce(lp.visits, 0)) filter (where lp.period_end between pr.previous_start and pr.previous_end)::bigint as previous_visits,
    sum(coalesce(lp.sales_count, 0)) filter (where lp.period_end between pr.previous_start and pr.previous_end)::bigint as previous_sales,
    sum(coalesce(lp.gross_sales, 0)) filter (where lp.period_end between pr.previous_start and pr.previous_end)::numeric as previous_revenue
  from combined lp
  cross join active a
  cross join periods pr
  left join public.listings current_listing
    on current_listing.id = lp.listing_id
   and current_listing.account_id = a.account_id

  left join public.products p on p.id = lp.product_id
  where lower(coalesce(current_listing.status,lp.status_current,'')) not in ('excluído','excluido','deleted','closed')
    and pr.current_start is not null
    and lp.period_end between pr.previous_start and pr.current_end
  group by 1
),
catalog_base as (
  select
    case
      when nullif(trim(p.sku), '') is not null then 'sku:' || trim(p.sku) || ':mlb:' || coalesce(nullif(trim(l.mlb), ''), 'sem-mlb')
      when nullif(trim(l.mlb), '') is not null then 'mlb:' || trim(l.mlb)
      else 'listing:' || l.id::text
    end as product_key,
    nullif(trim(p.sku), '') as sku,
    nullif(trim(l.mlb), '') as mlb,
    coalesce(p.name, l.title, nullif(trim(p.sku), ''), nullif(trim(l.mlb), ''), 'Produto sem vínculo') as product_name,
    0::bigint as current_visits,
    0::bigint as current_sales,
    0::bigint as current_units,
    0::numeric as current_revenue,
    0::bigint as previous_visits,
    0::bigint as previous_sales,
    0::numeric as previous_revenue
  from public.listings l
  cross join active a
  left join public.products p on p.id = l.product_id
  where l.account_id = a.account_id
    and lower(coalesce(l.status, '')) not in ('excluído', 'excluido', 'deleted')
),
base as (
  select
    product_key,
    max(sku) as sku,
    max(mlb) as mlb,
    max(product_name) as product_name,
    sum(current_visits)::bigint as current_visits,
    sum(current_sales)::bigint as current_sales,
    sum(current_units)::bigint as current_units,
    sum(current_revenue)::numeric as current_revenue,
    sum(previous_visits)::bigint as previous_visits,
    sum(previous_sales)::bigint as previous_sales,
    sum(previous_revenue)::numeric as previous_revenue
  from (
    select * from performance_base
    union all
    select * from catalog_base
  ) sources
  group by product_key
),
ranked_current as (
  select b.*,
    coalesce(sum(current_revenue) over (), 0) as total_current,
    coalesce(sum(current_revenue) over (order by current_revenue desc, product_key rows between unbounded preceding and current row), 0) as cumulative_current
  from base b
),
ranked_previous as (
  select product_key,
    coalesce(sum(previous_revenue) over (), 0) as total_previous,
    coalesce(sum(previous_revenue) over (order by previous_revenue desc, product_key rows between unbounded preceding and current row), 0) as cumulative_previous
  from base
),
rows as (
  select c.*,
    case
      when coalesce(current_revenue,0) <= 0 or total_current <= 0 then 'Sem vendas'
      when cumulative_current / total_current <= .8 then 'A'
      when cumulative_current / total_current <= .9 then 'B'
      when cumulative_current / total_current <= .95 then 'C'
      when cumulative_current / total_current <= .98 then 'D'
      else 'E'
    end as current_curve,
    case
      when (select current_days<>expected_days or previous_days<>expected_days from coverage) or p.total_previous <= 0 or coalesce(c.previous_revenue,0) <= 0 then null
      when p.cumulative_previous / p.total_previous <= .8 then 'A'
      when p.cumulative_previous / p.total_previous <= .9 then 'B'
      when p.cumulative_previous / p.total_previous <= .95 then 'C'
      when p.cumulative_previous / p.total_previous <= .98 then 'D'
      else 'E'
    end as previous_curve
  from ranked_current c
  left join ranked_previous p using (product_key)
),
final_rows as (
  select *,
    case current_curve when 'A' then 1 when 'B' then 2 when 'C' then 3 when 'D' then 4 else 5 end as current_rank,
    case previous_curve when 'A' then 1 when 'B' then 2 when 'C' then 3 when 'D' then 4 else 5 end as previous_rank
  from rows
)
select jsonb_build_object(
  'currentMonth', periods.current_start,
  'previousMonth', periods.previous_start,
  'period', jsonb_build_object('start', periods.current_start, 'end', periods.current_end, 'previousStart', periods.previous_start, 'previousEnd', periods.previous_end),
  'coverage', (select jsonb_build_object('currentDays',current_days,'previousDays',previous_days,'expectedDays',expected_days) from coverage),
  'hasPreviousMonth', exists (select 1 from final_rows where previous_curve is not null),
  'summary', jsonb_build_object(
    'products', (select count(*) from final_rows),
    'dropped', (select count(*) from final_rows where previous_curve is not null and current_rank > previous_rank),
    'improved', (select count(*) from final_rows where previous_curve is not null and current_rank < previous_rank),
    'stable', (select count(*) from final_rows where previous_curve is not null and current_rank = previous_rank)
  ),
  'rows', coalesce((
    select jsonb_agg(jsonb_build_object(
      'sku', sku,
      'mlb', mlb,
      'productName', product_name,
      'currentCurve', current_curve,
      'previousCurve', previous_curve,
      'movement', case when previous_curve is null then 'novo' when current_rank > previous_rank then 'caiu' when current_rank < previous_rank then 'subiu' else 'manteve' end,
      'currentVisits', coalesce(current_visits, 0),
      'currentSales', coalesce(current_sales, 0),
      'currentUnits', coalesce(current_units, 0),
      'currentRevenue', coalesce(current_revenue, 0),
      'currentConversion', case when coalesce(current_visits, 0) > 0 then current_sales::numeric / current_visits else 0 end,
      'previousVisits', coalesce(previous_visits, 0),
      'previousSales', coalesce(previous_sales, 0),
      'previousConversion', case when coalesce(previous_visits, 0) > 0 then previous_sales::numeric / previous_visits else 0 end
    ) order by current_revenue desc)
    from final_rows
  ), '[]'::jsonb)
)
from periods;
$function$;

CREATE OR REPLACE FUNCTION public.get_product_period_comparison(p_window_days integer DEFAULT 7)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
with active as (
  select public.get_active_marketplace_account_id() as account_id
),
bounds as (
  select max_date as as_of from ml_performance_internal.bounds() where p_window_days between 1 and 120
),
excluded as (
  select
    coalesce(array_agg(l.id), array[]::uuid[]) as listing_ids,
    coalesce(array_agg(l.mlb) filter (where l.mlb is not null), array[]::text[]) as mlbs
  from public.listings l
  cross join active a
  where l.account_id = a.account_id
    and lower(coalesce(l.status, '')) in ('excluído', 'excluido', 'deleted','closed')
),
scoped as (
 select lp.*,l.id listing_id,l.product_id,k.bucket
 from bounds b cross join generate_series(1,4) k(bucket)
 cross join lateral ml_performance_internal.source(b.as_of-(p_window_days*k.bucket-1),b.as_of-p_window_days*(k.bucket-1)) lp
 left join public.listings l on l.account_id=public.get_active_marketplace_account_id() and l.mlb=lp.mlb
 cross join excluded e
 where (l.id is null or l.id<>all(e.listing_ids)) and (lp.mlb is null or lp.mlb<>all(e.mlbs))
),
coverage as (select bucket,sum(period_end-period_start+1) days from (select distinct bucket,period_start,period_end from scoped) s group by bucket),
bucketed as (
  select
    case when lp.product_id is not null then lp.product_id::text
      when nullif(trim(lp.sku), '') is not null then 'sku:' || trim(lp.sku)
      else 'mlb:' || coalesce(lp.mlb, 'sem-id') end as product_key,
    max(nullif(trim(lp.sku), '')) as sku,
    max(nullif(trim(lp.mlb), '')) as mlb,
    coalesce(max(p.name), max(l.title), max(nullif(trim(lp.sku), '')), max(nullif(trim(lp.mlb), '')), 'Produto sem vínculo') as product_name,
    lp.bucket as bucket,
    sum(coalesce(lp.visits, 0))::bigint as visits,
    sum(coalesce(lp.sales_count, 0))::bigint as sales,
    sum(coalesce(lp.units_sold, 0))::bigint as units,
    sum(coalesce(lp.gross_sales, 0))::numeric as revenue
  from scoped lp
  cross join bounds b
  left join public.products p on p.id = lp.product_id
  left join public.listings l on l.id = lp.listing_id
  group by 1, lp.bucket
),
ranked as (
  select b.*,
    sum(revenue) over (partition by bucket) as total_revenue,
    sum(revenue) over (partition by bucket order by revenue desc, product_key rows between unbounded preceding and current row) as cumulative_revenue
  from bucketed b
),
rows as (
  select product_key, max(sku) as sku, max(mlb) as mlb, max(product_name) as product_name,
    coalesce(jsonb_object_agg(bucket, jsonb_build_object(
      'visits', visits, 'sales', sales, 'units', units, 'revenue', revenue,
      'conversion', case when visits > 0 then sales::numeric / visits else 0 end,
      'curve', case when revenue <= 0 or total_revenue <= 0 then 'Sem vendas'
        when cumulative_revenue / total_revenue <= 0.80 then 'A'
        when cumulative_revenue / total_revenue <= 0.90 then 'B'
        when cumulative_revenue / total_revenue <= 0.95 then 'C'
        when cumulative_revenue / total_revenue <= 0.98 then 'D' else 'E' end
    )), '{}'::jsonb) as periods
  from ranked
  where bucket between 1 and 4
  group by product_key
)
select jsonb_build_object(
  'asOf', bounds.as_of,
  'windowDays', p_window_days,
  'coverage', coalesce((select jsonb_object_agg(bucket,days) from coverage),'{}'::jsonb),
  'rows', coalesce((
    select jsonb_agg(jsonb_build_object(
      'sku', sku, 'mlb', mlb, 'productName', product_name, 'periods', periods
    ) order by coalesce((periods->'1'->>'revenue')::numeric, 0) desc, product_name)
    from rows
  ), '[]'::jsonb)
)
from bounds;
$function$;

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
 l.product_id,case when o->>'status'='cancelled' then 'Venda cancelada. Não envie.' else 'Pago (API)' end,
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
create or replace function public.get_profit_api_context(p_start date,p_end date)
returns jsonb language sql stable security invoker set search_path='' as $$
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
coverage as (
 select distinct coverage_date from public.sales_import_coverage where account_id=public.get_active_marketplace_account_id() and coverage_status='complete' and coverage_date between p_start and p_end
 union select data_day from days
)
select jsonb_build_object('apiDays',(select count(*) from days),'completeDays',(select count(*) from coverage),'revenue',coalesce((select sum(revenue) from items),0),'units',coalesce((select sum(units) from items),0),'orders',(select count(distinct order_id) from items),'rows',coalesce((select jsonb_agg(to_jsonb(s) order by revenue desc) from sku_rows s),'[]'::jsonb));
$$;
revoke all on function public.get_profit_api_context(date,date) from public,anon;
grant execute on function public.get_profit_api_context(date,date) to authenticated;
