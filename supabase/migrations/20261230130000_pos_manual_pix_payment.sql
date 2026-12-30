-- Permite registrar um Pix já recebido no combo de formas do PDV.
create or replace function public.pos_finalize_order_with_manual_pix(
  p_order_id uuid,
  p_cash_register_id uuid,
  p_payments jsonb
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_restaurant_id uuid := public.current_restaurant_id();
  v_order public.orders%rowtype;
  v_register public.cash_registers%rowtype;
  v_payment jsonb;
  v_method text;
  v_amount numeric(12,2);
  v_received numeric(12,2);
  v_change numeric(12,2);
  v_due numeric(12,2);
  v_sum numeric(12,2) := 0;
  v_methods text[] := '{}';
  v_total_change numeric(12,2) := 0;
  v_id uuid;
begin
  if v_restaurant_id is null or not public.has_staff_permission('pdv.sell')
     or not public.has_role(array['admin','caixa']::public.app_role[]) then
    raise exception 'Sem permissao para receber pagamentos';
  end if;
  select * into v_order from public.orders where id=p_order_id and restaurant_id=v_restaurant_id for update;
  if not found or v_order.status='cancelado' then raise exception 'Pedido nao encontrado ou cancelado'; end if;
  select * into v_register from public.cash_registers where id=p_cash_register_id and restaurant_id=v_restaurant_id for update;
  if not found or v_register.status <> 'aberto' then raise exception 'Abra o caixa antes de receber pagamentos'; end if;
  if v_register.operator_id <> auth.uid() and not public.has_role(array['admin']::public.app_role[]) then
    raise exception 'Caixa pertence a outro operador';
  end if;
  if p_payments is null or jsonb_typeof(p_payments) <> 'array' or jsonb_array_length(p_payments) not between 1 and 8 then
    raise exception 'Informe as formas de pagamento';
  end if;

  select round(greatest(0,v_order.total-coalesce(sum(p.amount),0)),2) into v_due
  from public.payments p where p.order_id=v_order.id and p.status='pago';
  if v_due <= 0 then raise exception 'Nao ha saldo em aberto para este pedido'; end if;

  for v_payment in select value from jsonb_array_elements(p_payments) loop
    v_method := v_payment->>'method';
    v_amount := round(coalesce(nullif(v_payment->>'amount','')::numeric,0),2);
    v_received := round(coalesce(nullif(v_payment->>'cash_received','')::numeric,v_amount),2);
    if v_method is null or v_method not in ('cash','pix','credit_card','debit_card') or v_amount <= 0 then
      raise exception 'Forma ou valor de pagamento invalido';
    end if;
    if v_method <> 'cash' and abs(v_received-v_amount) > 0.01 then raise exception 'Somente dinheiro pode gerar troco'; end if;
    if v_method='cash' and v_received < v_amount then raise exception 'O valor recebido em dinheiro e menor que a parcela'; end if;

    v_change := case when v_method='cash' then round(v_received-v_amount,2) else 0 end;
    insert into public.payments(restaurant_id,order_id,amount,method,status,provider,paid_at)
    values(v_restaurant_id,v_order.id,v_amount,v_method,'pago','pos',now()) returning id into v_id;
    insert into public.payments_log(restaurant_id,cash_register_id,order_id,payment_id,operator_id,payment_method,value_paid,cash_received,change_amount,status)
    values(v_restaurant_id,v_register.id,v_order.id,v_id,auth.uid(),
      case v_method when 'cash' then 'dinheiro' when 'pix' then 'pix' when 'credit_card' then 'credito' else 'debito' end,
      v_amount,case when v_method='cash' then v_received else v_amount end,v_change,'pago');
    v_sum := v_sum + v_amount;
    v_total_change := v_total_change + v_change;
    if not (v_method=any(v_methods)) then v_methods := array_append(v_methods,v_method); end if;
  end loop;
  if abs(v_sum-v_due) > 0.01 then raise exception 'A soma dos pagamentos (%) precisa corresponder ao saldo (%)',v_sum,v_due; end if;

  update public.orders set payment_state='pago',payment_method=case when cardinality(v_methods)=1 then v_methods[1] else 'mixed' end
  where id=v_order.id returning * into v_order;
  if v_order.table_id is not null and not exists (
    select 1 from public.order_items i where i.order_id=v_order.id and i.status not in ('entregue','cancelado')
  ) then
    update public.orders set status='entregue' where id=v_order.id and status not in ('entregue','cancelado') returning * into v_order;
  end if;
  return jsonb_build_object('order_id',v_order.id,'payment_state',v_order.payment_state,'status',v_order.status,'total',v_order.total,'change',v_total_change);
end;
$$;

revoke all on function public.pos_finalize_order_with_manual_pix(uuid,uuid,jsonb) from public,anon;
grant execute on function public.pos_finalize_order_with_manual_pix(uuid,uuid,jsonb) to authenticated;
