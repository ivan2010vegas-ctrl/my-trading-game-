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
--  NEXUS — ЗАЩИТА /admin И ДЕНЕЖНЫХ ОПЕРАЦИЙ
--
--  ЗАПУСК: Supabase -> SQL Editor -> после supabase-security.sql
--          и supabase-money-ops.sql
--
--  ЧТО ЛЕЧИТ (проверено эксплойтом):
--   Клиент мог ОДНИМ запросом из инструментов разработчика:
--     • поставить себе любой баланс      (money = 999999999)
--     • сделать себя администратором     (is_admin = true)
--     • начислить ресурсы напрямую       (bricks_reserve = 999999)
--     • удалить чужую игровую сессию
--     • изменить чужие территории и акции через /admin
--
--  ПРИНЦИП: проверка выполняется на СЕРВЕРЕ. Прятать ссылку /admin
--  бесполезно — защита идёт на уровне базы.
-- ============================================================


-- ════════════════════════════════════════════════════════════
--  1. ТАБЛИЦА АДМИНИСТРАТОРОВ
--  Отдельная таблица, а НЕ players.is_admin: игрок может менять
--  свою строку в players, значит и флаг админа — тоже.
-- ════════════════════════════════════════════════════════════
create table if not exists public.admins (
  user_id    uuid primary key,
  note       text,
  created_at timestamptz not null default now()
);

alter table public.admins enable row level security;
-- Политик НЕТ — прямой доступ к таблице закрыт полностью.
revoke all on public.admins from anon, authenticated;

-- Я админ?
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.admins where user_id = auth.uid());
$$;

revoke execute on function public.is_admin() from public, anon;
grant  execute on function public.is_admin() to authenticated;


-- ════════════════════════════════════════════════════════════
--  2. ЗАЩИТА ПОЛЕЙ ИГРОКА
--  Триггер не даёт менять деньги, ресурсы, армию и права
--  напрямую. Доверенные функции помечают транзакцию флагом.
-- ════════════════════════════════════════════════════════════
create or replace function public.guard_player_columns()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_trusted boolean := coalesce(current_setting('nexus.trusted', true), '') = 'on';
begin
  -- Доверенные серверные функции могут всё
  if v_trusted then
    return new;
  end if;

  -- ── ВСТАВКА нового игрока: принудительно ставим стартовые значения ──
  if tg_op = 'INSERT' then
    if new.owner_user_id is distinct from auth.uid() then
      raise exception 'Игрока можно создать только для своего аккаунта'
        using errcode = '42501';
    end if;
    new.money      := 15000;
    new.gdp        := 0;
    new.population := 10;
    new.stability  := 100;
    new.bricks_reserve    := 800;
    new.steel_reserve     := 600;
    new.energy_reserve    := 600;
    new.bombs_reserve     := 0;
    new.details_reserve   := 0;
    new.tax_reserve       := 0;
    new.rockets_reserve   := 0;
    new.tanks_reserve     := 0;
    new.soldiers_reserve  := 0;
    new.planes_reserve    := 0;
    new.katyushas_reserve := 0;
    new.soldiers   := 0;
    new.tanks      := 0;
    new.planes     := 0;
    new.rockets    := 0;
    new.katyushas  := 0;
    new.army_size  := 0;
    new.total_resources := 0;
    new.ready_resources := 0;
    new.stored_bricks := 0;
    new.stored_bombs  := 0;
    new.stored_money  := 0;
    new.is_admin      := false;
    return new;
  end if;

  -- ── ОБНОВЛЕНИЕ: запрещаем менять защищённые поля ──
  if new.money           is distinct from old.money
     or new.bricks_reserve  is distinct from old.bricks_reserve
     or new.steel_reserve   is distinct from old.steel_reserve
     or new.energy_reserve  is distinct from old.energy_reserve
     or new.bombs_reserve   is distinct from old.bombs_reserve
     or new.details_reserve is distinct from old.details_reserve
     or new.tax_reserve     is distinct from old.tax_reserve
     or new.rockets_reserve is distinct from old.rockets_reserve
     or new.tanks_reserve   is distinct from old.tanks_reserve
     or new.soldiers_reserve is distinct from old.soldiers_reserve
     or new.planes_reserve  is distinct from old.planes_reserve
     or new.katyushas_reserve is distinct from old.katyushas_reserve
     or new.soldiers  is distinct from old.soldiers
     or new.tanks     is distinct from old.tanks
     or new.planes    is distinct from old.planes
     or new.rockets   is distinct from old.rockets
     or new.katyushas is distinct from old.katyushas
     or new.population is distinct from old.population
     or new.stability  is distinct from old.stability
     or new.gdp        is distinct from old.gdp
     or new.army_size  is distinct from old.army_size
     or new.is_admin   is distinct from old.is_admin
     or new.owner_user_id is distinct from old.owner_user_id
     or new.game_session_id is distinct from old.game_session_id
  then
    raise exception 'Деньги, ресурсы и права меняются только через игровые действия'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_guard_player_columns on public.players;
