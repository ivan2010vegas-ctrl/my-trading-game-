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
--  NEXUS — ПОЛНОЕ ЗАКРЫТИЕ P0-УЯЗВИМОСТЕЙ И КРИТИЧЕСКИХ БАГОВ
--  (A-12, A-13, A-14, A-16, A-18, A-19, A-20 из AUDIT_TODO.md)
--
--  ЗАПУСК: Supabase -> SQL Editor -> New query -> вставить -> Run
--  Рекомендуется запускать после supabase-sync-contract.sql, но скрипт
--  полностью САМОДОСТАТОЧЕН и ИДЕМПОТЕНТЕН (можно запускать повторно).
--  Существующие игроки, территории, здания и активы сохраняются.
--
--  ЧТО ИСПРАВЛЯЕТ:
--   A-12  upgrade_building — серверная цена и жёсткий лимит уровня 1..3
--   A-13  capture_territory, demolish_building, fire_rocket, move_tank,
--         fire_tank, propose_diplomacy, admin_set_hex_resource +
--         запрет прямых INSERT/UPDATE/DELETE на таблицы карты
--   A-14  триггер пересчёта стабильности территорий на сервере
--   A-16  уникальность (game_session_id, owner_user_id), детерминированный
--         выбор игрока/сессии, RPC create_game_room / join_game_room /
--         start_game_session («найти или создать»)
--   A-18  остановка run_economy_tick и действий карты в lobby / finished
--   A-19  изоляция бонусов месторождений и check_building_limit по комнатам
--   A-20  перенос всех операций биржи / валют / сырья в SECURITY DEFINER RPC
--         и закрытие политик public_all на запись
-- ============================================================


-- ════════════════════════════════════════════════════════════
--  1. СХЕМА, КОЛОНКИ, ОЧИСТКА ДУБЛЕЙ И ОГРАНИЧЕНИЯ (A-12, A-16, A-19, A-20)
-- ════════════════════════════════════════════════════════════
alter table public.territories   add column if not exists session_id uuid;
alter table public.buildings     add column if not exists session_id uuid;
alter table public.hex_resources add column if not exists session_id uuid;
alter table public.map_tanks     add column if not exists session_id uuid;
alter table public.map_terrain   add column if not exists session_id uuid;
alter table public.players       add column if not exists owner_user_id uuid;
alter table public.profiles      add column if not exists owner_user_id uuid;
alter table public.profiles      add column if not exists password_hash text;

-- Привязываем session_id существующих объектов к комнате владельца
update public.territories t
   set session_id = p.game_session_id
  from public.players p
 where t.owner_id = p.id
   and t.session_id is null;

update public.buildings b
   set session_id = coalesce(
     (select t.session_id from public.territories t where t.id = b.territory_id),
     (select p.game_session_id from public.players p where p.id = b.owner_id)
   )
 where b.session_id is null;

update public.map_tanks m
   set session_id = p.game_session_id
  from public.players p
 where m.owner_id = p.id
   and m.session_id is null;

-- A-12: зажимаем уровень зданий в диапазон 1..3 и вешаем CHECK
update public.buildings
   set level = least(3, greatest(1, coalesce(level, 1)))
 where level is null or level < 1 or level > 3;

alter table public.buildings drop constraint if exists buildings_level_range_chk;
alter table public.buildings
  add constraint buildings_level_range_chk check (level >= 1 and level <= 3);

-- A-16: безопасно склеиваем случайные дубли (game_session_id, owner_user_id) в players,
-- перенося имущество на основного игрока перед удалением дубля
do $$
declare
  grp record;
  dup record;
begin
  perform set_config('nexus.trusted', 'on', true);
  for grp in
    select game_session_id, owner_user_id,
           (array_agg(id order by
             (exists (select 1 from public.game_sessions gs where gs.id = players.game_session_id and gs.host_id = players.id)) desc,
             (select count(*) from public.territories t where t.owner_id = players.id) desc,
             created_at asc
           ))[1] as keep_id
      from public.players
     where game_session_id is not null
       and owner_user_id is not null
     group by game_session_id, owner_user_id
    having count(*) > 1
  loop
    for dup in
      select id from public.players
       where game_session_id = grp.game_session_id
         and owner_user_id   = grp.owner_user_id
         and id <> grp.keep_id
    loop
      update public.territories set owner_id = grp.keep_id where owner_id = dup.id;
      update public.buildings   set owner_id = grp.keep_id where owner_id = dup.id;
      update public.map_tanks   set owner_id = grp.keep_id where owner_id = dup.id;
      update public.game_sessions set host_id = grp.keep_id where host_id = dup.id;
      delete from public.players where id = dup.id;
    end loop;
  end loop;
end $$;

create unique index if not exists players_session_owner_unique
  on public.players (game_session_id, owner_user_id)
  where game_session_id is not null and owner_user_id is not null;

-- Склеиваем возможные дубли портфелей на бирже и ставим уникальные индексы (A-20 / D-08)
do $$
begin
  -- user_stocks
  with agg as (
    select user_id, stock_id, (array_agg(id order by created_at asc))[1] as keep_id,
           sum(coalesce(quantity, 0)) as total_qty
      from public.user_stocks
     where user_id is not null and stock_id is not null
     group by user_id, stock_id
    having count(*) > 1
  )
  update public.user_stocks u
     set quantity = agg.total_qty
    from agg
   where u.id = agg.keep_id;

  delete from public.user_stocks u
   using public.user_stocks u2
   where u.user_id = u2.user_id and u.stock_id = u2.stock_id
     and u.ctid > u2.ctid;

  -- currency_holdings
  with agg as (
    select user_id, currency_id, (array_agg(id order by created_at asc))[1] as keep_id,
           sum(coalesce(amount, 0)) as total_amt
      from public.currency_holdings
     where user_id is not null and currency_id is not null
     group by user_id, currency_id
    having count(*) > 1
  )
  update public.currency_holdings ch
     set amount = agg.total_amt
    from agg
   where ch.id = agg.keep_id;

  delete from public.currency_holdings ch
   using public.currency_holdings ch2
   where ch.user_id = ch2.user_id and ch.currency_id = ch2.currency_id
     and ch.ctid > ch2.ctid;

  -- commodity_holdings
  with agg as (
    select user_id, commodity_id, (array_agg(id order by created_at asc))[1] as keep_id,
           sum(coalesce(quantity, 0)) as total_qty
      from public.commodity_holdings
     where user_id is not null and commodity_id is not null
     group by user_id, commodity_id
    having count(*) > 1
  )
  update public.commodity_holdings cm
     set quantity = agg.total_qty
    from agg
   where cm.id = agg.keep_id;

  delete from public.commodity_holdings cm
   using public.commodity_holdings cm2
   where cm.user_id = cm2.user_id and cm.commodity_id = cm2.commodity_id
     and cm.ctid > cm2.ctid;
end $$;

create unique index if not exists user_stocks_user_stock_unique
  on public.user_stocks (user_id, stock_id);

create unique index if not exists currency_holdings_user_cur_unique
  on public.currency_holdings (user_id, currency_id);

create unique index if not exists commodity_holdings_user_comm_unique
  on public.commodity_holdings (user_id, commodity_id);

-- Уникальность stock_id в dividend_rounds + изменение типа last_payout при необходимости
do $$
begin
  delete from public.dividend_rounds d
   using public.dividend_rounds d2
   where d.stock_id = d2.stock_id and d.ctid > d2.ctid;
end $$;

create unique index if not exists dividend_rounds_stock_unique
  on public.dividend_rounds (stock_id);

-- Убеждаемся, что справочник цен зданий актуален
create table if not exists public.building_costs (
  building_type text primary key,
  cost_money    numeric not null default 0,
  cost_bricks   numeric not null default 0,
  cost_steel    numeric not null default 0,
  cost_energy   numeric not null default 0
);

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


-- ════════════════════════════════════════════════════════════
--  2. БАЗОВЫЕ ПОМОЩНИКИ И КОШЕЛЁК (A-16, A-20)
-- ════════════════════════════════════════════════════════════

-- A-16: детерминированный выбор текущего игрока (приоритет активной игре, затем лобби, затем свежему)
create or replace function public.current_player_id()
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select p.id
    from public.players p
    left join public.game_sessions gs on gs.id = p.game_session_id
   where p.owner_user_id = auth.uid()
   order by
     case gs.status when 'active' then 0 when 'lobby' then 1 else 2 end,
     p.created_at desc
   limit 1;
$$;

create or replace function public.current_profile_id()
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select id
    from public.profiles
   where owner_user_id = auth.uid()
   order by created_at desc
   limit 1;
$$;

create or replace function public.current_session_id()
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select p.game_session_id
    from public.players p
    left join public.game_sessions gs on gs.id = p.game_session_id
   where p.owner_user_id = auth.uid()
   order by
     case gs.status when 'active' then 0 when 'lobby' then 1 else 2 end,
     p.created_at desc
   limit 1;
$$;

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

-- Разрешение участника биржи (государство с карты либо биржевой профиль)
create or replace function public._resolve_market_actor(p_actor uuid default null)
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

  if p_actor is not null then
    if exists (select 1 from public.players where id = p_actor and owner_user_id = auth.uid())
       or exists (select 1 from public.profiles where id = p_actor and owner_user_id = auth.uid()) then
      return p_actor;
    end if;
    raise exception 'Профиль не принадлежит текущему аккаунту' using errcode = '42501';
  end if;

  v := coalesce(public.current_player_id(), public.current_profile_id());
  if v is null then
    raise exception 'Профиль игрока не найден';
  end if;
  return v;
end;
$$;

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

create or replace function public._is_session_finished(p_session uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select status = 'finished' from public.game_sessions where id = p_session), false);
$$;

-- Единый кошелёк без утечки между players.money и profiles.balance:
-- если id есть в players — ЕДИНСТВЕННЫМ источником денег является players.money!
create or replace function public._take_balance(p_id uuid, p_amount numeric)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_rows int;
  v_new  numeric;
