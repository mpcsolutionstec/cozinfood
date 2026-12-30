-- Permite ao caixa receber os itens de uma pessoa sem encerrar a comanda da mesa.
create or replace function public.pos_pay_selected_order_items(
  p_order_id uuid,
  p_cash_register_id uuid,
  p_item_allocations jsonb,
  p_payment jsonb
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_restaurant_id uuid := public.current_restaurant_id();
  v_order public.orders%rowtype;
  v_register public.cash_registers%rowtype;
  v_item public.order_items%rowtype;
  v_allocation jsonb;
  v_item_id uuid;
  v_quantity numeric(10,2);
  v_available numeric(10,2);
  v_selected_total numeric(12,2) := 0;
  v_paid_total numeric(12,2) := 0;
  v_due numeric(12,2);
  v_method text;
  v_amount numeric(12,2);
  v_received numeric(12,2);
  v_change numeric(12,2);
  v_split_id uuid;
  v_payment_id uuid;
  v_split_number integer;
  v_method_count integer;
begin
  if v_restaurant_id is null or not public.has_staff_permission('pdv.sell') then
    raise exception 'Seu usuario nao tem permissao para receber vendas no PDV';
  end if;

  select * into v_order from public.orders
  where id = p_order_id and restaurant_id = v_restaurant_id for update;
  if not found or v_order.table_id is null or v_order.status in ('entregue','cancelado') then
    raise exception 'Comanda aberta da mesa nao encontrada';
  end if;

  select * into v_register from public.cash_registers
  where id = p_cash_register_id and restaurant_id = v_restaurant_id for update;
  if not found or v_register.status <> 'aberto' then raise exception 'Abra o caixa antes de receber pagamentos'; end if;
  if v_register.operator_id <> auth.uid() and not public.has_role(array['admin']::public.app_role[]) then
    raise exception 'Caixa pertence a outro operador';
  end if;
  if exists (select 1 from public.order_splits where order_id=v_order.id and status in ('pendente','aguardando')) then
    raise exception 'Esta comanda ja possui uma divisao Pix pendente. Conclua ou cancele essa divisao antes de receber itens no PDV';
  end if;

  if p_item_allocations is null or jsonb_typeof(p_item_allocations) <> 'array' or jsonb_array_length(p_item_allocations) not between 1 and 80 then
    raise exception 'Selecione ao menos um item da comanda';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_item_allocations) as selected(value)
    group by selected.value->>'item_id' having count(*) > 1
  ) then raise exception 'Um item foi selecionado mais de uma vez'; end if;

  if p_payment is null or jsonb_typeof(p_payment) <> 'object' then raise exception 'Informe a forma de pagamento'; end if;
  v_method := p_payment->>'method';
  v_amount := round(coalesce(nullif(p_payment->>'amount','')::numeric,0),2);
  v_received := round(coalesce(nullif(p_payment->>'cash_received','')::numeric,v_amount),2);
  if v_method is null or v_method not in ('cash','credit_card','debit_card','pix') or v_amount <= 0 then
    raise exception 'Forma ou valor de pagamento invalido';
  end if;
  if v_method = 'cash' and v_received < v_amount then raise exception 'O valor recebido em dinheiro e menor que a parcela'; end if;
  if v_method <> 'cash' and abs(v_received-v_amount) > 0.01 then raise exception 'Somente dinheiro pode gerar troco'; end if;

  select coalesce(sum(amount),0) into v_paid_total from public.payments
  where order_id = v_order.id and status = 'pago';
  v_due := round(greatest(0,v_order.total-v_paid_total),2);
  if v_due <= 0 then raise exception 'Nao ha saldo em aberto para esta comanda'; end if;

  for v_allocation in select value from jsonb_array_elements(p_item_allocations) loop
    v_item_id := nullif(v_allocation->>'item_id','')::uuid;
    select * into v_item from public.order_items
    where id = v_item_id and order_id = v_order.id and status <> 'cancelado' for update;
    if not found then raise exception 'Um item selecionado nao pertence a esta comanda'; end if;

    select greatest(0,v_item.quantity-coalesce(sum(si.quantity),0)) into v_available
    from public.order_split_items si
    join public.order_splits s on s.id = si.split_id
    where si.order_item_id = v_item.id and s.status in ('pendente','aguardando','pago');
    v_available := coalesce(v_available,v_item.quantity);
    v_quantity := coalesce(nullif(v_allocation->>'quantity','')::numeric,v_available);
    if v_quantity <= 0 or v_quantity > v_available then
      raise exception 'A quantidade disponivel de % mudou. Atualize a comanda e tente novamente',v_item.name;
    end if;
    v_selected_total := v_selected_total + round(v_item.line_total*v_quantity/v_item.quantity,2);
  end loop;
  v_selected_total := round(v_selected_total,2);
  if v_selected_total <= 0 or v_selected_total > v_due + 0.01 then
    raise exception 'O valor dos itens selecionados excede o saldo da comanda';
  end if;
  if abs(v_amount-v_selected_total) > 0.01 then
    raise exception 'O pagamento informado (%) precisa corresponder aos itens selecionados (%)',v_amount,v_selected_total;
  end if;

  select coalesce(max(split_number),0)+1 into v_split_number
  from public.order_splits where order_id = v_order.id;
  insert into public.order_splits(order_id,split_number,amount,customer_label)
  values(v_order.id,v_split_number,v_selected_total,'Pagamento de itens no PDV')
  returning id into v_split_id;

  for v_allocation in select value from jsonb_array_elements(p_item_allocations) loop
    insert into public.order_split_items(split_id,order_item_id,quantity)
    values(v_split_id,(v_allocation->>'item_id')::uuid,coalesce(nullif(v_allocation->>'quantity','')::numeric,(
      select oi.quantity-coalesce((select sum(si.quantity) from public.order_split_items si join public.order_splits s on s.id=si.split_id where si.order_item_id=oi.id and s.status in ('pendente','aguardando','pago')),0)
      from public.order_items oi where oi.id=(v_allocation->>'item_id')::uuid
    )));
  end loop;

  insert into public.payments(restaurant_id,order_id,split_id,amount,method,status,provider,paid_at)
  values(v_restaurant_id,v_order.id,v_split_id,v_amount,v_method,'pago','pos',now())
  returning id into v_payment_id;
  v_change := case when v_method = 'cash' then round(v_received-v_amount,2) else 0 end;
  insert into public.payments_log(restaurant_id,cash_register_id,order_id,payment_id,operator_id,payment_method,value_paid,cash_received,change_amount,status)
  values(v_restaurant_id,v_register.id,v_order.id,v_payment_id,auth.uid(),
    case v_method when 'cash' then 'dinheiro' when 'credit_card' then 'credito' when 'debit_card' then 'debito' else 'pix' end,
    v_amount,case when v_method='cash' then v_received else v_amount end,v_change,'pago');

  select coalesce(sum(amount),0) into v_paid_total from public.payments
  where order_id = v_order.id and status = 'pago';
  if v_paid_total + 0.01 >= v_order.total then
    select count(distinct method) into v_method_count from public.payments where order_id=v_order.id and status='pago';
    update public.orders set payment_state='pago', payment_method=case when v_method_count > 1 then 'mixed' else v_method end, status='entregue' where id=v_order.id;
  else
    update public.orders set payment_state='pendente' where id=v_order.id;
  end if;

  return jsonb_build_object(
    'order_id',v_order.id,'split_id',v_split_id,'selected_total',v_selected_total,
    'remaining',round(greatest(0,v_order.total-v_paid_total),2),'change',v_change
  );
end;
$$;

revoke all on function public.pos_pay_selected_order_items(uuid,uuid,jsonb,jsonb) from public,anon;
grant execute on function public.pos_pay_selected_order_items(uuid,uuid,jsonb,jsonb) to authenticated;
