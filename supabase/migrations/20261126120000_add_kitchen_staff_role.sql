-- Add a dedicated, restricted staff role for the kitchen display.
alter type public.app_role add value if not exists 'cozinha';
