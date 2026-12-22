alter table public.delivery_dispatches
  add column if not exists collection_method text;

update public.delivery_dispatches d
set collection_method = case
  when o.payment_state = 'pago' then coalesce(nullif(o.payment_method, ''), 'pago_online')
  when d.payment_collection_type = 'cobrar_dinheiro' then 'dinheiro'
  when o.payment_method in ('pix','credito','debito','dinheiro','credit_card','debit_card','mixed') then o.payment_method
  else 'dinheiro'
end
from public.orders o
where o.id = d.order_id and d.collection_method is null;

alter table public.delivery_dispatches
  alter column collection_method set default 'dinheiro',
  alter column collection_method set not null;

alter table public.delivery_dispatches
  drop constraint if exists delivery_dispatches_collection_method_check;
alter table public.delivery_dispatches
  add constraint delivery_dispatches_collection_method_check
  check (collection_method in ('pago_online','dinheiro','cash','pix','credito','debito','credit_card','debit_card','maquininha','mixed'));

create index if not exists delivery_dispatches_delivered_history_idx
  on public.delivery_dispatches (restaurant_id, delivered_at desc)
  where delivered_at is not null;

update public.delivery_dispatches d
set payment_collection_type = case
      when o.payment_state = 'pago' then 'pago_online'::public.delivery_collection_type
      when d.collection_method = 'dinheiro' then 'cobrar_dinheiro'::public.delivery_collection_type
      else 'cobrar_maquininha'::public.delivery_collection_type
    end,
    amount_to_collect = case when o.payment_state = 'pago' then 0 else o.total end
from public.orders o
where o.id = d.order_id and d.delivered_at is null;
