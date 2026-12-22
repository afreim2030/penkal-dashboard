create table public.mercado_livre_ads_diagnostics (
 account_id uuid primary key references public.marketplace_accounts(id) on delete cascade,
 id uuid not null unique default gen_random_uuid(),
 day date not null,
 groups jsonb not null default '[]',
 rows jsonb not null default '[]',
 issues jsonb not null default '[]',
 cursor integer not null default 0 check(cursor>=0),
 requests integer not null default 0 check(requests>=0),
 updated_at timestamptz not null default now()
);
alter table public.mercado_livre_ads_diagnostics enable row level security;
revoke all on public.mercado_livre_ads_diagnostics from public, anon, authenticated;
grant select,insert,update,delete on public.mercado_livre_ads_diagnostics to service_role;