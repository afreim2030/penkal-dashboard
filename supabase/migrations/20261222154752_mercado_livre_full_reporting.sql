create schema if not exists ml_full_internal;
revoke all on schema ml_full_internal from public, anon;
grant usage on schema ml_full_internal to authenticated;
create or replace function ml_full_internal.overview()
returns jsonb language sql stable security definer set search_path = '' as $$
with source as (
 select s.account_id,s.last_success_at,s.snapshot,s.record_count
 from public.mercado_livre_manual_syncs s
 join public.marketplace_accounts a on a.id=s.account_id and a.owner_user_id=auth.uid()
 where s.account_id=public.current_marketplace_account_id() and s.category='full' and s.last_success_at is not null
 and case when jsonb_typeof(s.snapshot)='array' then jsonb_array_length(s.snapshot)=s.record_count and s.record_count>0 else false end
 and s.record_count=(select count(distinct nullif(v->'identifiers'->>'inventory_id','')) from jsonb_array_elements(case when jsonb_typeof(s.snapshot)='array' then s.snapshot else '[]'::jsonb end) v)
),
raw as (
 select s.account_id,v->'identifiers'->>'inventory_id' inventory_id,nullif(btrim(v->'identifiers'->>'seller_sku'),'') sku,
 case when v->>'planning_total' ~ '^[0-9]{1,9}$' then (v->>'planning_total')::bigint end planning,
 case when v->>'physical_total' ~ '^[0-9]{1,9}$' and v->>'available_quantity' ~ '^[0-9]{1,9}$' and v->>'not_available_quantity' ~ '^[0-9]{1,9}$' then (v->>'physical_total')::bigint end physical,
 case when v->>'available_quantity' ~ '^[0-9]{1,9}$' then (v->>'available_quantity')::bigint end available,
 case when v->>'not_available_quantity' ~ '^[0-9]{1,9}$' then (v->>'not_available_quantity')::bigint end unavailable,
 case when v->'recommendation'->'suggested_quantity'->>'type'='exact' and v->'recommendation'->'suggested_quantity'->>'value' ~ '^[0-9]{1,9}$' then (v->'recommendation'->'suggested_quantity'->>'value')::bigint end suggested,
 v->'recommendation'->>'recommendation_type' recommendation_type
 from source s cross join lateral jsonb_array_elements(s.snapshot) v
),
valid as (
 select account_id,inventory_id,sku,planning,
 case when physical=available+unavailable then physical end physical,
 case when physical=available+unavailable then available end available,
 case when physical=available+unavailable then unavailable end unavailable,
 suggested,recommendation_type from raw
),
grouped as (
 select v.sku,coalesce(max(p.name),v.sku,'SKU não identificado') name, array_agg(v.inventory_id order by v.inventory_id) inventories,
 count(*) inventory_count,count(v.planning) planning_count,count(v.physical) physical_count,count(v.suggested) recommendation_count,
 case when count(v.planning)=count(*) then sum(v.planning) end planning,
 case when count(v.physical)=count(*) then sum(v.physical) end physical,
 case when count(v.physical)=count(*) then sum(v.available) end available,
 case when count(v.physical)=count(*) then sum(v.unavailable) end unavailable,
 case when count(v.suggested)=count(*) then sum(v.suggested) end suggested
 from valid v left join lateral (select max(p.name) name from public.products p where p.account_id=v.account_id and p.sku=v.sku) p on true
 group by v.sku,case when v.sku is null then v.inventory_id end
),
summary as (
 select count(*) inventories,count(planning) planning_count,count(physical) physical_count,count(suggested) recommendation_count,
 sum(planning) planning,sum(physical) physical,sum(available) available,sum(unavailable) unavailable,sum(suggested) suggested from valid
)
select case when not exists(select 1 from source) then null else jsonb_build_object(
 'asOf',(select last_success_at from source),
 'unresolved',(select case when jsonb_typeof(snapshot->0->'full_known_unresolved')='array' then jsonb_array_length(snapshot->0->'full_known_unresolved') else 0 end from source),
 'summary',(select to_jsonb(summary) from summary),
 'rows',coalesce((select jsonb_agg(to_jsonb(g) order by g.sku,g.inventories) from grouped g),'[]'::jsonb)
) end;
$$;
revoke all on function ml_full_internal.overview() from public, anon;
grant execute on function ml_full_internal.overview() to authenticated;
create or replace function public.get_full_api_overview()
returns jsonb language sql stable security invoker set search_path='' as $$select ml_full_internal.overview()$$;
revoke all on function public.get_full_api_overview() from public, anon;
grant execute on function public.get_full_api_overview() to authenticated;
