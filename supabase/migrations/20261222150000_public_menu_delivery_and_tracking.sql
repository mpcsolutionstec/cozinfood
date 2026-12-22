alter type public.order_type add value if not exists 'delivery';

create or replace function public.submit_digital_menu_order_with_delivery(
  p_slug text,
  p_customer_name text,
  p_customer_phone text,
  p_items jsonb,
  p_notes text default null,
  p_request_id uuid default gen_random_uuid(),
  p_is_delivery boolean default true,
  p_delivery_address jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_response jsonb;
  v_restaurant_id uuid;
  v_order_id uuid;
  v_phone text := regexp_replace(coalesce(p_customer_phone, ''), '[^0-9]', '', 'g');
begin
  select id into v_restaurant_id
  from public.restaurants
  where slug = p_slug and public_menu_enabled;
  if not found then raise exception 'Este cardapio nao esta disponivel.' using errcode = 'P0002'; end if;

  if p_is_delivery then
    if p_delivery_address is null or jsonb_typeof(p_delivery_address) <> 'object'
      or length(trim(coalesce(p_delivery_address->>'street', ''))) < 2
      or length(trim(coalesce(p_delivery_address->>'number', ''))) < 1
      or length(trim(coalesce(p_delivery_address->>'neighborhood', ''))) < 2
      or length(trim(coalesce(p_delivery_address->>'city', ''))) < 2
      or length(trim(coalesce(p_delivery_address->>'state', ''))) <> 2
      or length(regexp_replace(coalesce(p_delivery_address->>'zip_code', ''), '[^0-9]', '', 'g')) <> 8
      or length(v_phone) < 10 then
      raise exception 'Informe telefone e endereco completos para entrega.' using errcode = '22023';
    end if;
  end if;

  v_response := public.submit_digital_menu_order(
    p_slug, p_customer_name, v_phone, p_items, p_notes, p_request_id
  );
  v_order_id := nullif(v_response->>'order_id', '')::uuid;
  if v_order_id is null then raise exception 'Nao foi possivel recuperar o pedido enviado.'; end if;

  update public.orders
  set order_type = case when p_is_delivery then 'delivery'::public.order_type else 'balcao'::public.order_type end,
      delivery_address = case when p_is_delivery then jsonb_build_object(
        'street', trim(p_delivery_address->>'street'),
        'number', trim(p_delivery_address->>'number'),
        'complement', nullif(trim(coalesce(p_delivery_address->>'complement', '')), ''),
        'neighborhood', trim(p_delivery_address->>'neighborhood'),
        'city', trim(p_delivery_address->>'city'),
        'state', upper(trim(p_delivery_address->>'state')),
        'zip_code', regexp_replace(p_delivery_address->>'zip_code', '[^0-9]', '', 'g')
      ) else null end
  where id = v_order_id and restaurant_id = v_restaurant_id and table_id is null;
  if not found then raise exception 'Pedido digital nao encontrado para salvar o endereco.'; end if;

  return v_response || jsonb_build_object(
    'order_type', case when p_is_delivery then 'delivery' else 'balcao' end,
    'delivery_address', case when p_is_delivery then p_delivery_address else null end
  );
end;
$$;

revoke all on function public.submit_digital_menu_order_with_delivery(text,text,text,jsonb,text,uuid,boolean,jsonb) from public;
grant execute on function public.submit_digital_menu_order_with_delivery(text,text,text,jsonb,text,uuid,boolean,jsonb) to anon, authenticated;

create or replace function public.get_public_digital_order_status(p_order_id uuid, p_customer_phone text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_order public.orders%rowtype;
  v_dispatch_id uuid;
  v_delivered_at timestamptz;
  v_item_count integer := 0;
  v_ready_count integer := 0;
  v_preparing_count integer := 0;
  v_cancelled_count integer := 0;
  v_items jsonb := '[]'::jsonb;
  v_status text;
  v_status_label text;
begin
  if p_order_id is null or length(regexp_replace(coalesce(p_customer_phone, ''), '[^0-9]', '', 'g')) < 10 then
    return null;
  end if;

  select o.* into v_order
  from public.orders o
  where o.id = p_order_id
    and regexp_replace(coalesce(o.customer_phone, ''), '[^0-9]', '', 'g') = regexp_replace(coalesce(p_customer_phone, ''), '[^0-9]', '', 'g')
    and exists(select 1 from public.public_menu_submissions s where s.order_id = o.id and s.restaurant_id = o.restaurant_id);
  if not found then return null; end if;

  select d.id, d.delivered_at into v_dispatch_id, v_delivered_at
  from public.delivery_dispatches d
  where d.order_id = v_order.id and d.restaurant_id = v_order.restaurant_id
  order by d.dispatched_at desc limit 1;

  select count(*)::integer,
    count(*) filter (where i.status in ('pronto','entregue'))::integer,
    count(*) filter (where i.status = 'em_preparo')::integer,
    count(*) filter (where i.status = 'cancelado')::integer,
    coalesce(jsonb_agg(jsonb_build_object('id',i.id,'name',i.name,'quantity',i.quantity,'status',i.status) order by i.created_at), '[]'::jsonb)
  into v_item_count, v_ready_count, v_preparing_count, v_cancelled_count, v_items
  from public.order_items i where i.order_id = v_order.id;

  if v_dispatch_id is not null and v_delivered_at is not null then
    v_status := 'entregue'; v_status_label := 'Entregue';
  elsif v_dispatch_id is not null then
    v_status := 'em_entrega'; v_status_label := 'Saiu para entrega';
  elsif v_order.status = 'cancelado' then
    v_status := 'cancelado'; v_status_label := 'Cancelado';
  elsif v_item_count > 0 and v_ready_count > 0 and v_ready_count + v_cancelled_count = v_item_count then
    if v_order.order_type = 'delivery' then v_status := 'pronto_para_saida'; v_status_label := 'Pronto para sair';
    else v_status := 'pronto_para_retirada'; v_status_label := 'Pronto para retirada'; end if;
  elsif v_preparing_count > 0 then
    v_status := 'em_preparo'; v_status_label := 'Em preparo';
  elsif v_order.status = 'entregue' and v_order.order_type <> 'delivery' then
    v_status := 'retirado'; v_status_label := 'Concluido';
  else
    v_status := 'aguardando_preparo'; v_status_label := 'Aguardando preparo';
  end if;

  return jsonb_build_object(
    'order_id', v_order.id,
    'order_number', v_order.order_number,
    'order_type', v_order.order_type,
    'status', v_status,
    'status_label', v_status_label,
    'delivery_address', case when v_order.order_type = 'delivery' then v_order.delivery_address else null end,
    'created_at', v_order.created_at,
    'items', v_items
  );
end;
$$;

revoke all on function public.get_public_digital_order_status(uuid,text) from public;
grant execute on function public.get_public_digital_order_status(uuid,text) to anon, authenticated;
