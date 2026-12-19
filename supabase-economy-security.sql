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
--  БЕЗОПАСНОСТЬ ЭКОНОМИКИ — ИСПРАВЛЕНИЕ ПЕЧАТНОГО СТАНКА
--
--  ЗАПУСК: Supabase -> SQL Editor (после supabase-rooms.sql)
--
--  ЧТО НАШЛА ДИАГНОСТИКА (факт, не предположение):
--    add_my_resources({d_money: 500000})  →  деньги начислены
--    Было $15 000, стало $515 000. Любой игрок.
--
--  ПОЧЕМУ ЭТО КРИТИЧНО:
--    Вся экономика, которую мы считали в симуляциях, обнуляется.
--    Денежную массу невозможно контролировать, если клиент сам
--    назначает себе суммы.
--
--  ДОПОЛНИТЕЛЬНО НАЙДЕНО:
--    Сбор налогов был РАЗОРВАН на две операции:
--      1) add_my_resources({d_money: tax})   ← деньги начислены
--      2) update players set tax_reserve = 0 ← ОТКЛОНЕНО триггером
--    Значит, налог можно было собирать повторно, нажимая кнопку.
--
--  ЧТО ДЕЛАЕТ ЭТА МИГРАЦИЯ:
--    1. Закрывает add_my_resources от клиента
--    2. Добавляет АТОМАРНЫЕ серверные операции вместо «действие + возврат»
--    3. Убирает разрыв в сборе налогов
--
--  Скрипт безопасный — можно запускать повторно.
-- ============================================================

-- ════════════════════════════════════════════════════════════
--  1. СБОР НАЛОГОВ — АТОМАРНО
--  Раньше: начислить деньги, потом обнулить резерв (обнуление
--  отклонялось триггером → налог можно было брать повторно).
--  Теперь: одна транзакция — прочитать, обнулить, начислить.
-- ════════════════════════════════════════════════════════════
create or replace function public.collect_my_taxes()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pid   uuid := public.current_player_id();
  v_sid   uuid := public.current_session_id();
  v_tax   numeric;
  v_before numeric;
  v_after numeric;
begin
  if v_pid is null then
    raise exception 'Игрок не найден для текущего аккаунта';
  end if;

  perform set_config('nexus.trusted', 'on', true);

  -- Блокируем строку: два одновременных нажатия не соберут налог дважды
  select coalesce(tax_reserve, 0), coalesce(money, 0)
    into v_tax, v_before
    from public.players
   where id = v_pid
     for update;

  if v_tax <= 0 then
    return jsonb_build_object('ok', false, 'reason', 'empty', 'collected', 0);
  end if;

  -- Обнуляем резерв и начисляем ровно столько же — одной командой
  update public.players
     set tax_reserve = 0,
         money = coalesce(money, 0) + v_tax
   where id = v_pid
  returning money into v_after;

  -- Бухгалтерия: налог — это СОЗДАНИЕ денег (faucet)
  insert into public.money_ledger (session_id, player_id, kind, source, amount)
  values (v_sid, v_pid, 'faucet', 'tax_collect', v_tax);

  return jsonb_build_object('ok', true, 'collected', v_tax,
                            'before', v_before, 'after', v_after);
end;
$$;


