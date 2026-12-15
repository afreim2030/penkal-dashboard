-- Dedicated server-only storage for authorized Mercado Livre connections.
-- Tokens are encrypted by the application before they reach the database.
create table public.mercado_livre_connections (
  account_id uuid primary key references public.marketplace_accounts(id) on delete cascade,
  seller_id text not null unique check (seller_id ~ '^[0-9]+$'),
  seller_nickname text not null,
  token_ciphertext text not null,
  expires_at timestamptz not null,
  updated_at timestamptz not null default now()
);

-- Notifications are untrusted hints. No order, listing, or stock table is
-- changed by receiving a notification. A separate worker must verify it
-- against the Mercado Livre API before processing.
create table public.mercado_livre_notification_inbox (
  event_key text primary key check (event_key ~ '^[0-9a-f]{64}$'),
  account_id uuid not null references public.marketplace_accounts(id) on delete cascade,
  seller_id text not null,
  topic text not null check (length(topic) between 1 and 80),
  resource text not null check (length(resource) between 1 and 500),
  received_at timestamptz not null default now(),
  processed_at timestamptz
);

create index mercado_livre_notification_inbox_pending_idx
  on public.mercado_livre_notification_inbox (received_at)
  where processed_at is null;

create index mercado_livre_notification_inbox_account_idx
  on public.mercado_livre_notification_inbox (account_id);

alter table public.mercado_livre_connections enable row level security;
alter table public.mercado_livre_notification_inbox enable row level security;

revoke all on table public.mercado_livre_connections from public, anon, authenticated;
revoke all on table public.mercado_livre_notification_inbox from public, anon, authenticated;
-- Only the columns needed to verify account ownership and expected seller.
grant select (id, owner_user_id, mercado_livre_nickname) on table public.marketplace_accounts to service_role;
grant select, insert, update, delete on table public.mercado_livre_connections to service_role;
grant select, insert, update, delete on table public.mercado_livre_notification_inbox to service_role;

create function public.save_mercado_livre_connection(
  p_account_id uuid,
  p_owner_id uuid,
  p_seller_id text,
  p_nickname text,
  p_token_ciphertext text,
  p_expires_at timestamptz
) returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  affected integer;
begin
  insert into public.mercado_livre_connections
    (account_id, seller_id, seller_nickname, token_ciphertext, expires_at)
  select a.id, p_seller_id, p_nickname, p_token_ciphertext, p_expires_at
    from public.marketplace_accounts a
    where a.id = p_account_id and a.owner_user_id = p_owner_id
      and (a.mercado_livre_nickname is null or lower(a.mercado_livre_nickname) = lower(p_nickname))
  on conflict (account_id) do update set
    seller_nickname = excluded.seller_nickname,
    token_ciphertext = excluded.token_ciphertext,
    expires_at = excluded.expires_at,
    updated_at = now()
  where mercado_livre_connections.seller_id = excluded.seller_id;
  get diagnostics affected = row_count;
  if affected <> 1 then
    raise exception 'Conta ou vendedor incompatível com o vínculo existente.';
  end if;
end;
$$;

create function public.enqueue_mercado_livre_notification(
  p_seller_id text,
  p_event_key text,
  p_topic text,
  p_resource text
) returns void
language sql
security invoker
set search_path = ''
as $$
  insert into public.mercado_livre_notification_inbox (event_key, account_id, seller_id, topic, resource)
  select p_event_key, account_id, seller_id, p_topic, p_resource
    from public.mercado_livre_connections
    where seller_id = p_seller_id
  on conflict (event_key) do nothing;
$$;

revoke all on function public.save_mercado_livre_connection(uuid, uuid, text, text, text, timestamptz)
  from public, anon, authenticated;
revoke all on function public.enqueue_mercado_livre_notification(text, text, text, text)
  from public, anon, authenticated;

grant execute on function public.save_mercado_livre_connection(uuid, uuid, text, text, text, timestamptz)
  to service_role;
grant execute on function public.enqueue_mercado_livre_notification(text, text, text, text)
  to service_role;
