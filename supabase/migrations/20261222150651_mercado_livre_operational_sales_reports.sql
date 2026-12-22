-- API orders are used only for operational reporting on account/day combinations
-- with no spreadsheet coverage or imported rows. Financial tables remain untouched.
create schema ml_sales_internal;
revoke all on schema ml_sales_internal from public,anon,authenticated;
grant usage on schema ml_sales_internal to authenticated;
create function ml_sales_internal.eligible_days()
returns table(account_id uuid,data_day date,snapshot jsonb)
language sql stable security definer set search_path='' as $$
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
   where coalesce(o->>'status','') not in ('paid','cancelled')
     or coalesce(o->>'currency_id','')<>'BRL'
     or coalesce(o->>'id','') !~ '^[0-9]+$'
     or o->>'date_closed' is null
     or ((o->>'date_closed')::timestamptz at time zone 'America/Sao_Paulo')::date<>d.data_day
     or jsonb_typeof(o->'order_items') is distinct from 'array'
     or jsonb_array_length(o->'order_items')=0
     or exists(select 1 from jsonb_array_elements(o->'order_items') i where coalesce(i->'item'->>'id','') !~ '^MLB[0-9]+$' or jsonb_typeof(i->'quantity') is distinct from 'number' or (i->>'quantity')::numeric<=0 or (i->>'quantity')::numeric<>trunc((i->>'quantity')::numeric) or jsonb_typeof(i->'unit_price') is distinct from 'number' or (i->>'unit_price')::numeric<0)
     or exists(select 1 from public.sales s where s.account_id=d.account_id and s.sale_number in (o->>'id',o->>'pack_id'))
   )
$$;
revoke all on function ml_sales_internal.eligible_days() from public,anon,authenticated;
grant execute on function ml_sales_internal.eligible_days() to authenticated;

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
$function$
;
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
 l.product_id,case when o->>'status'='cancelled' then 'Venda cancelada. Não envie.' else 'Pago (API)' end,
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
$function$
;
