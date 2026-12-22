create table if not exists public.mercado_livre_full_diagnostics (
 account_id uuid primary key references public.marketplace_accounts(id) on delete cascade,
 run_id uuid not null,
 created_at timestamptz not null default now(),
 listed_count integer not null check(listed_count>=0),
 unresolved jsonb not null check(jsonb_typeof(unresolved)='array'),
 inventories jsonb not null check(jsonb_typeof(inventories)='array'),
 inventory_completed boolean not null default false,
 request_count integer not null check(request_count>=0)
);
alter table public.mercado_livre_full_diagnostics enable row level security;
revoke all on public.mercado_livre_full_diagnostics from public,anon,authenticated;
grant select,insert,update on public.mercado_livre_full_diagnostics to service_role;
comment on table public.mercado_livre_full_diagnostics is 'Latest manual Full diagnostic only; not a validated stock snapshot or input to reporting.';