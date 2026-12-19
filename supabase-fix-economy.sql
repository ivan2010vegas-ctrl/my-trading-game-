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
--  ЭКОНОМИЧЕСКОЕ ЯДРО: серверный тик + бухгалтерия
--
--  ЗАПУСК: Supabase -> SQL Editor -> New query -> вставить -> Run
--  Скрипт безопасный, можно запускать повторно.
--
--  ЧТО ЛЕЧИТ (главная архитектурная дыра):
--  Раньше экономика считалась в БРАУЗЕРЕ каждого игрока. Каждый клиент
--  начислял ресурсы ВСЕМ игрокам комнаты. При 4 игроках онлайн
--  производство шло ×4, дивиденды платились ×4, цены двигались ×4.
--
--  ТЕПЕРЬ: тик выполняет БАЗА. Функция сама решает, прошла ли минута,
--  и защищена блокировкой строки — сколько бы клиентов ни вызвало её
--  одновременно, начисление произойдёт РОВНО ОДИН РАЗ.
-- ============================================================


-- ════════════════════════════════════════════════════════════
--  1. СОСТОЯНИЕ ТИКОВ
-- ════════════════════════════════════════════════════════════
create table if not exists public.game_ticks (
  session_id  uuid primary key,
  last_tick   timestamptz not null default '1970-01-01 00:00:00+00',
  tick_count  bigint not null default 0
);

create table if not exists public.global_locks (
  name       text primary key,
  last_run   timestamptz not null default '1970-01-01 00:00:00+00',
  run_count  bigint not null default 0
);


-- ════════════════════════════════════════════════════════════
--  2. ЖУРНАЛ ДЕНЕГ (бухгалтерия)
--  Каждая операция с деньгами записывается с категорией:
--    faucet   — деньги СОЗДАНЫ (налоги, продажа системе)
--    transfer — деньги ПЕРЕМЕЩЕНЫ (игрок -> игрок)
--    sink     — деньги УНИЧТОЖЕНЫ (содержание, комиссия, постройка)
--  Это позволяет видеть денежную массу и ловить инфляцию.
-- ════════════════════════════════════════════════════════════
create table if not exists public.money_ledger (
  id          bigserial primary key,
  session_id  uuid,
  player_id   uuid,
  kind        text not null check (kind in ('faucet','transfer','sink')),
  source      text not null,
  amount      numeric not null,
  created_at  timestamptz not null default now()
);
create index if not exists money_ledger_session_idx
  on public.money_ledger (session_id, created_at desc);

create or replace view public.money_supply as
select
  session_id,
  sum(case when kind = 'faucet' then amount else 0 end)   as created_total,
  sum(case when kind = 'sink'   then amount else 0 end)   as destroyed_total,
  sum(case when kind = 'faucet' then amount
           when kind = 'sink'   then -amount else 0 end)  as net_supply
from public.money_ledger
group by session_id;


