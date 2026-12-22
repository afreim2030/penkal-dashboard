-- Operational performance combines exact daily spreadsheets and whole completed
-- API intervals. No daily values are synthesized from a multi-day report.
create schema ml_performance_internal;
revoke all on schema ml_performance_internal from public,anon,authenticated;
grant usage on schema ml_performance_internal to authenticated;
create function ml_performance_internal.bounds()
returns table(min_date date,max_date date) language sql stable security definer set search_path='' as $$
 with a as (select id from public.marketplace_accounts where id=public.current_marketplace_account_id() and owner_user_id=auth.uid()),
 periods as (
 select p.period_start,p.period_end from public.listing_performance p join a on a.id=p.account_id where p.period_start=p.period_end
 union all
 select r.period_start,r.period_end from public.mercado_livre_performance_runs r join a on a.id=r.account_id
 where r.status='complete' and r.total>0 and r.total=(select count(*) from public.mercado_livre_performance_items i where i.run_id=r.id)
 ) select min(period_start),max(period_end) from periods
$$;
create function ml_performance_internal.source(p_start date,p_end date)
returns table(period_start date,period_end date,mlb text,sku text,title text,visits integer,sales_count integer,units_sold integer,gross_sales numeric,status_current text,ad_quality text,purchase_experience text,origin text)
language plpgsql stable security definer set search_path='' as $$
declare a uuid; chosen daterange[]; r record;
begin
 select id into a from public.marketplace_accounts where id=public.current_marketplace_account_id() and owner_user_id=auth.uid();
 if a is null or p_start is null or p_end is null or not isfinite(p_start) or not isfinite(p_end) or p_start>p_end then return;end if;
 select coalesce(array_agg(daterange(d,d,'[]')),array[]::daterange[]) into chosen
 from (select distinct p.period_start d from public.listing_performance p where p.account_id=a and p.period_start=p.period_end and p.period_start between p_start and p_end) v;
 return query select p.period_start,p.period_end,p.mlb_raw,p.sku_raw,coalesce(l.title,p.mlb_raw),p.visits,p.sales_count,p.units_sold,p.gross_sales,p.status_current,p.ad_quality,p.purchase_experience,'planilha'::text
 from public.listing_performance p left join public.listings l on l.id=p.listing_id and l.account_id=a
 where p.account_id=a and p.period_start=p.period_end and p.period_start between p_start and p_end;
 for r in select v.id,v.period_start,v.period_end from public.mercado_livre_performance_runs v
 where v.account_id=a and v.status='complete' and v.period_start>=p_start and v.period_end<=p_end and v.period_start<=v.period_end and v.period_end<(now() at time zone 'America/Sao_Paulo')::date
 and v.total>0 and v.total=(select count(*) from public.mercado_livre_performance_items i where i.run_id=v.id)
 and not exists(select 1 from public.mercado_livre_performance_items i where i.run_id=v.id and (i.visits is null or i.sales_count is null or i.units_sold is null or i.gross_sales is null or i.visits<0 or i.sales_count<0 or i.units_sold<0 or i.gross_sales<0))
 order by (v.period_end-v.period_start) desc,v.completed_at desc nulls last,v.id
 loop
  if exists(select 1 from unnest(chosen) c where c && daterange(r.period_start,r.period_end,'[]')) then continue;end if;
  chosen:=array_append(chosen,daterange(r.period_start,r.period_end,'[]'));
  return query select r.period_start,r.period_end,i.mlb,coalesce(p.sku,i.sku),coalesce(l.title,i.title,i.mlb),i.visits,i.sales_count,i.units_sold,i.gross_sales,
    case when i.listing_status='active' then 'Ativa' else 'Inativa' end,null::text,null::text,'api'::text
  from public.mercado_livre_performance_items i left join public.listings l on l.account_id=a and l.mlb=i.mlb left join public.products p on p.id=l.product_id and p.account_id=a where i.run_id=r.id;
 end loop;
end $$;
revoke all on function ml_performance_internal.bounds(),ml_performance_internal.source(date,date) from public,anon,authenticated;
grant execute on function ml_performance_internal.bounds(),ml_performance_internal.source(date,date) to authenticated;

