create or replace function public.get_full_replenishment_data()
returns jsonb
language sql stable security invoker
set search_path to 'public','pg_temp'
as $function$
with active as (select public.current_marketplace_account_id() id),
api_days as materialized (select * from ml_sales_internal.effective_days()),
covered as (
 select c.coverage_date d from public.sales_import_coverage c join active a on c.account_id=a.id
 where c.coverage_status='complete' and c.coverage_date<(now() at time zone 'America/Sao_Paulo')::date
 union select data_day from api_days
),
last_sale as (select max(d) d from covered),
coverage as (
 select count(*) filter(where c.d>=l.d-6) c7,count(*) filter(where c.d>=l.d-13) c14,
 count(*) filter(where c.d>=l.d-29) c30,count(*) filter(where c.d>=l.d-59) c60
 from covered c cross join last_sale l
),
latest as (select max(snapshot_at) at from public.full_inventory_snapshots f join active a on f.account_id=a.id),
stock as (
 select coalesce(nullif(btrim(p.sku),''),nullif(btrim(f.sku_raw),'')) sku,max(p.name) name,sum(f.quantity_full) stock
 from public.full_inventory_snapshots f join active a on f.account_id=a.id join latest l on f.snapshot_at=l.at
 left join public.products p on p.id=f.product_id and p.account_id=a.id
 group by 1
),
operational_sales as (
 select (s.sale_date at time zone 'America/Sao_Paulo')::date d,
 coalesce(nullif(btrim(p.sku),''),nullif(btrim(s.sku_raw),'')) sku,p.name,s.quantity
 from public.sales s join active a on s.account_id=a.id
 join covered c on c.d=(s.sale_date at time zone 'America/Sao_Paulo')::date cross join last_sale b
 left join public.products p on p.id=s.product_id and p.account_id=a.id
 where s.record_type='sale_item' and not coalesce(s.cancelled,false)
 and (s.sale_status is null or s.sale_status not in ('Cancelada pelo comprador','Venda cancelada. Não envie.','Pacote cancelado pelo Mercado Livre'))
 and coalesce(s.cancellations_refunds,0)>=0 and s.quantity>0
 and s.sale_date >= (b.d-59)::timestamp at time zone 'America/Sao_Paulo'
 and s.sale_date < (b.d+1)::timestamp at time zone 'America/Sao_Paulo'
 union all
 select d.data_day,
 coalesce(nullif(btrim(p.sku),''),nullif(btrim(i->'item'->>'seller_sku'),''),nullif(btrim(i->'item'->>'seller_custom_field'),'')),
 coalesce(p.name,i->'item'->>'title'),(i->>'quantity')::integer
 from api_days d cross join last_sale b
 cross join lateral jsonb_array_elements(d.snapshot) o
 cross join lateral jsonb_array_elements(o->'order_items') i
 left join public.listings l on l.account_id=d.account_id and l.mlb=i->'item'->>'id'
 left join public.products p on p.id=l.product_id and p.account_id=d.account_id
 where d.data_day between b.d-59 and b.d and o->>'status' in ('paid','partially_refunded')
),
demand as (
 select s.sku,max(s.name) name,
 coalesce(sum(s.quantity) filter(where s.d>=l.d-6),0) s7,
 coalesce(sum(s.quantity) filter(where s.d>=l.d-13),0) s14,
 coalesce(sum(s.quantity) filter(where s.d>=l.d-29),0) s30,
 coalesce(sum(s.quantity),0) s60
 from operational_sales s cross join last_sale l where s.sku is not null group by s.sku
),
rows as (
 select coalesce(d.sku,st.sku) sku,coalesce(d.name,st.name,'Produto não vinculado') name,
 coalesce(st.stock,0) stock, coalesce(d.s7,0) s7,coalesce(d.s14,0) s14,coalesce(d.s30,0) s30,coalesce(d.s60,0) s60
 from demand d full join stock st on st.sku=d.sku where coalesce(d.sku,st.sku) is not null
)
select jsonb_build_object('asOf',(select d from last_sale),
 'coverage',(select jsonb_build_object('7',c7,'14',c14,'30',c30,'60',c60) from coverage),
 'rows',coalesce((select jsonb_agg(jsonb_build_object('sku',sku,'name',name,'stock',stock,'sales7',s7,'sales14',s14,'sales30',s30,'sales60',s60) order by sku) from rows),'[]'::jsonb));
$function$;