-- ════════════════════════════════════════════════════════════
--  3. ГЛАВНАЯ ФУНКЦИЯ: ЭКОНОМИЧЕСКИЙ ТИК
--
--  Вызывается любым клиентом. Внутри — атомарная проверка:
--  UPDATE с условием "прошло больше 55 секунд". Блокировка строки
--  гарантирует, что пройдёт только ОДИН вызов, остальные выйдут.
-- ════════════════════════════════════════════════════════════
create or replace function public.run_economy_tick(p_session uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now       timestamptz := now();
  v_players   int := 0;
  v_destroyed numeric := 0;
  r           record;
  b           record;
  -- производство
  v_bricks numeric; v_steel numeric; v_energy numeric;
  v_bombs numeric; v_details numeric; v_tax numeric;
  v_soldiers numeric; v_rockets numeric; v_tanks numeric; v_planes numeric;
  -- бонусы месторождений
  v_rb numeric; v_rs numeric; v_re numeric;
  -- прочее
  v_upkeep numeric;
  v_pop numeric;
  v_stab numeric;
  v_mult numeric;
  v_paid numeric;
begin
  -- ── Атомарный захват тика ──
  insert into public.game_ticks (session_id)
  values (p_session)
  on conflict (session_id) do nothing;

  update public.game_ticks
     set last_tick = v_now,
         tick_count = tick_count + 1
   where session_id = p_session
     and last_tick < v_now - interval '55 seconds';

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'too_soon');
  end if;

  -- ── Обрабатываем каждого игрока сессии ──
  for r in
    select id, money, soldiers, tanks, rockets, planes
    from public.players
    where game_session_id = p_session
  loop
    v_bricks := 0; v_steel := 0; v_energy := 0;
    v_bombs := 0; v_details := 0; v_tax := 0;
    v_soldiers := 0; v_rockets := 0; v_tanks := 0; v_planes := 0;

    -- 1) Базовое производство с территорий (зависит от стабильности)
    select
      coalesce(sum(case when coalesce(stability,0) >= 100 then 40 * 1.5
                        when coalesce(stability,0) >= 50  then 40 * 1.0
                        when coalesce(stability,0) >= 25  then 40 * 0.5
                        else 0 end), 0),
      coalesce(sum(case when coalesce(stability,0) >= 100 then 20 * 1.5
                        when coalesce(stability,0) >= 50  then 20 * 1.0
                        when coalesce(stability,0) >= 25  then 20 * 0.5
                        else 0 end), 0),
      coalesce(sum(case when coalesce(stability,0) >= 100 then 30 * 1.5
                        when coalesce(stability,0) >= 50  then 30 * 1.0
                        when coalesce(stability,0) >= 25  then 30 * 0.5
                        else 0 end), 0),
      coalesce(sum(case when coalesce(stability,0) >= 100 then 25 * 1.5
                        when coalesce(stability,0) >= 50  then 25 * 1.0
                        when coalesce(stability,0) >= 25  then 25 * 0.5
                        else 0 end), 0),
      coalesce(count(*) filter (where coalesce(stability,0) >= 50), 0) * 0.05
    into v_bricks, v_steel, v_energy, v_tax, v_pop
    from public.territories
    where owner_id = r.id;

    -- 2) Бонусы месторождений на своих гексах (ПРИБАВЛЯЕМ, не заменяем)
    select
      coalesce(sum(case when hr.resource_type = 'bricks' then 60 else 0 end), 0),
      coalesce(sum(case when hr.resource_type = 'steel'  then 30 else 0 end), 0),
      coalesce(sum(case when hr.resource_type = 'energy' then 45 else 0 end), 0)
    into v_rb, v_rs, v_re
    from public.territories t
    join public.hex_resources hr on hr.x = t.x and hr.y = t.y
    where t.owner_id = r.id;

    v_bricks := v_bricks + v_rb;
    v_steel  := v_steel  + v_rs;
    v_energy := v_energy + v_re;

    -- 3) Производство зданий
    for b in
      select building_type, coalesce(level,1) as lvl
      from public.buildings
      where owner_id = r.id and status = 'completed'
    loop
      if    b.building_type = 'factory'             then v_details  := v_details  + 2   * b.lvl;
      elsif b.building_type = 'small_business'      then v_tax      := v_tax      + 40  * b.lvl;
      elsif b.building_type = 'power_plant'         then v_energy   := v_energy   + 50  * b.lvl;
      elsif b.building_type = 'concrete_mine'       then v_bricks   := v_bricks   + 70  * b.lvl;
      elsif b.building_type = 'steel_factory'       then v_steel    := v_steel    + 45  * b.lvl;
      elsif b.building_type = 'steel_smelter'       then v_steel    := v_steel    + 45  * b.lvl;
      elsif b.building_type = 'logging_camp'        then v_bricks   := v_bricks   + 50  * b.lvl;
      elsif b.building_type = 'steel_smelter_money' then v_steel    := v_steel    + 60  * b.lvl;
      elsif b.building_type = 'solar_plant'         then v_energy   := v_energy   + 80  * b.lvl;
      elsif b.building_type = 'military_factory'    then v_bombs    := v_bombs    + 2   * b.lvl;
      elsif b.building_type = 'barracks'            then v_soldiers := v_soldiers + 1.5 * b.lvl;
      elsif b.building_type = 'rocket_launcher'     then v_rockets  := v_rockets  + 0.15* b.lvl;
      elsif b.building_type = 'strategic_factory'   then v_tanks    := v_tanks    + 0.4 * b.lvl;
      elsif b.building_type = 'tank_factory'        then v_tanks    := v_tanks    + 0.4 * b.lvl;
      elsif b.building_type = 'airbase'             then v_planes   := v_planes   + 0.5 * b.lvl;
      end if;
    end loop;

    -- 4) Содержание армии — СТОК денег
    v_upkeep := round((
        coalesce(r.soldiers,0) * 0.5 +
        coalesce(r.tanks,0)    * 15  +
        coalesce(r.rockets,0)  * 40  +
        coalesce(r.planes,0)   * 25
      )::numeric, 2);

    -- Сколько реально удалось списать (не больше, чем есть денег)
    v_paid := least(v_upkeep, greatest(0, coalesce(r.money,0)));

    -- 5) Применяем всё одной атомарной операцией
    update public.players set
      bricks_reserve  = greatest(0, coalesce(bricks_reserve,0)  + round(v_bricks)),
      steel_reserve   = greatest(0, coalesce(steel_reserve,0)   + round(v_steel)),
      energy_reserve  = greatest(0, coalesce(energy_reserve,0)  + round(v_energy)),
      bombs_reserve   = greatest(0, coalesce(bombs_reserve,0)   + round(v_bombs)),
      details_reserve = greatest(0, coalesce(details_reserve,0) + round(v_details)),
      tax_reserve     = greatest(0, coalesce(tax_reserve,0)     + round(v_tax)),
      population      = greatest(0, coalesce(population,0)      + v_pop),
      soldiers        = greatest(0, coalesce(soldiers,0)        + round(v_soldiers * 100)/100),
      rockets         = greatest(0, coalesce(rockets,0)         + round(v_rockets  * 100)/100),
      tanks           = greatest(0, coalesce(tanks,0)           + round(v_tanks    * 100)/100),
      planes          = greatest(0, coalesce(planes,0)          + round(v_planes   * 100)/100),
      money           = greatest(0, coalesce(money,0)           - v_upkeep)
    where id = r.id;

    -- 6) Дезертирство: нечем платить — армия тает (постепенно)
    if coalesce(r.money,0) < v_upkeep then
      update public.players set
        soldiers = greatest(0, floor(coalesce(soldiers,0) * 0.75)),
        tanks    = greatest(0, floor(coalesce(tanks,0)    * 0.75)),
        rockets  = greatest(0, floor(coalesce(rockets,0)  * 0.75)),
        planes   = greatest(0, floor(coalesce(planes,0)   * 0.75))
      where id = r.id;
    end if;

    -- 7) Бухгалтерия: содержание — уничтожение денег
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
--  4. БЛОКИРОВКА ДЛЯ КЛИЕНТСКИХ ЗАДАЧ
--  Дивиденды и движение цен остаются в коде, но выполняет их
--  только ОДИН клиент за период — остальные получают false.
-- ════════════════════════════════════════════════════════════

