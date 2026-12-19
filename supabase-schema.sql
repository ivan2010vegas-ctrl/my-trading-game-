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
--  СХЕМА БАЗЫ ДАННЫХ ДЛЯ ИГРЫ "NEXUS" (my-trading-game)
--  Создаёт все таблицы, которые использует код игры.
--  Выполнять в Supabase -> SQL Editor -> New query -> Run
-- ============================================================

-- ── Сессии игры (комнаты) ──
create table if not exists public.game_sessions (
  id            uuid primary key default gen_random_uuid(),
  code          text not null unique,
  status        text not null default 'lobby',   -- lobby | active | finished
  host_id       uuid,
  round_number  int default 0,
  winner_id     uuid,
  started_at    timestamptz,
  ends_at       timestamptz,
  created_at    timestamptz not null default now()
);

-- ── Игровые государства (игроки внутри комнаты) ──
create table if not exists public.players (
  id                    uuid primary key default gen_random_uuid(),
  game_session_id       uuid references public.game_sessions(id) on delete cascade,
  name                  text not null,
  color                 text default '#808080',
  government_type       text default 'republic',
  is_active             boolean default true,
  is_admin              boolean default false,

  -- экономика
  money                 numeric default 15000,
  gdp                   numeric default 0,
  population            numeric default 10,
  stability             numeric default 100,

  -- ресурсы (запасы)
  bricks_reserve        numeric default 800,
  steel_reserve         numeric default 600,
  energy_reserve        numeric default 600,
  bombs_reserve         numeric default 0,
  details_reserve       numeric default 0,
  tax_reserve           numeric default 0,
  rockets_reserve       numeric default 0,
  tanks_reserve         numeric default 0,
  soldiers_reserve      numeric default 0,
  planes_reserve        numeric default 0,
  katyushas_reserve     numeric default 0,

  -- армия
  soldiers              numeric default 0,
  tanks                 numeric default 0,
  planes                numeric default 0,
  rockets               numeric default 0,
  katyushas             numeric default 0,
  army_size             numeric default 0,

  -- прочее
  total_resources       numeric default 0,
  ready_resources       numeric default 0,
  unread_notifications  int default 0,
  stored_bricks         numeric default 0,
  stored_bombs          numeric default 0,
  stored_money          numeric default 0,
  avatar                text default '🏛️',

  created_at            timestamptz not null default now()
);
create index if not exists players_session_idx on public.players(game_session_id);

-- ── Территории (гексы, принадлежащие игрокам) ──
create table if not exists public.territories (
  id                      uuid primary key default gen_random_uuid(),
  x                       int not null,
  y                       int not null,
  owner_id                uuid references public.players(id) on delete cascade,
  base_income             numeric default 100,
  stability               numeric default 0,
  has_capital             boolean default false,
  infrastructure_modifier numeric default 1.0,
  created_at              timestamptz not null default now()
);
create index if not exists territories_owner_idx on public.territories(owner_id);

-- ── Здания на гексах ──
create table if not exists public.buildings (
  id             uuid primary key default gen_random_uuid(),
  territory_id   uuid references public.territories(id) on delete cascade,
  owner_id       uuid references public.players(id) on delete cascade,
  hex_x          int,
  hex_y          int,
  building_type  text,
  level          int default 1,
  status         text default 'completed',   -- completed | building | destroyed
  created_at     timestamptz not null default now()
);

-- ── Природные ресурсы на гексах ──
create table if not exists public.hex_resources (
  id             uuid primary key default gen_random_uuid(),
  x              int not null,
  y              int not null,
  resource_type  text,
  bonus_percent  numeric default 15,
  is_claimed     boolean default false,
  claimed_by     uuid
);

-- ── Рельеф карты ──
create table if not exists public.map_terrain (
  id          uuid primary key default gen_random_uuid(),
  x           int,
  y           int,
  terrain     text,
  seed        int,
  created_at  timestamptz not null default now()
);

