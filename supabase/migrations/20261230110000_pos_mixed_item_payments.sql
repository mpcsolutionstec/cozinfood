-- Permite dividir o recebimento dos itens selecionados entre varias formas no caixa.
create or replace function public.pos_pay_selected_order_items_mixed(
  p_order_id uuid,
  p_cash_register_id uuid,
  p_item_allocations jsonb,
  p_payments jsonb
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_payment jsonb;
  v_index integer := 0;
  v_total numeric(12,2) := 0;
  v_amount numeric(12,2);
  v_received numeric(12,2);
  v_change numeric(12,2);
  v_total_change numeric(12,2) := 0;
  v_method text;
  v_payment_id uuid;
  v_split_id uuid;
  v_base_split_id uuid;
  v_base_payment_id uuid;
  v_split_number integer;
  v_order_total numeric(12,2);
  v_paid_total numeric(12,2);
  v_method_count integer;
  v_result jsonb;
begin
  if p_payments is null or jsonb_typeof(p_payments) <> 'array' or jsonb_array_length(p_payments) not between 1 and 8 then
    raise exception 'Informe de 1 a 8 formas de pagamento';
  end if;

  for v_payment in select value from jsonb_array_elements(p_payments) loop
    v_method := v_payment->>'method';
    v_amount := round(coalesce(nullif(v_payment->>'amount','')::numeric,0),2);
    v_received := round(coalesce(nullif(v_payment->>'cash_received','')::numeric,v_amount),2);
    if v_method is null or v_method not in ('cash','credit_card','debit_card','pix') or v_amount <= 0 then
      raise exception 'Forma ou valor de pagamento invalido';
    end if;
    if v_method = 'cash' and v_received < v_amount then raise exception 'O valor recebido em dinheiro e menor que a parcela'; end if;
    if v_method <> 'cash' and abs(v_received-v_amount) > 0.01 then raise exception 'Somente dinheiro pode gerar troco'; end if;
    v_total := v_total + v_amount;
    v_index := v_index + 1;
  end loop;
  v_total := round(v_total,2);

  -- A função base valida a mesa, as quantidades, o caixa, as permissões e o total selecionado.
  v_result := public.pos_pay_selected_order_items(
    p_order_id,
    p_cash_register_id,
    p_item_allocations,
    jsonb_build_object('method','cash','amount',v_total,'cash_received',v_total)
  );
  v_base_split_id := nullif(v_result->>'split_id','')::uuid;
  if v_base_split_id is null then raise exception 'Nao foi possivel vincular os itens ao pagamento'; end if;

  select id into v_base_payment_id from public.payments where split_id=v_base_split_id for update;
  if v_base_payment_id is null then raise exception 'Pagamento inicial nao encontrado'; end if;

  select value into v_payment from jsonb_array_elements(p_payments) with ordinality as entries(value,ordinality)
  where ordinality=1;
  v_method := v_payment->>'method';
  v_amount := round((v_payment->>'amount')::numeric,2);
  v_received := round(coalesce(nullif(v_payment->>'cash_received','')::numeric,v_amount),2);
  v_change := case when v_method='cash' then round(v_received-v_amount,2) else 0 end;
  update public.order_splits set amount=v_amount where id=v_base_split_id;
  update public.payments set amount=v_amount,method=v_method where id=v_base_payment_id;
  update public.payments_log set
    payment_method=case v_method when 'cash' then 'dinheiro' when 'credit_card' then 'credito' when 'debit_card' then 'debito' else 'pix' end,
    value_paid=v_amount,cash_received=case when v_method='cash' then v_received else v_amount end,
    change_amount=v_change
  where payment_id=v_base_payment_id;
  v_total_change := v_total_change + v_change;

  select coalesce(max(split_number),0)+1 into v_split_number from public.order_splits where order_id=p_order_id;
  for v_payment in select value from jsonb_array_elements(p_payments) with ordinality as entries(value,ordinality) where ordinality > 1 order by ordinality loop
    v_method := v_payment->>'method';
    v_amount := round((v_payment->>'amount')::numeric,2);
    v_received := round(coalesce(nullif(v_payment->>'cash_received','')::numeric,v_amount),2);
    v_change := case when v_method='cash' then round(v_received-v_amount,2) else 0 end;

    insert into public.order_splits(order_id,split_number,amount,customer_label)
    values(p_order_id,v_split_number,v_amount,'Pagamento misto no PDV') returning id into v_split_id;
    v_split_number := v_split_number + 1;
    insert into public.payments(restaurant_id,order_id,split_id,amount,method,status,provider,paid_at)
    values(public.current_restaurant_id(),p_order_id,v_split_id,v_amount,v_method,'pago','pos',now()) returning id into v_payment_id;
    insert into public.payments_log(restaurant_id,cash_register_id,order_id,payment_id,operator_id,payment_method,value_paid,cash_received,change_amount,status)
    values(public.current_restaurant_id(),p_cash_register_id,p_order_id,v_payment_id,auth.uid(),
      case v_method when 'cash' then 'dinheiro' when 'credit_card' then 'credito' when 'debit_card' then 'debito' else 'pix' end,
      v_amount,case when v_method='cash' then v_received else v_amount end,v_change,'pago');
    v_total_change := v_total_change + v_change;
  end loop;

  select total into v_order_total from public.orders where id=p_order_id;
  select coalesce(sum(amount),0),count(distinct method) into v_paid_total,v_method_count
  from public.payments where order_id=p_order_id and status='pago';
  if v_paid_total + 0.01 >= v_order_total then
    update public.orders set payment_state='pago',payment_method=case when v_method_count > 1 then 'mixed' else (select method from public.payments where order_id=p_order_id and status='pago' limit 1) end,status='entregue'
    where id=p_order_id;
  else
    update public.orders set payment_state='pendente' where id=p_order_id;
  end if;

  return v_result || jsonb_build_object('remaining',round(greatest(0,v_order_total-v_paid_total),2),'change',v_total_change);
end;
$$;

revoke all on function public.pos_pay_selected_order_items_mixed(uuid,uuid,jsonb,jsonb) from public,anon;
grant execute on function public.pos_pay_selected_order_items_mixed(uuid,uuid,jsonb,jsonb) to authenticated;
