-- Zero records are never accepted without explicit owner confirmation.
create table public.mercado_livre_manual_empty_pending (
 id uuid primary key default gen_random_uuid(),
 account_id uuid not null references public.marketplace_accounts(id) on delete cascade,
 category text not null check(category in ('vendas','publicidade','produtos','full')),
 data_day date,
 created_at timestamptz not null default now(),
 check ((category in ('vendas','publicidade') and data_day is not null) or (category in ('produtos','full') and data_day is null))
);
create unique index mercado_livre_empty_daily_unique on public.mercado_livre_manual_empty_pending(account_id,category,data_day) where data_day is not null;
create unique index mercado_livre_empty_snapshot_unique on public.mercado_livre_manual_empty_pending(account_id,category) where data_day is null;
alter table public.mercado_livre_manual_empty_pending enable row level security;
revoke all on public.mercado_livre_manual_empty_pending from public,anon,authenticated;
grant select,insert,update,delete on public.mercado_livre_manual_empty_pending to service_role;

create or replace function public.plan_mercado_livre_incremental_sync(p_account uuid,p_owner uuid,p_category text,p_run uuid)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare first_day date; last_day date; pending integer; awaiting integer; days jsonb;
begin
 if p_category not in ('vendas','publicidade') then return null; end if;
 if not exists(select 1 from public.marketplace_accounts a where a.id=p_account and a.owner_user_id=p_owner) then return null; end if;
 perform 1 from public.mercado_livre_manual_locks where account_id=p_account and run_id=p_run and category=p_category and expires_at>clock_timestamp() for update;
 if not found then return null; end if;
 last_day := (now() at time zone 'America/Sao_Paulo')::date-1;
 update public.mercado_livre_manual_syncs set coverage_start=coalesce(coverage_start,last_day-6)
 where account_id=p_account and category=p_category returning coverage_start into first_day;
 if first_day is null then return null; end if;
 with missing as (
  select g.d::date as day from pg_catalog.generate_series(first_day::timestamp,last_day::timestamp,interval '1 day') g(d)
  where not exists(select 1 from public.mercado_livre_manual_days m where m.account_id=p_account and m.category=p_category and m.data_day=g.d::date)
 ), eligible as (select day from missing where not exists(
   select 1 from public.mercado_livre_manual_empty_pending e where e.account_id=p_account and e.category=p_category and e.data_day=missing.day
 )), next_days as (select day from eligible order by day limit 7)
 select (select count(*)::integer from missing),(select count(*)::integer from missing)-(select count(*)::integer from eligible),
   coalesce((select jsonb_agg(to_char(day,'YYYY-MM-DD') order by day) from next_days),'[]'::jsonb) into pending,awaiting,days;
 return jsonb_build_object('days',days,'pending',pending,'awaiting',awaiting,'end',to_char(last_day,'YYYY-MM-DD'));
end $$;


create or replace function public.commit_mercado_livre_incremental_day(p_account uuid,p_owner uuid,p_category text,p_run uuid,p_day date,p_snapshot jsonb,p_requests integer)
returns boolean language plpgsql security invoker set search_path='' as $$
declare first_day date; inserted_day date;
begin
 if p_category not in ('vendas','publicidade') or p_snapshot is null or jsonb_typeof(p_snapshot)<>'array' then return false; end if;
 if jsonb_array_length(p_snapshot)=0 then return false; end if;
 if not exists(select 1 from public.marketplace_accounts a where a.id=p_account and a.owner_user_id=p_owner) then return false; end if;
 perform 1 from public.mercado_livre_manual_locks where account_id=p_account and run_id=p_run and category=p_category and expires_at>clock_timestamp() for update;
 if not found then return false; end if;
 select coverage_start into first_day from public.mercado_livre_manual_syncs where account_id=p_account and category=p_category;
 if exists(select 1 from public.mercado_livre_manual_empty_pending e where e.account_id=p_account and e.category=p_category and e.data_day=p_day) then return false; end if;
 if first_day is null or p_day<first_day or p_day>=(now() at time zone 'America/Sao_Paulo')::date then return false; end if;
 insert into public.mercado_livre_manual_days(account_id,category,data_day,record_count,snapshot)
 values(p_account,p_category,p_day,jsonb_array_length(p_snapshot),p_snapshot)
 on conflict(account_id,category,data_day) do nothing returning data_day into inserted_day;
 if inserted_day is null then return false; end if;
 update public.mercado_livre_manual_syncs s
 set completed_days=a.days,record_count=a.records,period_from=a.first_day,period_to=a.last_day,
 last_success_at=clock_timestamp(),request_count=p_requests
 from (select count(*)::integer days,coalesce(sum(record_count),0)::integer records,min(data_day) first_day,max(data_day) last_day
 from public.mercado_livre_manual_days where account_id=p_account and category=p_category) a
 where s.account_id=p_account and s.category=p_category;
 return true;
end $$;


create or replace function public.finish_mercado_livre_manual_sync(
 p_account uuid,p_owner uuid,p_category text,p_run uuid,p_ok boolean,p_error text,p_requests integer,
 p_snapshot jsonb,p_from date,p_to date)
returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  if not exists(select 1 from public.marketplace_accounts a where a.id=p_account and a.owner_user_id=p_owner) then return false; end if;
  perform 1 from public.mercado_livre_manual_locks where account_id=p_account and run_id=p_run and category=p_category and expires_at>clock_timestamp() for update;
  if not found then return false; end if;
  if p_ok then
    if p_snapshot is null or jsonb_typeof(p_snapshot)<>'array' then raise exception 'Invalid snapshot'; end if;
    if jsonb_array_length(p_snapshot)=0 then return false; end if;
    if exists(select 1 from public.mercado_livre_manual_empty_pending e where e.account_id=p_account and e.category=p_category and e.data_day is null) then return false; end if;
    update public.mercado_livre_manual_syncs set status='success',last_success_at=clock_timestamp(),error_message=null,
      record_count=jsonb_array_length(p_snapshot),request_count=p_requests,snapshot=p_snapshot,period_from=p_from,period_to=p_to
      where account_id=p_account and category=p_category;
  else
    update public.mercado_livre_manual_syncs set status='error',error_message=left(coalesce(p_error,'Falha na sincronização.'),300),request_count=p_requests
      where account_id=p_account and category=p_category;
  end if;
  delete from public.mercado_livre_manual_locks where account_id=p_account and run_id=p_run;
  return true;
end $$;

create function public.register_mercado_livre_empty_pending(p_account uuid,p_owner uuid,p_category text,p_run uuid,p_day date)
returns boolean language plpgsql security invoker set search_path='' as $$
declare first_day date;
begin
 if p_category not in ('vendas','publicidade','produtos','full') then return false; end if;
 if not exists(select 1 from public.marketplace_accounts a where a.id=p_account and a.owner_user_id=p_owner) then return false; end if;
 perform 1 from public.mercado_livre_manual_locks where account_id=p_account and run_id=p_run and category=p_category and expires_at>clock_timestamp() for update;
 if not found then return false; end if;
 if p_category in ('vendas','publicidade') then
  select coverage_start into first_day from public.mercado_livre_manual_syncs where account_id=p_account and category=p_category;
  if first_day is null or p_day is null or p_day<first_day or p_day>=(now() at time zone 'America/Sao_Paulo')::date then return false; end if;
  if exists(select 1 from public.mercado_livre_manual_days m where m.account_id=p_account and m.category=p_category and m.data_day=p_day) then return false; end if;
 elsif p_day is not null then return false;
 end if;
 insert into public.mercado_livre_manual_empty_pending(account_id,category,data_day) values(p_account,p_category,p_day)
 on conflict do nothing;
 return true;
end $$;

create function public.resolve_mercado_livre_empty_pending(p_account uuid,p_owner uuid,p_pending uuid,p_action text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare e public.mercado_livre_manual_empty_pending%rowtype; acquired uuid; run uuid:=gen_random_uuid();
begin
 if p_action not in ('confirm','retry') then return jsonb_build_object('ok',false,'reason','invalid'); end if;
 if not exists(select 1 from public.marketplace_accounts a where a.id=p_account and a.owner_user_id=p_owner) then return jsonb_build_object('ok',false,'reason','owner'); end if;
 select * into e from public.mercado_livre_manual_empty_pending where account_id=p_account and id=p_pending;
 if not found then return jsonb_build_object('ok',false,'reason','not_found'); end if;
 insert into public.mercado_livre_manual_locks as l(account_id,run_id,category,expires_at)
 values(p_account,run,e.category,clock_timestamp()+interval '5 minutes')
 on conflict(account_id) do update set run_id=excluded.run_id,category=excluded.category,expires_at=excluded.expires_at
 where l.expires_at <= clock_timestamp() returning run_id into acquired;
 if acquired is null then return jsonb_build_object('ok',false,'reason','busy'); end if;
 select * into e from public.mercado_livre_manual_empty_pending where account_id=p_account and id=p_pending for update;
 if not found then
  delete from public.mercado_livre_manual_locks where account_id=p_account and run_id=run;
  return jsonb_build_object('ok',false,'reason','not_found');
 end if;
 if p_action='confirm' then
  if e.data_day is not null then
   insert into public.mercado_livre_manual_days(account_id,category,data_day,record_count,snapshot)
   values(p_account,e.category,e.data_day,0,'[]'::jsonb) on conflict(account_id,category,data_day) do nothing;
   update public.mercado_livre_manual_syncs s set completed_days=a.days,record_count=a.records,
    period_from=a.first_day,period_to=a.last_day,last_success_at=clock_timestamp()
   from (select count(*)::integer days,coalesce(sum(record_count),0)::integer records,min(data_day) first_day,max(data_day) last_day
    from public.mercado_livre_manual_days where account_id=p_account and category=e.category) a
   where s.account_id=p_account and s.category=e.category;
  else
   update public.mercado_livre_manual_syncs set status='success',error_message=null,last_success_at=clock_timestamp(),
    record_count=0,snapshot='[]'::jsonb,period_from=null,period_to=null
   where account_id=p_account and category=e.category;
  end if;
 elsif e.data_day is null then
  update public.mercado_livre_manual_syncs set status='error',error_message='Nova tentativa liberada. Clique em Sincronizar.'
  where account_id=p_account and category=e.category;
 end if;
 delete from public.mercado_livre_manual_empty_pending where account_id=p_account and id=p_pending;
 delete from public.mercado_livre_manual_locks where account_id=p_account and run_id=run;
 return jsonb_build_object('ok',true);
end $$;

revoke all on function public.register_mercado_livre_empty_pending(uuid,uuid,text,uuid,date) from public,anon,authenticated;
revoke all on function public.resolve_mercado_livre_empty_pending(uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.register_mercado_livre_empty_pending(uuid,uuid,text,uuid,date) to service_role;
grant execute on function public.resolve_mercado_livre_empty_pending(uuid,uuid,uuid,text) to service_role;