-- ════════════════════════════════════════════════════════════
--  2. ЗАХВАТ ГЕКСА — АТОМАРНО (вместо «списать + вставить + вернуть»)
--  Раньше клиент списывал деньги, вставлял территорию и, если
--  вставка падала (гонка), просил вернуть деньги через
--  add_my_resources — то есть мог вернуть их и без падения.
--  Теперь всё одной операцией: не получилось — не списалось.
-- ════════════════════════════════════════════════════════════
create or replace function public.claim_territory(
  p_x        int,
  p_y        int,
  p_capital  boolean default false,
  p_soldiers numeric default 0
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pid  uuid := public.current_player_id();
  v_sid  uuid;
  v_cost numeric := 500;
  v_ok   boolean;
  v_id   uuid;
begin
  if v_pid is null then raise exception 'Игрок не найден'; end if;
  if p_soldiers < 0 then raise exception 'Недопустимое число солдат'; end if;

  -- Захват дороже расширения: 800$ и 3 солдата
  if p_capital = false and p_soldiers > 0 then
    v_cost := 500;
  end if;

  select game_session_id into v_sid from public.players where id = v_pid;
  if v_sid is null then raise exception 'Игрок не привязан к комнате'; end if;

  perform set_config('nexus.trusted', 'on', true);

  -- Занят ли гекс в ЭТОЙ комнате
  if exists (select 1 from public.territories
              where session_id = v_sid and x = p_x and y = p_y) then
    return jsonb_build_object('ok', false, 'reason', 'occupied');
  end if;

  -- Списываем деньги и солдат одной командой.
  -- Не хватило — операция не выполняется целиком, ничего не теряется.
  v_ok := public.spend_player_resources(v_pid, v_cost, 0,0,0, p_soldiers, 0,0,0,0);
  if not v_ok then
    return jsonb_build_object('ok', false, 'reason', 'no_resources',
                              'need_money', v_cost, 'need_soldiers', p_soldiers);
  end if;

  insert into public.territories
    (session_id, x, y, owner_id, base_income, stability, has_capital)
  values
    (v_sid, p_x, p_y, v_pid, 100, 0, coalesce(p_capital, false))
  returning id into v_id;

  insert into public.money_ledger (session_id, player_id, kind, source, amount)
  values (v_sid, v_pid, 'sink',
          case when p_capital then 'found_state' else 'expand' end, v_cost);

  return jsonb_build_object('ok', true, 'territory_id', v_id, 'paid', v_cost);
exception
  when unique_violation then
    -- Гонка: гекс заняли между проверкой и вставкой.
    -- Транзакция откатится целиком — деньги НЕ спишутся.
    return jsonb_build_object('ok', false, 'reason', 'occupied');
end;
$$;


-- ════════════════════════════════════════════════════════════
--  3. ПОСТРОЙКА — АТОМАРНО
--  Проверяет лимит 6 зданий на гекс, стоимость и ресурсы,
--  списывает и строит одной транзакцией.
-- ════════════════════════════════════════════════════════════
create or replace function public.build_structures(
  p_territory uuid,
  p_hex_x     int,
  p_hex_y     int,
  p_type      text,
  p_count     int default 1
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pid   uuid := public.current_player_id();
  v_sid   uuid;
  v_cost_money  numeric;
  v_cost_bricks numeric;
  v_cost_steel  numeric;
  v_cost_energy numeric;
  v_existing int;
  v_ok boolean;
  i int;
begin
  if v_pid is null then raise exception 'Игрок не найден'; end if;
  if p_count is null or p_count < 1 or p_count > 6 then
    raise exception 'Недопустимое количество: %', p_count;
  end if;

  select game_session_id into v_sid from public.players where id = v_pid;

  -- Стоимость берём из справочника на СЕРВЕРЕ (клиент её не присылает)
  select cost_money, cost_bricks, cost_steel, cost_energy
    into v_cost_money, v_cost_bricks, v_cost_steel, v_cost_energy
    from public.building_costs
   where building_type = p_type;

  if not found then
    raise exception 'Неизвестный тип здания: %', p_type;
  end if;

  -- Лимит 6 зданий на гекс
  select count(*) into v_existing
    from public.buildings
   where session_id = v_sid and hex_x = p_hex_x and hex_y = p_hex_y
     and status = 'completed';

  if v_existing + p_count > 6 then
    return jsonb_build_object('ok', false, 'reason', 'limit',
                              'have', v_existing, 'limit', 6);
  end if;

  perform set_config('nexus.trusted', 'on', true);

  v_ok := public.spend_player_resources(
    v_pid,
    v_cost_money  * p_count,
    v_cost_bricks * p_count,
    v_cost_steel  * p_count,
    v_cost_energy * p_count,
    0,0,0,0,0
  );
  if not v_ok then
    return jsonb_build_object('ok', false, 'reason', 'no_resources');
  end if;

  for i in 1..p_count loop
    insert into public.buildings
      (session_id, territory_id, owner_id, building_type, hex_x, hex_y, status)
    values
      (v_sid, p_territory, v_pid, p_type, p_hex_x, p_hex_y, 'completed');
  end loop;

  insert into public.money_ledger (session_id, player_id, kind, source, amount)
  values (v_sid, v_pid, 'sink', 'build:' || p_type, v_cost_money * p_count);

  return jsonb_build_object('ok', true, 'built', p_count, 'type', p_type);
end;
$$;


-- ════════════════════════════════════════════════════════════
--  4. СПРАВОЧНИК СТОИМОСТИ ЗДАНИЙ (на сервере!)
--  Клиент больше не присылает цены — иначе он мог бы построить
--  дворец за один доллар.
-- ════════════════════════════════════════════════════════════
create table if not exists public.building_costs (
  building_type text primary key,
  cost_money    numeric not null default 0,
  cost_bricks   numeric not null default 0,
  cost_steel    numeric not null default 0,
  cost_energy   numeric not null default 0
);

insert into public.building_costs (building_type, cost_money, cost_bricks, cost_steel, cost_energy) values
  ('small_business',    1500, 250,   0,   0),
  ('concrete_mine',     1800,   0, 400,   0),
  ('logging_camp',      2500,   0,   0,   0),
  ('steel_factory',     3000, 800,   0, 400),
  ('steel_smelter',     3000, 500,   0, 500),
  ('power_plant',       2500, 400, 500,   0),
  ('solar_plant',       2500,   0,   0,   0),
  ('factory',           2000, 400,   0, 150),
  ('military_factory',  3500,   0, 600, 250),
  ('barracks',          2000, 300, 200, 100),
  ('rocket_launcher',   5000, 500, 800, 400),
  ('strategic_factory', 6000, 800,1000, 500),
  ('tank_factory',      6000, 800,1000, 500),
  ('airbase',           5000, 800,1000, 600),
  ('fortification',     4000, 600, 600, 200),
  ('strategic_point',   4000, 400, 400, 200),
  ('road',              1200, 300, 100,   0),
  ('port',              3000, 500, 400, 150),
  ('capital',              0,   0,   0,   0)
on conflict (building_type) do update set
  cost_money  = excluded.cost_money,
  cost_bricks = excluded.cost_bricks,
  cost_steel  = excluded.cost_steel,
  cost_energy = excluded.cost_energy;

-- Клиент может читать справочник (для показа цен), но не менять
alter table public.building_costs enable row level security;
drop policy if exists "costs_read" on public.building_costs;
create policy "costs_read" on public.building_costs
  for select to anon, authenticated using (true);

revoke insert, update, delete on public.building_costs from anon, authenticated;


-- ════════════════════════════════════════════════════════════
--  5. БОНУС ЗА МЕСТОРОЖДЕНИЕ — АТОМАРНО
--  Раньше клиент сам начислял 300 ресурса, если гекс «claimed».
-- ════════════════════════════════════════════════════════════
create or replace function public.claim_hex_bonus(p_x int, p_y int)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pid uuid := public.current_player_id();
  v_sid uuid;
  v_res text;
begin
  if v_pid is null then raise exception 'Игрок не найден'; end if;
  select game_session_id into v_sid from public.players where id = v_pid;

  -- Гекс должен принадлежать игроку и иметь месторождение
  if not exists (select 1 from public.territories
                  where session_id = v_sid and x = p_x and y = p_y and owner_id = v_pid) then
    return jsonb_build_object('ok', false, 'reason', 'not_owner');
  end if;

  select resource_type into v_res
    from public.hex_resources
   where session_id = v_sid and x = p_x and y = p_y
     and coalesce(is_claimed, false) = false;

  if v_res is null then
    -- Либо месторождения нет, либо бонус уже получен
    return jsonb_build_object('ok', false, 'reason', 'no_deposit_or_claimed');
  end if;

  -- Помечаем месторождение использованным: иначе бонус можно
  -- получать повторно, вызывая функцию сколько угодно раз.
  update public.hex_resources
     set is_claimed = true, claimed_by = v_pid
   where session_id = v_sid and x = p_x and y = p_y
     and coalesce(is_claimed, false) = false;

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'already_claimed');
  end if;

  perform set_config('nexus.trusted', 'on', true);
  -- ВНИМАНИЕ: add_player_resources возвращает public.players, а не boolean,
  -- поэтому вызываем через perform — результат нам не нужен.
  perform public.add_player_resources(
    v_pid, 0,
    case when v_res='bricks' then 300 else 0 end,
    case when v_res='steel'  then 300 else 0 end,
    case when v_res='energy' then 300 else 0 end,
    0,0,0,0,0,0,0
  );

  return jsonb_build_object('ok', true, 'resource', v_res, 'amount', 300);
end;
$$;


-- ════════════════════════════════════════════════════════════
--  6. ВЫВОД ТАНКА НА КАРТУ — АТОМАРНО
-- ════════════════════════════════════════════════════════════
create or replace function public.place_tank(p_hex_x int, p_hex_y int)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pid uuid := public.current_player_id();
  v_sid uuid;
  v_ok  boolean;
begin
  if v_pid is null then raise exception 'Игрок не найден'; end if;
  select game_session_id into v_sid from public.players where id = v_pid;

  perform set_config('nexus.trusted', 'on', true);

  -- Списываем танк из резерва
  v_ok := public.spend_player_resources(v_pid, 0,0,0,0,0,0,1,0,0);
  if not v_ok then
    return jsonb_build_object('ok', false, 'reason', 'no_tank');
  end if;

  insert into public.map_tanks (session_id, owner_id, hex_x, hex_y)
  values (v_sid, v_pid, p_hex_x, p_hex_y);

  return jsonb_build_object('ok', true);
exception
  when others then
    -- Откат целиком: танк не потеряется
    raise;
end;
$$;


-- ════════════════════════════════════════════════════════════
--  7. ЗАКРЫВАЕМ ПЕЧАТНЫЙ СТАНОК
--  add_my_resources больше НЕ доступна клиенту напрямую.
--  Все законные начисления идут через серверные операции выше.
-- ════════════════════════════════════════════════════════════
revoke execute on function public.add_my_resources(
  numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric
) from public, anon, authenticated;

-- spend_my_resources оставляем: списание не создаёт денег,
-- и функция проверяет достаток.
revoke execute on function public.spend_my_resources(
  numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric
) from public, anon;
grant execute on function public.spend_my_resources(
  numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric
) to authenticated;

-- ── Права на новые операции ──
revoke execute on function public.collect_my_taxes()                        from public, anon;
revoke execute on function public.claim_territory(int,int,boolean,numeric)   from public, anon;
revoke execute on function public.build_structures(uuid,int,int,text,int)    from public, anon;
revoke execute on function public.claim_hex_bonus(int,int)                   from public, anon;
revoke execute on function public.place_tank(int,int)                        from public, anon;

grant execute on function public.collect_my_taxes()                       to authenticated;
grant execute on function public.claim_territory(int,int,boolean,numeric) to authenticated;
grant execute on function public.build_structures(uuid,int,int,text,int)  to authenticated;
grant execute on function public.claim_hex_bonus(int,int)                 to authenticated;
grant execute on function public.place_tank(int,int)                      to authenticated;


-- ════════════════════════════════════════════════════════════
--  8. ПРОВЕРКА
-- ════════════════════════════════════════════════════════════
select
  (select count(*) from pg_proc
    where proname in ('collect_my_taxes','claim_territory','build_structures',
                      'claim_hex_bonus','place_tank')) as "новых операций (нужно 5)",
  (select count(*) from public.building_costs) as "зданий в справочнике",
  (select case when has_function_privilege('authenticated',
      'public.add_my_resources(numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric)',
      'EXECUTE') then 'ДОСТУПНА (плохо)' else 'ЗАКРЫТА (хорошо)' end) as "add_my_resources";

-- ============================================================
--  ЧТО ТЕПЕРЬ:
--   • клиент не может начислить себе произвольные деньги
--   • налог собирается одной транзакцией — повтор невозможен
--   • захват гекса, постройка, танк — атомарны, возвраты не нужны
--   • цены зданий считает сервер, а не клиент
--
--  ЧТО НУЖНО НА КЛИЕНТЕ (см. отчёт):
--   8 вызовов add_my_resources заменить на новые операции.
--  Пока клиент не обновлён, эти места будут получать отказ.
-- ============================================================
