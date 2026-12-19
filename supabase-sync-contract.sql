-- ⛔ B-02: ЗАЩИТА ОТ ПОВТОРНОГО ЗАПУСКА УСТАРЕВШЕГО СКРИПТА
-- Этот файл переопределяет функции/политики более поздних миграций и после
-- supabase-b-complete.sql ОТКАТИЛ БЫ защиту БД. Поэтому он отказывается запускаться.
-- Актуальный порядок установки — в файле SQL-ПОРЯДОК.md.
do $guard$
begin
  if to_regclass('public.nexus_migrations') is not null then
    if exists (select 1 from public.nexus_migrations where name = 'b-complete') then
      raise exception 'ФАЙЛ УСТАРЕЛ: база уже обновлена до supabase-b-complete.sql. Повторный запуск откатил бы защиту. См. SQL-ПОРЯДОК.md'
        using errcode = 'P0001';
    end if;
  end if;
end
$guard$;
-- ============================================================
--  NEXUS — СИНХРОНИЗАЦИЯ «КЛИЕНТ ↔ СЕРВЕР» (группа 1 из AUDIT_TODO.md)
--
--  ЗАПУСК: Supabase -> SQL Editor -> New query -> вставить -> Run.
--  Скрипт ИДЕМПОТЕНТНЫЙ (можно запускать повторно) и не трогает данные
--  игроков, территорий и зданий. Меняет только справочник цен и 5 функций.
--  ЗАПУСКАТЬ ДО выкладки нового клиента (клиент вызывает эти функции).
--
--  ЧТО ЧИНИТ
--   A-01  цены зданий: клиент и сервер расходились (дорога и др.)
--   A-02  steel_smelter_money и pvo отсутствовали в справочнике
--   A-03  collect_my_taxes() отсутствовала («Could not find the function»)
--   A-04  claim_territory жила только в версии с p_player_id (дыра)
--   A-05  place_tank / claim_hex_bonus отсутствовали
--   A-07  здание «capital» (0$) позволяло строить бесплатно
--   A-10  claim_territory не проверяла радиус / солдат / границы / столицу
--   A-11  build_structures не проверяла владельца территории
--   A-14  стабильность гекса теперь считает сервер при постройке
--   A-16  игрок определяется однозначно: p_player_id проверяется
--         по владельцу (owner_user_id = auth.uid()), а не «первый попавшийся»
--
--  ПРИМЕЧАНИЕ О ЖИВОЙ БД (проверено 19.12.2026): в таблицах buildings,
--  map_terrain, hex_resources, map_tanks НЕТ колонки session_id
--  (supabase-rooms.sql не применялся), поэтому функции ниже НЕ используют
--  session_id этих таблиц — только связи через territory_id / owner_id.
-- ============================================================


-- ════════════════════════════════════════════════════════════
--  1. СПРАВОЧНИК ЦЕН (единый источник истины; клиент читает его)
-- ════════════════════════════════════════════════════════════
create table if not exists public.building_costs (
  building_type text primary key,
  cost_money    numeric not null default 0,
  cost_bricks   numeric not null default 0,
  cost_steel    numeric not null default 0,
  cost_energy   numeric not null default 0
);

-- «capital» нельзя построить: он создаётся только основанием государства
delete from public.building_costs where building_type = 'capital';

insert into public.building_costs (building_type, cost_money, cost_bricks, cost_steel, cost_energy) values
  ('small_business',       1500, 250,    0,   0),
  ('concrete_mine',        1800,   0,  400,   0),
  ('logging_camp',         2500,   0,    0,   0),
  ('steel_factory',        3000, 800,    0, 400),
  ('steel_smelter',        3000, 500,    0, 500),
  ('steel_smelter_money',  2500,   0,    0,   0),
  ('power_plant',          2500, 400,  500,   0),
  ('solar_plant',          2500,   0,    0,   0),
  ('factory',              2000, 400,    0, 150),
  ('military_factory',     3500,   0,  600, 250),
  ('barracks',             2000, 300,  200, 100),
  ('rocket_launcher',      5000, 500,  800, 400),
  ('strategic_factory',    6000, 800, 1000, 500),
  ('tank_factory',         6000, 800, 1000, 500),
  ('airbase',              5000, 800, 1000, 600),
  ('pvo',                  3000, 400,  600, 300),
  ('fortification',        4000, 600,  600, 200),
  ('strategic_point',      4000, 400,  400, 200),
  ('road',                 1200, 300,  100,   0),
  ('port',                 3000, 500,  400, 150)