-- ── Танки на карте ──
create table if not exists public.map_tanks (
  id         uuid primary key default gen_random_uuid(),
  owner_id   uuid references public.players(id) on delete cascade,
  hex_x      int,
  hex_y      int,
  created_at timestamptz not null default now()
);

-- ── Дипломатия ──
create table if not exists public.diplomacy (
  id           uuid primary key default gen_random_uuid(),
  from_player  uuid references public.players(id) on delete cascade,
  to_player    uuid references public.players(id) on delete cascade,
  type         text,
  status       text default 'pending',   -- pending | accepted | rejected
  created_at   timestamptz not null default now(),
  unique (from_player, to_player)
);

-- ── Журнал событий ──
create table if not exists public.event_log (
  id         uuid primary key default gen_random_uuid(),
  player_id  uuid,
  message    text,
  data       jsonb,
  created_at timestamptz not null default now()
);

-- ── Уведомления ──
create table if not exists public.notifications (
  id                  uuid primary key default gen_random_uuid(),
  player_id           uuid,
  type                text,
  notification_type   text,
  title               text,
  message             text,
  priority            text default 'normal',
  is_read             boolean default false,
  stock_id            uuid,
  created_at          timestamptz not null default now()
);

-- ── Чат ──
create table if not exists public.chat_messages (
  id         uuid primary key default gen_random_uuid(),
  player_id  uuid,
  message    text not null,
  created_at timestamptz not null default now()
);

-- ── Профили (биржевая часть) ──
create table if not exists public.profiles (
  id                  uuid primary key default gen_random_uuid(),
  username            text,
  balance             numeric default 10000,
  avatar              text,
  status              text,
  preferred_currency  text default 'USD',
  created_at          timestamptz not null default now()
);

-- ── Акции ──
create table if not exists public.stocks (
  id                  uuid primary key default gen_random_uuid(),
  name                text not null,
  type                text,
  owner_id            uuid,
  price               numeric default 100,
  base_price          numeric default 100,
  active_modifiers    jsonb default '[]'::jsonb,
  dividend_percent    numeric default 0,
  dividend_rounds     int default 0,
  dividend_infinite   boolean default false,
  dividends           numeric default 0,
  created_at          timestamptz not null default now()
);

create table if not exists public.stock_price_history (
  id              uuid primary key default gen_random_uuid(),
  stock_id        uuid references public.stocks(id) on delete cascade,
  price           numeric,
  change_percent  numeric,
  created_at      timestamptz not null default now()
);

create table if not exists public.user_stocks (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid,
  stock_id    uuid references public.stocks(id) on delete cascade,
  quantity    numeric default 0,
  buy_price   numeric default 0,
  created_at  timestamptz not null default now()
);

create table if not exists public.stock_transactions (
  id                uuid primary key default gen_random_uuid(),
  user_id           uuid,
  stock_id          uuid,
  transaction_type  text,
  quantity          numeric,
  price_per_share   numeric,
  total_amount      numeric,
  created_at        timestamptz not null default now()
);

create table if not exists public.dividend_rounds (
  id            uuid primary key default gen_random_uuid(),
  stock_id      uuid references public.stocks(id) on delete cascade,
  last_round    int default 0,
  last_payout   numeric default 0,
  is_paused     boolean default false,
  pause_reason  text,
  created_at    timestamptz not null default now()
);

create table if not exists public.dividend_payouts (
  id          uuid primary key default gen_random_uuid(),
  stock_id    uuid,
  player_id   uuid,
  amount      numeric,
  created_at  timestamptz not null default now()
);

-- ── Собственные валюты ──
create table if not exists public.custom_currencies (
  id              uuid primary key default gen_random_uuid(),
  owner_id        uuid,
  name            text not null,
  ticker          text not null,
  emoji           text default '🪙',
  description     text,
  total_supply    numeric default 0,
  current_rate    numeric default 1,
  is_active       boolean default true,
  created_at      timestamptz not null default now()
);

create table if not exists public.currency_holdings (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid,
  currency_id  uuid references public.custom_currencies(id) on delete cascade,
  amount       numeric default 0,
  created_at   timestamptz not null default now()
);

