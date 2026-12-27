create table public.mercado_livre_promotion_syncs (
 account_id uuid primary key references public.marketplace_accounts(id) on delete cascade,
 run_id uuid not null,
 catalog_at timestamptz not null,
 started_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 completed_at timestamptz,
 lease_until timestamptz not null default '-infinity',
 lease_token uuid,
 targets jsonb not null default '[]',
 campaigns jsonb,
 rows jsonb not null default '[]',
 requests integer not null default 0,
 error_message text,
 last_complete jsonb,
 check (jsonb_typeof(targets)='array' and jsonb_typeof(rows)='array' and (campaigns is null or jsonb_typeof(campaigns)='array')),
 check (requests>=0 and jsonb_array_length(rows)<=jsonb_array_length(targets))
);
alter table public.mercado_livre_promotion_syncs enable row level security;
revoke all on public.mercado_livre_promotion_syncs from public, anon, authenticated;
grant select on public.mercado_livre_promotion_syncs to authenticated;
grant all on public.mercado_livre_promotion_syncs to service_role;
create policy "Read active account promotions" on public.mercado_livre_promotion_syncs for select to authenticated using (account_id=(select public.current_marketplace_account_id()) and exists(select 1 from public.marketplace_accounts a where a.id=account_id and a.owner_user_id=(select auth.uid())));
