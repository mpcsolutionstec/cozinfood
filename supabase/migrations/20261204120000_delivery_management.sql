-- Delivery para o schema COZINFOOD existente. Execute no SQL Editor do Supabase.
do $$ begin create type public.delivery_pricing_mode as enum ('km_range','neighborhood','hybrid'); exception when duplicate_object then null; end $$;
do $$ begin create type public.courier_payment_model as enum ('per_delivery','daily_plus_fee','fixed_daily'); exception when duplicate_object then null; end $$;
do $$ begin create type public.courier_status as enum ('disponivel','em_rota','indisponivel'); exception when duplicate_object then null; end $$;
do $$ begin create type public.delivery_collection_type as enum ('pago_online','cobrar_dinheiro','cobrar_maquininha'); exception when duplicate_object then null; end $$;

create table if not exists public.delivery_settings (
 id uuid primary key default gen_random_uuid(), restaurant_id uuid not null unique references public.restaurants(id) on delete cascade,
 pricing_mode public.delivery_pricing_mode not null default 'neighborhood', store_address text, store_lat numeric(10,7), store_lng numeric(10,7),
 max_radius_km numeric(8,2) not null default 15 check(max_radius_km>0), min_order_value numeric(12,2) not null default 0 check(min_order_value>=0), free_delivery_above numeric(12,2) check(free_delivery_above is null or free_delivery_above>=0), updated_at timestamptz not null default now()
);
create table if not exists public.delivery_km_tiers (
 id uuid primary key default gen_random_uuid(), restaurant_id uuid not null references public.restaurants(id) on delete cascade,
 min_km numeric(8,2) not null check(min_km>=0), max_km numeric(8,2) not null check(max_km>min_km), fee_amount numeric(12,2) not null check(fee_amount>=0), estimated_minutes int not null default 30 check(estimated_minutes>=0), created_at timestamptz not null default now(), unique(restaurant_id,min_km,max_km)
);
create table if not exists public.delivery_neighborhoods (
 id uuid primary key default gen_random_uuid(), restaurant_id uuid not null references public.restaurants(id) on delete cascade,
 neighborhood_name varchar(120) not null, city varchar(120) not null default '', fee_amount numeric(12,2) not null check(fee_amount>=0), estimated_minutes int not null default 30 check(estimated_minutes>=0), is_active boolean not null default true, created_at timestamptz not null default now(), unique(restaurant_id,neighborhood_name,city)
);
create table if not exists public.couriers (
 id uuid primary key default gen_random_uuid(), restaurant_id uuid not null references public.restaurants(id) on delete cascade, user_id uuid references auth.users(id) on delete set null,
 name varchar(160) not null, phone varchar(40), vehicle_plate varchar(20), payment_model public.courier_payment_model not null default 'per_delivery', daily_rate numeric(12,2) not null default 0 check(daily_rate>=0), delivery_rate numeric(12,2) not null default 5 check(delivery_rate>=0),
 status public.courier_status not null default 'disponivel', is_active boolean not null default true, created_at timestamptz not null default now(), unique(restaurant_id,user_id)
);
alter table public.couriers add column if not exists delivery_rate numeric(12,2) not null default 5 check(delivery_rate>=0);
create table if not exists public.delivery_dispatches (
 id uuid primary key default gen_random_uuid(), restaurant_id uuid not null references public.restaurants(id) on delete cascade,
 order_id uuid not null references public.orders(id) on delete cascade, courier_id uuid not null references public.couriers(id) on delete restrict, cash_register_id uuid references public.cash_registers(id) on delete set null,
 delivery_fee_charged numeric(12,2) not null default 0 check(delivery_fee_charged>=0), courier_commission numeric(12,2) not null default 0 check(courier_commission>=0),
 payment_collection_type public.delivery_collection_type not null default 'pago_online', amount_to_collect numeric(12,2) not null default 0 check(amount_to_collect>=0), change_for numeric(12,2) not null default 0 check(change_for>=0),
 dispatched_at timestamptz not null default now(), delivered_at timestamptz, is_settled boolean not null default false, settled_at timestamptz, created_by uuid references auth.users(id) on delete set null, unique(order_id)
);
create index if not exists delivery_dispatches_active_idx on public.delivery_dispatches(restaurant_id,courier_id,dispatched_at desc) where delivered_at is null;
create index if not exists delivery_dispatches_settlement_idx on public.delivery_dispatches(restaurant_id,courier_id,is_settled,delivered_at);
create index if not exists delivery_neighborhood_lookup_idx on public.delivery_neighborhoods(restaurant_id,lower(neighborhood_name),lower(city)) where is_active;
alter table public.delivery_settings enable row level security;
alter table public.delivery_km_tiers enable row level security;
alter table public.delivery_neighborhoods enable row level security;
alter table public.couriers enable row level security;
alter table public.delivery_dispatches enable row level security;
do $$ declare t text; begin foreach t in array array['delivery_settings','delivery_km_tiers','delivery_neighborhoods','couriers','delivery_dispatches'] loop
 execute format('drop policy if exists %I on public.%I',t||'_staff',t);
 execute format('create policy %I on public.%I for all to authenticated using (restaurant_id=public.current_restaurant_id() and public.has_role(array[''admin'',''caixa'']::public.app_role[])) with check (restaurant_id=public.current_restaurant_id() and public.has_role(array[''admin'',''caixa'']::public.app_role[]))',t||'_staff',t);
 end loop; end $$;