create table if not exists public.currency_transactions (
  id              uuid primary key default gen_random_uuid(),
  from_user_id    uuid,
  to_user_id      uuid,
  currency_id     uuid,
  tx_type         text,
  amount          numeric,
  rate_at_time    numeric,
  usd_equivalent  numeric,
  created_at      timestamptz not null default now()
);

-- ── Сырьевые товары (commodities) ──
create table if not exists public.commodity_holdings (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid,
  commodity_id   text not null,
  quantity       numeric default 0,
  avg_buy_price  numeric default 0,
  updated_at     timestamptz default now(),
  created_at     timestamptz not null default now()
);

create table if not exists public.commodity_prices (
  id              uuid primary key default gen_random_uuid(),
  commodity_id    text not null,
  price           numeric not null,
  change_percent  numeric default 0,
  created_at      timestamptz not null default now()
);

create table if not exists public.commodity_current_prices (
  commodity_id  text primary key,
  price         numeric not null,
  change_24h    numeric default 0,
  high_24h      numeric default 0,
  low_24h       numeric default 0,
  updated_at    timestamptz default now()
);

create table if not exists public.commodity_transactions (
  id                uuid primary key default gen_random_uuid(),
  user_id           uuid,
  commodity_id      text,
  transaction_type  text,
  quantity          numeric,
  price_per_unit    numeric,
  total_amount      numeric,
  price_impact      numeric default 0,
  created_at        timestamptz not null default now()
);

-- ============================================================
--  ОТКРЫТЫЙ ДОСТУП (RLS)
--  Игра использует анонимный ключ, поэтому доступ разрешён всем.
--  ВНИМАНИЕ: это подходит для локальной/дружеской игры.
--  Для публичного продакшена нужны строгие политики!
-- ============================================================

do $$
declare t text;
begin
  for t in select unnest(array[
    'game_sessions','players','territories','buildings','hex_resources',
    'map_terrain','map_tanks','diplomacy','event_log','notifications',
    'chat_messages','profiles','stocks','stock_price_history','user_stocks',
    'stock_transactions','dividend_rounds','dividend_payouts',
    'custom_currencies','currency_holdings','currency_transactions',
    'commodity_holdings','commodity_prices','commodity_current_prices',
    'commodity_transactions'
  ])
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "public_all" on public.%I', t);
    execute format(
      'create policy "public_all" on public.%I for all to anon, authenticated using (true) with check (true)', t);
  end loop;
end $$;

-- ============================================================
--  ВКЛЮЧАЕМ REALTIME (чтобы работали живые обновления)
-- ============================================================
do $$
begin
  begin
    alter publication supabase_realtime add table public.game_sessions;
    alter publication supabase_realtime add table public.players;
    alter publication supabase_realtime add table public.territories;
    alter publication supabase_realtime add table public.buildings;
    alter publication supabase_realtime add table public.commodity_current_prices;
    alter publication supabase_realtime add table public.commodity_holdings;
    alter publication supabase_realtime add table public.chat_messages;
  exception when others then null;
  end;
end $$;

-- ============================================================
--  СТАРТОВЫЕ ДАННЫЕ ДЛЯ БИРЖИ
-- ============================================================
insert into public.commodity_current_prices (commodity_id, price, high_24h, low_24h)
values
  ('gold',2100,2100,2100), ('silver',28,28,28), ('platinum',1050,1050,1050),
  ('oil',82,82,82), ('gas',3.2,3.2,3.2), ('copper',9200,9200,9200),
  ('wheat',5.8,5.8,5.8), ('corn',4.3,4.3,4.3), ('coal',135,135,135),
  ('lumber',520,520,520), ('palladium',1400,1400,1400), ('uranium',95,95,95)
on conflict (commodity_id) do nothing;

-- ── Тестовый профиль для биржи (чтобы было чем торговать) ──
insert into public.profiles (username, balance)
select 'Игрок', 100000
where not exists (select 1 from public.profiles);

-- Готово!
