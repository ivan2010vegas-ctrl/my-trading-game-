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
--  ПОЛНОЕ ОБНОВЛЕНИЕ БАЗЫ — ЗАПУСТИТЬ ОДИН РАЗ
--
--  КАК: Supabase -> SQL Editor -> New query -> вставить всё -> Run
--
--  Скрипт безопасный, можно запускать повторно.
--  Объединяет три миграции:
--    1. Колонки buildings (из-за них падала постройка)
--    2. Уникальность гекса (защита от гонки двух игроков)
--    3. Атомарные операции (защита от дюпа денег)
--    4. Аккаунты биржи (password_hash)
-- ============================================================


-- ════════════════════════════════════════════════════════════
--  1. КОЛОНКИ ТАБЛИЦЫ buildings
--  Код пишет эти поля, но в базе их не было — постройка падала
--  с ошибкой «Could not find the 'construction_cost' column».
-- ════════════════════════════════════════════════════════════
alter table public.buildings
  add column if not exists construction_cost numeric default 0,
  add column if not exists income_bonus      numeric default 0,
  add column if not exists name              text,
  add column if not exists level             int default 1,
  add column if not exists status            text default 'completed',
  add column if not exists hex_x             int,
  add column if not exists hex_y             int,
  add column if not exists building_type     text,
  add column if not exists territory_id      uuid,
  add column if not exists owner_id          uuid,
  add column if not exists created_at        timestamptz default now();


-- ════════════════════════════════════════════════════════════
--  2. УНИКАЛЬНОСТЬ ГЕКСА
--  Второй игрок не сможет занять уже занятый гекс.
-- ════════════════════════════════════════════════════════════

-- B-03: гекс уникален ВНУТРИ КОМНАТЫ, а не глобально. Раньше скрипт удалял
-- «дубли» (x,y) по всем комнатам сразу — то есть карты всех комнат, кроме одной.
alter table public.territories   add column if not exists session_id uuid;
alter table public.map_terrain   add column if not exists session_id uuid;
alter table public.hex_resources add column if not exists session_id uuid;

-- Дубликаты ищем только внутри одной комнаты (partition по session_id)
delete from public.territories
where ctid in (
  select ctid from (
    select ctid, row_number() over (
      partition by session_id, x, y order by created_at asc nulls last, id asc
    ) as rn
    from public.territories
  ) ranked
  where rn > 1
);

create unique index if not exists territories_session_hex_unique
  on public.territories (session_id, x, y) where session_id is not null;
create unique index if not exists territories_legacy_xy_unique
  on public.territories (x, y) where session_id is null;


-- ════════════════════════════════════════════════════════════
--  3. АТОМАРНЫЕ ОПЕРАЦИИ
--  Раньше код читал баланс, прибавлял и записывал обратно.
--  Если игрок успевал что-то потратить между чтением и записью,
--  его трата ТЕРЯЛАСЬ (или появлялись лишние деньги).
--  Теперь сложение делает сама база — перезаписать невозможно.
-- ════════════════════════════════════════════════════════════

create or replace function public.add_player_resources(
  p_id uuid,
  d_money    numeric default 0,
  d_bricks   numeric default 0,
  d_steel    numeric default 0,
  d_energy   numeric default 0,
  d_bombs    numeric default 0,
  d_details  numeric default 0,
  d_tax      numeric default 0,
  d_pop      numeric default 0,
  d_soldiers numeric default 0,
  d_rockets  numeric default 0,
  d_tanks    numeric default 0
)
returns public.players
language plpgsql
security definer
as $$
declare
  result public.players;
begin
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

-- Списать, только если ресурсов ХВАТАЕТ. Возвращает false, если не хватило.
-- Защищает от ухода в минус и от двойного списания при двойном клике.
create or replace function public.spend_player_resources(
  p_id       uuid,
  d_money    numeric default 0,
  d_bricks   numeric default 0,
  d_steel    numeric default 0,
  d_energy   numeric default 0,
  d_soldiers numeric default 0,
  d_rockets  numeric default 0,
  d_tanks    numeric default 0,
  d_bombs    numeric default 0,
  d_details  numeric default 0
)
returns boolean
language plpgsql
security definer
as $$
declare
  affected int;
begin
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

-- Прибавить баланс биржевому профилю
create or replace function public.add_profile_balance(p_id uuid, delta numeric)
returns numeric
language plpgsql
security definer
as $$
declare
  result numeric;
begin
  update public.profiles
    set balance = greatest(0, coalesce(balance, 0) + delta)
  where id = p_id
  returning balance into result;
  return result;
end;
$$;

-- ── Защита от дублей ресурсов и рельефа на одном гексе ──
-- Сначала убираем уже накопившиеся дубликаты: если двое игроков
-- одновременно зашли на пустую карту, каждый сгенерировал свой
-- набор ресурсов. На одном гексе должен остаться ОДИН ресурс.

-- B-03: только внутри одной комнаты (раньше — по всем комнатам, и карты чужих комнат стирались)
delete from public.hex_resources
where ctid in (
  select ctid from (
    select ctid,
           row_number() over (partition by session_id, x, y order by id asc) as rn
    from public.hex_resources
  ) ranked
  where rn > 1
);

delete from public.map_terrain
where ctid in (
  select ctid from (
    select ctid,
           row_number() over (partition by session_id, x, y order by id asc) as rn
    from public.map_terrain
  ) ranked
  where rn > 1
);

create unique index if not exists hex_resources_session_xy_unique
  on public.hex_resources (session_id, x, y) where session_id is not null;
create unique index if not exists hex_resources_legacy_xy_unique
  on public.hex_resources (x, y) where session_id is null;
create unique index if not exists map_terrain_session_xy_unique
  on public.map_terrain (session_id, x, y) where session_id is not null;
create unique index if not exists map_terrain_legacy_xy_unique
  on public.map_terrain (x, y) where session_id is null;


-- ════════════════════════════════════════════════════════════
--  4. АККАУНТЫ ДЛЯ БИРЖИ
--  Теперь у биржевого профиля может быть свой пароль.
-- ════════════════════════════════════════════════════════════
alter table public.profiles
  add column if not exists password_hash      text,
  add column if not exists created_at         timestamptz default now(),
  add column if not exists status             text,
  add column if not exists avatar             text default '🏛️',
  add column if not exists preferred_currency text default 'USD';

create unique index if not exists profiles_username_unique
  on public.profiles (lower(username))
  where username is not null;


-- ════════════════════════════════════════════════════════════
--  ПРОВЕРКА РЕЗУЛЬТАТА
-- ════════════════════════════════════════════════════════════

-- Функции на месте?
select proname as "созданная функция"
from pg_proc
where proname in ('add_player_resources','spend_player_resources','add_profile_balance')
order by proname;

-- Колонки buildings на месте?
select column_name as "колонки buildings"
from information_schema.columns
where table_schema='public' and table_name='buildings'
  and column_name in ('construction_cost','income_bonus','level','status')
order by column_name;

-- Дубликаты гексов (должно быть пусто)
select session_id, x, y, count(*) as "дубликатов"
from public.territories group by session_id, x, y having count(*) > 1;

-- ============================================================
--  ГОТОВО! После этого перезапустите игру (npm run dev).
-- ============================================================
