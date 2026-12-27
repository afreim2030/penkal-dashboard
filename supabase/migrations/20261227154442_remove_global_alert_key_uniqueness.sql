-- The application now uses (account_id,alert_key); remove the obsolete global conflict target.
alter table public.operational_tasks drop constraint operational_tasks_alert_key_key;
alter table public.alert_resolutions drop constraint alert_resolutions_alert_key_key;