-- ── АТОМАРНОЕ ИЗМЕНЕНИЕ БАЛАНСА ──
-- Раньше клиент читал баланс, прибавлял и записывал абсолютное значение.
-- Два параллельных действия теряли одно из изменений.
-- Теперь сложение делает база одной командой.
-- Для СПИСАНИЯ используйте spend_player_resources (она откажет,
-- если денег не хватает). Эта функция — для начисления.
create or replace function public.add_balance(p_id uuid, delta numeric)
returns numeric
language plpgsql
security definer
set search_path = ''
as $$
declare
  r numeric;
begin
  update public.players
     set money = greatest(0, coalesce(money,0) + delta)
   where id = p_id
   returning money into r;
  if found then return r; end if;

  update public.profiles
     set balance = greatest(0, coalesce(balance,0) + delta)
   where id = p_id
   returning balance into r;
  return r;
end;
$$;


create or replace function public.try_lock(p_name text, p_seconds int default 55)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := now();
begin
  insert into public.global_locks (name) values (p_name)
  on conflict (name) do nothing;

  update public.global_locks
     set last_run = v_now, run_count = run_count + 1
   where name = p_name
     and last_run < v_now - make_interval(secs => p_seconds);

  return found;
end;
$$;


-- ════════════════════════════════════════════════════════════
--  5. ЗАПИСЬ В БУХГАЛТЕРИЮ (для клиентских операций)
-- ════════════════════════════════════════════════════════════
create or replace function public.log_money(
  p_session uuid, p_player uuid, p_kind text, p_source text, p_amount numeric
)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.money_ledger (session_id, player_id, kind, source, amount)
  values (p_session, p_player, p_kind, p_source, p_amount);
