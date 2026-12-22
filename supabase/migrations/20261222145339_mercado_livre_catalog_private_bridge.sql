create schema ml_catalog_internal;
revoke all on schema ml_catalog_internal from public,anon,authenticated;
grant usage on schema ml_catalog_internal to service_role;
alter function public.apply_ml_catalog_snapshot(uuid,jsonb,timestamptz) set schema ml_catalog_internal;
alter function ml_catalog_internal.apply_ml_catalog_snapshot(uuid,jsonb,timestamptz) security definer;
revoke all on function ml_catalog_internal.apply_ml_catalog_snapshot(uuid,jsonb,timestamptz) from public,anon,authenticated;
grant execute on function ml_catalog_internal.apply_ml_catalog_snapshot(uuid,jsonb,timestamptz) to service_role;
create or replace function public.apply_ml_catalog_on_success()
returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if new.category='produtos' and new.status='success' and new.last_success_at is distinct from old.last_success_at and jsonb_typeof(new.snapshot)='array' then
  perform ml_catalog_internal.apply_ml_catalog_snapshot(new.account_id,new.snapshot,new.last_success_at);
 end if;
 return new;
end $$;