drop policy if exists couriers_self_read on public.couriers;
create policy couriers_self_read on public.couriers for select to authenticated using (restaurant_id=public.current_restaurant_id() and user_id=auth.uid());
drop policy if exists dispatches_courier_read on public.delivery_dispatches;
create policy dispatches_courier_read on public.delivery_dispatches for select to authenticated using (restaurant_id=public.current_restaurant_id() and exists(select 1 from public.couriers c where c.id=courier_id and c.user_id=auth.uid()));

-- Inclui entregadores no gerenciamento de equipe e cria automaticamente o cadastro
-- operacional vinculado ao usuario autenticado.
create or replace function public.update_staff_member(p_user_id uuid,p_role public.app_role,p_active boolean,p_full_name text,p_phone text)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare v_restaurant_id uuid:=public.current_restaurant_id(); v_admin_count integer; v_target public.profiles%rowtype;
begin
 if v_restaurant_id is null or not public.has_role(array['admin']::public.app_role[]) then raise exception 'Somente um administrador pode editar a equipe.'; end if;
 if p_role is null or p_role not in ('admin','garcom','caixa','cozinha','bar','motoboy') then raise exception 'Funcao de equipe invalida.'; end if;
 if p_active is null or length(trim(coalesce(p_full_name,''))) not between 2 and 80 or length(trim(coalesce(p_phone,'')))>30 then raise exception 'Informe dados validos.'; end if;
 perform 1 from public.restaurants where id=v_restaurant_id for update;
 select * into v_target from public.profiles where id=p_user_id and restaurant_id=v_restaurant_id for update;
 if not found then raise exception 'Usuario nao encontrado neste restaurante.'; end if;
 if p_user_id=auth.uid() and (p_role<>'admin' or not p_active) then raise exception 'Nao e permitido remover ou desativar seu proprio perfil administrador.'; end if;
 if v_target.role='admin' and v_target.active and (p_role<>'admin' or not p_active) then
   select count(*) into v_admin_count from public.profiles where restaurant_id=v_restaurant_id and role='admin' and active;
   if v_admin_count<=1 then raise exception 'O restaurante precisa manter um administrador ativo.'; end if;
 end if;
 update public.profiles set role=p_role,active=p_active,full_name=trim(p_full_name),phone=nullif(trim(coalesce(p_phone,'')),'') where id=p_user_id and restaurant_id=v_restaurant_id;
end $$;
revoke all on function public.update_staff_member(uuid,public.app_role,boolean,text,text) from public,anon;
grant execute on function public.update_staff_member(uuid,public.app_role,boolean,text,text) to authenticated;

create or replace function public.sync_motoboy_courier()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if new.role='motoboy' and new.active then
   insert into public.couriers(restaurant_id,user_id,name,phone,is_active,status)
   values(new.restaurant_id,new.id,new.full_name,new.phone,true,'disponivel')
   on conflict(restaurant_id,user_id) do update set name=excluded.name,phone=excluded.phone,is_active=true,status=case when public.couriers.status='indisponivel' then 'disponivel'::public.courier_status else public.couriers.status end;
 else
   update public.couriers set is_active=false,status='indisponivel' where user_id=new.id and restaurant_id=new.restaurant_id;
 end if;
 return new;
