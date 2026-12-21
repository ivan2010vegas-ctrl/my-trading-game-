-- ⛔ E-32: защита от отката точечных исправлений.
-- Если в базе уже применены боты (bot_think) или настраиваемая длительность
-- матча (round_seconds), повторный запуск этого файла вернул бы старые версии
-- функций и молча отключил эти возможности.
do $stale$
begin
  if to_regprocedure('public.bot_think(uuid)') is not null
     or exists (
       select 1 from information_schema.columns
        where table_schema = 'public' and table_name = 'game_sessions'
          and column_name = 'round_seconds'
     ) then
    raise exception 'ФАЙЛ УСТАРЕЛ: в базе уже применены точечные исправления (боты и/или длительность матча). Повторный запуск откатил бы их. Актуальный порядок — SQL-ПОРЯДОК.md'
      using errcode = 'P0001';
  end if;
end
$stale$;

-- ============================================================
--  NEXUS — РАЗДЕЛ B «МИГРАЦИИ И БД» (B-02 … B-14 из AUDIT_TODO.md)
--
--  ЗАПУСК: Supabase -> SQL Editor -> New query -> вставить -> Run.
--  ТРЕБУЕТ: уже выполненный supabase-p0-complete.sql.
--  Скрипт ИДЕМПОТЕНТНЫЙ (можно запускать повторно) и не удаляет игровые
--  данные игроков (удаляются только дубли и скопированная «общая» карта).
--
--  ЧТО ДЕЛАЕТ
--   B-02  реестр применённых миграций (nexus_migrations) + защита: после
--         этого скрипта устаревшие файлы отказываются запускаться повторно
--         (иначе они откатывают защиту). Порядок — в SQL-ПОРЯДОК.md.
--   B-03  per-room уникальность гексов вместо глобальной (x,y)
--   B-04  копирование общей карты в комнаты ПОСЛЕ снятия глобальных индексов,
--         генерация карт для новых комнат (init_session_map + триггер)
--   B-05  run_dividends приведён в соответствие со схемой
--   B-06  try_lock: белый список имён/периодов, закрыт от клиента
--   B-07  триггер защиты game_sessions + RPC end_game_session
--   B-08  players/profiles: клиент может менять только безопасные колонки
--   B-09  хеши паролей вынесены в закрытую таблицу profile_secrets (колонки profiles.
--         password_hash больше нет), пароли хешируются на сервере (bcrypt) + анти-перебор
--   B-10  chat/event_log/notifications/diplomacy: свои данные + изоляция комнат
--   B-11  admin_delete_session чистит всё; admin_end_session идемпотентен
--   B-12  торговый рынок (trade_lots) установлен и исправлен
--   B-13  money_supply закрыт; учёт ресурсов (admin_resource_supply)
--   B-14  place_tank с блокировкой игрока; claim_player удалён
-- ============================================================


-- ════════════════════════════════════════════════════════════
--  0. ПРЕДУСЛОВИЯ И РЕЕСТР МИГРАЦИЙ (B-02)
-- ════════════════════════════════════════════════════════════
do $pre$
begin
  if to_regprocedure('public.upgrade_building(uuid,uuid)') is null then
    raise exception 'Сначала выполните supabase-p0-complete.sql (не найдена upgrade_building).';
  end if;
  if to_regprocedure('public._require_admin()') is null then
    raise exception 'Не найдена _require_admin(): выполните supabase-admin.sql / supabase-p0-complete.sql.';
  end if;
end
$pre$;

create extension if not exists pgcrypto with schema extensions;

create table if not exists public.nexus_migrations (
  name       text primary key,
  applied_at timestamptz not null default now(),
  note       text
);
alter table public.nexus_migrations enable row level security;
revoke all on public.nexus_migrations from anon, authenticated;

insert into public.nexus_migrations (name, note)
values ('p0-complete', 'A-12…A-20: серверные RPC карты и биржи')
on conflict (name) do nothing;


-- ════════════════════════════════════════════════════════════
--  1. ВСПОМОГАТЕЛЬНЫЕ ФУНКЦИИ
-- ════════════════════════════════════════════════════════════
create or replace function public.is_member_of(p_session uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.players
     where game_session_id = p_session
       and owner_user_id = auth.uid()
  );
$$;

-- Все «лица» текущего аккаунта: игроки карты и биржевые профили
create or replace function public._my_actor_ids()
returns uuid[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(id), '{}'::uuid[]) from (
    select id from public.players  where owner_user_id = auth.uid()
    union
    select id from public.profiles where owner_user_id = auth.uid()
  ) s;
$$;

grant execute on function public.is_member_of(uuid)  to authenticated;
grant execute on function public._my_actor_ids()     to authenticated;
revoke execute on function public.is_member_of(uuid) from public, anon;
revoke execute on function public._my_actor_ids()    from public, anon;


-- ════════════════════════════════════════════════════════════
--  2. B-06: try_lock — БЕЛЫЙ СПИСОК
--  Имя и период задаёт СЕРВЕР; клиентский p_seconds игнорируется.
--  Клиенту функция недоступна вообще (её вызывают только серверные RPC).
-- ════════════════════════════════════════════════════════════
create or replace function public.try_lock(p_name text, p_seconds int default 55)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now    timestamptz := now();
  v_period int;
begin
  v_period := case p_name
    when 'market_prices'   then 25
    when 'stock_prices'    then 25
    when 'currency_prices' then 55
    when 'dividends'       then 55
    else null
  end;
  if v_period is null then
    raise exception 'Неизвестная блокировка: %', p_name using errcode = '22023';
  end if;

  insert into public.global_locks (name) values (p_name)
  on conflict (name) do nothing;

  update public.global_locks
     set last_run = v_now, run_count = run_count + 1
   where name = p_name
     and last_run < v_now - make_interval(secs => v_period);

  return found;
end;
$$;

delete from public.global_locks
 where name not in ('market_prices', 'stock_prices', 'currency_prices', 'dividends');

revoke execute on function public.try_lock(text, int) from public, anon, authenticated;