on conflict (building_type) do update set
  cost_money  = excluded.cost_money,
  cost_bricks = excluded.cost_bricks,
  cost_steel  = excluded.cost_steel,
  cost_energy = excluded.cost_energy;

alter table public.building_costs enable row level security;
drop policy if exists "costs_read" on public.building_costs;
create policy "costs_read" on public.building_costs
  for select to anon, authenticated using (true);
revoke insert, update, delete on public.building_costs from anon, authenticated;


-- ════════════════════════════════════════════════════════════
--  2. СТАРЫЕ ВЕРСИИ ФУНКЦИЙ — убираем ВСЕ перегрузки
--  (в живой БД claim_territory существовала в ручной версии с p_player_id)
-- ════════════════════════════════════════════════════════════
do $$
declare r record;
begin
  for r in
    select p.oid::regprocedure as sig
      from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.proname in ('claim_territory', 'build_structures', 'collect_my_taxes',
                         'place_tank', 'claim_hex_bonus', '_resolve_player', '_hex_dist')
  loop
    execute 'drop function ' || r.sig;
  end loop;
end $$;


-- ════════════════════════════════════════════════════════════
--  3. ВСПОМОГАТЕЛЬНЫЕ ФУНКЦИИ
-- ════════════════════════════════════════════════════════════

-- Кто вызывает? Если клиент прислал p_player — проверяем, что это ЕГО игрок.
-- Если нет — берём единственного игрока аккаунта (как раньше).
create or replace function public._resolve_player(p_player uuid default null)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v uuid;
begin
  if auth.uid() is null then
    raise exception 'Требуется вход в аккаунт' using errcode = '42501';
  end if;

  if p_player is null then
    v := public.current_player_id();
  else
    select id into v from public.players
     where id = p_player and owner_user_id = auth.uid();
    if v is null then
      raise exception 'Это государство вам не принадлежит' using errcode = '42501';
    end if;
  end if;

  if v is null then
    raise exception 'Игрок не найден для текущего аккаунта';
  end if;
  return v;
end;
$$;

-- Расстояние между гексами (odd-r offset, как на клиенте hexDistance)
create or replace function public._hex_dist(c1 int, r1 int, c2 int, r2 int)
returns int
language sql
immutable
set search_path = ''
as $$
  with a as (
    select (c1 - (r1 - (r1 & 1)) / 2) as x, r1 as z, -(c1 - (r1 - (r1 & 1)) / 2) - r1 as y
  ), b as (
    select (c2 - (r2 - (r2 & 1)) / 2) as x, r2 as z, -(c2 - (r2 - (r2 & 1)) / 2) - r2 as y
  )
  select greatest(abs(a.x - b.x), abs(a.y - b.y), abs(a.z - b.z))::int from a, b;
$$;

revoke execute on function public._resolve_player(uuid)          from public, anon, authenticated;
revoke execute on function public._hex_dist(int,int,int,int)     from public, anon, authenticated;


