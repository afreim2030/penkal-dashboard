-- The eligibility check rejects any imported sale_number matching an API order/pack.
-- The prior partial unique index only covers linked sale_item rows, so it cannot
-- support this anti-join over all imported record types.
create index if not exists sales_account_sale_number_lookup_idx
 on public.sales (account_id, sale_number);
analyze public.sales;