begin
  if p_amount is null or p_amount < 0 then
    raise exception 'Сумма списания не может быть отрицательной' using errcode = '22023';
  end if;
  if p_amount = 0 then return true; end if;

  perform set_config('nexus.trusted', 'on', true);

  if exists (select 1 from public.players where id = p_id) then
    update public.players
       set money = coalesce(money, 0) - p_amount
     where id = p_id
       and coalesce(money, 0) >= p_amount
    returning money into v_new;
    get diagnostics v_rows = row_count;
    if v_rows > 0 then
      -- Синхронизируем зеркальный профиль, если он есть
      update public.profiles set balance = v_new where id = p_id;
      return true;
    end if;
    return false;
  end if;

  update public.profiles
     set balance = coalesce(balance, 0) - p_amount
   where id = p_id
     and coalesce(balance, 0) >= p_amount;
  get diagnostics v_rows = row_count;
  return v_rows > 0;
end;
$$;

create or replace function public._give_balance(p_id uuid, p_amount numeric)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_rows int;
  v_new  numeric;
begin
  if p_amount is null or p_amount < 0 then
    raise exception 'Сумма начисления не может быть отрицательной' using errcode = '22023';
  end if;
  if p_amount = 0 then return true; end if;

  perform set_config('nexus.trusted', 'on', true);

  if exists (select 1 from public.players where id = p_id) then
    update public.players
       set money = greatest(0, coalesce(money, 0) + p_amount)
     where id = p_id
    returning money into v_new;
    get diagnostics v_rows = row_count;
    if v_rows > 0 then
      update public.profiles set balance = v_new where id = p_id;
      return true;
    end if;
    return false;
  end if;

  update public.profiles
     set balance = greatest(0, coalesce(balance, 0) + p_amount)
   where id = p_id;
  get diagnostics v_rows = row_count;
  return v_rows > 0;
end;
$$;

create or replace function public._get_balance(p_id uuid)
returns numeric
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v numeric;
begin
  select money into v from public.players where id = p_id;
  if found then return coalesce(v, 0); end if;
  select balance into v from public.profiles where id = p_id;
  return coalesce(v, 0);
end;
$$;

-- На всякий случай отзываем add_my_resources у клиента (закрытие печатного станка)
do $$
declare r record;
begin
  for r in
    select p.oid::regprocedure as sig
      from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.proname = 'add_my_resources'
  loop
    execute 'revoke execute on function ' || r.sig || ' from public, anon, authenticated';
  end loop;
end $$;


-- ════════════════════════════════════════════════════════════
--  3. ТРИГГЕР СТАБИЛЬНОСТИ И ЛИМИТА ЗДАНИЙ (A-14, A-19)
-- ════════════════════════════════════════════════════════════

create or replace function public._recalc_territory_stability(p_territory_id uuid)
returns numeric
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_total int;
  v_infra boolean;
  v_stab  numeric;
begin
  if p_territory_id is null then
    return 0;
  end if;

  select count(*),
         coalesce(bool_or(building_type in ('road', 'port', 'strategic_point')), false)
    into v_total, v_infra
    from public.buildings
   where territory_id = p_territory_id
     and coalesce(status, 'completed') = 'completed';

  v_stab := least(100, v_total * 25);
  if v_infra then
    v_stab := greatest(v_stab, 50);
  end if;

  update public.territories
     set stability = v_stab
   where id = p_territory_id;

  return v_stab;
end;
$$;

create or replace function public._trg_sync_territory_stability()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    perform public._recalc_territory_stability(old.territory_id);
    return old;
  elsif tg_op = 'UPDATE' then
    if old.territory_id is distinct from new.territory_id then
      perform public._recalc_territory_stability(old.territory_id);
    end if;
    perform public._recalc_territory_stability(new.territory_id);
    return new;
  else
    perform public._recalc_territory_stability(new.territory_id);
    return new;
  end if;
end;
$$;

drop trigger if exists trg_buildings_recalc_stability on public.buildings;
create trigger trg_buildings_recalc_stability
  after insert or update or delete on public.buildings
  for each row execute function public._trg_sync_territory_stability();

-- A-19: лимит 6 зданий считается ТОЛЬКО внутри конкретной территории / комнаты
create or replace function public.check_building_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count int;
begin
  if new.session_id is null then
    if new.territory_id is not null then
      select session_id into new.session_id from public.territories where id = new.territory_id;
    end if;
    if new.session_id is null and new.owner_id is not null then
      select game_session_id into new.session_id from public.players where id = new.owner_id;
    end if;
  end if;

  if new.territory_id is not null then
    perform pg_advisory_xact_lock(
      hashtext('nexus_building_limit'),
      hashtext(new.territory_id::text)
    );
    select count(*) into v_count
      from public.buildings
     where territory_id = new.territory_id
       and coalesce(status, 'completed') = 'completed'
       and (tg_op = 'INSERT' or id <> new.id);
  else
    perform pg_advisory_xact_lock(
      hashtext('nexus_building_limit'),
      hashtext(coalesce(new.session_id::text, '') || ':' || coalesce(new.hex_x, 0)::text || ':' || coalesce(new.hex_y, 0)::text)
    );
    select count(*) into v_count
      from public.buildings
     where session_id is not distinct from new.session_id
       and hex_x = new.hex_x
       and hex_y = new.hex_y
       and coalesce(status, 'completed') = 'completed'
       and (tg_op = 'INSERT' or id <> new.id);
  end if;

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

-- Синхронизируем стабильность всех уже существующих территорий
do $$
declare t record;
begin
  for t in select id from public.territories loop
    perform public._recalc_territory_stability(t.id);
  end loop;
end $$;


-- ════════════════════════════════════════════════════════════
--  4. ЭКОНОМИЧЕСКИЙ ТИК (A-18, A-19)
--  • Не тикает в лобби и после завершения игры (status <> 'active')
--  • Бонус месторождений берётся строго по комнате без суммирования дублей
--  • Уровень зданий ограничен 1..3
-- ════════════════════════════════════════════════════════════
create or replace function public.run_economy_tick(p_session uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := now();
  v_status text;
  v_players int := 0;
  v_destroyed numeric := 0;
  r record;
  b record;

  v_bricks numeric; v_steel numeric; v_energy numeric;
  v_bombs numeric; v_details numeric; v_tax numeric;
  v_soldiers numeric; v_rockets numeric; v_tanks numeric; v_planes numeric;
  v_rb numeric; v_rs numeric; v_re numeric;
  v_upkeep numeric; v_pop numeric; v_paid numeric;

  v_sb_count int;
  v_sb_tax numeric;
  v_details_need numeric;
  v_details_avail numeric;
  v_ratio numeric;
  v_details_used numeric;

  c_details_per_business constant numeric := 2;
  c_factory_rate constant numeric := 3;
begin
  if p_session is null then
    return jsonb_build_object('ok', false, 'reason', 'no_session');
  end if;

  -- A-18: тик идёт ТОЛЬКО в активной партии
  select status into v_status from public.game_sessions where id = p_session;
  if v_status is null then
    return jsonb_build_object('ok', false, 'reason', 'no_session');
  end if;
  if v_status <> 'active' then
    return jsonb_build_object('ok', false, 'reason', 'session_' || v_status);
  end if;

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
    select id, money, soldiers, tanks, rockets, planes,
           coalesce(details_reserve, 0) as details_reserve
      from public.players
     where game_session_id = p_session
  loop
    v_bricks := 0; v_steel := 0; v_energy := 0;
    v_bombs := 0; v_details := 0; v_tax := 0;
    v_soldiers := 0; v_rockets := 0; v_tanks := 0; v_planes := 0;
    v_sb_tax := 0; v_sb_count := 0;

    -- 1) Базовое производство с территорий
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
    from public.territories
    where owner_id = r.id
      and (session_id = p_session or session_id is null);

    -- 2) A-19: бонусы месторождений строго в рамках комнаты (без суммирования чужих комнат)
    select
      coalesce(sum(case when hr.resource_type = 'bricks' then 60 else 0 end), 0),
      coalesce(sum(case when hr.resource_type = 'steel'  then 30 else 0 end), 0),
      coalesce(sum(case when hr.resource_type = 'energy' then 45 else 0 end), 0)
    into v_rb, v_rs, v_re
    from public.territories t
    join lateral (
      select h.resource_type
        from public.hex_resources h
       where h.x = t.x and h.y = t.y
         and (h.session_id = p_session or h.session_id is null)
       order by (h.session_id = p_session) desc nulls last
       limit 1
    ) hr on true
    where t.owner_id = r.id
      and (t.session_id = p_session or t.session_id is null);

    v_bricks := v_bricks + v_rb;
    v_steel  := v_steel  + v_rs;
    v_energy := v_energy + v_re;

    -- 3) Производство зданий (уровень зажат в 1..3)
    for b in
      select building_type, least(3, greatest(1, coalesce(level, 1))) as lvl
        from public.buildings
       where owner_id = r.id
         and coalesce(status, 'completed') = 'completed'
    loop
      if    b.building_type = 'factory'             then v_details  := v_details  + c_factory_rate * b.lvl;
      elsif b.building_type = 'small_business'      then
        v_sb_count := v_sb_count + 1;
        v_sb_tax   := v_sb_tax + 40 * b.lvl;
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

    -- 4) Снабжение предприятий деталями
    if v_sb_count > 0 then
      v_details_need  := v_sb_count * c_details_per_business;
      v_details_avail := coalesce(r.details_reserve, 0) + v_details;

      if v_details_avail >= v_details_need then
        v_ratio := 1;
        v_details_used := v_details_need;
      else
        v_ratio := v_details_avail / v_details_need;
        v_details_used := v_details_avail;
      end if;

      v_tax := v_tax + round(v_sb_tax * v_ratio);
      v_details := v_details - v_details_used;
    end if;

    -- 5) Содержание армии
    v_upkeep := round((
        coalesce(r.soldiers,0)*0.5 + coalesce(r.tanks,0)*15 +
        coalesce(r.rockets,0)*40  + coalesce(r.planes,0)*25
      )::numeric, 2);
    v_paid := least(v_upkeep, greatest(0, coalesce(r.money,0)));

    -- 6) Начисление
    update public.players set
      bricks_reserve  = greatest(0, coalesce(bricks_reserve,0)  + round(v_bricks)),
      steel_reserve   = greatest(0, coalesce(steel_reserve,0)   + round(v_steel)),
      energy_reserve  = greatest(0, coalesce(energy_reserve,0)  + round(v_energy)),
      bombs_reserve   = greatest(0, coalesce(bombs_reserve,0)   + round(v_bombs)),
      details_reserve = greatest(0, coalesce(details_reserve,0) + v_details),
      tax_reserve     = greatest(0, coalesce(tax_reserve,0)     + round(v_tax)),
      population      = greatest(0, coalesce(population,0)      + v_pop),
      soldiers        = greatest(0, coalesce(soldiers,0)        + round(v_soldiers*100)/100),
      rockets         = greatest(0, coalesce(rockets,0)         + round(v_rockets *100)/100),
      tanks           = greatest(0, coalesce(tanks,0)           + round(v_tanks   *100)/100),
      planes          = greatest(0, coalesce(planes,0)          + round(v_planes  *100)/100),
      money           = greatest(0, coalesce(money,0)           - v_upkeep)
    where id = r.id;

    -- 7) Дезертирство
    if coalesce(r.money,0) < v_upkeep then
      update public.players set
        soldiers = greatest(0, floor(coalesce(soldiers,0)*0.75)),
        tanks    = greatest(0, floor(coalesce(tanks,0)   *0.75)),
        rockets  = greatest(0, floor(coalesce(rockets,0) *0.75)),
        planes   = greatest(0, floor(coalesce(planes,0)  *0.75))
      where id = r.id;
    end if;

    -- 8) Бухгалтерия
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