end $$;
drop trigger if exists profiles_sync_motoboy_courier on public.profiles;
create trigger profiles_sync_motoboy_courier after insert or update of role,active,full_name,phone,restaurant_id on public.profiles for each row execute function public.sync_motoboy_courier();
insert into public.couriers(restaurant_id,user_id,name,phone,is_active,status)
select p.restaurant_id,p.id,p.full_name,p.phone,true,'disponivel' from public.profiles p where p.role='motoboy' and p.active
on conflict(restaurant_id,user_id) do update set name=excluded.name,phone=excluded.phone,is_active=true;
alter table public.delivery_settings replica identity full;
alter table public.delivery_dispatches replica identity full;
do $$ begin alter publication supabase_realtime add table public.delivery_dispatches; exception when duplicate_object then null; end $$;

-- Acerto atomico: calcula os valores no banco, registra o caixa e marca as entregas juntas.
create or replace function public.settle_courier_delivery(p_courier_id uuid, p_cash_register_id uuid default null)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v_restaurant uuid:=public.current_restaurant_id(); v_deliveries int; v_commission numeric(12,2); v_cash numeric(12,2); v_daily numeric(12,2); v_model public.courier_payment_model; v_due numeric(12,2); v_register uuid;
begin
 if v_restaurant is null or not public.has_role(array['admin','caixa']::public.app_role[]) then raise exception 'Acesso negado ao acerto de entregadores.'; end if;
 select payment_model,daily_rate into v_model,v_daily from public.couriers where id=p_courier_id and restaurant_id=v_restaurant and is_active for update;
 if not found then raise exception 'Entregador nao encontrado.'; end if;
 perform 1 from public.delivery_dispatches where restaurant_id=v_restaurant and courier_id=p_courier_id and delivered_at is not null and not is_settled for update;
 select count(*),coalesce(sum(courier_commission),0),coalesce(sum(case when payment_collection_type='cobrar_dinheiro' then amount_to_collect else 0 end),0)
 into v_deliveries,v_commission,v_cash from public.delivery_dispatches where restaurant_id=v_restaurant and courier_id=p_courier_id and delivered_at is not null and not is_settled;
 if v_deliveries=0 then raise exception 'Nao ha entregas concluidas pendentes de acerto.'; end if;
 v_daily:=case when v_model='per_delivery' then 0 else coalesce(v_daily,0) end;
 v_due:=v_daily+v_commission-v_cash;
 if p_cash_register_id is not null then
   select id into v_register from public.cash_registers where id=p_cash_register_id and restaurant_id=v_restaurant and status='aberto' for update;
   if not found then raise exception 'Caixa selecionado nao esta aberto.'; end if;
   if v_due<>0 then insert into public.cash_movements(restaurant_id,cash_register_id,type,payment_method,amount,description,created_by)
     values(v_restaurant,v_register,case when v_due>0 then 'sangria'::public.cash_movement_type else 'reforco'::public.cash_movement_type end,'dinheiro',abs(v_due),'Acerto delivery - '||p_courier_id::text||' ('||v_deliveries||' entregas)',auth.uid()); end if;
 end if;
 update public.delivery_dispatches set is_settled=true,settled_at=now() where restaurant_id=v_restaurant and courier_id=p_courier_id and delivered_at is not null and not is_settled;
 return jsonb_build_object('deliveries',v_deliveries,'commission',v_commission,'daily_rate',v_daily,'cash_collected',v_cash,'net_due',v_due,'cash_register_id',v_register);
end $$;
revoke all on function public.settle_courier_delivery(uuid,uuid) from public,anon;
grant execute on function public.settle_courier_delivery(uuid,uuid) to authenticated;

create or replace function public.complete_courier_delivery(p_dispatch_id uuid)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
begin
 update public.delivery_dispatches d set delivered_at=now() where d.id=p_dispatch_id and d.restaurant_id=public.current_restaurant_id() and d.delivered_at is null and exists(select 1 from public.couriers c where c.id=d.courier_id and c.user_id=auth.uid() and c.is_active);
 if not found then raise exception 'Entrega nao encontrada ou nao pertence a este entregador.'; end if;
 update public.orders o set status='entregue' where o.id=(select d.order_id from public.delivery_dispatches d where d.id=p_dispatch_id);
 update public.couriers c set status=case when exists(select 1 from public.delivery_dispatches d where d.courier_id=c.id and d.delivered_at is null) then 'em_rota'::public.courier_status else 'disponivel'::public.courier_status end where c.user_id=auth.uid();
end $$;
revoke all on function public.complete_courier_delivery(uuid) from public,anon;
grant execute on function public.complete_courier_delivery(uuid) to authenticated;
