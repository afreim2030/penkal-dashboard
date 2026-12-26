create table public.mercado_livre_financial_days (
 account_id uuid not null references public.marketplace_accounts(id) on delete cascade,
 data_day date not null,
 source_snapshot jsonb not null check(jsonb_typeof(source_snapshot)='array'),
 work jsonb not null check(jsonb_typeof(work)='object'),
 complete boolean not null default false,
 result jsonb not null default '[]'::jsonb check(jsonb_typeof(result)='array'),
 requests integer not null default 0 check(requests>=0),
 updated_at timestamptz not null default now(),
 primary key(account_id,data_day)
);
alter table public.mercado_livre_financial_days enable row level security;
revoke all on public.mercado_livre_financial_days from public,anon,authenticated;
grant select(account_id,data_day,source_snapshot,result,complete) on public.mercado_livre_financial_days to authenticated;
grant select,insert,update,delete on public.mercado_livre_financial_days to service_role;
create policy meli_financial_day_owner_read on public.mercado_livre_financial_days for select to authenticated
 using(account_id=(select public.current_marketplace_account_id()) and exists(select 1 from public.marketplace_accounts a where a.id=account_id and a.owner_user_id=(select auth.uid())));
create function public.get_profit_operational_context(p_start date,p_end date) returns jsonb
language sql stable set search_path='' as $$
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
 f.fees,f.freight,f.coupons,coalesce(f.ready,false) ready
 from days d cross join lateral jsonb_array_elements(d.snapshot) o cross join lateral jsonb_array_elements(o->'order_items') with ordinality as items(i,idx)
 left join public.listings l on l.account_id=d.account_id and l.mlb=i->'item'->>'id'
 left join public.products p on p.account_id=d.account_id and p.id=l.product_id
 left join public.product_costs pc on pc.account_id=d.account_id and pc.product_id=p.id
 left join financial_lines f on f.account_id=d.account_id and f.data_day=d.data_day and f.order_id=o->>'id' and f.line_index=idx-1
 where o->>'status'='paid'
), sku_rows as (
 select coalesce(sku,'Sem SKU') sku,max(name) name,sum(units) units,sum(revenue) revenue,
 case when count(costs)=count(*) then sum(costs) end costs,
 case when count(fees)=count(*) then sum(fees) end fees,
 case when count(freight)=count(*) then sum(freight) end freight,
 case when count(coupons)=count(*) then sum(coupons) end coupons,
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
$$;
revoke all on function public.get_profit_operational_context(date,date) from public,anon;
grant execute on function public.get_profit_operational_context(date,date) to authenticated;
