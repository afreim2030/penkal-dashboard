-- Restore the dashboard's existing read path for account metadata.
-- Existing row-level policy "Users manage own marketplace accounts" limits
-- authenticated SELECTs to owner_user_id = auth.uid(). No writes or token access.
grant select (id, owner_user_id, name, mercado_livre_nickname, created_at)
on table public.marketplace_accounts to authenticated;