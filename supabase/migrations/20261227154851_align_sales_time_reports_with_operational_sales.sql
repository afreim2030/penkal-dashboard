-- Use the same effective sales and gross revenue rules as the main dashboard.
create function public.get_sales_time_reports(p_start date,p_end date)
returns jsonb language sql stable security invoker set search_path to 'public','pg_temp'
as $function$
with active as (select public.current_marketplace_account_id() account_id), api_days as materialized (select * from ml_sales_internal.effective_days()),
operational_coverage as (
 select coverage_date,coverage_status from public.sales_import_coverage c join active a on c.account_id=a.account_id
 union all select data_day,'complete'::text from api_days
), operational_sales as (
 select s.sale_date,s.record_type,s.sale_number,s.quantity,s.sku_raw,s.product_id,s.sale_status,s.cancelled,s.cancellations_refunds,s.gross_amount,s.product_revenue,s.unit_price from public.sales s join active a on s.account_id=a.account_id
 union all
 select (o->>'date_closed')::timestamptz,'sale_item'::text,o->>'id',(i->>'quantity')::integer,
 coalesce(p.sku,nullif(i->'item'->>'seller_sku',''),nullif(i->'item'->>'seller_custom_field','')),
 l.product_id,case when o->>'status'='cancelled' then 'Venda cancelada. Não envie.' when o->>'status'='partially_refunded' then 'Reembolso parcial (API)' else 'Pago (API)' end,
 o->>'status'='cancelled',null::numeric,
 (i->>'unit_price')::numeric*(i->>'quantity')::integer,null::numeric,(i->>'unit_price')::numeric
 from api_days d cross join lateral jsonb_array_elements(d.snapshot) o cross join lateral jsonb_array_elements(o->'order_items') i
 left join public.listings l on l.account_id=d.account_id and l.mlb=i->'item'->>'id'
 left join public.products p on p.id=l.product_id and p.account_id=d.account_id

), all_coverage as (
 select coverage_date from operational_coverage
 where coverage_date<(now() at time zone 'America/Sao_Paulo')::date
 group by coverage_date having bool_or(coverage_status='complete')
), selected as (
 select coalesce(p_start,min(coverage_date)) start_date,
 least(coalesce(p_end,max(coverage_date)),(now() at time zone 'America/Sao_Paulo')::date-1) end_date
 from all_coverage
), effective_coverage as materialized (
 select c.coverage_date from all_coverage c cross join selected s
 where c.coverage_date between s.start_date and s.end_date
), scoped as materialized (
 select s.sale_number,
 coalesce(nullif(btrim(s.sku_raw),''),nullif(btrim(p.sku),'')) sku,
 coalesce(p.name,nullif(btrim(s.sku_raw),''),'Produto sem SKU') name,
 coalesce(s.quantity,0)::bigint quantity,
 coalesce(s.gross_amount,s.product_revenue,s.unit_price*s.quantity,0)::numeric revenue,
 extract(hour from s.sale_date at time zone 'America/Sao_Paulo')::int as hour,
 extract(isodow from s.sale_date at time zone 'America/Sao_Paulo')::int as weekday,
 (s.sale_date at time zone 'America/Sao_Paulo')::date business_date,
 (not coalesce(s.cancelled,false) and (s.sale_status is null or s.sale_status not in ('Cancelada pelo comprador','Venda cancelada. Não envie.','Pacote cancelado pelo Mercado Livre')) and coalesce(s.cancellations_refunds,0)>=0) valid
 from operational_sales s join effective_coverage c on c.coverage_date=(s.sale_date at time zone 'America/Sao_Paulo')::date
 cross join active a left join public.products p on p.id=s.product_id and p.account_id=a.account_id
 where s.record_type='sale_item'
), base as materialized (select * from scoped where valid),
bounds as (
 select s.start_date,s.end_date,(select count(*) from effective_coverage)::int days,
 case when s.start_date is null or s.end_date is null then 0 else greatest(0,s.end_date-s.start_date+1) end expected_days
 from selected s
), summary as (
 select count(distinct sale_number) filter(where valid) orders,coalesce(sum(quantity) filter(where valid),0) units,coalesce(sum(revenue) filter(where valid),0) revenue,
 count(distinct sale_number) filter(where not valid) cancelled_orders,coalesce(sum(revenue) filter(where not valid),0) cancelled_revenue,
 coalesce(sum(quantity) filter(where valid and sku is null),0) units_without_sku
 from scoped
), periods as (
 select v.period,count(distinct b.sale_number) orders,coalesce(sum(b.quantity),0) units,coalesce(sum(b.revenue),0) revenue
 from (values ('00:00–11:59',0),('12:00–23:59',12)) v(period,first_hour)
 left join base b on b.hour between v.first_hour and v.first_hour+11 group by v.period
), hours as (
 select h.hour_number as hour,count(distinct b.sale_number) orders,coalesce(sum(b.quantity),0) units,coalesce(sum(b.revenue),0) revenue
 from generate_series(0,23) h(hour_number) left join base b on b.hour=h.hour_number group by h.hour_number
), weekday_counts as (
 select extract(isodow from coverage_date)::int as weekday,count(*) days_observed from effective_coverage group by 1
), weekdays as (
 select w.weekday,count(distinct b.sale_number) orders,coalesce(sum(b.quantity),0) units,coalesce(sum(b.revenue),0) revenue,
 coalesce(c.days_observed,0) days_observed,coalesce(sum(b.quantity),0)::numeric/nullif(c.days_observed,0) average_units
 from generate_series(1,7) w(weekday) left join weekday_counts c using(weekday) left join base b on b.weekday=w.weekday group by w.weekday,c.days_observed
), product_groups as (
 select case when hour>=12 then 'evening' else 'morning' end group_key,sku,max(name) name,count(distinct sale_number) orders,sum(quantity) units,sum(revenue) revenue
 from base where sku is not null group by 1,sku
 union all
 select case weekday when 6 then 'saturday' else 'sunday' end,sku,max(name),count(distinct sale_number),sum(quantity),sum(revenue)
 from base where sku is not null and weekday in(6,7) group by 1,sku
), ranked_products as (
 select *,row_number() over(partition by group_key order by units desc,revenue desc,sku) rank from product_groups
), products_json as (
 select group_key,jsonb_agg(jsonb_build_object('rank',rank,'sku',sku,'name',name,'orders',orders,'units',units,'revenue',revenue) order by rank) value
 from ranked_products where rank<=100 group by group_key
)
select jsonb_build_object(
 'coverage',jsonb_build_object('start',bounds.start_date,'end',bounds.end_date,'days',bounds.days,'expectedDays',bounds.expected_days,'historyStart',(select min(coverage_date) from all_coverage),'historyEnd',(select max(coverage_date) from all_coverage)),
 'summary',(select jsonb_build_object('orders',orders,'units',units,'revenue',revenue,'cancelledOrders',cancelled_orders,'cancelledRevenue',cancelled_revenue,'unitsWithoutSku',units_without_sku) from summary),
 'periods',coalesce((select jsonb_agg(to_jsonb(periods) order by period) from periods),'[]'::jsonb),
 'hours',coalesce((select jsonb_agg(to_jsonb(hours) order by units desc,hour) from hours),'[]'::jsonb),
 'weekdays',coalesce((select jsonb_agg(to_jsonb(weekdays) order by weekday) from weekdays),'[]'::jsonb),
 'products',jsonb_build_object('morning',coalesce((select value from products_json where group_key='morning'),'[]'::jsonb),'evening',coalesce((select value from products_json where group_key='evening'),'[]'::jsonb),'saturday',coalesce((select value from products_json where group_key='saturday'),'[]'::jsonb),'sunday',coalesce((select value from products_json where group_key='sunday'),'[]'::jsonb))
) from bounds
$function$;
revoke all on function public.get_sales_time_reports(date,date) from public,anon;
grant execute on function public.get_sales_time_reports(date,date) to authenticated;
create or replace function public.get_sales_time_reports()
returns jsonb language sql stable security invoker set search_path to 'public','pg_temp'
as $$ select public.get_sales_time_reports(null::date,null::date) $$;
