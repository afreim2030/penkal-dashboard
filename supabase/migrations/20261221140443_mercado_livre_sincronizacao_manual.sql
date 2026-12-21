-- Manual-only Mercado Livre import. Isolated from existing reporting tables.
create table public.mercado_livre_manual_syncs (
  account_id uuid not null references public.marketplace_accounts(id) on delete cascade,
  category text not null check (category in ('vendas','produtos','publicidade','full')),
  status text not null check (status in ('running','success','error')),
  last_attempt_at timestamptz not null default now(),
  last_success_at timestamptz,
  error_message text,
  record_count integer not null default 0,
  request_count integer not null default 0,
  snapshot jsonb not null default '[]'::jsonb check (jsonb_typeof(snapshot) = 'array'),
  period_from date,
  period_to date,
  primary key (account_id, category)
);
create table public.mercado_livre_manual_locks (
  account_id uuid primary key references public.marketplace_accounts(id) on delete cascade,
  run_id uuid not null,
  category text not null check (category in ('vendas','produtos','publicidade','full')),
  expires_at timestamptz not null
);
alter table public.mercado_livre_manual_syncs enable row level security;
alter table public.mercado_livre_manual_locks enable row level security;
revoke all on public.mercado_livre_manual_syncs,public.mercado_livre_manual_locks from public, anon, authenticated;
grant select, insert, update, delete on public.mercado_livre_manual_syncs,public.mercado_livre_manual_locks to service_role;

create function public.start_mercado_livre_manual_sync(p_account uuid,p_owner uuid,p_category text,p_run uuid)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare acquired uuid;
begin
  if p_category not in ('vendas','produtos','publicidade','full') then return false; end if;
  if not exists (select 1 from public.marketplace_accounts a join public.mercado_livre_connections c on c.account_id=a.id where a.id=p_account and a.owner_user_id=p_owner) then
    return false;
  end if;
  insert into public.mercado_livre_manual_locks as l(account_id,run_id,category,expires_at)
    values(p_account,p_run,p_category,clock_timestamp()+interval '5 minutes')
    on conflict(account_id) do update set run_id=excluded.run_id,category=excluded.category,expires_at=excluded.expires_at
    where l.expires_at <= clock_timestamp()
    returning run_id into acquired;
  if acquired is null then return false; end if;
  update public.mercado_livre_manual_syncs set status='error',error_message='Execução anterior interrompida; dados válidos preservados.'
    where account_id=p_account and status='running';
  insert into public.mercado_livre_manual_syncs(account_id,category,status,last_attempt_at,error_message,request_count)
    values(p_account,p_category,'running',clock_timestamp(),null,0)
    on conflict(account_id,category) do update set status='running',last_attempt_at=excluded.last_attempt_at,error_message=null,request_count=0;
  return true;
end $$;
create function public.finish_mercado_livre_manual_sync(
 p_account uuid,p_owner uuid,p_category text,p_run uuid,p_ok boolean,p_error text,p_requests integer,
 p_snapshot jsonb,p_from date,p_to date)
returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  if not exists(select 1 from public.marketplace_accounts a where a.id=p_account and a.owner_user_id=p_owner) then return false; end if;
  perform 1 from public.mercado_livre_manual_locks where account_id=p_account and run_id=p_run and category=p_category and expires_at>clock_timestamp() for update;
  if not found then return false; end if;
  if p_ok then
    if p_snapshot is null or jsonb_typeof(p_snapshot)<>'array' then raise exception 'Invalid snapshot'; end if;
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
revoke all on function public.start_mercado_livre_manual_sync(uuid,uuid,text,uuid) from public,anon,authenticated;
revoke all on function public.finish_mercado_livre_manual_sync(uuid,uuid,text,uuid,boolean,text,integer,jsonb,date,date) from public,anon,authenticated;
grant execute on function public.start_mercado_livre_manual_sync(uuid,uuid,text,uuid) to service_role;
grant execute on function public.finish_mercado_livre_manual_sync(uuid,uuid,text,uuid,boolean,text,integer,jsonb,date,date) to service_role;
