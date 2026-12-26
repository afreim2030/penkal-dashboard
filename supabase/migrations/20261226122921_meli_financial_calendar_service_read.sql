-- Allow the server-only financial sync to check dates already covered by imported sales.
-- No financial amounts, customer data, or write privileges are granted.
grant select (account_id, coverage_date, coverage_status) on public.sales_import_coverage to service_role;
grant select (id, account_id, sale_date) on public.sales to service_role;
notify pgrst, 'reload schema';