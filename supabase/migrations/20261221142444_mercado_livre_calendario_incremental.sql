-- Calendar of completed dates: a zero-record day is a completed date too.
create table public.mercado_livre_manual_days (
 account_id uuid not null references public.marketplace_accounts(id) on delete cascade,
 category text not null check(category in ('vendas','publicidade')),
 data_day date not null,
 synced_at timestamptz not null default now(),
 record_count integer not null check(record_count>=0),
 snapshot jsonb not null check(jsonb_typeof(snapshot)='array'),
 primary key(account_id,category,data_day)
);
alter table public.mercado_livre_manual_days enable row level security;
revoke all on public.mercado_livre_manual_days from public,anon,authenticated;
grant select,insert,update,delete on public.mercado_livre_manual_days to service_role;
alter table public.mercado_livre_manual_syncs add column coverage_start date;
alter table public.mercado_livre_manual_syncs add column completed_days integer not null default 0 check(completed_days>=0);

create function public.plan_mercado_livre_incremental_sync(p_account uuid,p_owner uuid,p_category text,p_run uuid)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare first_day date; last_day date; pending integer; days jsonb;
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
 ), next_days as (select day from missing order by day limit 7)
 select (select count(*)::integer from missing),coalesce((select jsonb_agg(to_char(day,'YYYY-MM-DD') order by day) from next_days),'[]'::jsonb) into pending,days;
 return jsonb_build_object('days',days,'pending',pending,'end',to_char(last_day,'YYYY-MM-DD'));
end $$;

create function public.commit_mercado_livre_incremental_day(p_account uuid,p_owner uuid,p_category text,p_run uuid,p_day date,p_snapshot jsonb,p_requests integer)
returns boolean language plpgsql security invoker set search_path='' as $$
declare first_day date; inserted_day date;
begin
 if p_category not in ('vendas','publicidade') or p_snapshot is null or jsonb_typeof(p_snapshot)<>'array' then return false; end if;
 if not exists(select 1 from public.marketplace_accounts a where a.id=p_account and a.owner_user_id=p_owner) then return false; end if;
 perform 1 from public.mercado_livre_manual_locks where account_id=p_account and run_id=p_run and category=p_category and expires_at>clock_timestamp() for update;
 if not found then return false; end if;
 select coverage_start into first_day from public.mercado_livre_manual_syncs where account_id=p_account and category=p_category;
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

create function public.finish_mercado_livre_incremental_sync(p_account uuid,p_owner uuid,p_category text,p_run uuid,p_ok boolean,p_error text,p_requests integer)
returns boolean language plpgsql security invoker set search_path='' as $$
begin
 if p_category not in ('vendas','publicidade') then return false; end if;
 if not exists(select 1 from public.marketplace_accounts a where a.id=p_account and a.owner_user_id=p_owner) then return false; end if;
 perform 1 from public.mercado_livre_manual_locks where account_id=p_account and run_id=p_run and category=p_category and expires_at>clock_timestamp() for update;
 if not found then return false; end if;
 update public.mercado_livre_manual_syncs set status=case when p_ok then 'success' else 'error' end,
 error_message=case when p_ok then null else left(coalesce(p_error,'Falha na sincronização.'),300) end,request_count=p_requests
 where account_id=p_account and category=p_category;
 delete from public.mercado_livre_manual_locks where account_id=p_account and run_id=p_run;
 return true;
end $$;

revoke all on function public.plan_mercado_livre_incremental_sync(uuid,uuid,text,uuid) from public,anon,authenticated;
revoke all on function public.commit_mercado_livre_incremental_day(uuid,uuid,text,uuid,date,jsonb,integer) from public,anon,authenticated;
revoke all on function public.finish_mercado_livre_incremental_sync(uuid,uuid,text,uuid,boolean,text,integer) from public,anon,authenticated;
grant execute on function public.plan_mercado_livre_incremental_sync(uuid,uuid,text,uuid) to service_role;
grant execute on function public.commit_mercado_livre_incremental_day(uuid,uuid,text,uuid,date,jsonb,integer) to service_role;
grant execute on function public.finish_mercado_livre_incremental_sync(uuid,uuid,text,uuid,boolean,text,integer) to service_role;