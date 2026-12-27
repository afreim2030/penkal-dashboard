create table public.daily_skill_snapshots (
 account_id uuid primary key references public.marketplace_accounts(id) on delete cascade,
 report_id uuid not null default gen_random_uuid(),
 saved_at timestamptz not null default now(),
 report jsonb not null check (jsonb_typeof(report)='object'),
 action_ids text[] not null default '{}',
 action_states jsonb not null default '{}'::jsonb check (jsonb_typeof(action_states)='object')
);
alter table public.daily_skill_snapshots enable row level security;
revoke all on public.daily_skill_snapshots from public,anon,authenticated;
grant select,insert,update on public.daily_skill_snapshots to authenticated;
create policy "Owner reads active account skill" on public.daily_skill_snapshots for select to authenticated using (
 account_id=(select public.current_marketplace_account_id()) and exists(select 1 from public.marketplace_accounts a where a.id=account_id and a.owner_user_id=(select auth.uid()))
);
create policy "Owner inserts active account skill" on public.daily_skill_snapshots for insert to authenticated with check (
 account_id=(select public.current_marketplace_account_id()) and exists(select 1 from public.marketplace_accounts a where a.id=account_id and a.owner_user_id=(select auth.uid()))
);
create policy "Owner updates active account skill" on public.daily_skill_snapshots for update to authenticated using (
 account_id=(select public.current_marketplace_account_id()) and exists(select 1 from public.marketplace_accounts a where a.id=account_id and a.owner_user_id=(select auth.uid()))
) with check (
 account_id=(select public.current_marketplace_account_id()) and exists(select 1 from public.marketplace_accounts a where a.id=account_id and a.owner_user_id=(select auth.uid()))
);
create function public.save_daily_skill_snapshot(p_account_id uuid,p_report jsonb,p_action_ids text[])
returns jsonb language plpgsql security invoker set search_path='' as $$
declare result jsonb;
begin
 if p_account_id is distinct from public.current_marketplace_account_id() or auth.uid() is null or p_report->>'accountId' is distinct from p_account_id::text then raise exception 'Conta inválida';end if;
 if jsonb_typeof(p_report) is distinct from 'object' or coalesce(array_length(p_action_ids,1),0)>20000 or octet_length(p_report::text)>2000000 then raise exception 'Relatório inválido';end if;
 insert into public.daily_skill_snapshots as s(account_id,report,action_ids)
 values(p_account_id,p_report,p_action_ids)
 on conflict(account_id) do update set report_id=gen_random_uuid(),saved_at=now(),report=excluded.report,action_ids=excluded.action_ids,
 action_states=coalesce((select jsonb_object_agg(e.key,e.value) from jsonb_each(s.action_states) e where e.key=any(excluded.action_ids)),'{}'::jsonb)
 returning jsonb_build_object('reportId',report_id,'savedAt',saved_at,'states',action_states) into result;
 return result;
end $$;
create function public.set_daily_skill_action(p_account_id uuid,p_report_id uuid,p_action_id text,p_status text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare result jsonb;
begin
 if p_account_id is distinct from public.current_marketplace_account_id() or auth.uid() is null or p_status is null or p_status not in ('pending','in_progress','completed','ignored') then raise exception 'Ação inválida';end if;
 update public.daily_skill_snapshots s set action_states=case when p_status='pending' then s.action_states-p_action_id else jsonb_set(s.action_states,array[p_action_id],to_jsonb(p_status),true) end
 where s.account_id=p_account_id and s.report_id=p_report_id and p_action_id=any(s.action_ids) and s.saved_at>now()-interval '24 hours'
 returning s.action_states into result;
 if result is null then raise exception 'Relatório expirado ou ação não encontrada';end if;
 return result;
end $$;
revoke all on function public.save_daily_skill_snapshot(uuid,jsonb,text[]) from public,anon,authenticated;
revoke all on function public.set_daily_skill_action(uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.save_daily_skill_snapshot(uuid,jsonb,text[]) to authenticated;
grant execute on function public.set_daily_skill_action(uuid,uuid,text,text) to authenticated;
notify pgrst,'reload schema';