$$;


-- ════════════════════════════════════════════════════════════
--  6. ИСПРАВЛЕНИЕ event_log (не хватало колонок type и title)
-- ════════════════════════════════════════════════════════════
alter table public.event_log
  add column if not exists type  text,
  add column if not exists title text;


-- ════════════════════════════════════════════════════════════
--  7. ЛИМИТ ЗДАНИЙ НА ГЕКС (было негласно бесконечно)
-- ════════════════════════════════════════════════════════════
-- Проверка лимита зданий.
-- Исправлены три обхода, найденные при аудите:
--   1) триггер срабатывал только на INSERT — теперь и на UPDATE
--      (иначе можно было перевести здание в 'completed' в обход лимита)
--   2) при параллельных INSERT каждая транзакция видела свободные места —
--      теперь берём advisory-блокировку на гекс, вставки идут по очереди
--   3) при UPDATE строка считала саму себя — исключаем её
create or replace function public.check_building_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count int;
begin
  -- Блокировка на время транзакции, ключ зависит от гекса.
  -- Две параллельные вставки на один гекс выполнятся последовательно.
  perform pg_advisory_xact_lock(
    hashtext('nexus_building_limit'),
    hashtext(coalesce(new.hex_x, 0)::text || ':' || coalesce(new.hex_y, 0)::text)
  );

  -- Считаем завершённые здания на гексе, исключая изменяемую строку
  select count(*) into v_count
  from public.buildings
  where hex_x = new.hex_x
    and hex_y = new.hex_y
    and status = 'completed'
    and (tg_op = 'INSERT' or id <> new.id);

  if coalesce(new.status, 'completed') = 'completed' and v_count >= 6 then
    raise exception 'На гексе уже максимум зданий (6)';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_building_limit on public.buildings;
create trigger trg_building_limit
  before insert or update on public.buildings
  for each row execute function public.check_building_limit();


-- ════════════════════════════════════════════════════════════
--  8. ПРАВА НА НОВЫЕ ТАБЛИЦЫ
--
--  ВАЖНО: у этих трёх таблиц НЕТ публичных политик.
--  Клиент не должен иметь к ним прямого доступа вообще:
--    • game_ticks   — иначе можно сбросить блокировку тика
--    • global_locks — иначе можно сломать расписание рынка
--    • money_ledger — иначе можно подделать бухгалтерию
--                     и читать финансы других игроков
--
--  Доступ — только через SECURITY DEFINER функции (они работают
--  от имени владельца и обходят RLS контролируемым образом).
-- ════════════════════════════════════════════════════════════
alter table public.game_ticks   enable row level security;
alter table public.global_locks enable row level security;
alter table public.money_ledger enable row level security;

-- Убираем возможные старые открытые политики
drop policy if exists "public_all" on public.game_ticks;
drop policy if exists "public_all" on public.global_locks;
drop policy if exists "public_all" on public.money_ledger;

-- Прямой доступ к таблицам закрыт полностью.
-- (RLS включён и политик нет → для anon/authenticated доступа нет.)
revoke all on public.game_ticks   from anon, authenticated;
revoke all on public.global_locks from anon, authenticated;
revoke all on public.money_ledger from anon, authenticated;

-- Журнал денег: игрок может видеть ТОЛЬКО свои записи.
-- Политика появится в supabase-security.sql, когда будет auth.uid().


-- ════════════════════════════════════════════════════════════
--  ПРОВЕРКА
-- ════════════════════════════════════════════════════════════
select
  (select count(*) from pg_proc where proname = 'run_economy_tick') as "тик создан",
  (select count(*) from pg_proc where proname = 'try_lock')         as "блокировка создана",
  (select count(*) from information_schema.columns
     where table_name='event_log' and column_name in ('type','title')) as "колонок event_log (нужно 2)";

-- Готово! Теперь экономика считается на сервере — один раз, а не N раз.
