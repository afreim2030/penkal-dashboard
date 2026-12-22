-- Apply only validated catalogue snapshots, preserving product IDs, SKU links,
-- manual exclusion, promotional prices and all historical rows.
create function public.apply_ml_catalog_snapshot(p_account uuid,p_snapshot jsonb,p_collected_at timestamptz)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare seller text; changed integer:=0; inserted integer:=0; created integer:=0; skipped integer:=0; r record; product_key uuid; existing_id uuid; normalized_status text; api_sku text;
begin
 select seller_id into seller from public.mercado_livre_connections where account_id=p_account;
 if seller is null or p_collected_at is null or p_snapshot is null or jsonb_typeof(p_snapshot)<>'array' then raise exception 'Invalid catalog snapshot'; end if;
 if jsonb_array_length(p_snapshot)=0 then return jsonb_build_object('changed',0,'inserted',0,'created',0,'skipped',0); end if;
 if exists(select 1 from jsonb_array_elements(p_snapshot) v where jsonb_typeof(v)<>'object' or coalesce(v->>'id','') !~ '^MLB[0-9]+$' or v->>'seller_id' is distinct from seller or coalesce(v->>'title','')='' or coalesce(v->>'status','') not in ('active','paused','closed','inactive','under_review','not_yet_active','payment_required') or coalesce(v->>'currency_id','')<>'BRL' or jsonb_typeof(v->'price') is distinct from 'number' or (v->>'price')::numeric<0) or (select count(distinct v->>'id') from jsonb_array_elements(p_snapshot) v)<>jsonb_array_length(p_snapshot) then raise exception 'Invalid or duplicated catalog rows'; end if;
 for r in select v from jsonb_array_elements(p_snapshot) v loop
  normalized_status:=case when r.v->>'status'='active' then 'Ativo' else 'Inativo' end;
  select l.id,l.product_id into existing_id,product_key from public.listings l where l.account_id=p_account and l.mlb=r.v->>'id';
  if existing_id is not null then
   update public.listings l set title=r.v->>'title',status=normalized_status,current_price=(r.v->>'price')::numeric
   where l.id=existing_id and l.account_id=p_account and l.updated_at<=p_collected_at and coalesce(l.status,'')<>'Excluído'
   and not exists(select 1 from public.products p where p.id=l.product_id and p.excluded_at is not null)
   and (l.title,l.status,l.current_price) is distinct from (r.v->>'title',normalized_status,(r.v->>'price')::numeric);
   if found then changed:=changed+1; end if;
   continue;
  end if;
  -- Never resurrect closed listings or infer an ambiguous/variation SKU.
  select case when count(distinct x)=1 then min(x) end into api_sku
  from (select nullif(btrim(r.v->>'seller_custom_field'),'') x union all
   select nullif(btrim(z->>'value_name'),'') from jsonb_array_elements(coalesce(r.v->'sku_attributes','[]'::jsonb)) z where z->>'id'='SELLER_SKU') a where x is not null;
  if api_sku is null or length(api_sku)>100 or r.v->>'status'='closed' or jsonb_array_length(coalesce(r.v->'variations','[]'::jsonb))>0 then skipped:=skipped+1;continue;end if;
  select p.id into product_key from public.products p where p.account_id=p_account and p.sku=api_sku and p.excluded_at is null;
  if product_key is null then
   if exists(select 1 from public.products p where p.account_id=p_account and p.sku=api_sku) then skipped:=skipped+1;continue;end if;
   insert into public.products(account_id,sku,name) values(p_account,api_sku,r.v->>'title') on conflict(account_id,sku) do nothing returning id into product_key;
   if product_key is null then skipped:=skipped+1;continue;end if;
   created:=created+1;
  end if;
  insert into public.listings(account_id,mlb,product_id,title,status,current_price) values(p_account,r.v->>'id',product_key,r.v->>'title',normalized_status,(r.v->>'price')::numeric) on conflict(account_id,mlb) do nothing;
  if found then inserted:=inserted+1;end if;
 end loop;
 return jsonb_build_object('changed',changed,'inserted',inserted,'created',created,'skipped',skipped);
end $$;
revoke all on function public.apply_ml_catalog_snapshot(uuid,jsonb,timestamptz) from public,anon,authenticated;
grant execute on function public.apply_ml_catalog_snapshot(uuid,jsonb,timestamptz) to service_role;
create function public.apply_ml_catalog_on_success()
returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if new.category='produtos' and new.status='success' and new.last_success_at is distinct from old.last_success_at and jsonb_typeof(new.snapshot)='array' then
  perform public.apply_ml_catalog_snapshot(new.account_id,new.snapshot,new.last_success_at);
 end if;
 return new;
end $$;
revoke all on function public.apply_ml_catalog_on_success() from public,anon,authenticated;
grant execute on function public.apply_ml_catalog_on_success() to service_role;
create trigger apply_ml_catalog_on_success after update of snapshot,last_success_at on public.mercado_livre_manual_syncs for each row execute function public.apply_ml_catalog_on_success();
