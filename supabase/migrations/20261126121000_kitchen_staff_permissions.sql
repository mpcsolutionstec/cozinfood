alter table public.profiles drop constraint if exists profiles_permissions_allowed_check;
alter table public.profiles add constraint profiles_permissions_allowed_check check (permissions <@
  array['waiter.access','pdv.access','pdv.sell','finance.cash.access','finance.cash.open','finance.cash.close',
    'finance.cash.withdrawal','finance.cash.reinforcement','finance.dashboard.access','finance.payables.access','kds.access']::text[]);

create or replace function public.default_staff_permissions(p_role public.app_role)
returns text[] language sql immutable set search_path = public, pg_temp as $$
  select case p_role
    when 'admin' then array[]::text[]
    when 'garcom' then array['waiter.access']::text[]
    when 'caixa' then array['pdv.access','pdv.sell','finance.cash.open','finance.cash.close']::text[]
    when 'cozinha' then array['kds.access']::text[]
    else array[]::text[] end;
$$;

create or replace function public.update_staff_member(
  p_user_id uuid,p_role public.app_role,p_active boolean,p_full_name text,p_phone text
) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare v_restaurant_id uuid := public.current_restaurant_id(); v_admin_count integer; v_target public.profiles%rowtype;
begin
  if v_restaurant_id is null or not public.has_role(array['admin']::public.app_role[]) then raise exception 'Somente administradores podem editar a equipe'; end if;
  if p_role is null or p_role not in ('admin','garcom','caixa','cozinha') then raise exception 'Funcao de equipe invalida'; end if;
  if p_active is null or length(trim(coalesce(p_full_name,''))) not between 2 and 80 then raise exception 'Informe nome e status validos'; end if;
  if length(trim(coalesce(p_phone,''))) > 30 then raise exception 'Telefone invalido'; end if;
  perform 1 from public.restaurants where id=v_restaurant_id for update;
  select * into v_target from public.profiles where id=p_user_id and restaurant_id=v_restaurant_id for update;
  if not found then raise exception 'Usuario nao encontrado neste restaurante'; end if;
  if p_user_id=auth.uid() and (p_role<>'admin' or not p_active) then raise exception 'Nao e permitido remover ou desativar seu proprio perfil de administrador'; end if;
  if v_target.role='admin' and v_target.active and (p_role<>'admin' or not p_active) then
    select count(*) into v_admin_count from public.profiles where restaurant_id=v_restaurant_id and role='admin' and active;
    if v_admin_count<=1 then raise exception 'O restaurante precisa manter pelo menos um administrador ativo'; end if;
  end if;
  update public.profiles set role=p_role,active=p_active,full_name=trim(p_full_name),phone=nullif(trim(coalesce(p_phone,'')),'')
  where id=p_user_id and restaurant_id=v_restaurant_id;
end;
$$;

create or replace function public.update_staff_permissions(p_user_id uuid,p_permissions text[])
returns text[] language plpgsql security definer set search_path = public, pg_temp as $$
declare v_restaurant_id uuid := public.current_restaurant_id(); v_role public.app_role; v_allowed text[];
begin
  if v_restaurant_id is null or not public.has_role(array['admin']::public.app_role[]) then raise exception 'Somente administradores podem alterar permissoes'; end if;
  if p_permissions is null then raise exception 'Selecione as permissoes do usuario'; end if;
  select role into v_role from public.profiles where id=p_user_id and restaurant_id=v_restaurant_id for update;
  if not found then raise exception 'Usuario nao encontrado neste restaurante'; end if;
  if v_role='admin' then raise exception 'Administradores possuem acesso completo e nao usam permissoes personalizadas'; end if;
  v_allowed := case v_role
    when 'caixa' then array['pdv.access','pdv.sell','finance.cash.access','finance.cash.open','finance.cash.close','finance.cash.withdrawal','finance.cash.reinforcement']::text[]
    when 'garcom' then array['waiter.access']::text[]
    when 'cozinha' then array['kds.access']::text[]
    else array[]::text[] end;
  if exists(select 1 from unnest(p_permissions) as item(permission) where not (permission = any(v_allowed))) then raise exception 'Uma ou mais permissoes nao sao validas para esta funcao'; end if;
  update public.profiles set permissions=(select coalesce(array_agg(distinct permission order by permission),'{}'::text[]) from unnest(p_permissions) as item(permission))
  where id=p_user_id and restaurant_id=v_restaurant_id;
  return (select permissions from public.profiles where id=p_user_id);
end;
$$;

revoke all on function public.default_staff_permissions(public.app_role) from public,anon,authenticated;
revoke all on function public.update_staff_member(uuid,public.app_role,boolean,text,text) from public,anon;
revoke all on function public.update_staff_permissions(uuid,text[]) from public,anon;
grant execute on function public.update_staff_member(uuid,public.app_role,boolean,text,text) to authenticated;
grant execute on function public.update_staff_permissions(uuid,text[]) to authenticated;