create or replace function public.get_performance_dashboard_data(p_start date,p_end date)
returns jsonb language sql stable set search_path='' as $$
with bounds as (select * from ml_performance_internal.bounds()),
selected as materialized (select * from ml_performance_internal.source(p_start,p_end)),
previous as materialized (select * from ml_performance_internal.source(p_start-(p_end-p_start+1),p_start-1)),
periods as (
 select 'selected'::text as kind,p_start as start_date,p_end as end_date,coalesce(sum(visits),0) visits,coalesce(sum(sales_count),0) sales,coalesce(sum(units_sold),0) units,coalesce(sum(gross_sales),0) gross,
 coalesce((select sum(period_end-period_start+1) from (select distinct period_start,period_end from selected) r),0) days from selected
 union all
 select 'previous',p_start-(p_end-p_start+1),p_start-1,coalesce(sum(visits),0),coalesce(sum(sales_count),0),coalesce(sum(units_sold),0),coalesce(sum(gross_sales),0),
 coalesce((select sum(period_end-period_start+1) from (select distinct period_start,period_end from previous) r),0) from previous
), period_json as (
 select kind,days,case when days>0 then jsonb_build_object('start',start_date,'end',end_date,'visits',visits,'sales',sales,'units',units,'grossSales',gross,'conversion',case when visits>0 then sales::numeric/visits else 0 end,'daysWithData',days) else null end as value from periods
), daily as (
 select period_end as date,sum(coalesce(visits,0)) visits,sum(coalesce(sales_count,0)) sales,sum(coalesce(units_sold,0)) units,sum(coalesce(gross_sales,0)) gross_sales,count(*) listings
 from (select * from selected union all select * from previous) d where period_start=period_end group by period_end
), listing as (
 select mlb,max(sku) sku,max(title) title,sum(coalesce(visits,0)) visits,sum(coalesce(sales_count,0)) sales,sum(coalesce(units_sold,0)) units,sum(coalesce(gross_sales,0)) gross_sales
 from selected group by mlb
), ranking as (
 select *,case when visits>0 then sales::numeric/visits else 0 end conversion,
 jsonb_build_object('mlb',mlb,'sku',sku,'title',title,'visits',visits,'sales',sales,'units',units,'grossSales',gross_sales,'conversion',case when visits>0 then sales::numeric/visits else 0 end) as value from listing
), totals as (
 select case when coalesce(sum(visits),0)>0 then sum(sales)::numeric/sum(visits) else 0 end conversion from ranking
), quality as (
 select jsonb_build_object('active',count(*) filter(where lower(coalesce(status_current,''))='ativa'),'inactive',count(*) filter(where lower(coalesce(status_current,''))<>'ativa'),'basicQuality',count(*) filter(where lower(coalesce(ad_quality,''))='básica'),'notCalculatedQuality',count(*) filter(where lower(coalesce(ad_quality,''))='sem calcular'),'goodExperience',count(*) filter(where lower(coalesce(purchase_experience,''))='boa'),'badExperience',count(*) filter(where lower(coalesce(purchase_experience,'')) not in ('','boa'))) value from selected where period_end=(select max(period_end) from selected)
)
select jsonb_build_object(
 'coverage',jsonb_build_object('minDate',bounds.min_date,'maxDate',bounds.max_date,'selectedDays',(select days from period_json where kind='selected'),'previousDays',(select days from period_json where kind='previous')),
 'latestDay',coalesce((select jsonb_build_object('date',date,'visits',visits,'sales',sales,'units',units,'grossSales',gross_sales,'conversion',case when visits>0 then sales::numeric/visits else 0 end,'listings',listings) from daily where date=p_end),'{}'::jsonb),
 'previousDay',coalesce((select jsonb_build_object('date',date,'visits',visits,'sales',sales,'units',units,'grossSales',gross_sales,'conversion',case when visits>0 then sales::numeric/visits else 0 end,'listings',listings) from daily where date=p_end-1),'{}'::jsonb),
 'periods',jsonb_build_object('last7',(select value from period_json where kind='selected'),'previous7',(select value from period_json where kind='previous')),
 'daily',coalesce((select jsonb_agg(jsonb_build_object('date',date,'visits',visits,'sales',sales,'units',units,'grossSales',gross_sales) order by date) from daily),'[]'::jsonb),
 'sources',coalesce((select jsonb_agg(jsonb_build_object('start',period_start,'end',period_end,'origin',origin) order by period_start) from (select distinct period_start,period_end,origin from selected) s),'[]'::jsonb),
 'topVisits',coalesce((select jsonb_agg(value order by visits desc,sales desc,mlb) from ranking),'[]'::jsonb),
 'lowConversion',coalesce((select jsonb_agg(r.value order by r.visits desc,r.conversion,r.mlb) from ranking r cross join totals t where r.visits>0 and r.conversion<t.conversion),'[]'::jsonb),
 'visitsWithoutSales',coalesce((select jsonb_agg(value order by visits desc,mlb) from ranking where visits>0 and sales=0),'[]'::jsonb),
 'noVisits',coalesce((select jsonb_agg(value order by visits,sales,mlb) from ranking where visits=0),'[]'::jsonb),
 'quality',quality.value
) from bounds cross join quality
$$;
create or replace function public.get_performance_dashboard_data()
returns jsonb language sql stable set search_path='' as $$
 select public.get_performance_dashboard_data(b.max_date-6,b.max_date) from ml_performance_internal.bounds() b
$$;
