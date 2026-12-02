-- Resolve a conta uma vez por consulta, mantendo a mesma regra de acesso.
alter policy "Current marketplace account only" on public.sales
  using (account_id = (select public.current_marketplace_account_id()));
alter policy "Current marketplace account only" on public.sales_import_coverage
  using (account_id = (select public.current_marketplace_account_id()));

create index if not exists sales_account_date_idx on public.sales (account_id, sale_date);
create index if not exists sales_coverage_account_date_idx
  on public.sales_import_coverage (account_id, coverage_date, coverage_status);