create trigger trg_guard_player_columns
  before insert or update on public.players
  for each row execute function public.guard_player_columns();


-- ════════════════════════════════════════════════════════════
--  2б. ЗАЩИТА ПРОФИЛЯ БИРЖИ (profiles.balance)
--  Деньги живут в ДВУХ местах: players.money и profiles.balance.
--  В прошлой версии я защитил только players — и баланс профиля
--  можно было выставить одним запросом. Проверено эксплойтом.
-- ════════════════════════════════════════════════════════════
create or replace function public.guard_profile_columns()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_trusted boolean := coalesce(current_setting('nexus.trusted', true), '') = 'on';
begin
  if v_trusted then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.owner_user_id is distinct from auth.uid() then
      raise exception 'Профиль можно создать только для своего аккаунта'
        using errcode = '42501';
    end if;
    -- Стартовый баланс задаёт база, а не клиент
    new.balance := 10000;
    return new;
  end if;

  -- UPDATE: баланс и владелец меняются только серверными функциями
  if new.balance       is distinct from old.balance
     or new.owner_user_id is distinct from old.owner_user_id
  then
    raise exception 'Баланс меняется только через игровые действия'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_guard_profile_columns on public.profiles;
create trigger trg_guard_profile_columns
  before insert or update on public.profiles
  for each row execute function public.guard_profile_columns();


-- ════════════════════════════════════════════════════════════
--  3. ПОМЕТКА ДОВЕРЕННЫХ ФУНКЦИЙ
--  Все серверные функции, которые законно меняют деньги,
--  должны поднять флаг. Иначе триггер их заблокирует.
-- ════════════════════════════════════════════════════════════

-- add_player_resources
create or replace function public.add_player_resources(
  p_id uuid, d_money numeric default 0, d_bricks numeric default 0,
  d_steel numeric default 0, d_energy numeric default 0, d_bombs numeric default 0,
  d_details numeric default 0, d_tax numeric default 0, d_pop numeric default 0,
  d_soldiers numeric default 0, d_rockets numeric default 0, d_tanks numeric default 0
)
returns public.players
language plpgsql
security definer
set search_path = ''
as $$
declare
  result public.players;
begin
  perform set_config('nexus.trusted', 'on', true);
  update public.players set
    money           = greatest(0, coalesce(money, 0)           + d_money),
    bricks_reserve  = greatest(0, coalesce(bricks_reserve, 0)  + d_bricks),
    steel_reserve   = greatest(0, coalesce(steel_reserve, 0)   + d_steel),
    energy_reserve  = greatest(0, coalesce(energy_reserve, 0)  + d_energy),
    bombs_reserve   = greatest(0, coalesce(bombs_reserve, 0)   + d_bombs),
    details_reserve = greatest(0, coalesce(details_reserve, 0) + d_details),
    tax_reserve     = greatest(0, coalesce(tax_reserve, 0)     + d_tax),
    population      = greatest(0, coalesce(population, 0)      + d_pop),
    soldiers        = greatest(0, coalesce(soldiers, 0)        + d_soldiers),
    rockets         = greatest(0, coalesce(rockets, 0)         + d_rockets),
    tanks           = greatest(0, coalesce(tanks, 0)           + d_tanks)
  where id = p_id
  returning * into result;
  return result;