-- ════════════════════════════════════════════════════════════
--  3. B-03 / B-04: КАРТЫ КОМНАТ
--  3.1 генерация карты для новой комнаты (типы ландшафта — те, что рисует клиент)
-- ════════════════════════════════════════════════════════════
create or replace function public.init_session_map(p_session uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_terrain int := 0;
  v_res     int := 0;
  v_x int; v_y int;
  v_kind text;
  v_rand float;
begin
  if p_session is null then
    raise exception 'Не указана комната';
  end if;
  if exists (select 1 from public.map_terrain where session_id = p_session) then
    return jsonb_build_object('ok', true, 'already', true);
  end if;

  for v_x in 0..17 loop
    for v_y in 0..11 loop
      v_rand := random();
      v_kind := case
        when v_rand < 0.12 then 'mountain'
        when v_rand < 0.34 then 'forest'
        else 'plain'
      end;
      insert into public.map_terrain (session_id, x, y, terrain, seed)
      values (p_session, v_x, v_y, v_kind, floor(random() * 1000000)::int);
      v_terrain := v_terrain + 1;

      if v_kind <> 'mountain' and random() < 0.25 then
        v_rand := random();
        insert into public.hex_resources (session_id, x, y, resource_type, bonus_percent, is_claimed)
        values (
          p_session, v_x, v_y,
          case when v_rand < 0.40 then 'bricks' when v_rand < 0.70 then 'steel' else 'energy' end,
          15, false
        );
        v_res := v_res + 1;
      end if;
    end loop;
  end loop;

  return jsonb_build_object('ok', true, 'terrain', v_terrain, 'deposits', v_res);
end;
$$;

create or replace function public.on_session_created()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.init_session_map(new.id);
  return new;
end;
$$;

drop trigger if exists trg_session_map on public.game_sessions;
create trigger trg_session_map
  after insert on public.game_sessions
  for each row execute function public.on_session_created();

revoke execute on function public.init_session_map(uuid) from public, anon, authenticated;
revoke execute on function public.on_session_created()   from public, anon, authenticated;

-- 3.2 session_id проставляется сервером (клиент его не присылает)
create or replace function public.set_territory_session()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.session_id is null then
    select game_session_id into new.session_id from public.players where id = new.owner_id;
  end if;
  return new;
end;
$$;

create or replace function public.set_building_session()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.session_id is null then
    select session_id into new.session_id from public.territories where id = new.territory_id;
  end if;
  if new.session_id is null then
    select game_session_id into new.session_id from public.players where id = new.owner_id;
  end if;
  return new;
end;
$$;

create or replace function public.set_tank_session()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.session_id is null then
    select game_session_id into new.session_id from public.players where id = new.owner_id;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_territory_session on public.territories;
create trigger trg_territory_session
  before insert or update of owner_id on public.territories
  for each row execute function public.set_territory_session();

drop trigger if exists trg_building_session on public.buildings;
create trigger trg_building_session
  before insert on public.buildings
  for each row execute function public.set_building_session();

drop trigger if exists trg_tank_session on public.map_tanks;
create trigger trg_tank_session
  before insert on public.map_tanks
  for each row execute function public.set_tank_session();

revoke execute on function public.set_territory_session() from public, anon, authenticated;
revoke execute on function public.set_building_session()  from public, anon, authenticated;
revoke execute on function public.set_tank_session()      from public, anon, authenticated;

-- 3.3 миграция данных. ПОРЯДОК ВАЖЕН (B-04): сначала снимаем глобальные
--     уникальные (x,y), и только потом копируем общую карту в комнаты.
do $map$
declare
  r record;
  v_copy_sessions uuid[] := '{}';
  v_copied int := 0;
  v_generated int := 0;
begin
  perform set_config('nexus.trusted', 'on', true);

  -- (a) глобальные UNIQUE-ограничения по (x,y)
  for r in
    select c.conrelid::regclass::text as tbl, c.conname as nm
      from pg_constraint c
     where c.contype = 'u'
       and c.conrelid in ('public.territories'::regclass,
                          'public.map_terrain'::regclass,
                          'public.hex_resources'::regclass)
       and (select array_agg(a.attname::text order by a.attname::text)
              from unnest(c.conkey) k
              join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k)
           = array['x','y']
  loop
    execute format('alter table %s drop constraint %I', r.tbl, r.nm);
    raise notice 'Снято ограничение %.%', r.tbl, r.nm;
  end loop;

  -- (b) глобальные уникальные ИНДЕКСЫ по (x,y)
  for r in
    select i.relname as nm
      from pg_index x
      join pg_class i on i.oid = x.indexrelid
     where x.indrelid in ('public.territories'::regclass,
                          'public.map_terrain'::regclass,
                          'public.hex_resources'::regclass)
       and x.indisunique and not x.indisprimary
       and x.indnatts = 2
       and (select array_agg(a.attname::text order by a.attname::text)
              from unnest(x.indkey) k
              join pg_attribute a on a.attrelid = x.indrelid and a.attnum = k)
           = array['x','y']
       and not exists (select 1 from pg_constraint c where c.conindid = x.indexrelid)
  loop
    execute format('drop index if exists public.%I', r.nm);
    raise notice 'Удалён индекс %', r.nm;
  end loop;

  -- (c) дубли внутри одной комнаты (перед созданием новых уникальных индексов)
  delete from public.territories
   where ctid in (select ctid from (
     select ctid, row_number() over (partition by session_id, x, y
                                     order by created_at asc nulls last, id asc) as rn
       from public.territories) q where rn > 1);

  delete from public.map_terrain
   where ctid in (select ctid from (
     select ctid, row_number() over (partition by session_id, x, y
                                     order by created_at asc nulls last, id asc) as rn
       from public.map_terrain) q where rn > 1);

  delete from public.hex_resources
   where ctid in (select ctid from (
     select ctid, row_number() over (partition by session_id, x, y order by id asc) as rn
       from public.hex_resources) q where rn > 1);

  -- (d) ландшафт: копия общей карты в каждую комнату без карты, иначе генерация
  for r in
    select gs.id from public.game_sessions gs
     where not exists (select 1 from public.map_terrain mt where mt.session_id = gs.id)
  loop
    if exists (select 1 from public.map_terrain where session_id is null) then
      insert into public.map_terrain (session_id, x, y, terrain, seed)
      select r.id, x, y, terrain, seed
        from public.map_terrain where session_id is null;
      v_copy_sessions := v_copy_sessions || r.id;
      v_copied := v_copied + 1;
    else
      perform public.init_session_map(r.id);
      v_generated := v_generated + 1;
    end if;
  end loop;

  -- (e) месторождения для скопированных комнат (с учётом уже полученных бонусов)
  for r in select unnest(v_copy_sessions) as sid loop
    insert into public.hex_resources (session_id, x, y, resource_type, bonus_percent, is_claimed, claimed_by)
    select r.sid, h.x, h.y, h.resource_type, h.bonus_percent,
           coalesce(h.claimed_by in (select p.id from public.players p where p.game_session_id = r.sid), false),
           case when h.claimed_by in (select p.id from public.players p where p.game_session_id = r.sid)
                then h.claimed_by else null end
      from public.hex_resources h
     where h.session_id is null;
  end loop;

  -- (f) общую карту удаляем, только если у КАЖДОЙ комнаты уже есть своя
  if exists (select 1 from public.game_sessions)
     and not exists (select 1 from public.game_sessions gs
                      where not exists (select 1 from public.map_terrain mt where mt.session_id = gs.id)) then
    delete from public.map_terrain   where session_id is null;
    delete from public.hex_resources where session_id is null;
  end if;

  raise notice 'Карты: скопировано в % комнат, сгенерировано для % комнат', v_copied, v_generated;
end
$map$;

-- (g) новые уникальные индексы: гекс уникален ВНУТРИ комнаты; общая (устаревшая) карта — отдельно
create unique index if not exists territories_session_hex_unique
  on public.territories (session_id, x, y) where session_id is not null;
create unique index if not exists territories_legacy_xy_unique
  on public.territories (x, y) where session_id is null;

create unique index if not exists map_terrain_session_xy_unique
  on public.map_terrain (session_id, x, y) where session_id is not null;
create unique index if not exists map_terrain_legacy_xy_unique
  on public.map_terrain (x, y) where session_id is null;

create unique index if not exists hex_resources_session_xy_unique
  on public.hex_resources (session_id, x, y) where session_id is not null;
create unique index if not exists hex_resources_legacy_xy_unique
  on public.hex_resources (x, y) where session_id is null;

create index if not exists buildings_session_hex_idx on public.buildings (session_id, hex_x, hex_y);
create index if not exists map_tanks_session_hex_idx on public.map_tanks (session_id, hex_x, hex_y);


-- ════════════════════════════════════════════════════════════
--  4. B-05: ДИВИДЕНДЫ — СХЕМА И ФУНКЦИЯ
-- ════════════════════════════════════════════════════════════
alter table public.dividend_payouts
  add column if not exists issuer_id     uuid,
  add column if not exists recipient_id  uuid,
  add column if not exists shares_count  numeric,
  add column if not exists price_at_time numeric,
  add column if not exists pct_at_time   numeric,
  add column if not exists status        text,
  add column if not exists payout_round  int;

update public.dividend_payouts
   set recipient_id = player_id
 where recipient_id is null and player_id is not null;

create index if not exists dividend_payouts_issuer_idx
  on public.dividend_payouts (issuer_id, stock_id);

-- last_payout должен быть меткой времени (раньше numeric, а писалось now())
do $div$
declare v_type text;
begin
  select data_type into v_type
    from information_schema.columns
   where table_schema = 'public' and table_name = 'dividend_rounds' and column_name = 'last_payout';
  if v_type in ('numeric', 'integer', 'bigint', 'double precision', 'real') then
    alter table public.dividend_rounds alter column last_payout drop default;
    alter table public.dividend_rounds alter column last_payout type timestamptz using null;
  end if;
end
$div$;

delete from public.dividend_rounds d
 using public.dividend_rounds d2
 where d.stock_id = d2.stock_id and d.ctid > d2.ctid;

create unique index if not exists dividend_rounds_stock_unique
  on public.dividend_rounds (stock_id);

create or replace function public.run_dividends()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  st        record;
  h         record;
  v_last    int;
  v_paused  boolean;
  v_reason  text;
  v_dps     numeric;
  v_need    numeric;
  v_avail   numeric;
  v_pay     numeric;
  v_ratio   numeric;
  v_actual  numeric;
  v_paid    numeric;
  v_holders int := 0;
  v_stocks  int := 0;
begin
  perform set_config('nexus.trusted', 'on', true);

  if not public.try_lock('dividends', 55) then
    return jsonb_build_object('ok', false, 'reason', 'too_soon');
  end if;

  for st in
    select id, name, price, dividend_percent, dividend_rounds, dividend_infinite, owner_id
      from public.stocks
     where coalesce(dividend_percent, 0) > 0
       and owner_id is not null
  loop
    v_stocks := v_stocks + 1;
    v_last := 0; v_paused := false; v_reason := null;

    select coalesce(last_round, 0), coalesce(is_paused, false), pause_reason
      into v_last, v_paused, v_reason
      from public.dividend_rounds where stock_id = st.id;
    -- SELECT INTO без строки обнуляет переменные — возвращаем значения по умолчанию
    v_last   := coalesce(v_last, 0);
    v_paused := coalesce(v_paused, false);

    -- Ручная пауза уважается; пауза «Нет средств» перепроверяется каждый цикл
    if v_paused and coalesce(v_reason, '') <> 'Нет средств' then continue; end if;

    if not coalesce(st.dividend_infinite, false)
       and st.dividend_rounds is not null
       and v_last >= st.dividend_rounds then
      continue;
    end if;

    v_dps := (coalesce(st.price, 0) * coalesce(st.dividend_percent, 0)) / 100;
    if v_dps <= 0 then continue; end if;

    -- Собственные акции эмитента не оплачиваются (он платил бы сам себе)
    select coalesce(sum(v_dps * coalesce(quantity, 0)), 0) into v_need
      from public.user_stocks
     where stock_id = st.id
       and user_id <> st.owner_id
       and coalesce(quantity, 0) > 0;

    if v_need < 0.01 then continue; end if;

    v_avail := public._get_balance(st.owner_id);
    v_pay   := least(v_need, greatest(0, v_avail));

    if v_pay < 0.01 then
      insert into public.dividend_rounds (stock_id, last_round, is_paused, pause_reason)
      values (st.id, v_last, true, 'Нет средств')
      on conflict (stock_id) do update
        set is_paused = true, pause_reason = 'Нет средств';
      continue;
    end if;

    if not public._take_balance(st.owner_id, v_pay) then
      continue;
    end if;

    v_ratio := v_pay / v_need;
    v_paid  := 0;

    for h in
      select user_id, quantity from public.user_stocks
       where stock_id = st.id
         and user_id <> st.owner_id
         and coalesce(quantity, 0) > 0
    loop
      v_actual := floor(v_dps * h.quantity * v_ratio * 100) / 100;
      if v_actual <= 0 then continue; end if;

      if public._give_balance(h.user_id, v_actual) then
        v_paid    := v_paid + v_actual;
        v_holders := v_holders + 1;

        insert into public.dividend_payouts
          (stock_id, player_id, amount, issuer_id, recipient_id, shares_count,
           price_at_time, pct_at_time, status, payout_round)
        values
          (st.id, h.user_id, v_actual, st.owner_id, h.user_id, h.quantity,
           st.price, st.dividend_percent,
           case when v_pay >= v_need then 'paid' else 'partial' end,
           v_last + 1);

        insert into public.notifications (player_id, notification_type, title, message, priority)
        values (h.user_id, 'dividend', '✨ Дивиденды!',
                '+$' || to_char(v_actual, 'FM999999990.00') || ' по ' || st.name, 'low');
      end if;
    end loop;

    -- Остаток (округление / недоступные получатели) возвращаем эмитенту — деньги не исчезают
    if v_pay - v_paid > 0 then
      perform public._give_balance(st.owner_id, round(v_pay - v_paid, 2));
    end if;

    if v_paid > 0 then
      insert into public.money_ledger (session_id, player_id, kind, source, amount)
      values (null, st.owner_id, 'transfer', 'dividends_out', v_paid);
    end if;

    insert into public.dividend_rounds (stock_id, last_round, last_payout, is_paused, pause_reason)
    values (st.id, v_last + 1, now(), false, null)
    on conflict (stock_id) do update
      set last_round   = excluded.last_round,
          last_payout  = excluded.last_payout,
          is_paused    = false,
          pause_reason = null;
  end loop;

  return jsonb_build_object('ok', true, 'stocks', v_stocks, 'payouts', v_holders);
end;
$$;

revoke execute on function public.run_dividends() from public, anon;
grant  execute on function public.run_dividends() to authenticated;


-- ════════════════════════════════════════════════════════════
--  5. B-07: ЗАЩИТА game_sessions + ЗАВЕРШЕНИЕ ИГРЫ ЧЕРЕЗ RPC
-- ════════════════════════════════════════════════════════════
create or replace function public._guard_session_columns()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Серверные функции (nexus.trusted) и служебный доступ без JWT проходят
  if coalesce(current_setting('nexus.trusted', true), '') = 'on' or auth.uid() is null then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;
  raise exception 'Комнатами управляют только серверные функции (create_game_room / start_game_session / end_game_session)'
    using errcode = '42501';
end;
$$;

drop trigger if exists trg_guard_session_columns on public.game_sessions;
create trigger trg_guard_session_columns
  before insert or update or delete on public.game_sessions
  for each row execute function public._guard_session_columns();

revoke execute on function public._guard_session_columns() from public, anon, authenticated;

do $sess$
declare pol record;
begin
  for pol in select policyname from pg_policies
              where schemaname = 'public' and tablename = 'game_sessions'
  loop
    execute format('drop policy if exists %I on public.game_sessions', pol.policyname);
  end loop;
  alter table public.game_sessions enable row level security;
  create policy "game_sessions_select" on public.game_sessions
    for select to anon, authenticated using (true);
  revoke insert, update, delete on public.game_sessions from anon, authenticated;
end
$sess$;

-- Завершение партии: хост или админ; победитель — игрок этой комнаты; повтор безопасен
create or replace function public.end_game_session(
  p_session uuid,
  p_winner  uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := auth.uid();
  v_sess public.game_sessions;
  r      record;
begin
  if v_uid is null then
    raise exception 'Требуется вход в аккаунт' using errcode = '42501';
  end if;

  select * into v_sess from public.game_sessions where id = p_session for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  if not (
       public.is_admin()
    or exists (select 1 from public.players
                where id = v_sess.host_id and owner_user_id = v_uid)
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_host');
  end if;

  if v_sess.status = 'finished' then
    return jsonb_build_object('ok', true, 'already_finished', true);
  end if;
  if v_sess.status <> 'active' then
    return jsonb_build_object('ok', false, 'reason', 'not_active');
  end if;

  if p_winner is not null and not exists (
       select 1 from public.players where id = p_winner and game_session_id = p_session) then
    return jsonb_build_object('ok', false, 'reason', 'bad_winner');
  end if;

  perform set_config('nexus.trusted', 'on', true);

  update public.game_sessions
     set status = 'finished', winner_id = p_winner, ends_at = now()
   where id = p_session;

  for r in select id from public.players where game_session_id = p_session loop
    insert into public.notifications (player_id, notification_type, title, message, priority)
    values (r.id, 'game_end', '🏁 ИГРА ЗАВЕРШЕНА',
            case when p_winner is null then '🤝 Ничья!' else '🏆 Победитель определён!' end, 'high');
  end loop;

  return jsonb_build_object('ok', true);
end;
$$;

revoke execute on function public.end_game_session(uuid, uuid) from public, anon;
grant  execute on function public.end_game_session(uuid, uuid) to authenticated;

-- start_game_session обновляет game_sessions → должна поднимать флаг доверия,
-- иначе триггер защиты (_guard_session_columns) её заблокирует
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

  if not exists (select 1 from public.players
                  where id = v_sess.host_id and owner_user_id = v_uid) then
    return jsonb_build_object('ok', false, 'reason', 'not_host');
  end if;

  if v_sess.status <> 'lobby' then
    return jsonb_build_object('ok', true, 'already_started', true);
  end if;

  select count(*) into v_cnt from public.players where game_session_id = p_session_id;
  if v_cnt < 2 then
    return jsonb_build_object('ok', false, 'reason', 'need_players', 'count', v_cnt);
  end if;

  perform set_config('nexus.trusted', 'on', true);

  update public.game_sessions
     set status = 'active', started_at = now()
   where id = p_session_id;

  return jsonb_build_object('ok', true);
end;
$$;

revoke execute on function public.start_game_session(uuid) from public, anon;
grant  execute on function public.start_game_session(uuid) to authenticated;


-- ════════════════════════════════════════════════════════════
--  6. B-08: players / profiles — КЛИЕНТ МЕНЯЕТ ТОЛЬКО БЕЗОПАСНЫЕ КОЛОНКИ
--  «Белый список»: любая другая (в том числе будущая) колонка защищена.
-- ════════════════════════════════════════════════════════════
create or replace function public.guard_player_columns()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_safe text[] := array['name', 'color', 'avatar'];
begin
  if coalesce(current_setting('nexus.trusted', true), '') = 'on' or auth.uid() is null then
    return new;
  end if;

  if tg_op = 'INSERT' then
    raise exception 'Игрока можно создать только через create_game_room / join_game_room'
      using errcode = '42501';
  end if;

  if (to_jsonb(new) - v_safe) is distinct from (to_jsonb(old) - v_safe) then
    raise exception 'Игровые параметры меняются только через игровые действия'
      using errcode = '42501';
  end if;

  if char_length(trim(coalesce(new.name, ''))) not between 1 and 20 then
    raise exception 'Имя должно быть от 1 до 20 символов' using errcode = '22023';
  end if;
  if coalesce(new.color, '') !~ '^#[0-9a-fA-F]{6}$' then
    raise exception 'Недопустимый цвет' using errcode = '22023';
  end if;
  if char_length(coalesce(new.avatar, '')) > 16 then
    raise exception 'Слишком длинный аватар' using errcode = '22023';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_guard_player_columns on public.players;
create trigger trg_guard_player_columns
  before insert or update on public.players
  for each row execute function public.guard_player_columns();

create or replace function public.guard_profile_columns()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_safe text[] := array['avatar', 'status', 'preferred_currency'];
begin
  if coalesce(current_setting('nexus.trusted', true), '') = 'on' or auth.uid() is null then
    return new;
  end if;

  if tg_op = 'INSERT' then
    raise exception 'Профиль создаётся через market_register_profile'
      using errcode = '42501';
  end if;

  if (to_jsonb(new) - v_safe) is distinct from (to_jsonb(old) - v_safe) then
    raise exception 'Баланс, имя, пароль и владелец меняются только серверными функциями'
      using errcode = '42501';
  end if;

  if char_length(coalesce(new.avatar, '')) > 16
     or char_length(coalesce(new.status, '')) > 80 then
    raise exception 'Слишком длинное значение' using errcode = '22023';
  end if;
  if coalesce(new.preferred_currency, 'USD') !~ '^[A-Za-z0-9]{2,8}$' then
    raise exception 'Недопустимая валюта' using errcode = '22023';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_guard_profile_columns on public.profiles;
create trigger trg_guard_profile_columns
  before insert or update on public.profiles
  for each row execute function public.guard_profile_columns();

revoke execute on function public.guard_player_columns()  from public, anon, authenticated;
revoke execute on function public.guard_profile_columns() from public, anon, authenticated;

-- Дополнительно — права на уровне колонок (второй рубеж защиты)
drop policy if exists "players_insert_own"  on public.players;
drop policy if exists "profiles_insert_own" on public.profiles;

revoke insert, update on public.players  from anon, authenticated;
revoke insert, update on public.profiles from anon, authenticated;
revoke delete on public.profiles from anon, authenticated;
grant update (name, color, avatar)                    on public.players  to authenticated;
grant update (avatar, status, preferred_currency)     on public.profiles to authenticated;


-- ════════════════════════════════════════════════════════════
--  7. B-09: ПАРОЛИ — ХЕШ СКРЫТ ОТ КЛИЕНТА, ПРОВЕРКА И ХЕШИРОВАНИЕ НА СЕРВЕРЕ
-- ════════════════════════════════════════════════════════════

-- уникальные логины (без учёта регистра); дубли переименовываем
update public.profiles p
   set username = p.username || '_' || substr(p.id::text, 1, 4)
 where p.id in (
   select id from (
     select id, row_number() over (partition by lower(trim(username)) order by created_at asc nulls last, id asc) rn
       from public.profiles where username is not null
   ) q where rn > 1
 );

create unique index if not exists profiles_username_unique
  on public.profiles (lower(username)) where username is not null;

-- Хеши паролей живут в ОТДЕЛЬНОЙ закрытой таблице. Права на колонки не годятся:
-- Realtime (а биржа подписана на profiles) их не учитывает и мог бы отдать хеш.
create table if not exists public.profile_secrets (
  profile_id    uuid primary key references public.profiles(id) on delete cascade,
  password_hash text not null,
  updated_at    timestamptz not null default now()
);
alter table public.profile_secrets enable row level security;
revoke all on public.profile_secrets from public, anon, authenticated;

-- перенос существующих хешей и удаление колонки (динамически — скрипт можно запускать повторно)
do $sec$
begin
  if exists (select 1 from information_schema.columns
              where table_schema = 'public' and table_name = 'profiles'
                and column_name = 'password_hash') then
    execute $q$
      insert into public.profile_secrets (profile_id, password_hash)
      select id, password_hash from public.profiles
       where password_hash is not null and password_hash <> ''
      on conflict (profile_id) do nothing
    $q$;
    alter table public.profiles drop column password_hash;
  end if;
end
$sec$;

-- таблица профилей снова читается целиком (секретов в ней больше нет)
revoke select on public.profiles from anon;
grant  select on public.profiles to authenticated;

-- Анти-перебор: 5 неудач → блок на 60 секунд
create table if not exists public.market_login_attempts (
  key       text primary key,
  fails     int not null default 0,
  last_fail timestamptz not null default now()
);
alter table public.market_login_attempts enable row level security;
revoke all on public.market_login_attempts from anon, authenticated;

drop function if exists public.market_login_profile(text, text);

create or replace function public.market_login_profile(
  p_username text,
  p_password text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := auth.uid();
  v_key  text := lower(trim(coalesce(p_username, '')));
  v_pr   record;
  v_att  record;
  v_ok   boolean := false;
  v_found boolean := false;
  v_hash text;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'reason', 'not_authenticated');
  end if;
  if v_key = '' or coalesce(p_password, '') = '' then
    return jsonb_build_object('ok', false, 'reason', 'bad_params');
  end if;

  select fails, last_fail into v_att from public.market_login_attempts where key = v_key;
  if found and v_att.fails >= 5 and v_att.last_fail > now() - interval '60 seconds' then
    return jsonb_build_object(
      'ok', false, 'reason', 'locked',
      'retry_in', ceil(extract(epoch from (v_att.last_fail + interval '60 seconds' - now())))
    );
  end if;

  select id into v_pr
    from public.profiles
   where lower(trim(username)) = v_key
   limit 1;
  v_found := found;

  if v_found then
    select password_hash into v_hash from public.profile_secrets where profile_id = v_pr.id;
    if v_hash is null or v_hash = '' then
      return jsonb_build_object('ok', false, 'reason', 'no_password');
    end if;

    if v_hash like '$2%' then
      v_ok := v_hash = extensions.crypt(p_password, v_hash);
    else
      -- старый формат (SHA-256 с клиента): принимаем и сразу обновляем до bcrypt
      v_ok := v_hash =
              encode(extensions.digest(p_password || '::nexus-trade', 'sha256'), 'hex');
    end if;
  end if;

  if not v_ok then
    insert into public.market_login_attempts (key, fails, last_fail)
    values (v_key, 1, now())
    on conflict (key) do update
      set fails = case when public.market_login_attempts.last_fail < now() - interval '10 minutes'
                       then 1 else public.market_login_attempts.fails + 1 end,
          last_fail = now();
    return jsonb_build_object('ok', false, 'reason', case when v_found then 'bad_password' else 'not_found' end);
  end if;

  perform set_config('nexus.trusted', 'on', true);

  update public.profiles set owner_user_id = v_uid where id = v_pr.id;

  -- старый хеш → bcrypt
  if v_hash not like '$2%' then
    update public.profile_secrets
       set password_hash = extensions.crypt(p_password, extensions.gen_salt('bf')),
           updated_at = now()
     where profile_id = v_pr.id;
  end if;

  delete from public.market_login_attempts where key = v_key;
  return jsonb_build_object('ok', true, 'profile_id', v_pr.id);
end;
$$;

create or replace function public.market_register_profile(
  p_username text,
  p_password text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := auth.uid();
  v_name text := trim(coalesce(p_username, ''));
  v_id   uuid;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'reason', 'not_authenticated');
  end if;
  if char_length(v_name) < 2 or char_length(v_name) > 24 then
    return jsonb_build_object('ok', false, 'reason', 'bad_username');
  end if;
  if char_length(coalesce(p_password, '')) < 4 or char_length(p_password) > 72 then
    return jsonb_build_object('ok', false, 'reason', 'bad_password');
  end if;
  if exists (select 1 from public.profiles where lower(trim(username)) = lower(v_name)) then
    return jsonb_build_object('ok', false, 'reason', 'taken');
  end if;

  perform set_config('nexus.trusted', 'on', true);

  insert into public.profiles (username, balance, avatar, owner_user_id)
  values (v_name, 10000, '🏛️', v_uid)
  returning id into v_id;

  insert into public.profile_secrets (profile_id, password_hash)
  values (v_id, extensions.crypt(p_password, extensions.gen_salt('bf')));

  return jsonb_build_object('ok', true, 'profile_id', v_id);
exception
  when unique_violation then
    return jsonb_build_object('ok', false, 'reason', 'taken');
end;
$$;

-- Биржевой профиль для государства с карты (id профиля = id игрока)
create or replace function public.market_register_map_profile(p_player_id uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pid  uuid := public._resolve_player(p_player_id);
  v_uid  uuid := auth.uid();
  v_pl   record;
  v_name text;
begin
  perform set_config('nexus.trusted', 'on', true);

  if exists (select 1 from public.profiles where id = v_pid) then
    update public.profiles set owner_user_id = v_uid where id = v_pid;
    return jsonb_build_object('ok', true, 'profile_id', v_pid, 'existing', true);
  end if;

  select name, money, avatar into v_pl from public.players where id = v_pid;
  v_name := coalesce(nullif(trim(v_pl.name), ''), 'Игрок');
  if exists (select 1 from public.profiles where lower(trim(username)) = lower(v_name)) then
    v_name := left(v_name, 18) || ' #' || substr(v_pid::text, 1, 4);
  end if;

  insert into public.profiles (id, username, balance, avatar, owner_user_id)
  values (v_pid, v_name, coalesce(v_pl.money, 10000), coalesce(v_pl.avatar, '🏛️'), v_uid);

  return jsonb_build_object('ok', true, 'profile_id', v_pid, 'existing', false);
end;
$$;

revoke execute on function public.market_login_profile(text, text)       from public, anon;
revoke execute on function public.market_register_profile(text, text)    from public, anon;
revoke execute on function public.market_register_map_profile(uuid)      from public, anon;
grant  execute on function public.market_login_profile(text, text)       to authenticated;
grant  execute on function public.market_register_profile(text, text)    to authenticated;
grant  execute on function public.market_register_map_profile(uuid)      to authenticated;


-- ════════════════════════════════════════════════════════════
--  8. B-10: CHAT / EVENT_LOG / NOTIFICATIONS / DIPLOMACY
-- ════════════════════════════════════════════════════════════
alter table public.chat_messages add column if not exists session_id uuid;
create index if not exists chat_messages_session_idx on public.chat_messages (session_id, created_at desc);

update public.chat_messages c
   set session_id = p.game_session_id
  from public.players p
 where c.player_id = p.id and c.session_id is null;

alter table public.event_log
  add column if not exists type  text,
  add column if not exists title text;
create index if not exists event_log_player_idx on public.event_log (player_id, created_at desc);

do $pol$
declare
  t   text;
  pol record;
begin
  foreach t in array array['notifications', 'event_log', 'diplomacy', 'chat_messages'] loop
    for pol in select policyname from pg_policies where schemaname = 'public' and tablename = t loop
      execute format('drop policy if exists %I on public.%I', pol.policyname, t);
    end loop;
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke insert, update, delete on public.%I from anon, authenticated', t);
    execute format('revoke select on public.%I from anon', t);
    execute format('grant select on public.%I to authenticated', t);
  end loop;
end
$pol$;

-- уведомления и события — только свои
create policy "notifications_read_own" on public.notifications
  for select to authenticated
  using (player_id = any (public._my_actor_ids()));

create policy "event_log_read_own" on public.event_log
  for select to authenticated
  using (player_id = any (public._my_actor_ids()));

-- дипломатия — только внутри своей комнаты
create policy "diplomacy_read_room" on public.diplomacy
  for select to authenticated
  using (public.is_member_of(
    (select pl.game_session_id from public.players pl where pl.id = diplomacy.from_player)
  ));

-- чат: сообщения своей комнаты + общий канал (session_id is null) для биржевых аккаунтов
create policy "chat_read_room" on public.chat_messages
  for select to authenticated
  using (session_id is null or public.is_member_of(session_id));

create or replace function public.log_my_event(
  p_type      text,
  p_title     text,
  p_message   text,
  p_data      jsonb default '{}'::jsonb,
  p_player_id uuid  default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pid uuid := public._resolve_player(p_player_id);
begin
  insert into public.event_log (player_id, type, title, message, data)
  values (
    v_pid,
    left(coalesce(p_type, 'info'), 24),
    left(coalesce(p_title, ''), 80),
    left(coalesce(p_message, ''), 300),
    coalesce(p_data, '{}'::jsonb)
  );

  -- журнал не растёт бесконечно: храним 200 последних событий игрока
  delete from public.event_log
   where player_id = v_pid
     and id not in (select id from public.event_log
                     where player_id = v_pid order by created_at desc limit 200);

  return jsonb_build_object('ok', true);
end;
$$;

create or replace function public.send_chat_message(
  p_text     text,
  p_actor_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := public._resolve_market_actor(p_actor_id);
  v_text  text := trim(coalesce(p_text, ''));
  v_sid   uuid;
  v_row   public.chat_messages;
begin
  if char_length(v_text) < 1 or char_length(v_text) > 500 then
    return jsonb_build_object('ok', false, 'reason', 'bad_length');
  end if;

  if exists (select 1 from public.chat_messages
              where player_id = v_actor and created_at > now() - interval '1 second') then
    return jsonb_build_object('ok', false, 'reason', 'too_fast');
  end if;

  select game_session_id into v_sid from public.players where id = v_actor;

  insert into public.chat_messages (player_id, message, session_id)
  values (v_actor, v_text, v_sid)
  returning * into v_row;

  -- редкая уборка старых сообщений
  if random() < 0.02 then
    delete from public.chat_messages where created_at < now() - interval '7 days';
  end if;

  return jsonb_build_object('ok', true, 'message', to_jsonb(v_row));
end;
$$;

revoke execute on function public.log_my_event(text, text, text, jsonb, uuid) from public, anon;
revoke execute on function public.send_chat_message(text, uuid)               from public, anon;
grant  execute on function public.log_my_event(text, text, text, jsonb, uuid) to authenticated;
grant  execute on function public.send_chat_message(text, uuid)               to authenticated;


-- ════════════════════════════════════════════════════════════
--  9. B-12: ТОРГОВЛЯ МЕЖДУ ИГРОКАМИ (trade_lots) — УСТАНОВКА И ИСПРАВЛЕНИЯ
-- ════════════════════════════════════════════════════════════
create table if not exists public.trade_lots (
  id              uuid primary key default gen_random_uuid(),
  session_id      uuid,
  seller_id       uuid not null,
  resource        text not null,
  quantity        numeric not null,
  price_per_unit  numeric not null,
  status          text not null default 'open',
  created_at      timestamptz not null default now(),
  constraint trade_lots_resource_check check (resource in ('bricks','steel','energy','details','bombs')),
  constraint trade_lots_qty_check      check (quantity >= 0),
  constraint trade_lots_price_check    check (price_per_unit > 0)
);
create index if not exists trade_lots_open_idx on public.trade_lots (session_id, status, created_at desc);

create table if not exists public.trade_deals (
  id             uuid primary key default gen_random_uuid(),
  lot_id         uuid,
  session_id     uuid,
  seller_id      uuid,
  buyer_id       uuid,
  resource       text,
  quantity       numeric,
  price_per_unit numeric,
  total          numeric,
  fee            numeric,
  created_at     timestamptz not null default now()
);
create index if not exists trade_deals_session_idx on public.trade_deals (session_id, created_at desc);

create or replace function public.create_lot(
  p_resource text,
  p_quantity numeric,
  p_price    numeric
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pid    uuid := public._resolve_player(null);
  v_sid    uuid;
  v_status text;
  v_qty    numeric := round(coalesce(p_quantity, 0), 2);
  v_price  numeric := round(coalesce(p_price, 0), 2);
  v_open   int;
begin
  select game_session_id into v_sid from public.players where id = v_pid;
  select status into v_status from public.game_sessions where id = v_sid;
  if v_sid is null or coalesce(v_status, '') <> 'active' then
    raise exception 'Торговля доступна только в активной игре';
  end if;

  if p_resource not in ('bricks','steel','energy','details','bombs') then
    raise exception 'Недопустимый ресурс: %', p_resource;
  end if;
  if v_qty < 0.01 then
    raise exception 'Количество должно быть не меньше 0.01';
  end if;
  if v_price < 0.01 then
    raise exception 'Цена должна быть не меньше 0.01';
  end if;
  if v_price > 10000 then
    raise exception 'Слишком большая цена (максимум 10000)';
  end if;

  select count(*) into v_open from public.trade_lots where seller_id = v_pid and status = 'open';
  if v_open >= 20 then
    raise exception 'Не больше 20 открытых лотов одновременно';
  end if;

  perform set_config('nexus.trusted', 'on', true);

  if not public.spend_player_resources(
       v_pid, 0,
       case when p_resource = 'bricks'  then v_qty else 0 end,
       case when p_resource = 'steel'   then v_qty else 0 end,
       case when p_resource = 'energy'  then v_qty else 0 end,
       0, 0, 0,
       case when p_resource = 'bombs'   then v_qty else 0 end,
       case when p_resource = 'details' then v_qty else 0 end
     ) then
    raise exception 'Недостаточно ресурса для выставления лота';
  end if;

  insert into public.trade_lots (session_id, seller_id, resource, quantity, price_per_unit)
  values (v_sid, v_pid, p_resource, v_qty, v_price);

  return jsonb_build_object('ok', true, 'resource', p_resource, 'quantity', v_qty, 'price', v_price);
end;
$$;

create or replace function public.buy_lot(
  p_lot_id   uuid,
  p_quantity numeric
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_buyer  uuid := public._resolve_player(null);
  v_sid    uuid;
  v_status text;
  v_lot    public.trade_lots;
  v_qty    numeric := round(coalesce(p_quantity, 0), 2);
  v_total  numeric;
  v_fee    numeric;
begin
  if v_qty < 0.01 then
    raise exception 'Количество должно быть не меньше 0.01';
  end if;

  select game_session_id into v_sid from public.players where id = v_buyer;
  select status into v_status from public.game_sessions where id = v_sid;
  if coalesce(v_status, '') <> 'active' then
    raise exception 'Торговля доступна только в активной игре';
  end if;

  select * into v_lot from public.trade_lots
   where id = p_lot_id and status = 'open'
   for update;
  if not found then
    raise exception 'Лот не найден или уже продан';
  end if;

  -- B-12: покупать можно только лоты СВОЕЙ комнаты
  if v_lot.session_id is distinct from v_sid then
    raise exception 'Этот лот выставлен в другой игре';
  end if;
  if v_lot.seller_id = v_buyer then
    raise exception 'Нельзя купить свой же лот';
  end if;
  if v_qty > v_lot.quantity then
    raise exception 'В лоте только % единиц', v_lot.quantity;
  end if;

  v_total := round(v_qty * v_lot.price_per_unit, 2);
  if v_total < 0.01 then
    raise exception 'Сумма сделки слишком мала (минимум $0.01)';
  end if;
  v_fee := round(v_total * 0.02, 2);

  perform set_config('nexus.trusted', 'on', true);

  if not public.spend_player_resources(v_buyer, v_total, 0,0,0,0,0,0,0,0) then
    raise exception 'Недостаточно денег: нужно $%', v_total;
  end if;

  -- B-12: результат начисления продавцу ПРОВЕРЯЕТСЯ (иначе деньги бы исчезали)
  if not public._give_balance(v_lot.seller_id, v_total - v_fee) then
    raise exception 'Продавец недоступен — сделка отменена';
  end if;

  update public.players set
    bricks_reserve  = case when v_lot.resource = 'bricks'  then coalesce(bricks_reserve, 0)  + v_qty else bricks_reserve  end,
    steel_reserve   = case when v_lot.resource = 'steel'   then coalesce(steel_reserve, 0)   + v_qty else steel_reserve   end,
    energy_reserve  = case when v_lot.resource = 'energy'  then coalesce(energy_reserve, 0)  + v_qty else energy_reserve  end,
    details_reserve = case when v_lot.resource = 'details' then coalesce(details_reserve, 0) + v_qty else details_reserve end,
    bombs_reserve   = case when v_lot.resource = 'bombs'   then coalesce(bombs_reserve, 0)   + v_qty else bombs_reserve   end
  where id = v_buyer;

  update public.trade_lots set
    quantity = quantity - v_qty,
    status   = case when quantity - v_qty <= 0 then 'sold' else 'open' end
  where id = p_lot_id;

  insert into public.trade_deals
    (lot_id, session_id, seller_id, buyer_id, resource, quantity, price_per_unit, total, fee)
  values
    (p_lot_id, v_sid, v_lot.seller_id, v_buyer, v_lot.resource, v_qty, v_lot.price_per_unit, v_total, v_fee);

  insert into public.money_ledger (session_id, player_id, kind, source, amount)
  values (v_sid, v_buyer, 'transfer', 'trade_buy', v_total);
  if v_fee > 0 then
    insert into public.money_ledger (session_id, player_id, kind, source, amount)
    values (v_sid, v_lot.seller_id, 'sink', 'trade_fee', v_fee);
  end if;

  return jsonb_build_object('ok', true, 'total', v_total, 'fee', v_fee,
                            'seller_received', v_total - v_fee);
end;
$$;

create or replace function public.cancel_lot(p_lot_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pid uuid := public._resolve_player(null);
  v_lot public.trade_lots;
begin
  select * into v_lot from public.trade_lots
   where id = p_lot_id and status = 'open' for update;
  if not found then
    raise exception 'Лот не найден или уже продан';
  end if;
  if v_lot.seller_id <> v_pid then
    raise exception 'Это не ваш лот';
  end if;

  perform set_config('nexus.trusted', 'on', true);

  update public.players set
    bricks_reserve  = case when v_lot.resource = 'bricks'  then coalesce(bricks_reserve, 0)  + v_lot.quantity else bricks_reserve  end,
    steel_reserve   = case when v_lot.resource = 'steel'   then coalesce(steel_reserve, 0)   + v_lot.quantity else steel_reserve   end,
    energy_reserve  = case when v_lot.resource = 'energy'  then coalesce(energy_reserve, 0)  + v_lot.quantity else energy_reserve  end,
    details_reserve = case when v_lot.resource = 'details' then coalesce(details_reserve, 0) + v_lot.quantity else details_reserve end,
    bombs_reserve   = case when v_lot.resource = 'bombs'   then coalesce(bombs_reserve, 0)   + v_lot.quantity else bombs_reserve   end
  where id = v_pid;

  update public.trade_lots set quantity = 0, status = 'cancelled' where id = p_lot_id;

  return jsonb_build_object('ok', true, 'returned', v_lot.quantity);
end;
$$;

alter table public.trade_lots  enable row level security;
alter table public.trade_deals enable row level security;

do $tp$
declare pol record; t text;
begin
  foreach t in array array['trade_lots', 'trade_deals'] loop
    for pol in select policyname from pg_policies where schemaname = 'public' and tablename = t loop
      execute format('drop policy if exists %I on public.%I', pol.policyname, t);
    end loop;
    execute format('revoke all on public.%I from anon', t);
    execute format('revoke insert, update, delete on public.%I from authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format(
      'create policy %I on public.%I for select to authenticated using (session_id is null or public.is_member_of(session_id))',
      t || '_read_room', t);
  end loop;
end
$tp$;

do $rt$
begin
  begin
    alter publication supabase_realtime add table public.trade_lots;
  exception when duplicate_object then null;
           when undefined_object then null;
  end;
end
$rt$;

revoke execute on function public.create_lot(text, numeric, numeric) from public, anon;
revoke execute on function public.buy_lot(uuid, numeric)             from public, anon;
revoke execute on function public.cancel_lot(uuid)                   from public, anon;
grant  execute on function public.create_lot(text, numeric, numeric) to authenticated;
grant  execute on function public.buy_lot(uuid, numeric)             to authenticated;
grant  execute on function public.cancel_lot(uuid)                   to authenticated;


-- ════════════════════════════════════════════════════════════
--  10. B-11: УДАЛЕНИЕ И ЗАВЕРШЕНИЕ СЕССИИ ЧЕРЕЗ АДМИНКУ
-- ════════════════════════════════════════════════════════════
create or replace function public.admin_delete_session(p_session uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_players uuid[];
begin
  perform public._require_admin();

  select coalesce(array_agg(id), '{}') into v_players
    from public.players where game_session_id = p_session;

  delete from public.event_log     where player_id = any (v_players);
  delete from public.notifications where player_id = any (v_players);
  delete from public.diplomacy     where from_player = any (v_players) or to_player = any (v_players);
  delete from public.chat_messages where session_id = p_session;
  delete from public.trade_deals   where session_id = p_session;
  delete from public.trade_lots    where session_id = p_session;
  delete from public.money_ledger  where session_id = p_session;
  delete from public.game_ticks    where session_id = p_session;

  delete from public.map_tanks     where session_id = p_session or owner_id = any (v_players);
  delete from public.buildings     where session_id = p_session or owner_id = any (v_players);
  delete from public.territories   where session_id = p_session or owner_id = any (v_players);
  delete from public.hex_resources where session_id = p_session;
  delete from public.map_terrain   where session_id = p_session;

  delete from public.players       where game_session_id = p_session;
  delete from public.game_sessions where id = p_session;
end;
$$;

create or replace function public.admin_end_session(p_session uuid, p_winner uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status text;
begin
  perform public._require_admin();

  select status into v_status from public.game_sessions where id = p_session for update;
  if not found then
    raise exception 'Сессия не найдена';
  end if;

  -- идемпотентность: повторное нажатие не плодит уведомления и не меняет победителя
  if v_status = 'finished' then
    return;
  end if;

  if p_winner is not null and not exists (
       select 1 from public.players where id = p_winner and game_session_id = p_session) then
    raise exception 'Победитель не состоит в этой комнате';
  end if;

  update public.game_sessions
     set status = 'finished', winner_id = p_winner, ends_at = now()
   where id = p_session;

  insert into public.notifications (player_id, notification_type, title, message, priority)
  select id, 'game_end', '🏁 ИГРА ЗАВЕРШЕНА',
         case when p_winner is null then '🤝 Ничья!' else '🏆 Победитель определён!' end,
         'high'
    from public.players where game_session_id = p_session;
end;
$$;

revoke execute on function public.admin_delete_session(uuid)       from public, anon;
revoke execute on function public.admin_end_session(uuid, uuid)    from public, anon;
grant  execute on function public.admin_delete_session(uuid)       to authenticated;
grant  execute on function public.admin_end_session(uuid, uuid)    to authenticated;


-- ════════════════════════════════════════════════════════════
--  11. B-13: money_supply ЗАКРЫТ; УЧЁТ РЕСУРСОВ
-- ════════════════════════════════════════════════════════════
alter table public.money_ledger add column if not exists unit text not null default 'usd';

drop view if exists public.money_supply;
create view public.money_supply as
select
  session_id,
  unit,
  sum(case when kind = 'faucet' then amount else 0 end)  as created_total,
  sum(case when kind = 'sink'   then amount else 0 end)  as destroyed_total,
  sum(case when kind = 'faucet' then amount
           when kind = 'sink'   then -amount else 0 end) as net_supply
from public.money_ledger
group by session_id, unit;

revoke all on public.money_supply from public, anon, authenticated;

create or replace function public.admin_money_supply(p_session uuid default null)
returns table (
  o_session   uuid,
  o_unit      text,
  o_created   numeric,
  o_destroyed numeric,
  o_net       numeric,
  o_in_hands  numeric
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'Требуются права администратора' using errcode = '42501';
  end if;

  return query
  select l.session_id,
         l.unit,
         coalesce(sum(case when l.kind = 'faucet' then l.amount end), 0),
         coalesce(sum(case when l.kind = 'sink'   then l.amount end), 0),
         coalesce(sum(case when l.kind = 'faucet' then l.amount
                           when l.kind = 'sink'   then -l.amount else 0 end), 0),
         case when l.unit = 'usd'
              then coalesce((select sum(coalesce(p.money, 0)) from public.players p
                              where p.game_session_id = l.session_id), 0)
              else 0 end
    from public.money_ledger l
   where p_session is null or l.session_id = p_session
   group by l.session_id, l.unit;
end;
$$;

-- «Снимок» всех ресурсов на руках у игроков (ledger учитывает только деньги)
create or replace function public.admin_resource_supply(p_session uuid default null)
returns table (
  o_session  uuid,
  o_players  bigint,
  o_money    numeric,
  o_bricks   numeric,
  o_steel    numeric,
  o_energy   numeric,
  o_bombs    numeric,
  o_details  numeric,
  o_tax      numeric,
  o_soldiers numeric,
  o_rockets  numeric,
  o_tanks    numeric,
  o_planes   numeric
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'Требуются права администратора' using errcode = '42501';
  end if;

  return query
  select p.game_session_id,
         count(*),
         coalesce(sum(p.money), 0),
         coalesce(sum(p.bricks_reserve), 0),
         coalesce(sum(p.steel_reserve), 0),
         coalesce(sum(p.energy_reserve), 0),
         coalesce(sum(p.bombs_reserve), 0),
         coalesce(sum(p.details_reserve), 0),
         coalesce(sum(p.tax_reserve), 0),
         coalesce(sum(p.soldiers), 0),
         coalesce(sum(p.rockets), 0),
         coalesce(sum(p.tanks), 0),
         coalesce(sum(p.planes), 0)
    from public.players p
   where p_session is null or p.game_session_id = p_session
   group by p.game_session_id;
end;
$$;

revoke execute on function public.admin_money_supply(uuid)    from public, anon;
revoke execute on function public.admin_resource_supply(uuid) from public, anon;
grant  execute on function public.admin_money_supply(uuid)    to authenticated;
grant  execute on function public.admin_resource_supply(uuid) to authenticated;


-- ════════════════════════════════════════════════════════════
--  12. B-14: place_tank (блокировка игрока против гонки) + claim_player УДАЛЁН
-- ════════════════════════════════════════════════════════════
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
  -- блокируем строку игрока: два параллельных запроса не обойдут лимит 5 танков
  select game_session_id into v_sid from public.players where id = v_pid for update;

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

revoke execute on function public.place_tank(int, int, uuid) from public, anon;
grant  execute on function public.place_tank(int, int, uuid) to authenticated;

-- claim_player позволял любому забрать «бесхозного» игрока — мёртвый код и дыра.
-- Возврат в комнату теперь идёт через join_game_room.
drop function if exists public.claim_player(uuid);


-- ════════════════════════════════════════════════════════════
--  13. B-02: ПОВТОРНАЯ ФИКСАЦИЯ ПРАВ НА ВНУТРЕННИЕ ФУНКЦИИ
--  (после запуска устаревших файлов права могли «вернуться» к PUBLIC)
-- ════════════════════════════════════════════════════════════
do $rev$
declare sig text;
begin
  foreach sig in array array[
    'public.add_player_resources(uuid,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric)',
    'public.spend_player_resources(uuid,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric)',
    'public.add_profile_balance(uuid,numeric)',
    'public.add_balance(uuid,numeric)',
    'public.log_money(uuid,uuid,text,text,numeric)',
    'public.run_economy_tick(uuid)',
    'public.check_building_limit()',
    'public._take_balance(uuid,numeric)',
    'public._give_balance(uuid,numeric)',
    'public._get_balance(uuid)',
    'public._require_admin()'
  ] loop
    if to_regprocedure(sig) is not null then
      execute format('revoke execute on function %s from public, anon, authenticated', sig);
    end if;
  end loop;

  -- add_my_resources — «печатный станок», клиенту недоступна
  for sig in
    select p.oid::regprocedure::text from pg_proc p
     where p.pronamespace = 'public'::regnamespace and p.proname = 'add_my_resources'
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', sig);
  end loop;
end
$rev$;


-- ════════════════════════════════════════════════════════════
--  14. РЕГИСТРАЦИЯ МИГРАЦИИ + ПЕРЕЗАГРУЗКА СХЕМЫ POSTGREST
-- ════════════════════════════════════════════════════════════
insert into public.nexus_migrations (name, note)
values ('b-complete', 'B-02…B-14: миграции и БД')
on conflict (name) do update set applied_at = now();

notify pgrst, 'reload schema';


-- ════════════════════════════════════════════════════════════
--  15. ПРОВЕРКА (все значения должны совпасть с «нужно»)
-- ════════════════════════════════════════════════════════════
select
  (select count(*) from pg_proc
    where pronamespace = 'public'::regnamespace
      and proname in ('try_lock','run_dividends','end_game_session','market_login_profile',
                      'market_register_profile','market_register_map_profile','log_my_event',
                      'send_chat_message','create_lot','buy_lot','cancel_lot',
                      'admin_money_supply','admin_resource_supply','init_session_map'))
                                                                  as "функций (нужно 14)",
  (select count(*) from pg_proc
    where pronamespace = 'public'::regnamespace and proname = 'claim_player')
                                                                  as "claim_player (нужно 0)",
  (select count(*) from pg_index x
     join pg_class i on i.oid = x.indexrelid
    where x.indrelid in ('public.territories'::regclass,'public.map_terrain'::regclass,'public.hex_resources'::regclass)
      and x.indisunique and not x.indisprimary and x.indnatts = 2
      and (select array_agg(a.attname::text order by a.attname::text)
             from unnest(x.indkey) k join pg_attribute a on a.attrelid = x.indrelid and a.attnum = k)
          = array['x','y']
      and x.indpred is null)
                                                                  as "глобальных (x,y) без условия (нужно 0)",
  (select count(*) from public.game_sessions gs
    where not exists (select 1 from public.map_terrain mt where mt.session_id = gs.id))
                                                                  as "комнат без карты (нужно 0)",
  (select count(*) from information_schema.columns
    where table_schema = 'public' and table_name = 'profiles' and column_name = 'password_hash')
                                                                  as "password_hash в profiles (нужно 0)",
  (select count(*) from information_schema.table_privileges
    where table_schema = 'public' and table_name = 'profile_secrets'
      and grantee in ('anon','authenticated','PUBLIC'))
                                                                  as "клиент видит profile_secrets (нужно 0)",
  (select count(*) from pg_policies
    where schemaname = 'public'
      and tablename in ('chat_messages','event_log','notifications','diplomacy','game_sessions',
                        'trade_lots','trade_deals')
      and (cmd <> 'SELECT' or qual = 'true')
      and tablename not in ('game_sessions'))
                                                                  as "открытых политик (нужно 0)";
