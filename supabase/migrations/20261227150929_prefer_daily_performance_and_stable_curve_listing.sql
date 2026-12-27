create or replace function ml_performance_internal.source(p_start date,p_end date)
returns table(period_start date,period_end date,mlb text,sku text,title text,visits integer,sales_count integer,units_sold integer,gross_sales numeric,status_current text,ad_quality text,purchase_experience text,origin text)
language plpgsql stable security definer set search_path='' as $$
declare a uuid; chosen daterange[]; r record; ids uuid[]; starts date[]; ends date[]; scores bigint[]; picks integer[]; n integer; pos integer; j integer; span integer; candidate bigint; selected_ids uuid[]:=array[]::uuid[];
begin
 select id into a from public.marketplace_accounts where id=public.current_marketplace_account_id() and owner_user_id=auth.uid();
 if a is null or p_start is null or p_end is null or not isfinite(p_start) or not isfinite(p_end) or p_start>p_end or p_end-p_start>3660 then return;end if;
 select coalesce(array_agg(daterange(d,d,'[]')),array[]::daterange[]) into chosen
 from (select distinct p.period_start d from public.listing_performance p where p.account_id=a and p.period_start=p.period_end and p.period_start between p_start and p_end) v;
 return query select p.period_start,p.period_end,coalesce(l.mlb,p.mlb_raw),p.sku_raw,coalesce(l.title,p.mlb_raw),p.visits,p.sales_count,p.units_sold,p.gross_sales,p.status_current,p.ad_quality,p.purchase_experience,'planilha'::text
 from public.listing_performance p left join public.listings l on l.id=p.listing_id and l.account_id=a
 where p.account_id=a and p.period_start=p.period_end and p.period_start between p_start and p_end;
 -- Preserve exact historical days; maximize verified coverage before preferring daily precision.
 select array_agg(v.id order by v.period_start,v.period_end,v.id),array_agg(v.period_start order by v.period_start,v.period_end,v.id),array_agg(v.period_end order by v.period_start,v.period_end,v.id)
 into ids,starts,ends
 from public.mercado_livre_performance_runs v
  where v.account_id=a and v.status='complete' and v.period_start>=p_start and v.period_end<=p_end and v.period_start<=v.period_end and v.period_end<(now() at time zone 'America/Sao_Paulo')::date
 and v.total>0 and v.total=(select count(*) from public.mercado_livre_performance_items i where i.run_id=v.id)
 and not exists(select 1 from public.mercado_livre_performance_items i where i.run_id=v.id and (i.visits is null or i.sales_count is null or i.units_sold is null or i.gross_sales is null or i.visits<0 or i.sales_count<0 or i.units_sold<0 or i.gross_sales<0))

 and not exists(select 1 from unnest(chosen) c where c && daterange(v.period_start,v.period_end,'[]'));
 n:=p_end-p_start+1;
 scores:=array_fill(0::bigint,array[n+1]);picks:=array_fill(0,array[n]);
 for pos in reverse n..1 loop
  scores[pos]:=scores[pos+1];
  for j in 1..coalesce(array_length(ids,1),0) loop
   if starts[j]<>p_start+pos-1 then continue; end if;
   span:=ends[j]-starts[j]+1;
   candidate:=scores[pos+span]+span::bigint*(n+1)+case when span=1 then 1 else 0 end;
   if candidate>scores[pos] then scores[pos]:=candidate;picks[pos]:=j;end if;
  end loop;
 end loop;
 pos:=1;
 while pos<=n loop
  j:=picks[pos];
  if j=0 then pos:=pos+1;else selected_ids:=array_append(selected_ids,ids[j]);pos:=pos+(ends[j]-starts[j]+1);end if;
 end loop;
 for r in select v.id,v.period_start,v.period_end from public.mercado_livre_performance_runs v where v.account_id=a and v.id=any(selected_ids) order by v.period_start
 loop
  return query select r.period_start,r.period_end,i.mlb,coalesce(p.sku,i.sku),coalesce(l.title,i.title,i.mlb),i.visits,i.sales_count,i.units_sold,i.gross_sales,
    case when i.listing_status='active' then 'Ativa' else 'Inativa' end,null::text,null::text,'api'::text
  from public.mercado_livre_performance_items i left join public.listings l on l.account_id=a and l.mlb=i.mlb left join public.products p on p.id=l.product_id and p.account_id=a where i.run_id=r.id;
 end loop;
end $$;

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
    'listing:' || lp.listing_id::text as product_key,
    coalesce(max(nullif(trim(p.sku), '')),max(nullif(trim(lp.sku), ''))) as sku,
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
  where current_listing.id is not null and lower(coalesce(current_listing.status,lp.status_current,'')) not in ('excluído','excluido','deleted','closed')
    and pr.current_start is not null
    and lp.period_end between pr.previous_start and pr.current_end
  group by 1
),
catalog_base as (
  select
    'listing:' || l.id::text as product_key,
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
    and lower(coalesce(l.status, '')) not in ('excluído', 'excluido', 'deleted','closed')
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