end;
$$;

-- spend_player_resources
create or replace function public.spend_player_resources(
  p_id uuid, d_money numeric default 0, d_bricks numeric default 0,
  d_steel numeric default 0, d_energy numeric default 0, d_soldiers numeric default 0,
  d_rockets numeric default 0, d_tanks numeric default 0, d_bombs numeric default 0,
  d_details numeric default 0
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare affected int;
begin
  perform set_config('nexus.trusted', 'on', true);

  -- ── ЗАЩИТА ОТ ОТРИЦАТЕЛЬНЫХ СУММ ──
  -- Без этой проверки spend_player_resources(-100000) выполняла
  -- `money - (-100000)` = НАЧИСЛЕНИЕ. То есть списание превращалось
  -- в печатный станок. Проверено эксплойтом.
  if d_money < 0 or d_bricks < 0 or d_steel < 0 or d_energy < 0
     or d_soldiers < 0 or d_rockets < 0 or d_tanks < 0
     or d_bombs < 0 or d_details < 0 then
    raise exception 'Суммы списания не могут быть отрицательными'
      using errcode = '22023';
  end if;

  update public.players set
    money           = coalesce(money, 0)           - d_money,
    bricks_reserve  = coalesce(bricks_reserve, 0)  - d_bricks,
    steel_reserve   = coalesce(steel_reserve, 0)   - d_steel,
    energy_reserve  = coalesce(energy_reserve, 0)  - d_energy,
    soldiers        = coalesce(soldiers, 0)        - d_soldiers,
    rockets         = coalesce(rockets, 0)         - d_rockets,
    tanks           = coalesce(tanks, 0)           - d_tanks,
    bombs_reserve   = coalesce(bombs_reserve, 0)   - d_bombs,
    details_reserve = coalesce(details_reserve, 0) - d_details
  where id = p_id
    and coalesce(money, 0)           >= d_money
    and coalesce(bricks_reserve, 0)  >= d_bricks
    and coalesce(steel_reserve, 0)   >= d_steel
    and coalesce(energy_reserve, 0)  >= d_energy
    and coalesce(soldiers, 0)        >= d_soldiers
    and coalesce(rockets, 0)         >= d_rockets
    and coalesce(tanks, 0)           >= d_tanks
    and coalesce(bombs_reserve, 0)   >= d_bombs
    and coalesce(details_reserve, 0) >= d_details;
  get diagnostics affected = row_count;
  return affected > 0;
end;
$$;

-- _take_balance / _give_balance / add_balance
-- Безопасная обёртка для клиента: тоже отклоняет отрицательные суммы
create or replace function public.spend_my_resources(
  d_money numeric default 0, d_bricks numeric default 0, d_steel numeric default 0,
  d_energy numeric default 0, d_soldiers numeric default 0, d_rockets numeric default 0,
  d_tanks numeric default 0, d_bombs numeric default 0, d_details numeric default 0
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pid uuid := public.current_player_id();
begin
  if v_pid is null then
    raise exception 'Игрок не найден для текущего аккаунта';
  end if;
  -- Проверка ДО вызова: отрицательная сумма = начисление
  if d_money < 0 or d_bricks < 0 or d_steel < 0 or d_energy < 0
     or d_soldiers < 0 or d_rockets < 0 or d_tanks < 0
     or d_bombs < 0 or d_details < 0 then
    raise exception 'Суммы списания не могут быть отрицательными'
      using errcode = '22023';
  end if;
  return public.spend_player_resources(
    v_pid, d_money, d_bricks, d_steel, d_energy,
    d_soldiers, d_rockets, d_tanks, d_bombs, d_details
  );
end;
$$;


create or replace function public._take_balance(p_id uuid, p_amount numeric)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare v_rows int;
begin
  perform set_config('nexus.trusted', 'on', true);
  if p_amount <= 0 then return true; end if;
  update public.players set money = coalesce(money,0) - p_amount
   where id = p_id and coalesce(money,0) >= p_amount;
  get diagnostics v_rows = row_count;
  if v_rows > 0 then return true; end if;
  update public.profiles set balance = coalesce(balance,0) - p_amount
   where id = p_id and coalesce(balance,0) >= p_amount;
  get diagnostics v_rows = row_count;
  return v_rows > 0;
end;
$$;

create or replace function public._give_balance(p_id uuid, p_amount numeric)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare v_rows int;
begin
  perform set_config('nexus.trusted', 'on', true);
  if p_amount <= 0 then return true; end if;
  update public.players set money = greatest(0, coalesce(money,0) + p_amount) where id = p_id;
  get diagnostics v_rows = row_count;
  if v_rows > 0 then return true; end if;
  update public.profiles set balance = greatest(0, coalesce(balance,0) + p_amount) where id = p_id;
  get diagnostics v_rows = row_count;
  return v_rows > 0;
end;
$$;

create or replace function public.add_balance(p_id uuid, delta numeric)
returns numeric
language plpgsql security definer set search_path = ''
as $$
declare r numeric; v_rows int;
begin
  perform set_config('nexus.trusted', 'on', true);
  update public.players set money = greatest(0, coalesce(money,0) + delta)
   where id = p_id returning money into r;
  get diagnostics v_rows = row_count;
  if v_rows > 0 then return r; end if;
  update public.profiles set balance = greatest(0, coalesce(balance,0) + delta)
   where id = p_id returning balance into r;
  return r;
end;
$$;

-- Экономический тик
create or replace function public.run_economy_tick(p_session uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_now timestamptz := now();
  v_players int := 0; v_destroyed numeric := 0;
  r record; b record;
  v_bricks numeric; v_steel numeric; v_energy numeric;
  v_bombs numeric; v_details numeric; v_tax numeric;
  v_soldiers numeric; v_rockets numeric; v_tanks numeric; v_planes numeric;
  v_rb numeric; v_rs numeric; v_re numeric;
  v_upkeep numeric; v_pop numeric; v_paid numeric;
begin
  perform set_config('nexus.trusted', 'on', true);

  insert into public.game_ticks (session_id) values (p_session)
  on conflict (session_id) do nothing;

  update public.game_ticks
     set last_tick = v_now, tick_count = tick_count + 1
   where session_id = p_session
     and last_tick < v_now - interval '55 seconds';

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'too_soon');
  end if;

  for r in
    select id, money, soldiers, tanks, rockets, planes
    from public.players where game_session_id = p_session
  loop
    v_bricks := 0; v_steel := 0; v_energy := 0;
    v_bombs := 0; v_details := 0; v_tax := 0;
    v_soldiers := 0; v_rockets := 0; v_tanks := 0; v_planes := 0;

    select
      coalesce(sum(case when coalesce(stability,0) >= 100 then 40*1.5
                        when coalesce(stability,0) >= 50  then 40*1.0
                        when coalesce(stability,0) >= 25  then 40*0.5 else 0 end),0),
      coalesce(sum(case when coalesce(stability,0) >= 100 then 20*1.5
                        when coalesce(stability,0) >= 50  then 20*1.0
                        when coalesce(stability,0) >= 25  then 20*0.5 else 0 end),0),
      coalesce(sum(case when coalesce(stability,0) >= 100 then 30*1.5
                        when coalesce(stability,0) >= 50  then 30*1.0
                        when coalesce(stability,0) >= 25  then 30*0.5 else 0 end),0),
      coalesce(sum(case when coalesce(stability,0) >= 100 then 25*1.5
                        when coalesce(stability,0) >= 50  then 25*1.0
                        when coalesce(stability,0) >= 25  then 25*0.5 else 0 end),0),
      coalesce(count(*) filter (where coalesce(stability,0) >= 50),0) * 0.05
    into v_bricks, v_steel, v_energy, v_tax, v_pop
    from public.territories where owner_id = r.id;

    select
      coalesce(sum(case when hr.resource_type='bricks' then 60 else 0 end),0),
      coalesce(sum(case when hr.resource_type='steel'  then 30 else 0 end),0),
      coalesce(sum(case when hr.resource_type='energy' then 45 else 0 end),0)
    into v_rb, v_rs, v_re
    from public.territories t
    join public.hex_resources hr on hr.x = t.x and hr.y = t.y
    where t.owner_id = r.id;

    v_bricks := v_bricks + v_rb;
    v_steel  := v_steel  + v_rs;
    v_energy := v_energy + v_re;

    for b in select building_type, coalesce(level,1) as lvl
             from public.buildings
             where owner_id = r.id and status = 'completed'
    loop
      if    b.building_type='factory'             then v_details  := v_details  + 2*b.lvl;
      elsif b.building_type='small_business'      then v_tax      := v_tax      + 40*b.lvl;
      elsif b.building_type='power_plant'         then v_energy   := v_energy   + 50*b.lvl;
      elsif b.building_type='concrete_mine'       then v_bricks   := v_bricks   + 70*b.lvl;
      elsif b.building_type='steel_factory'       then v_steel    := v_steel    + 45*b.lvl;
      elsif b.building_type='steel_smelter'       then v_steel    := v_steel    + 45*b.lvl;
      elsif b.building_type='logging_camp'        then v_bricks   := v_bricks   + 50*b.lvl;
      elsif b.building_type='steel_smelter_money' then v_steel    := v_steel    + 60*b.lvl;
      elsif b.building_type='solar_plant'         then v_energy   := v_energy   + 80*b.lvl;
      elsif b.building_type='military_factory'    then v_bombs    := v_bombs    + 2*b.lvl;
      elsif b.building_type='barracks'            then v_soldiers := v_soldiers + 1.5*b.lvl;
      elsif b.building_type='rocket_launcher'     then v_rockets  := v_rockets  + 0.15*b.lvl;
      elsif b.building_type='strategic_factory'   then v_tanks    := v_tanks    + 0.4*b.lvl;
      elsif b.building_type='tank_factory'        then v_tanks    := v_tanks    + 0.4*b.lvl;
      elsif b.building_type='airbase'             then v_planes   := v_planes   + 0.5*b.lvl;
      end if;
    end loop;

    v_upkeep := round((
        coalesce(r.soldiers,0)*0.5 + coalesce(r.tanks,0)*15 +
        coalesce(r.rockets,0)*40  + coalesce(r.planes,0)*25
      )::numeric, 2);
    v_paid := least(v_upkeep, greatest(0, coalesce(r.money,0)));

    update public.players set
      bricks_reserve  = greatest(0, coalesce(bricks_reserve,0)  + round(v_bricks)),
      steel_reserve   = greatest(0, coalesce(steel_reserve,0)   + round(v_steel)),
      energy_reserve  = greatest(0, coalesce(energy_reserve,0)  + round(v_energy)),
      bombs_reserve   = greatest(0, coalesce(bombs_reserve,0)   + round(v_bombs)),
      details_reserve = greatest(0, coalesce(details_reserve,0) + round(v_details)),
      tax_reserve     = greatest(0, coalesce(tax_reserve,0)     + round(v_tax)),
      population      = greatest(0, coalesce(population,0)      + v_pop),
      soldiers        = greatest(0, coalesce(soldiers,0)        + round(v_soldiers*100)/100),
      rockets         = greatest(0, coalesce(rockets,0)         + round(v_rockets *100)/100),
      tanks           = greatest(0, coalesce(tanks,0)           + round(v_tanks   *100)/100),
      planes          = greatest(0, coalesce(planes,0)          + round(v_planes  *100)/100),
      money           = greatest(0, coalesce(money,0)           - v_upkeep)
    where id = r.id;

    if coalesce(r.money,0) < v_upkeep then
      update public.players set
        soldiers = greatest(0, floor(coalesce(soldiers,0)*0.75)),
        tanks    = greatest(0, floor(coalesce(tanks,0)   *0.75)),
        rockets  = greatest(0, floor(coalesce(rockets,0) *0.75)),
        planes   = greatest(0, floor(coalesce(planes,0)  *0.75))
      where id = r.id;
    end if;

    if v_paid > 0 then
      insert into public.money_ledger (session_id, player_id, kind, source, amount)
      values (p_session, r.id, 'sink', 'army_upkeep', v_paid);
      v_destroyed := v_destroyed + v_paid;
    end if;

    v_players := v_players + 1;
  end loop;

  return jsonb_build_object('ok', true, 'players', v_players, 'destroyed', v_destroyed);
end;
$$;


-- ════════════════════════════════════════════════════════════
--  4. АДМИНИСТРАТИВНЫЕ ОПЕРАЦИИ (только для админов)
--  Каждая функция сама проверяет права на сервере.
-- ════════════════════════════════════════════════════════════
create or replace function public._require_admin()
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'Требуются права администратора' using errcode = '42501';
  end if;
  perform set_config('nexus.trusted', 'on', true);
end;
$$;

create or replace function public.admin_update_player(
  p_player uuid, p_name text, p_color text, p_money numeric, p_stability numeric
)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform public._require_admin();
  update public.players set
    name      = coalesce(nullif(trim(p_name), ''), name),
    color     = coalesce(p_color, color),
    money     = greatest(0, coalesce(p_money, money)),
    stability = least(100, greatest(0, coalesce(p_stability, stability)))
  where id = p_player;
end;
$$;

create or replace function public.admin_adjust_money(p_player uuid, p_delta numeric)
returns numeric
language plpgsql security definer set search_path = ''
as $$
declare v numeric;
begin
  perform public._require_admin();
  update public.players
     set money = greatest(0, coalesce(money,0) + p_delta)
   where id = p_player
   returning money into v;
  return v;
end;
$$;

create or replace function public.admin_delete_player(p_player uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform public._require_admin();
  delete from public.territories where owner_id = p_player;
  delete from public.players      where id = p_player;
end;
$$;

create or replace function public.admin_delete_territory(p_territory uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform public._require_admin();
  delete from public.buildings   where territory_id = p_territory;
  delete from public.territories where id = p_territory;
end;
$$;

create or replace function public.admin_delete_territories_of(p_owner uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform public._require_admin();
  delete from public.buildings
   where territory_id in (select id from public.territories where owner_id = p_owner);
  delete from public.territories where owner_id = p_owner;
end;
$$;

create or replace function public.admin_toggle_capital(p_territory uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform public._require_admin();
  update public.territories set has_capital = not coalesce(has_capital, false)
   where id = p_territory;
end;
$$;

create or replace function public.admin_set_territory_owner(p_territory uuid, p_owner uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform public._require_admin();
  update public.territories set owner_id = p_owner where id = p_territory;
end;
$$;

create or replace function public.admin_update_stock(
  p_stock uuid, p_price numeric, p_modifiers jsonb
)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform public._require_admin();
  update public.stocks
     set active_modifiers = coalesce(p_modifiers, active_modifiers),
         price            = greatest(0, coalesce(p_price, price))
   where id = p_stock;

  insert into public.stock_price_history (stock_id, price)
  select p_stock, price from public.stocks where id = p_stock;
end;
$$;

create or replace function public.admin_end_session(p_session uuid, p_winner uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare r record;
begin
  perform public._require_admin();

  update public.game_sessions set
    status = 'finished',
    winner_id = p_winner,
    ends_at = now()
  where id = p_session;

  for r in select id from public.players where game_session_id = p_session loop
    insert into public.notifications (player_id, notification_type, title, message, priority)
    values (r.id, 'game_end', '🏁 ИГРА ЗАВЕРШЕНА',
      case when p_winner is null then '🤝 Ничья!'
           else '🏆 Победитель определён!' end, 'high');
  end loop;
end;
$$;

create or replace function public.admin_delete_session(p_session uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform public._require_admin();
  delete from public.game_sessions where id = p_session;
end;
$$;


-- ════════════════════════════════════════════════════════════
--  5. ПРАВА
-- ════════════════════════════════════════════════════════════
revoke execute on function public._require_admin() from public, anon, authenticated;
revoke execute on function public.guard_player_columns() from public, anon, authenticated;
revoke execute on function public.guard_profile_columns() from public, anon, authenticated;

do $$
declare f text;
begin
  -- Используем for ... in select unnest(...) — гарантированно корректный синтаксис
  for f in select unnest(array[
    'admin_update_player(uuid,text,text,numeric,numeric)',
    'admin_adjust_money(uuid,numeric)',
    'admin_delete_player(uuid)',
    'admin_delete_territory(uuid)',
    'admin_delete_territories_of(uuid)',
    'admin_toggle_capital(uuid)',
    'admin_set_territory_owner(uuid,uuid)',
    'admin_update_stock(uuid,numeric,jsonb)',
    'admin_end_session(uuid,uuid)',
    'admin_delete_session(uuid)'
  ])
  loop
    execute format('revoke execute on function public.%s from public, anon', f);
    execute format('grant  execute on function public.%s to authenticated', f);
  end loop;
end $$;


-- ════════════════════════════════════════════════════════════
--  6. ИГРОВЫЕ СЕССИИ: удалять может только админ
-- ════════════════════════════════════════════════════════════
drop policy if exists "public_all"           on public.game_sessions;
drop policy if exists "sessions_read"        on public.game_sessions;
drop policy if exists "sessions_insert"      on public.game_sessions;
drop policy if exists "sessions_update_own"  on public.game_sessions;

create policy "sessions_read" on public.game_sessions
  for select to authenticated using (true);

create policy "sessions_insert" on public.game_sessions
  for insert to authenticated with check (true);

-- Обновлять можно только сессию, в которой состоишь
create policy "sessions_update_own" on public.game_sessions
  for update to authenticated
  using (exists (
    select 1 from public.players p
    where p.game_session_id = game_sessions.id
      and p.owner_user_id = auth.uid()
  ));
-- Политики DELETE нет → удаление только через admin_delete_session


-- ════════════════════════════════════════════════════════════
--  7. ТЕРРИТОРИИ: удаление только для админа
--
--  Проверено эксплойтом: политика `for all` включает DELETE,
--  поэтому ЛЮБОЙ игрок мог удалить ЛЮБУЮ территорию — включая чужую.
--  Разделяем политики: чтение/создание/захват разрешены,
--  удаление — только через admin_delete_territory (SECURITY DEFINER
--  обходит RLS законно, после проверки прав).
-- ════════════════════════════════════════════════════════════
drop policy if exists "public_all" on public.territories;
drop policy if exists "terr_read"  on public.territories;
drop policy if exists "terr_write" on public.territories;
drop policy if exists "terr_insert" on public.territories;
drop policy if exists "terr_update" on public.territories;

create policy "terr_read" on public.territories
  for select to authenticated using (true);

-- Создание территории (основание государства, расширение)
create policy "terr_insert" on public.territories
  for insert to authenticated with check (true);

-- Захват и смена стабильности (игровые действия на карте)
create policy "terr_update" on public.territories
  for update to authenticated using (true) with check (true);

-- Политики DELETE НЕТ → удаление только через admin_delete_territory


-- ════════════════════════════════════════════════════════════
--  8. НАЗНАЧИТЬ ПЕРВОГО АДМИНА
--  ЗАМЕНИТЕ 'артем' на своё игровое имя и запустите отдельно.
--  Требуется, чтобы вы уже зашли в игру и создали игрока.
-- ════════════════════════════════════════════════════════════
-- insert into public.admins (user_id, note)
-- select owner_user_id, 'первый админ'
-- from public.players
-- where lower(name) = lower('артем') and owner_user_id is not null
-- on conflict (user_id) do nothing;


-- ════════════════════════════════════════════════════════════
--  9. ПРОВЕРКА
-- ════════════════════════════════════════════════════════════
select
  (select count(*) from pg_proc where proname = 'is_admin')            as "is_admin создана",
  (select count(*) from pg_proc where proname = 'guard_player_columns') as "защита полей создана",
  (select count(*) from pg_proc where proname = 'guard_profile_columns') as "защита профиля создана",
  (select count(*) from pg_proc where proname like 'admin\_%')          as "админ-функций (нужно 10)",
  (select count(*) from pg_trigger where tgname in
     ('trg_guard_player_columns','trg_guard_profile_columns'))          as "триггеров (нужно 2)";

-- ============================================================
--  ПОСЛЕ ЗАПУСКА:
--  1. Раскомментируйте блок 8, подставьте своё имя, запустите.
--  2. Проверьте: node scripts/test-selfexploit.mjs  → 0 дыр
-- ============================================================
