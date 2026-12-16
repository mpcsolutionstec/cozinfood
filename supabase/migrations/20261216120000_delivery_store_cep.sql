alter table public.delivery_settings
  add column if not exists store_cep text;

alter table public.delivery_settings
  drop constraint if exists delivery_settings_store_cep_format_check;

alter table public.delivery_settings
  add constraint delivery_settings_store_cep_format_check
  check (store_cep is null or store_cep ~ '^[0-9]{8}$');