-- Убираем возможную старую 0-аргументную перегрузку перед созданием версии с default null
drop function if exists public.run_my_economy_tick();

create or replace function public.run_my_economy_tick(p_session_id uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sid uuid;
begin
  if auth.uid() is null then
    return jsonb_build_object('ok', false, 'reason', 'not_authenticated');
  end if;

  if p_session_id is not null then
    if not exists (
      select 1 from public.players
       where game_session_id = p_session_id
         and owner_user_id = auth.uid()
    ) then
      return jsonb_build_object('ok', false, 'reason', 'not_member');
    end if;
    v_sid := p_session_id;
  else
    v_sid := public.current_session_id();
  end if;

  if v_sid is null then
    return jsonb_build_object('ok', false, 'reason', 'no_session');
  end if;

  return public.run_economy_tick(v_sid);
end;
$$;


-- ════════════════════════════════════════════════════════════
--  5. ОПЕРАЦИИ КАРТЫ (A-12, A-13, A-14, A-18)
-- ════════════════════════════════════════════════════════════

-- Обновляем claim_territory / build_structures / place_tank / claim_hex_bonus с проверкой конца игры
create or replace function public.claim_territory(
  p_x         int,
  p_y         int,
  p_capital   boolean default false,
  p_soldiers  numeric default 0,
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
  if public._is_session_finished(v_sid) then
    return jsonb_build_object('ok', false, 'reason', 'game_finished');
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

  if exists (select 1 from public.territories
              where session_id = v_sid and x = p_x and y = p_y) then
    return jsonb_build_object('ok', false, 'reason', 'occupied');
  end if;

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
    return jsonb_build_object('ok', false, 'reason', 'occupied');
end;
$$;

create or replace function public.build_structures(
  p_territory uuid,
  p_hex_x     int,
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
  v_pid      uuid := public._resolve_player(p_player_id);
  v_sid      uuid;
  v_terr     record;
  c          record;
  v_existing int;
  v_stab     numeric;
  i          int;
begin
  if p_count is null or p_count < 1 or p_count > 6 then
    raise exception 'Недопустимое количество: %', p_count;
  end if;
  if p_type = 'capital' then
    raise exception 'Столицу нельзя построить — она создаётся основанием государства';
  end if;

  select game_session_id into v_sid from public.players where id = v_pid;
  if public._is_session_finished(v_sid) then
    return jsonb_build_object('ok', false, 'reason', 'game_finished');
  end if;

  select cost_money, cost_bricks, cost_steel, cost_energy into c
    from public.building_costs where building_type = p_type;
  if not found then
    raise exception 'Неизвестный тип здания: %', p_type;
  end if;

  select id, owner_id, x, y, coalesce(infrastructure_modifier, 1.0) as infra_mod
    into v_terr
    from public.territories
   where id = p_territory
     for update;

  if not found or v_terr.owner_id is distinct from v_pid then
    return jsonb_build_object('ok', false, 'reason', 'not_owner');
  end if;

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
      (session_id, territory_id, owner_id, building_type, hex_x, hex_y, level, status)
    values
      (v_sid, v_terr.id, v_pid, p_type, v_terr.x, v_terr.y, 1, 'completed');
  end loop;

  v_stab := public._recalc_territory_stability(v_terr.id);

  update public.territories
     set infrastructure_modifier = least(2.0, v_terr.infra_mod + 0.1 * p_count)
   where id = v_terr.id;

  if c.cost_money * p_count > 0 then
    insert into public.money_ledger (session_id, player_id, kind, source, amount)
    values (v_sid, v_pid, 'sink', 'build:' || p_type, c.cost_money * p_count);
  end if;

  return jsonb_build_object('ok', true, 'built', p_count, 'type', p_type, 'stability', v_stab);
end;
$$;

-- A-12: Улучшение здания на сервере (стоимость = ceil(cost / 2), лимит уровня = 3)
create or replace function public.upgrade_building(
  p_building_id uuid,
  p_player_id   uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pid      uuid := public._resolve_player(p_player_id);
  v_sid      uuid;
  v_b        record;
  c          record;
  v_money    numeric;
  v_bricks   numeric;
  v_steel    numeric;
  v_energy   numeric;
  v_new_lvl  int;
begin
  select game_session_id into v_sid from public.players where id = v_pid;
  if public._is_session_finished(v_sid) then
    return jsonb_build_object('ok', false, 'reason', 'game_finished');
  end if;

  select id, owner_id, building_type, coalesce(level, 1) as lvl, status
    into v_b
    from public.buildings
   where id = p_building_id
     for update;

  if not found or v_b.owner_id is distinct from v_pid then
    return jsonb_build_object('ok', false, 'reason', 'not_owner');
  end if;

  if coalesce(v_b.status, 'completed') <> 'completed' then
    return jsonb_build_object('ok', false, 'reason', 'not_completed');
  end if;

  if v_b.lvl >= 3 then
    return jsonb_build_object('ok', false, 'reason', 'max_level');
  end if;

  select cost_money, cost_bricks, cost_steel, cost_energy into c
    from public.building_costs
   where building_type = v_b.building_type;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'unknown_type');
  end if;

  v_money  := ceil(c.cost_money  / 2.0);
  v_bricks := ceil(c.cost_bricks / 2.0);
  v_steel  := ceil(c.cost_steel  / 2.0);
  v_energy := ceil(c.cost_energy / 2.0);

  perform set_config('nexus.trusted', 'on', true);

  if not public.spend_player_resources(v_pid, v_money, v_bricks, v_steel, v_energy, 0, 0, 0, 0, 0) then
    return jsonb_build_object('ok', false, 'reason', 'no_resources',
                              'need_money', v_money, 'need_bricks', v_bricks,
                              'need_steel', v_steel, 'need_energy', v_energy);
  end if;

  v_new_lvl := v_b.lvl + 1;
  update public.buildings set level = v_new_lvl where id = v_b.id;

  if v_money > 0 then
    insert into public.money_ledger (session_id, player_id, kind, source, amount)
    values (v_sid, v_pid, 'sink', 'upgrade:' || v_b.building_type, v_money);
  end if;

  return jsonb_build_object('ok', true, 'level', v_new_lvl);
end;
$$;

-- A-13: Атомарный захват вражеской территории ($800 + 3 солдата, радиус 2, проверка укрепления)
create or replace function public.capture_territory(
  p_x         int,
  p_y         int,
  p_player_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pid      uuid := public._resolve_player(p_player_id);
  v_sid      uuid;
  v_terr     record;
  v_old_owner uuid;
  v_cost_m   constant numeric := 800;
  v_cost_s   constant numeric := 3;
  v_stab     numeric;
begin
  select game_session_id into v_sid from public.players where id = v_pid;
  if v_sid is null then
    raise exception 'Игрок не привязан к комнате';
  end if;
  if public._is_session_finished(v_sid) then
    return jsonb_build_object('ok', false, 'reason', 'game_finished');
  end if;

  select id, owner_id, x, y
    into v_terr
    from public.territories
   where x = p_x and y = p_y
     and (session_id = v_sid or session_id is null)
   order by (session_id = v_sid) desc nulls last
   limit 1
     for update;

  if not found or v_terr.owner_id is null or v_terr.owner_id = v_pid then
    return jsonb_build_object('ok', false, 'reason', 'not_enemy');
  end if;

  if exists (
    select 1 from public.buildings
     where territory_id = v_terr.id
       and building_type = 'fortification'
       and coalesce(status, 'completed') = 'completed'
  ) then
    return jsonb_build_object('ok', false, 'reason', 'fortified');
  end if;

  if not exists (select 1 from public.territories where owner_id = v_pid) then
    return jsonb_build_object('ok', false, 'reason', 'no_settlement');
  end if;

  if not exists (
    select 1 from public.territories t
     where t.owner_id = v_pid
       and public._hex_dist(t.x, t.y, p_x, p_y) <= 2
  ) then
    return jsonb_build_object('ok', false, 'reason', 'too_far');
  end if;

  perform set_config('nexus.trusted', 'on', true);

  if not public.spend_player_resources(v_pid, v_cost_m, 0, 0, 0, v_cost_s, 0, 0, 0, 0) then
    return jsonb_build_object('ok', false, 'reason', 'no_resources',
                              'need_money', v_cost_m, 'need_soldiers', v_cost_s);
  end if;

  v_old_owner := v_terr.owner_id;

  update public.territories
     set owner_id    = v_pid,
         session_id  = coalesce(session_id, v_sid),
         has_capital = false
   where id = v_terr.id;

  update public.buildings
     set owner_id   = v_pid,
         session_id = coalesce(session_id, v_sid)
   where territory_id = v_terr.id;

  v_stab := public._recalc_territory_stability(v_terr.id);

  insert into public.money_ledger (session_id, player_id, kind, source, amount)
  values (v_sid, v_pid, 'sink', 'capture', v_cost_m);

  return jsonb_build_object('ok', true, 'territory_id', v_terr.id, 'from_owner', v_old_owner, 'stability', v_stab);
end;
$$;

-- A-13: Разбор собственного здания
create or replace function public.demolish_building(
  p_building_id uuid,
  p_player_id   uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pid     uuid := public._resolve_player(p_player_id);
  v_sid     uuid;
  v_terr_id uuid;
  v_stab    numeric;
  v_left    int;
begin
  select game_session_id into v_sid from public.players where id = v_pid;
  if public._is_session_finished(v_sid) then
    return jsonb_build_object('ok', false, 'reason', 'game_finished');
  end if;

  delete from public.buildings
   where id = p_building_id
     and owner_id = v_pid
  returning territory_id into v_terr_id;

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_owner');
  end if;

  v_stab := public._recalc_territory_stability(v_terr_id);

  select count(*) into v_left
    from public.buildings
   where territory_id = v_terr_id
     and owner_id = v_pid
     and coalesce(status, 'completed') = 'completed';

  return jsonb_build_object('ok', true, 'stability', v_stab, 'remaining', v_left);
end;
$$;

-- A-13: Ракетный удар (проверка пусковой установки, вражеской цели, списание ракеты, радиус поражения 3)
create or replace function public.fire_rocket(
  p_src_x     int,
  p_src_y     int,
  p_target_x  int,
  p_target_y  int,
  p_player_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pid       uuid := public._resolve_player(p_player_id);
  v_sid       uuid;
  v_src_terr  uuid;
  v_destroyed int := 0;
begin
  select game_session_id into v_sid from public.players where id = v_pid;
  if public._is_session_finished(v_sid) then
    return jsonb_build_object('ok', false, 'reason', 'game_finished');
  end if;

  select id into v_src_terr
    from public.territories
   where x = p_src_x and y = p_src_y and owner_id = v_pid
   limit 1;

  if v_src_terr is null or not exists (
    select 1 from public.buildings
     where territory_id = v_src_terr
       and building_type = 'rocket_launcher'
       and coalesce(status, 'completed') = 'completed'
  ) then
    return jsonb_build_object('ok', false, 'reason', 'no_launcher');
  end if;

  if not exists (
    select 1 from public.territories
     where x = p_target_x and y = p_target_y
       and (session_id = v_sid or session_id is null)
       and owner_id is not null
       and owner_id <> v_pid
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_enemy');
  end if;

  perform set_config('nexus.trusted', 'on', true);

  if not public.spend_player_resources(v_pid, 0, 0, 0, 0, 0, 1, 0, 0, 0) then
    return jsonb_build_object('ok', false, 'reason', 'no_rocket');
  end if;

  delete from public.buildings b
   using public.territories t
   where b.territory_id = t.id
     and (t.session_id = v_sid or t.session_id is null)
     and t.owner_id <> v_pid
     and public._hex_dist(t.x, t.y, p_target_x, p_target_y) <= 3;
  get diagnostics v_destroyed = row_count;

  return jsonb_build_object('ok', true, 'destroyed', v_destroyed);
end;
$$;

-- Обновляем place_tank с учётом session_id и конца игры
create or replace function public.place_tank(
  p_hex_x     int,
  p_hex_y     int,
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
  v_terr  uuid;
  v_count int;
begin
  select game_session_id into v_sid from public.players where id = v_pid;
  if public._is_session_finished(v_sid) then
    return jsonb_build_object('ok', false, 'reason', 'game_finished');
  end if;

  select id into v_terr from public.territories
   where x = p_hex_x and y = p_hex_y and owner_id = v_pid
   limit 1;
  if v_terr is null then
    return jsonb_build_object('ok', false, 'reason', 'not_owner');
  end if;

  if not exists (
    select 1 from public.buildings
     where territory_id = v_terr
       and building_type in ('strategic_factory', 'tank_factory')
       and coalesce(status, 'completed') = 'completed'
  ) then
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

  insert into public.map_tanks (session_id, owner_id, hex_x, hex_y)
  values (v_sid, v_pid, p_hex_x, p_hex_y);

  return jsonb_build_object('ok', true);
end;
$$;

-- A-13: Перемещение танка по своим территориям
create or replace function public.move_tank(
  p_tank_id   uuid,
  p_to_x      int,
  p_to_y      int,
  p_player_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pid uuid := public._resolve_player(p_player_id);
  v_sid uuid;
begin
  select game_session_id into v_sid from public.players where id = v_pid;
  if public._is_session_finished(v_sid) then
    return jsonb_build_object('ok', false, 'reason', 'game_finished');
  end if;

  if not exists (
    select 1 from public.territories
     where x = p_to_x and y = p_to_y and owner_id = v_pid
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_own_territory');
  end if;

  update public.map_tanks
     set hex_x = p_to_x,
         hex_y = p_to_y
   where id = p_tank_id
     and owner_id = v_pid;

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_owner');
  end if;

  return jsonb_build_object('ok', true);
end;
$$;

-- A-13: Выстрел из танка по соседнему вражескому гексу
create or replace function public.fire_tank(
  p_tank_id   uuid,
  p_target_x  int,
  p_target_y  int,
  p_player_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pid       uuid := public._resolve_player(p_player_id);
  v_sid       uuid;
  v_tank      record;
  v_terr      record;
  v_destroyed int := 0;
begin
  select game_session_id into v_sid from public.players where id = v_pid;
  if public._is_session_finished(v_sid) then
    return jsonb_build_object('ok', false, 'reason', 'game_finished');
  end if;

  select id, hex_x, hex_y into v_tank
    from public.map_tanks
   where id = p_tank_id and owner_id = v_pid
     for update;

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_owner');
  end if;

  if public._hex_dist(v_tank.hex_x, v_tank.hex_y, p_target_x, p_target_y) <> 1 then
    return jsonb_build_object('ok', false, 'reason', 'too_far');
  end if;

  select id, owner_id into v_terr
    from public.territories
   where x = p_target_x and y = p_target_y
     and (session_id = v_sid or session_id is null)
   order by (session_id = v_sid) desc nulls last
   limit 1
     for update;

  if not found or v_terr.owner_id is null or v_terr.owner_id = v_pid then
    return jsonb_build_object('ok', false, 'reason', 'not_enemy');
  end if;

  delete from public.buildings
   where territory_id = v_terr.id
     and owner_id <> v_pid;
  get diagnostics v_destroyed = row_count;

  return jsonb_build_object('ok', true, 'destroyed', v_destroyed);
end;
$$;

-- Обновляем claim_hex_bonus с учётом session_id
create or replace function public.claim_hex_bonus(
  p_x         int,
  p_y         int,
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
  v_hr_id uuid;
  v_res   text;
begin
  select game_session_id into v_sid from public.players where id = v_pid;
  if public._is_session_finished(v_sid) then
    return jsonb_build_object('ok', false, 'reason', 'game_finished');
  end if;

  if not exists (
    select 1 from public.territories
     where x = p_x and y = p_y and owner_id = v_pid
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_owner');
  end if;

  select id into v_hr_id
    from public.hex_resources
   where x = p_x and y = p_y
     and (session_id = v_sid or session_id is null)
     and coalesce(is_claimed, false) = false
   order by (session_id = v_sid) desc nulls last
   limit 1
     for update;

  if v_hr_id is null then
    return jsonb_build_object('ok', false, 'reason', 'no_deposit_or_claimed');
  end if;

  update public.hex_resources
     set is_claimed = true, claimed_by = v_pid
   where id = v_hr_id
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

-- Дипломатия и уведомление через сервер (чтобы закрыть notifications/diplomacy от прямых вставок)
create or replace function public.propose_diplomacy(
  p_to_player uuid,
  p_type      text,
  p_player_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pid  uuid := public._resolve_player(p_player_id);
  v_name text;
begin
  if p_type not in ('alliance', 'trade_war') then
    return jsonb_build_object('ok', false, 'reason', 'invalid_type');
  end if;
  if p_to_player is null or p_to_player = v_pid then
    return jsonb_build_object('ok', false, 'reason', 'invalid_target');
  end if;

  select name into v_name from public.players where id = v_pid;

  insert into public.diplomacy (from_player, to_player, type, status)
  values (v_pid, p_to_player, p_type, 'pending')
  on conflict (from_player, to_player) do update
    set type = excluded.type, status = 'pending';

  insert into public.notifications (player_id, notification_type, title, message, priority)
  values (
    p_to_player,
    'info',
    case when p_type = 'alliance' then '🤝 Предложение союза' else '⚔️ Торговая война!' end,
    case when p_type = 'alliance' then coalesce(v_name, 'Игрок') || ' предлагает союз'
         else coalesce(v_name, 'Игрок') || ' объявил войну!' end,
    case when p_type = 'trade_war' then 'high' else 'medium' end
  );

  return jsonb_build_object('ok', true);
end;
$$;

-- Админская установка/удаление ресурса на гексе
create or replace function public.admin_set_hex_resource(
  p_x          int,
  p_y          int,
  p_type       text default null,
  p_session_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_hr_id uuid;
begin
  if not public.is_admin() then
    raise exception 'Требуются права администратора' using errcode = '42501';
  end if;

  select id into v_hr_id
    from public.hex_resources
   where x = p_x and y = p_y
     and (p_session_id is null or session_id = p_session_id or session_id is null)
   order by (session_id = p_session_id) desc nulls last
   limit 1;

  if p_type is null or trim(p_type) = '' then
    if v_hr_id is not null then
      delete from public.hex_resources where id = v_hr_id;
    end if;
    return jsonb_build_object('ok', true, 'deleted', true);
  end if;

  if v_hr_id is not null then
    update public.hex_resources
       set resource_type = p_type
     where id = v_hr_id;
  else
    insert into public.hex_resources (session_id, x, y, resource_type, bonus_percent, is_claimed, claimed_by)
    values (p_session_id, p_x, p_y, p_type, 15, false, null);
  end if;

  return jsonb_build_object('ok', true, 'resource_type', p_type);
end;
$$;


-- ════════════════════════════════════════════════════════════
--  6. ЛОББИ И КОМНАТЫ: «НАЙТИ ИЛИ СОЗДАТЬ» (A-16, A-18)
-- ════════════════════════════════════════════════════════════

create or replace function public.create_game_room(
  p_name  text,
  p_color text default '#ef4444',
  p_gov   text default 'republic'
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := auth.uid();
  v_chars constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_code  text;
  v_sess  public.game_sessions;
  v_pl    public.players;
  v_try   int := 0;
  i       int;
begin
  if v_uid is null then
    raise exception 'Требуется вход в аккаунт' using errcode = '42501';
  end if;
  if nullif(trim(p_name), '') is null then
    return jsonb_build_object('ok', false, 'reason', 'empty_name');
  end if;

  perform set_config('nexus.trusted', 'on', true);

  loop
    v_try := v_try + 1;
    v_code := '';
    for i in 1..6 loop
      v_code := v_code || substr(v_chars, 1 + floor(random() * length(v_chars))::int, 1);
    end loop;
    begin
      insert into public.game_sessions (code, status)
      values (v_code, 'lobby')
      returning * into v_sess;
      exit;
    exception when unique_violation then
      if v_try >= 10 then raise; end if;
    end;
  end loop;

  insert into public.players (
    name, color, government_type, game_session_id, owner_user_id,
    is_active, money, bricks_reserve, steel_reserve, energy_reserve,
    population, stability, avatar, is_admin
  ) values (
    left(trim(p_name), 20),
    coalesce(nullif(trim(p_color), ''), '#ef4444'),
    coalesce(nullif(trim(p_gov), ''), 'republic'),
    v_sess.id, v_uid,
    true, 15000, 800, 600, 600,
    10, 100, '🏛️', false
  )
  returning * into v_pl;

  update public.game_sessions
     set host_id = v_pl.id
   where id = v_sess.id
  returning * into v_sess;

  return jsonb_build_object(
    'ok', true,
    'session', to_jsonb(v_sess),
    'player',  to_jsonb(v_pl)
  );
end;
$$;

create or replace function public.join_game_room(
  p_code  text,
  p_name  text,
  p_color text default '#ef4444',
  p_gov   text default 'republic'
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := auth.uid();
  v_code  text := upper(trim(coalesce(p_code, '')));
  v_name  text := left(trim(coalesce(p_name, '')), 20);
  v_sess  public.game_sessions;
  v_pl    public.players;
  v_cnt   int;
begin
  if v_uid is null then
    raise exception 'Требуется вход в аккаунт' using errcode = '42501';
  end if;
  if v_code = '' then
    return jsonb_build_object('ok', false, 'reason', 'empty_code');
  end if;
  if v_name = '' then
    return jsonb_build_object('ok', false, 'reason', 'empty_name');
  end if;

  select * into v_sess
    from public.game_sessions
   where code = v_code
     for update;

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  perform set_config('nexus.trusted', 'on', true);

  -- 1. «Найти или создать»: если у этого аккаунта УЖЕ есть игрок в этой комнате — возвращаем его!
  select * into v_pl
    from public.players
   where game_session_id = v_sess.id
     and owner_user_id   = v_uid
   limit 1;

  if found then
    return jsonb_build_object(
      'ok', true,
      'rejoined', true,
      'session', to_jsonb(v_sess),
      'player',  to_jsonb(v_pl)
    );
  end if;

  -- 2. Если есть бесхозный игрок с таким же именем (старое сохранение) — привязываем его
  update public.players
     set owner_user_id = v_uid
   where id = (
     select id from public.players
      where game_session_id = v_sess.id
        and owner_user_id is null
        and lower(trim(name)) = lower(v_name)
      limit 1
   )
  returning * into v_pl;

  if found then
    return jsonb_build_object(
      'ok', true,
      'rejoined', true,
      'session', to_jsonb(v_sess),
      'player',  to_jsonb(v_pl)
    );
  end if;

  -- 3. Создание нового участника: проверяем статус и лимит комнаты
  if v_sess.status = 'finished' then
    return jsonb_build_object('ok', false, 'reason', 'finished');
  end if;

  select count(*) into v_cnt from public.players where game_session_id = v_sess.id;
  if v_cnt >= 4 then
    return jsonb_build_object('ok', false, 'reason', 'room_full');
  end if;

  insert into public.players (
    name, color, government_type, game_session_id, owner_user_id,
    is_active, money, bricks_reserve, steel_reserve, energy_reserve,
    population, stability, avatar, is_admin
  ) values (
    v_name,
    coalesce(nullif(trim(p_color), ''), '#ef4444'),
    coalesce(nullif(trim(p_gov), ''), 'republic'),
    v_sess.id, v_uid,
    true, 15000, 800, 600, 600,
    10, 100, '🏛️', false
  )
  returning * into v_pl;

  if v_sess.host_id is null then
    update public.game_sessions set host_id = v_pl.id where id = v_sess.id returning * into v_sess;
  end if;

  return jsonb_build_object(
    'ok', true,
    'rejoined', false,
    'session', to_jsonb(v_sess),
    'player',  to_jsonb(v_pl)
  );
end;
$$;

create or replace function public.start_game_session(p_session_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := auth.uid();
  v_sess public.game_sessions;
  v_cnt  int;
begin
  if v_uid is null then
    raise exception 'Требуется вход в аккаунт' using errcode = '42501';
  end if;

  select * into v_sess from public.game_sessions where id = p_session_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  if not exists (
    select 1 from public.players
     where id = v_sess.host_id
       and owner_user_id = v_uid
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_host');
  end if;

  if v_sess.status <> 'lobby' then
    return jsonb_build_object('ok', true, 'already_started', true);
  end if;

  select count(*) into v_cnt from public.players where game_session_id = p_session_id;
  if v_cnt < 2 then
    return jsonb_build_object('ok', false, 'reason', 'need_players', 'count', v_cnt);
  end if;

  update public.game_sessions
     set status = 'active',
         started_at = now()
   where id = p_session_id;

  return jsonb_build_object('ok', true);
end;
$$;


-- ════════════════════════════════════════════════════════════
--  7. БИРЖА АКЦИЙ, ВАЛЮТЫ И СЫРЬЁ — SERVER RPC (A-20)
-- ════════════════════════════════════════════════════════════

-- Вход по паролю в отдельный биржевой профиль (привязывает owner_user_id к текущему auth.uid())
create or replace function public.market_login_profile(
  p_username      text,
  p_password_hash text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_pr  record;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'reason', 'not_authenticated');
  end if;

  select id, password_hash into v_pr
    from public.profiles
   where lower(trim(username)) = lower(trim(coalesce(p_username, '')))
   limit 1;

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  if v_pr.password_hash is null or v_pr.password_hash = '' then
    return jsonb_build_object('ok', false, 'reason', 'no_password');
  end if;

  if v_pr.password_hash <> p_password_hash then
    return jsonb_build_object('ok', false, 'reason', 'bad_password');
  end if;

  perform set_config('nexus.trusted', 'on', true);
  update public.profiles set owner_user_id = v_uid where id = v_pr.id;

  return jsonb_build_object('ok', true, 'profile_id', v_pr.id);
end;
$$;

-- IPO: выпуск новой акции (сначала атомарное списание цены, затем создание)
create or replace function public.market_create_stock(
  p_name         text,
  p_price        numeric,
  p_type         text    default 'tech',
  p_with_div     boolean default false,
  p_div_pct      numeric default 0,
  p_div_rounds   int     default null,
  p_div_infinite boolean default false,
  p_actor_id     uuid    default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor    uuid := public._resolve_market_actor(p_actor_id);
  v_name     text := upper(trim(coalesce(p_name, '')));
  v_price    numeric := round(coalesce(p_price, 0), 2);
  v_pct      numeric := least(25, greatest(0, coalesce(p_div_pct, 0)));
  v_stock_id uuid;
  v_uname    text;
begin
  if length(v_name) < 1 or length(v_name) > 24 then
    return jsonb_build_object('ok', false, 'reason', 'bad_name');
  end if;
  if v_price <= 0 or v_price > 10000000 then
    return jsonb_build_object('ok', false, 'reason', 'bad_price');
  end if;

  if not public._take_balance(v_actor, v_price) then
    return jsonb_build_object('ok', false, 'reason', 'no_funds', 'need', v_price);
  end if;

  insert into public.stocks (
    name, price, base_price, type, dividends, dividend_percent,
    dividend_rounds, dividend_infinite, owner_id
  ) values (
    v_name, v_price, v_price, coalesce(p_type, 'tech'),
    case when p_with_div then 1 else 0 end,
    case when p_with_div then v_pct else 0 end,
    case when p_with_div and not coalesce(p_div_infinite, false) then p_div_rounds else null end,
    case when p_with_div then coalesce(p_div_infinite, false) else false end,
    v_actor
  )
  returning id into v_stock_id;

  if p_with_div then
    insert into public.dividend_rounds (stock_id, last_round, is_paused)
    values (v_stock_id, 0, false)
    on conflict (stock_id) do nothing;
  end if;

  select coalesce(
    (select name from public.players where id = v_actor),
    (select username from public.profiles where id = v_actor),
    'Игрок'
  ) into v_uname;

  insert into public.notifications (player_id, notification_type, title, message, priority)
  select id, 'info', '🔥 IPO!', v_uname || ' выпустил "' || v_name || '" по $' || v_price, 'medium'
    from public.profiles;

  return jsonb_build_object('ok', true, 'stock_id', v_stock_id);
end;
$$;

-- Покупка акций (единичное списание с покупателя, комиссия 2%, зачисление продавцу)
create or replace function public.market_buy_stock(
  p_stock_id     uuid,
  p_qty          int,
  p_pay_currency text default 'USD',
  p_actor_id     uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor     uuid := public._resolve_market_actor(p_actor_id);
  v_stock     record;
  v_cur       record;
  v_total_usd numeric;
  v_fee       numeric;
  v_to_seller numeric;
  v_need_cur  numeric;
  v_rows      int;
  v_uname     text;
begin
  if p_qty is null or p_qty < 1 or p_qty > 1000000 then
    return jsonb_build_object('ok', false, 'reason', 'bad_qty');
  end if;

  select id, name, price, owner_id, dividend_percent
    into v_stock
    from public.stocks
   where id = p_stock_id
     for update;

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if v_stock.owner_id = v_actor then
    return jsonb_build_object('ok', false, 'reason', 'own_stock');
  end if;

  v_total_usd := round(coalesce(v_stock.price, 0) * p_qty, 2);
  if v_total_usd < 0.01 then
    return jsonb_build_object('ok', false, 'reason', 'too_small');
  end if;

  v_fee       := round(v_total_usd * 0.02, 2);
  v_to_seller := greatest(0, round(v_total_usd - v_fee, 2));

  if coalesce(nullif(upper(trim(p_pay_currency)), ''), 'USD') = 'USD' then
    if not public._take_balance(v_actor, v_total_usd) then
      return jsonb_build_object('ok', false, 'reason', 'no_funds', 'need', v_total_usd);
    end if;
  else
    select id, current_rate into v_cur
      from public.custom_currencies
     where ticker = upper(trim(p_pay_currency))
       and coalesce(is_active, true) = true
     limit 1;

    if not found or coalesce(v_cur.current_rate, 0) <= 0 then
      return jsonb_build_object('ok', false, 'reason', 'currency_not_found');
    end if;

    v_need_cur := round((v_total_usd / v_cur.current_rate)::numeric, 4);
    update public.currency_holdings
       set amount = round((amount - v_need_cur)::numeric, 4)
     where user_id = v_actor
       and currency_id = v_cur.id
       and coalesce(amount, 0) >= v_need_cur;
    get diagnostics v_rows = row_count;
    if v_rows = 0 then
      return jsonb_build_object('ok', false, 'reason', 'no_currency_funds', 'need', v_need_cur);
    end if;
  end if;

  if v_stock.owner_id is not null and v_to_seller > 0 then
    perform public._give_balance(v_stock.owner_id, v_to_seller);
  end if;

  insert into public.user_stocks (user_id, stock_id, quantity, buy_price)
  values (v_actor, v_stock.id, p_qty, v_stock.price)
  on conflict (user_id, stock_id)
  do update set quantity = coalesce(public.user_stocks.quantity, 0) + excluded.quantity;

  insert into public.stock_transactions (
    user_id, stock_id, quantity, price_per_share, total_amount, transaction_type
  ) values (
    v_actor, v_stock.id, p_qty, v_stock.price, v_total_usd, 'buy'
  );

  if v_stock.owner_id is not null and v_stock.owner_id <> v_actor then
    select coalesce(
      (select name from public.players where id = v_actor),
      (select username from public.profiles where id = v_actor),
      'Игрок'
    ) into v_uname;

    insert into public.notifications (player_id, notification_type, title, message, priority)
    values (
      v_stock.owner_id, 'trade', 'Ваши акции купили!',
      v_uname || ' купил ' || p_qty || '×' || v_stock.name || ' за $' || v_total_usd, 'medium'
    );
  end if;

  if coalesce(v_stock.dividend_percent, 0) > 0 then
    insert into public.dividend_rounds (stock_id, last_round, is_paused)
    values (v_stock.id, 0, false)
    on conflict (stock_id) do nothing;
  end if;

  return jsonb_build_object('ok', true, 'total_usd', v_total_usd);
end;
$$;

-- Продажа акций (сначала блокировка и списание позиции, затем выплата с комиссией 2%)
create or replace function public.market_sell_stock(
  p_stock_id uuid,
  p_qty      int,
  p_actor_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor  uuid := public._resolve_market_actor(p_actor_id);
  v_hold   record;
  v_stock  record;
  v_gross  numeric;
  v_payout numeric;
begin
  if p_qty is null or p_qty < 1 then
    return jsonb_build_object('ok', false, 'reason', 'bad_qty');
  end if;

  select id, quantity into v_hold
    from public.user_stocks
   where user_id = v_actor and stock_id = p_stock_id
     for update;

  if not found or coalesce(v_hold.quantity, 0) < p_qty then
    return jsonb_build_object('ok', false, 'reason', 'not_enough_shares');
  end if;

  select id, name, price into v_stock
    from public.stocks
   where id = p_stock_id;

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  if v_hold.quantity = p_qty then
    delete from public.user_stocks where id = v_hold.id;
  else
    update public.user_stocks
       set quantity = v_hold.quantity - p_qty
     where id = v_hold.id;
  end if;

  v_gross  := round(coalesce(v_stock.price, 0) * p_qty, 2);
  v_payout := greatest(0, round(v_gross * 0.98, 2));

  if not public._give_balance(v_actor, v_payout) then
    raise exception 'Не удалось зачислить средства продавцу';
  end if;

  insert into public.stock_transactions (
    user_id, stock_id, quantity, price_per_share, total_amount, transaction_type
  ) values (
    v_actor, v_stock.id, p_qty, v_stock.price, v_payout, 'sell'
  );

  insert into public.notifications (player_id, notification_type, title, message, priority)
  values (
    v_actor, 'trade', '💰 Акции проданы',
    'Продано ' || p_qty || '×' || v_stock.name || ' за $' || v_payout, 'low'
  );

  return jsonb_build_object('ok', true, 'payout', v_payout);
end;
$$;

-- Выпуск собственной валюты
create or replace function public.market_create_currency(
  p_name     text,
  p_ticker   text,
  p_emoji    text    default '🪙',
  p_supply   int     default 1000,
  p_rate     numeric default 1,
  p_actor_id uuid    default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor    uuid := public._resolve_market_actor(p_actor_id);
  v_name     text := left(trim(coalesce(p_name, '')), 32);
  v_ticker   text := upper(regexp_replace(trim(coalesce(p_ticker, '')), '[^A-Za-z0-9]', '', 'g'));
  v_cost_usd numeric;
  v_cur_id   uuid;
begin
  if v_name = '' or length(v_ticker) < 2 or length(v_ticker) > 6 or v_ticker = 'USD' then
    return jsonb_build_object('ok', false, 'reason', 'bad_params');
  end if;
  if p_supply is null or p_supply < 1 or p_supply > 1000000000 then
    return jsonb_build_object('ok', false, 'reason', 'bad_supply');
  end if;
  if p_rate is null or p_rate <= 0 or p_rate > 1000000 then
    return jsonb_build_object('ok', false, 'reason', 'bad_rate');
  end if;

  if exists (
    select 1 from public.custom_currencies
     where owner_id = v_actor and coalesce(is_active, true) = true
  ) then
    return jsonb_build_object('ok', false, 'reason', 'already_exists');
  end if;

  if exists (
    select 1 from public.custom_currencies
     where upper(ticker) = v_ticker and coalesce(is_active, true) = true
  ) then
    return jsonb_build_object('ok', false, 'reason', 'ticker_taken');
  end if;

  v_cost_usd := round((p_supply::numeric * p_rate), 2);
  if v_cost_usd < 0.01 then
    return jsonb_build_object('ok', false, 'reason', 'bad_rate');
  end if;

  if not public._take_balance(v_actor, v_cost_usd) then
    return jsonb_build_object('ok', false, 'reason', 'no_funds', 'need', v_cost_usd);
  end if;

  insert into public.custom_currencies (
    name, ticker, emoji, total_supply, current_rate, owner_id, is_active
  ) values (
    v_name, v_ticker, coalesce(nullif(trim(p_emoji), ''), '🪙'),
    p_supply, p_rate, v_actor, true
  )
  returning id into v_cur_id;

  insert into public.currency_holdings (user_id, currency_id, amount)
  values (v_actor, v_cur_id, p_supply)
  on conflict (user_id, currency_id)
  do update set amount = coalesce(public.currency_holdings.amount, 0) + excluded.amount;

  insert into public.notifications (player_id, notification_type, title, message, priority)
  values (
    v_actor, 'info', '🪙 Валюта выпущена!',
    'Выпущено ' || p_supply || ' ' || v_ticker || ' на $' || v_cost_usd, 'low'
  );

  return jsonb_build_object('ok', true, 'currency_id', v_cur_id, 'cost_usd', v_cost_usd);
end;
$$;

-- Покупка кастомной валюты за USD (без двойного списания, со списанием у эмитента при наличии)
create or replace function public.market_buy_currency(
  p_currency_id uuid,
  p_amount      numeric,
  p_actor_id    uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor     uuid := public._resolve_market_actor(p_actor_id);
  v_cur       record;
  v_cost      numeric;
  v_to_owner  numeric;
  v_new_rate  numeric;
  v_owner_amt numeric;
begin
  if p_amount is null or p_amount <= 0 or p_amount > 1000000000 then
    return jsonb_build_object('ok', false, 'reason', 'bad_amount');
  end if;

  select * into v_cur
    from public.custom_currencies
   where id = p_currency_id
     and coalesce(is_active, true) = true
     for update;

  if not found or coalesce(v_cur.current_rate, 0) <= 0 then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if v_cur.owner_id = v_actor then
    return jsonb_build_object('ok', false, 'reason', 'own_currency');
  end if;

  -- Если у эмитента есть резерв валюты — проверяем, что он покрывает покупку
  if v_cur.owner_id is not null then
    select amount into v_owner_amt
      from public.currency_holdings
     where user_id = v_cur.owner_id and currency_id = v_cur.id
       for update;
    if found then
      if coalesce(v_owner_amt, 0) < p_amount then
        return jsonb_build_object('ok', false, 'reason', 'insufficient_supply', 'available', coalesce(v_owner_amt, 0));
      end if;
    end if;
  end if;

  v_cost := round(p_amount * v_cur.current_rate, 2);
  if v_cost < 0.01 then
    return jsonb_build_object('ok', false, 'reason', 'too_small');
  end if;

  if not public._take_balance(v_actor, v_cost) then
    return jsonb_build_object('ok', false, 'reason', 'no_funds', 'need', v_cost);
  end if;

  if v_cur.owner_id is not null then
    update public.currency_holdings
       set amount = greatest(0, round((amount - p_amount)::numeric, 4))
     where user_id = v_cur.owner_id and currency_id = v_cur.id;

    v_to_owner := round(v_cost * 0.98, 2);
    if v_to_owner > 0 then
      perform public._give_balance(v_cur.owner_id, v_to_owner);
    end if;
  end if;

  insert into public.currency_holdings (user_id, currency_id, amount)
  values (v_actor, v_cur.id, round(p_amount::numeric, 4))
  on conflict (user_id, currency_id)
  do update set amount = round((coalesce(public.currency_holdings.amount, 0) + excluded.amount)::numeric, 4);

  insert into public.currency_transactions (
    from_user_id, to_user_id, currency_id, amount, rate_at_time, usd_equivalent, tx_type
  ) values (
    v_cur.owner_id, v_actor, v_cur.id, p_amount, v_cur.current_rate, v_cost, 'buy'
  );

  if coalesce(v_cur.total_supply, 0) > 0 then
    v_new_rate := round((v_cur.current_rate * (1 + least(0.25, (p_amount / v_cur.total_supply) * 0.5)))::numeric, 4);
    update public.custom_currencies set current_rate = greatest(0.0001, v_new_rate) where id = v_cur.id;
  end if;

  return jsonb_build_object('ok', true, 'cost_usd', v_cost);
end;
$$;

-- Обмен валют в обменнике (запрет from = to, комиссия 1%, атомарный своп)
create or replace function public.market_convert_currency(
  p_from     text,
  p_to       text,
  p_amount   numeric,
  p_actor_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor    uuid := public._resolve_market_actor(p_actor_id);
  v_from     text := upper(trim(coalesce(p_from, '')));
  v_to       text := upper(trim(coalesce(p_to, '')));
  v_from_cur record;
  v_to_cur   record;
  v_usd      numeric;
  v_out      numeric;
  v_rows     int;
begin
  if p_amount is null or p_amount <= 0 then
    return jsonb_build_object('ok', false, 'reason', 'bad_amount');
  end if;
  if v_from = '' or v_to = '' or v_from = v_to then
    return jsonb_build_object('ok', false, 'reason', 'same_currency');
  end if;

  if v_from = 'USD' then
    v_usd := round(p_amount, 2);
    if v_usd < 0.01 then
      return jsonb_build_object('ok', false, 'reason', 'too_small');
    end if;
    if not public._take_balance(v_actor, v_usd) then
      return jsonb_build_object('ok', false, 'reason', 'no_funds');
    end if;
  else
    select id, current_rate into v_from_cur
      from public.custom_currencies
     where upper(ticker) = v_from and coalesce(is_active, true) = true
     limit 1;
    if not found or coalesce(v_from_cur.current_rate, 0) <= 0 then
      return jsonb_build_object('ok', false, 'reason', 'currency_not_found');
    end if;

    update public.currency_holdings
       set amount = round((amount - p_amount)::numeric, 4)
     where user_id = v_actor
       and currency_id = v_from_cur.id
       and coalesce(amount, 0) >= p_amount;
    get diagnostics v_rows = row_count;
    if v_rows = 0 then
      return jsonb_build_object('ok', false, 'reason', 'no_funds');
    end if;
    v_usd := round(p_amount * v_from_cur.current_rate, 4);
  end if;

  -- Спред 1% против бесконечного арбитража туда-обратно
  v_usd := v_usd * 0.99;

  if v_to = 'USD' then
    v_out := round(v_usd, 2);
    if not public._give_balance(v_actor, v_out) then
      raise exception 'Ошибка зачисления USD';
    end if;
  else
    select id, current_rate into v_to_cur
      from public.custom_currencies
     where upper(ticker) = v_to and coalesce(is_active, true) = true
     limit 1;
    if not found or coalesce(v_to_cur.current_rate, 0) <= 0 then
      raise exception 'Целевая валюта не найдена';
    end if;

    v_out := round((v_usd / v_to_cur.current_rate)::numeric, 4);
    if v_out <= 0 then
      raise exception 'Сумма после конвертации слишком мала';
    end if;

    insert into public.currency_holdings (user_id, currency_id, amount)
    values (v_actor, v_to_cur.id, v_out)
    on conflict (user_id, currency_id)
    do update set amount = round((coalesce(public.currency_holdings.amount, 0) + excluded.amount)::numeric, 4);
  end if;

  insert into public.currency_transactions (
    from_user_id, to_user_id, currency_id, amount, rate_at_time, usd_equivalent, tx_type
  ) values (
    v_actor, v_actor, coalesce(v_from_cur.id, v_to_cur.id),
    p_amount, coalesce(v_from_cur.current_rate, 1), round(v_usd, 2), 'convert'
  );

  return jsonb_build_object('ok', true, 'received', v_out);
end;
$$;

-- Покупка / продажа сырья (атомарно, со спредом 1% против мгновенного арбитража)
create or replace function public.commodity_trade(
  p_commodity_id text,
  p_side         text,
  p_qty          numeric,
  p_pay_currency text default 'USD',
  p_actor_id     uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor    uuid := public._resolve_market_actor(p_actor_id);
  v_cur_row  record;
  v_hold     record;
  v_pay_cur  record;
  v_price    numeric;
  v_gross    numeric;
  v_total    numeric;
  v_need_cur numeric;
  v_imp      numeric;
  v_new_p    numeric;
  v_new_q    numeric;
  v_new_avg  numeric;
  v_rows     int;
begin
  if p_side not in ('buy', 'sell') then
    return jsonb_build_object('ok', false, 'reason', 'bad_side');
  end if;
  if p_qty is null or p_qty <= 0 or p_qty > 100000000 then
    return jsonb_build_object('ok', false, 'reason', 'bad_qty');
  end if;

  select * into v_cur_row
    from public.commodity_current_prices
   where commodity_id = p_commodity_id
     for update;

  if not found or coalesce(v_cur_row.price, 0) <= 0 then
    return jsonb_build_object('ok', false, 'reason', 'commodity_not_found');
  end if;

  v_price := v_cur_row.price;
  v_gross := round(v_price * p_qty, 2);
  if v_gross < 0.01 then
    return jsonb_build_object('ok', false, 'reason', 'too_small');
  end if;

  -- Максимальный сдвиг цены 3%, комиссия 2% в каждую сторону => покупка+продажа никогда не даёт прибыль из воздуха
  v_imp := least(0.03, (p_qty / 10000.0) * 0.02);

  if p_side = 'buy' then
    v_total := round(v_gross * 1.02, 2);

    if coalesce(nullif(upper(trim(p_pay_currency)), ''), 'USD') = 'USD' then
      if not public._take_balance(v_actor, v_total) then
        return jsonb_build_object('ok', false, 'reason', 'no_funds', 'need', v_total);
      end if;
    else
      select id, current_rate into v_pay_cur
        from public.custom_currencies
       where upper(ticker) = upper(trim(p_pay_currency))
         and coalesce(is_active, true) = true
       limit 1;
      if not found or coalesce(v_pay_cur.current_rate, 0) <= 0 then
        return jsonb_build_object('ok', false, 'reason', 'currency_not_found');
      end if;

      v_need_cur := round((v_total / v_pay_cur.current_rate)::numeric, 4);
      update public.currency_holdings
         set amount = round((amount - v_need_cur)::numeric, 4)
       where user_id = v_actor
         and currency_id = v_pay_cur.id
         and coalesce(amount, 0) >= v_need_cur;
      get diagnostics v_rows = row_count;
      if v_rows = 0 then
        return jsonb_build_object('ok', false, 'reason', 'no_currency_funds', 'need', v_need_cur);
      end if;
    end if;

    select id, quantity, avg_buy_price into v_hold
      from public.commodity_holdings
     where user_id = v_actor and commodity_id = p_commodity_id
       for update;

    if found then
      v_new_q   := round((coalesce(v_hold.quantity, 0) + p_qty)::numeric, 4);
      v_new_avg := round((((coalesce(v_hold.avg_buy_price, 0) * coalesce(v_hold.quantity, 0)) + v_total) / v_new_q)::numeric, 2);
      update public.commodity_holdings
         set quantity = v_new_q, avg_buy_price = v_new_avg, updated_at = now()
       where id = v_hold.id;
    else
      insert into public.commodity_holdings (user_id, commodity_id, quantity, avg_buy_price, updated_at)
      values (v_actor, p_commodity_id, round(p_qty::numeric, 4), v_price, now());
    end if;

    v_new_p := round((v_price * (1 + v_imp))::numeric, 3);
    update public.commodity_current_prices
       set price      = v_new_p,
           high_24h   = greatest(coalesce(high_24h, v_price), v_new_p),
           updated_at = now()
     where commodity_id = p_commodity_id;

    insert into public.commodity_prices (commodity_id, price, change_percent)
    values (p_commodity_id, v_new_p, round(v_imp * 100, 2));

    insert into public.commodity_transactions (
      user_id, commodity_id, transaction_type, quantity, price_per_unit, total_amount, price_impact
    ) values (
      v_actor, p_commodity_id, 'buy', p_qty, v_price, v_total, round(v_imp * 100, 2)
    );

    return jsonb_build_object('ok', true, 'total', v_total, 'new_price', v_new_p);
  else
    select id, quantity into v_hold
      from public.commodity_holdings
     where user_id = v_actor and commodity_id = p_commodity_id
       for update;

    if not found or coalesce(v_hold.quantity, 0) < p_qty then
      return jsonb_build_object('ok', false, 'reason', 'not_enough_commodity');
    end if;

    v_new_q := round((v_hold.quantity - p_qty)::numeric, 4);
    if v_new_q <= 0 then
      delete from public.commodity_holdings where id = v_hold.id;
    else
      update public.commodity_holdings
         set quantity = v_new_q, updated_at = now()
       where id = v_hold.id;
    end if;

    v_total := greatest(0.01, round(v_gross * 0.98, 2));
    if not public._give_balance(v_actor, v_total) then
      raise exception 'Не удалось начислить средства за продажу сырья';
    end if;

    v_new_p := greatest(round((v_price * 0.05)::numeric, 3), round((v_price * (1 - v_imp))::numeric, 3));
    update public.commodity_current_prices
       set price      = v_new_p,
           low_24h    = least(coalesce(nullif(low_24h, 0), v_price), v_new_p),
           updated_at = now()
     where commodity_id = p_commodity_id;

    insert into public.commodity_prices (commodity_id, price, change_percent)
    values (p_commodity_id, v_new_p, -round(v_imp * 100, 2));

    insert into public.commodity_transactions (
      user_id, commodity_id, transaction_type, quantity, price_per_unit, total_amount, price_impact
    ) values (
      v_actor, p_commodity_id, 'sell', p_qty, v_price, v_total, -round(v_imp * 100, 2)
    );

    return jsonb_build_object('ok', true, 'total', v_total, 'new_price', v_new_p);
  end if;
end;
$$;

-- Серверный тик рыночных цен (сырьё + акции + валюты) с блокировкой try_lock
create or replace function public.run_market_ticks()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_did_comm   boolean := false;
  v_did_stocks boolean := false;
  v_did_curs   boolean := false;
  r            record;
  v_base       numeric;
  v_old        numeric;
  v_next       numeric;
  v_pct        numeric;
  v_delta      numeric;
begin
  -- 1) Сырьё (раз в 25 с)
  if public.try_lock('market_prices', 25) then
    v_did_comm := true;
    for r in select * from public.commodity_current_prices loop
      v_old := coalesce(r.price, 100);
      v_base := case r.commodity_id
        when 'gold' then 2100 when 'silver' then 28 when 'platinum' then 1050
        when 'palladium' then 1400 when 'copper' then 9200 when 'aluminium' then 2450
        when 'nickel' then 16800 when 'zinc' then 2800 when 'oil' then 82
        when 'gas' then 3.2 when 'coal' then 135 when 'uranium' then 95
        when 'lithium' then 14500 when 'wheat' then 5.8 when 'corn' then 4.3
        when 'soybean' then 11.4 when 'coffee' then 2.4 when 'sugar' then 0.22
        when 'cotton' then 0.78 when 'lumber' then 520 when 'steel' then 780
        when 'cement' then 120 when 'rubber' then 1650 when 'cobalt' then 33000
        when 'titanium' then 9800 when 'diamond' then 5400 else v_old end;

      v_next := v_old * (1 + ((v_base - v_old) / greatest(v_base, 0.01)) * 0.15 + (random() * 2 - 1) * 0.035);
      v_next := greatest(v_base * 0.25, least(v_base * 4, v_next));
      v_next := round(v_next::numeric, 3);
      v_pct  := round(((v_next - v_old) / greatest(v_old, 0.0001) * 100)::numeric, 2);

      update public.commodity_current_prices
         set price      = v_next,
             change_24h = v_pct,
             high_24h   = greatest(coalesce(r.high_24h, v_old), v_next),
             low_24h    = least(coalesce(nullif(r.low_24h, 0), v_old), v_next),
             updated_at = now()
       where commodity_id = r.commodity_id;

      insert into public.commodity_prices (commodity_id, price, change_percent)
      values (r.commodity_id, v_next, v_pct);
    end loop;

    -- Компактная очистка старой истории в SQL (без передачи 1000 id в URL)
    delete from public.commodity_prices
     where id in (
       select id from public.commodity_prices
        order by created_at desc
        offset 2500
     );
  end if;

  -- 2) Акции (раз в 25 с)
  if public.try_lock('stock_prices', 25) then
    v_did_stocks := true;
    for r in select id, price, base_price from public.stocks loop
      v_old   := greatest(1, coalesce(r.price, 100));
      v_delta := (random() * 2 - 1) * (v_old * 0.15) * random();
      v_next  := greatest(1, round((v_old + v_delta)::numeric, 2));
      v_pct   := round(((v_next - v_old) / v_old * 100)::numeric, 2);

      update public.stocks set price = v_next where id = r.id;
      insert into public.stock_price_history (stock_id, price, change_percent)
      values (r.id, v_next, v_pct);
    end loop;

    delete from public.stock_price_history
     where id in (
       select id from public.stock_price_history
        order by created_at desc
        offset 2500
     );
  end if;

  -- 3) Пользовательские валюты (раз в 55 с)
  if public.try_lock('currency_prices', 55) then
    v_did_curs := true;
    for r in select id, current_rate from public.custom_currencies where coalesce(is_active, true) = true loop
      v_old   := greatest(0.0001, coalesce(r.current_rate, 1));
      v_delta := (random() * 2 - 1) * v_old * 0.02 * random();
      v_next  := greatest(0.0001, round((v_old + v_delta)::numeric, 5));
      update public.custom_currencies set current_rate = v_next where id = r.id;
    end loop;
  end if;

  return jsonb_build_object(
    'ok', true,
    'commodities', v_did_comm,
    'stocks', v_did_stocks,
    'currencies', v_did_curs
  );
end;
$$;

create or replace function public.mark_my_notifications_read(p_actor_id uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := public._resolve_market_actor(p_actor_id);
begin
  update public.notifications
     set is_read = true
   where player_id = v_actor
     and coalesce(is_read, false) = false;
  return jsonb_build_object('ok', true);
end;
$$;


-- ════════════════════════════════════════════════════════════
--  8. ЗАКРЫТИЕ ПРЯМОЙ ЗАПИСИ В ТАБЛИЦЫ ЧЕРЕЗ RLS (A-13, A-20)
--  Оставляем клиенту ТОЛЬКО чтение (SELECT); все изменения идут
--  исключительно через проверенные SECURITY DEFINER RPC выше.
-- ════════════════════════════════════════════════════════════
do $$
declare
  t text;
  pol record;
  readonly_tables text[] := array[
    -- Карта (A-13)
    'territories', 'buildings', 'map_tanks', 'hex_resources', 'map_terrain', 'diplomacy',
    -- Биржа, валюты, сырьё и уведомления (A-20)
    'stocks', 'stock_price_history', 'user_stocks', 'stock_transactions',
    'dividend_rounds', 'dividend_payouts',
    'custom_currencies', 'currency_holdings', 'currency_transactions',
    'commodity_holdings', 'commodity_prices', 'commodity_current_prices',
    'commodity_transactions', 'notifications',
    -- Комнаты (создание и старт — через create_game_room / start_game_session / admin_*)
    'game_sessions'
  ];
begin
  foreach t in array readonly_tables loop
    if exists (
      select 1 from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relname = t
    ) then
      execute format('alter table public.%I enable row level security', t);

      for pol in
        select policyname from pg_policies
         where schemaname = 'public' and tablename = t
      loop
        execute format('drop policy if exists %I on public.%I', pol.policyname, t);
      end loop;

      execute format(
        'create policy %I on public.%I for select to anon, authenticated using (true)',
        t || '_select_only', t
      );

      execute format('revoke insert, update, delete on public.%I from anon, authenticated', t);
      execute format('grant select on public.%I to anon, authenticated', t);
    end if;
  end loop;
end $$;


-- ════════════════════════════════════════════════════════════
--  9. ПРАВА НА ФУНКЦИИ
-- ════════════════════════════════════════════════════════════
revoke execute on function public._resolve_player(uuid)                from public, anon, authenticated;
revoke execute on function public._resolve_market_actor(uuid)          from public, anon, authenticated;
revoke execute on function public._hex_dist(int,int,int,int)           from public, anon, authenticated;
revoke execute on function public._is_session_finished(uuid)           from public, anon, authenticated;
revoke execute on function public._recalc_territory_stability(uuid)    from public, anon, authenticated;
revoke execute on function public._take_balance(uuid,numeric)          from public, anon, authenticated;
revoke execute on function public._give_balance(uuid,numeric)          from public, anon, authenticated;
revoke execute on function public._get_balance(uuid)                   from public, anon, authenticated;
revoke execute on function public.run_economy_tick(uuid)               from public, anon, authenticated;

grant execute on function public.current_player_id()                                         to authenticated;
grant execute on function public.current_profile_id()                                        to authenticated;
grant execute on function public.current_session_id()                                        to authenticated;
grant execute on function public.run_my_economy_tick(uuid)                                   to authenticated;

grant execute on function public.claim_territory(int,int,boolean,numeric,uuid)               to authenticated;
grant execute on function public.build_structures(uuid,int,int,text,int,uuid)                to authenticated;
grant execute on function public.upgrade_building(uuid,uuid)                                 to authenticated;
grant execute on function public.capture_territory(int,int,uuid)                             to authenticated;
grant execute on function public.demolish_building(uuid,uuid)                                to authenticated;
grant execute on function public.fire_rocket(int,int,int,int,uuid)                           to authenticated;
grant execute on function public.place_tank(int,int,uuid)                                    to authenticated;
grant execute on function public.move_tank(uuid,int,int,uuid)                                to authenticated;
grant execute on function public.fire_tank(uuid,int,int,uuid)                                to authenticated;
grant execute on function public.claim_hex_bonus(int,int,uuid)                               to authenticated;
grant execute on function public.propose_diplomacy(uuid,text,uuid)                           to authenticated;
grant execute on function public.admin_set_hex_resource(int,int,text,uuid)                   to authenticated;

grant execute on function public.create_game_room(text,text,text)                            to authenticated;
grant execute on function public.join_game_room(text,text,text,text)                         to authenticated;
grant execute on function public.start_game_session(uuid)                                    to authenticated;

grant execute on function public.market_login_profile(text,text)                             to authenticated;
grant execute on function public.market_create_stock(text,numeric,text,boolean,numeric,int,boolean,uuid) to authenticated;
grant execute on function public.market_buy_stock(uuid,int,text,uuid)                        to authenticated;
grant execute on function public.market_sell_stock(uuid,int,uuid)                            to authenticated;
grant execute on function public.market_create_currency(text,text,text,int,numeric,uuid)     to authenticated;
grant execute on function public.market_buy_currency(uuid,numeric,uuid)                      to authenticated;
grant execute on function public.market_convert_currency(text,text,numeric,uuid)             to authenticated;
grant execute on function public.commodity_trade(text,text,numeric,text,uuid)                to authenticated;
grant execute on function public.run_market_ticks()                                          to authenticated;
grant execute on function public.mark_my_notifications_read(uuid)                            to authenticated;

notify pgrst, 'reload schema';


-- ════════════════════════════════════════════════════════════
--  10. ПРОВЕРКА
-- ════════════════════════════════════════════════════════════
select
  (select count(*) from pg_proc
    where pronamespace = 'public'::regnamespace
      and proname in (
        'upgrade_building','capture_territory','demolish_building',
        'fire_rocket','move_tank','fire_tank','create_game_room',
        'join_game_room','start_game_session','market_create_stock',
        'market_buy_stock','market_sell_stock','market_create_currency',
        'market_buy_currency','market_convert_currency','commodity_trade',
        'run_market_ticks'
      )) as "новых P0-функций (нужно 17)",
  (select count(*) from pg_policies
    where schemaname = 'public'
      and tablename in ('territories','buildings','map_tanks','stocks','user_stocks',
                        'custom_currencies','currency_holdings','commodity_holdings',
                        'commodity_current_prices','notifications')
      and cmd <> 'SELECT') as "открытых политик записи (нужно 0)";