-- ════════════════════════════════════════════════════════════
--  4. СБОР НАЛОГОВ — атомарно (A-03)
-- ════════════════════════════════════════════════════════════
create or replace function public.collect_my_taxes(p_player_id uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pid     uuid := public._resolve_player(p_player_id);
  v_sid     uuid;
  v_tax     numeric;
  v_collect numeric;
  v_after   numeric;
begin
  perform set_config('nexus.trusted', 'on', true);

  -- Блокировка строки: два одновременных нажатия не соберут налог дважды
  select coalesce(tax_reserve, 0), game_session_id
    into v_tax, v_sid
    from public.players
   where id = v_pid
     for update;

  v_collect := floor(v_tax);   -- копейки остаются в резерве
  if v_collect <= 0 then
    return jsonb_build_object('ok', false, 'reason', 'empty', 'collected', 0);
  end if;

  update public.players
     set tax_reserve = coalesce(tax_reserve, 0) - v_collect,
         money       = coalesce(money, 0) + v_collect
   where id = v_pid
  returning money into v_after;

  insert into public.money_ledger (session_id, player_id, kind, source, amount)
  values (v_sid, v_pid, 'faucet', 'tax_collect', v_collect);

  return jsonb_build_object('ok', true, 'collected', v_collect, 'after', v_after);
end;
$$;


-- ════════════════════════════════════════════════════════════
--  5. ЗАНЯТИЕ ГЕКСА (основание государства / расширение) — A-04, A-10
--  Правила проверяет СЕРВЕР, клиентским параметрам не доверяем:
--    • основание (p_capital = true): один раз, без солдат
--    • расширение: нужна своя территория в радиусе 2 и 1 солдат
--    • цена обоих действий — 500$
-- ════════════════════════════════════════════════════════════
create or replace function public.claim_territory(
  p_x         int,
  p_y         int,
  p_capital   boolean default false,
  p_soldiers  numeric default 0,       -- принимается для совместимости, игнорируется
  p_player_id uuid    default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pid     uuid := public._resolve_player(p_player_id);
  v_sid     uuid;
  v_cost    constant numeric := 500;
  v_radius  constant int := 2;
  v_soldier numeric;
  v_has_own boolean;
  v_near    boolean;
  v_id      uuid;
begin
  if p_x is null or p_y is null or p_x < 0 or p_x > 17 or p_y < 0 or p_y > 11 then
    return jsonb_build_object('ok', false, 'reason', 'out_of_bounds');
  end if;

  select game_session_id into v_sid from public.players where id = v_pid;
  if v_sid is null then
    raise exception 'Игрок не привязан к комнате';
  end if;

  perform set_config('nexus.trusted', 'on', true);

  select exists (select 1 from public.territories where owner_id = v_pid) into v_has_own;

  if coalesce(p_capital, false) then
    if v_has_own then
      return jsonb_build_object('ok', false, 'reason', 'already_founded');
    end if;
    v_soldier := 0;
  else
    if not v_has_own then
      return jsonb_build_object('ok', false, 'reason', 'no_settlement');
    end if;
    select exists (
      select 1 from public.territories t
       where t.owner_id = v_pid
         and public._hex_dist(t.x, t.y, p_x, p_y) <= v_radius
    ) into v_near;
    if not v_near then
      return jsonb_build_object('ok', false, 'reason', 'too_far', 'radius', v_radius);
    end if;
    v_soldier := 1;
  end if;

  -- Занят ли гекс в ЭТОЙ комнате
  if exists (select 1 from public.territories
              where session_id = v_sid and x = p_x and y = p_y) then
    return jsonb_build_object('ok', false, 'reason', 'occupied');
  end if;

  -- Списываем деньги и солдата одной командой; не хватило — ничего не теряется
  if not public.spend_player_resources(v_pid, v_cost, 0, 0, 0, v_soldier, 0, 0, 0, 0) then
    return jsonb_build_object('ok', false, 'reason', 'no_resources',
                              'need_money', v_cost, 'need_soldiers', v_soldier);
  end if;

  insert into public.territories
    (session_id, x, y, owner_id, base_income, stability, has_capital)
  values
    (v_sid, p_x, p_y, v_pid, 100, 0, coalesce(p_capital, false))
  returning id into v_id;

  insert into public.money_ledger (session_id, player_id, kind, source, amount)
  values (v_sid, v_pid, 'sink', case when coalesce(p_capital, false) then 'found_state' else 'expand' end, v_cost);

  return jsonb_build_object('ok', true, 'territory_id', v_id, 'paid', v_cost);
exception
  when unique_violation then
    -- Гонка: гекс заняли между проверкой и вставкой. Откат целиком.
    return jsonb_build_object('ok', false, 'reason', 'occupied');
end;
$$;


-- ════════════════════════════════════════════════════════════
--  6. ПОСТРОЙКА — A-01, A-02, A-07, A-11, A-14
--  Цены — только из building_costs. Владелец территории проверяется.
--  Координаты берутся из самой территории, а не от клиента.
-- ════════════════════════════════════════════════════════════
create or replace function public.build_structures(
  p_territory uuid,
  p_hex_x     int,                     -- принимается для совместимости, игнорируется
  p_hex_y     int,
  p_type      text,
  p_count     int  default 1,
  p_player_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pid   uuid := public._resolve_player(p_player_id);
  v_sid   uuid;
  v_terr  record;
  c       record;
  v_existing int;
  v_total    int;
  v_stab     numeric;
  v_infra    boolean;
  i int;
begin
  if p_count is null or p_count < 1 or p_count > 6 then
    raise exception 'Недопустимое количество: %', p_count;
  end if;
  if p_type = 'capital' then
    raise exception 'Столицу нельзя построить — она создаётся основанием государства';
  end if;

  select cost_money, cost_bricks, cost_steel, cost_energy into c
    from public.building_costs where building_type = p_type;
  if not found then
    raise exception 'Неизвестный тип здания: %', p_type;
  end if;

  -- Блокируем территорию: параллельные постройки на гексе идут по очереди
  select id, owner_id, x, y, coalesce(infrastructure_modifier, 1.0) as infra_mod
    into v_terr
    from public.territories
   where id = p_territory
     for update;

  if not found or v_terr.owner_id is distinct from v_pid then
    return jsonb_build_object('ok', false, 'reason', 'not_owner');
  end if;

  select game_session_id into v_sid from public.players where id = v_pid;

  select count(*) into v_existing
    from public.buildings
   where territory_id = v_terr.id
     and coalesce(status, 'completed') = 'completed';

  if v_existing + p_count > 6 then
    return jsonb_build_object('ok', false, 'reason', 'limit',
                              'have', v_existing, 'limit', 6);
  end if;

  perform set_config('nexus.trusted', 'on', true);

  if not public.spend_player_resources(
       v_pid,
       c.cost_money  * p_count,
       c.cost_bricks * p_count,
       c.cost_steel  * p_count,
       c.cost_energy * p_count,
       0, 0, 0, 0, 0
     ) then
    return jsonb_build_object('ok', false, 'reason', 'no_resources',
                              'need_money',  c.cost_money  * p_count,
                              'need_bricks', c.cost_bricks * p_count,
                              'need_steel',  c.cost_steel  * p_count,
                              'need_energy', c.cost_energy * p_count);
  end if;

  for i in 1..p_count loop
    insert into public.buildings
      (territory_id, owner_id, building_type, hex_x, hex_y, status)
    values
      (v_terr.id, v_pid, p_type, v_terr.x, v_terr.y, 'completed');
  end loop;

  -- Стабильность: 25% за здание, инфраструктура гарантирует минимум 50%
  select count(*),
         coalesce(bool_or(building_type in ('road', 'port', 'strategic_point')), false)
    into v_total, v_infra
    from public.buildings
   where territory_id = v_terr.id
     and coalesce(status, 'completed') = 'completed';

  v_stab := least(100, v_total * 25);
  if v_infra then v_stab := greatest(v_stab, 50); end if;

  update public.territories
     set stability = v_stab,
         infrastructure_modifier = least(2.0, v_terr.infra_mod + 0.1 * p_count)
   where id = v_terr.id;

  if c.cost_money * p_count > 0 then
    insert into public.money_ledger (session_id, player_id, kind, source, amount)
    values (v_sid, v_pid, 'sink', 'build:' || p_type, c.cost_money * p_count);
  end if;

  return jsonb_build_object('ok', true, 'built', p_count, 'type', p_type, 'stability', v_stab);
end;
$$;


-- ════════════════════════════════════════════════════════════
--  7. БОНУС ЗА МЕСТОРОЖДЕНИЕ — A-05
-- ════════════════════════════════════════════════════════════
create or replace function public.claim_hex_bonus(p_x int, p_y int, p_player_id uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pid uuid := public._resolve_player(p_player_id);
  v_res text;
begin
  if not exists (select 1 from public.territories
                  where x = p_x and y = p_y and owner_id = v_pid) then
    return jsonb_build_object('ok', false, 'reason', 'not_owner');
  end if;

  -- Отмечаем месторождение использованным одной командой (повтор невозможен)
  update public.hex_resources
     set is_claimed = true, claimed_by = v_pid
   where x = p_x and y = p_y
     and coalesce(is_claimed, false) = false
  returning resource_type into v_res;

  if v_res is null then
    return jsonb_build_object('ok', false, 'reason', 'no_deposit_or_claimed');
  end if;

  perform set_config('nexus.trusted', 'on', true);
  perform public.add_player_resources(
    v_pid, 0,
    case when v_res = 'bricks' then 300 else 0 end,
    case when v_res = 'steel'  then 300 else 0 end,
    case when v_res = 'energy' then 300 else 0 end,
    0, 0, 0, 0, 0, 0, 0
  );

  return jsonb_build_object('ok', true, 'resource', v_res, 'amount', 300);
end;
$$;


-- ════════════════════════════════════════════════════════════
--  8. ВЫВОД ТАНКА НА КАРТУ — A-05, часть B-14
--  Нужны: своя территория, на ней завод танков, не больше 5 танков.
-- ════════════════════════════════════════════════════════════
create or replace function public.place_tank(p_hex_x int, p_hex_y int, p_player_id uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pid   uuid := public._resolve_player(p_player_id);
  v_terr  uuid;
  v_count int;
begin
  select id into v_terr from public.territories
   where x = p_hex_x and y = p_hex_y and owner_id = v_pid;
  if v_terr is null then
    return jsonb_build_object('ok', false, 'reason', 'not_owner');
  end if;

  if not exists (select 1 from public.buildings
                  where territory_id = v_terr
                    and building_type in ('strategic_factory', 'tank_factory')
                    and coalesce(status, 'completed') = 'completed') then
    return jsonb_build_object('ok', false, 'reason', 'no_factory');
  end if;

  select count(*) into v_count from public.map_tanks where owner_id = v_pid;
  if v_count >= 5 then
    return jsonb_build_object('ok', false, 'reason', 'limit');
  end if;

  perform set_config('nexus.trusted', 'on', true);

  if not public.spend_player_resources(v_pid, 0, 0, 0, 0, 0, 0, 1, 0, 0) then
    return jsonb_build_object('ok', false, 'reason', 'no_tank');
  end if;

  insert into public.map_tanks (owner_id, hex_x, hex_y) values (v_pid, p_hex_x, p_hex_y);
  return jsonb_build_object('ok', true);
end;
$$;


-- ════════════════════════════════════════════════════════════
--  9. ПРАВА
-- ════════════════════════════════════════════════════════════
revoke execute on function public.collect_my_taxes(uuid)                          from public, anon;
revoke execute on function public.claim_territory(int,int,boolean,numeric,uuid)   from public, anon;
revoke execute on function public.build_structures(uuid,int,int,text,int,uuid)    from public, anon;
revoke execute on function public.claim_hex_bonus(int,int,uuid)                   from public, anon;
revoke execute on function public.place_tank(int,int,uuid)                        from public, anon;

grant execute on function public.collect_my_taxes(uuid)                          to authenticated;
grant execute on function public.claim_territory(int,int,boolean,numeric,uuid)   to authenticated;
grant execute on function public.build_structures(uuid,int,int,text,int,uuid)    to authenticated;
grant execute on function public.claim_hex_bonus(int,int,uuid)                   to authenticated;
grant execute on function public.place_tank(int,int,uuid)                        to authenticated;

-- Просим PostgREST перечитать схему (иначе новые функции «не найдены в кэше»)
notify pgrst, 'reload schema';


-- ════════════════════════════════════════════════════════════
--  10. ПРОВЕРКА — должно быть: 5 функций, 20 типов зданий, capital = 0
-- ════════════════════════════════════════════════════════════
select
  (select count(*) from pg_proc
    where pronamespace = 'public'::regnamespace
      and proname in ('collect_my_taxes','claim_territory','build_structures',
                      'claim_hex_bonus','place_tank'))                  as "функций (нужно 5)",
  (select count(*) from public.building_costs)                          as "типов зданий (нужно 20)",
  (select count(*) from public.building_costs where building_type = 'capital') as "capital (нужно 0)";
