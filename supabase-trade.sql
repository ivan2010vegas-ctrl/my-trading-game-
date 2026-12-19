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
--  ШАГ 4: ТОРГОВЛЯ МЕЖДУ ИГРОКАМИ
--
--  ЗАПУСК: Supabase -> SQL Editor -> после supabase-economy-business.sql
--
--  ЗАЧЕМ ЭТО НУЖНО ПРЯМО СЕЙЧАС:
--  Я изменил экономику так, что малый бизнес требует ДЕТАЛИ.
--  Но детали производит только завод (его строит промышленник).
--  Если предприниматель не может КУПИТЬ детали — его предприятия
--  встанут, и игрок не поймёт почему.
--
--  БЕЗ ТОРГОВЛИ НОВАЯ ЭКОНОМИКА НЕ РАБОТАЕТ.
--
--  ПРИНЦИП: деньги ПЕРЕМЕЩАЮТСЯ между игроками, а не создаются.
--  Комиссия 2% сгорает (сток, как на бирже акций).
--
--  Скрипт безопасный — можно запускать повторно.
-- ============================================================

-- ════════════════════════════════════════════════════════════
--  1. ЛОТЫ НА ПРОДАЖУ
--  Игрок выставляет ресурс: сколько и по какой цене.
--  Ресурс СРАЗУ списывается с продавца и хранится в лоте —
--  так нельзя продать одно и то же дважды.
-- ════════════════════════════════════════════════════════════
create table if not exists public.trade_lots (
  id              uuid primary key default gen_random_uuid(),
  session_id      uuid,                      -- в какой игре выставлен лот
  seller_id       uuid not null,             -- кто продаёт (players.id)
  resource        text not null,             -- bricks | steel | energy | details | bombs
  quantity        numeric not null,          -- сколько осталось в лоте
  price_per_unit  numeric not null,          -- цена за единицу в $
  status          text not null default 'open',  -- open | sold | cancelled
  created_at      timestamptz not null default now(),
  constraint trade_lots_resource_check
    check (resource in ('bricks','steel','energy','details','bombs')),
  constraint trade_lots_qty_check check (quantity >= 0),
  constraint trade_lots_price_check check (price_per_unit > 0)
);
create index if not exists trade_lots_open_idx
  on public.trade_lots (session_id, status, created_at desc);

-- Журнал сделок (для истории и защиты от повторов)
create table if not exists public.trade_deals (
  id          uuid primary key default gen_random_uuid(),
  lot_id      uuid,
  session_id  uuid,
  seller_id   uuid,
  buyer_id    uuid,
  resource    text,
  quantity    numeric,
  price_per_unit numeric,
  total       numeric,
  fee         numeric,
  created_at  timestamptz not null default now()
);
create index if not exists trade_deals_session_idx
  on public.trade_deals (session_id, created_at desc);


-- ════════════════════════════════════════════════════════════
--  2. ВЫСТАВИТЬ ЛОТ
--  Ресурс списывается у продавца СРАЗУ и переходит «в лот».
--  Так невозможно продать одно и то же дважды.
-- ════════════════════════════════════════════════════════════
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
  v_pid uuid := public.current_player_id();
  v_sid uuid := public.current_session_id();
  v_ok  boolean;
begin
  if v_pid is null then
    raise exception 'Игрок не найден для текущего аккаунта';
  end if;
  if p_resource not in ('bricks','steel','energy','details','bombs') then
    raise exception 'Недопустимый ресурс: %', p_resource;
  end if;
  if p_quantity is null or p_quantity <= 0 then
    raise exception 'Количество должно быть больше нуля';
  end if;
  if p_price is null or p_price <= 0 then
    raise exception 'Цена должна быть больше нуля';
  end if;
  if p_price > 10000 then
    raise exception 'Слишком большая цена (максимум 10000)';
  end if;

  -- Атомарно списываем ресурс у продавца
  perform set_config('nexus.trusted', 'on', true);
  v_ok := public.spend_player_resources(
    v_pid,
    0,
    case when p_resource = 'bricks' then p_quantity else 0 end,
    case when p_resource = 'steel'  then p_quantity else 0 end,
    case when p_resource = 'energy' then p_quantity else 0 end,
    0, 0, 0,
    case when p_resource = 'bombs'  then p_quantity else 0 end,
    case when p_resource = 'details' then p_quantity else 0 end
  );

  if not v_ok then
    raise exception 'Недостаточно ресурса для выставления лота';
  end if;

  insert into public.trade_lots (session_id, seller_id, resource, quantity, price_per_unit)
  values (v_sid, v_pid, p_resource, p_quantity, p_price);

  return jsonb_build_object('ok', true, 'resource', p_resource, 'quantity', p_quantity, 'price', p_price);
end;
$$;


-- ════════════════════════════════════════════════════════════
--  3. КУПИТЬ ИЗ ЛОТА
--  Деньги покупателя → продавцу (минус комиссия 2%).
--  Ресурс из лота → покупателю.
--  Комиссия СГОРАЕТ — деньги из системы уходят.
-- ════════════════════════════════════════════════════════════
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
  v_buyer uuid := public.current_player_id();
  v_sid   uuid := public.current_session_id();
  v_lot   public.trade_lots;
  v_total numeric;
  v_fee   numeric;
  v_ok    boolean;
  v_rows  int;
begin
  if v_buyer is null then
    raise exception 'Игрок не найден для текущего аккаунта';
  end if;
  if p_quantity is null or p_quantity <= 0 then
    raise exception 'Количество должно быть больше нуля';
  end if;

  -- Берём лот с блокировкой строки: два покупателя не купят одно и то же
  select * into v_lot from public.trade_lots
   where id = p_lot_id and status = 'open'
   for update;

  if not found then
    raise exception 'Лот не найден или уже продан';
  end if;
  if v_lot.seller_id = v_buyer then
    raise exception 'Нельзя купить свой же лот';
  end if;
  if p_quantity > v_lot.quantity then
    raise exception 'В лоте только % единиц', v_lot.quantity;
  end if;

  v_total := round(p_quantity * v_lot.price_per_unit * 100) / 100;
  v_fee   := round(v_total * 0.02 * 100) / 100;

  -- 1) Списываем деньги у покупателя
  perform set_config('nexus.trusted', 'on', true);
  v_ok := public.spend_player_resources(v_buyer, v_total, 0,0,0,0,0,0,0,0);
  if not v_ok then
    raise exception 'Недостаточно денег: нужно $%', v_total;
  end if;

  -- 2) Начисляем продавцу (минус комиссия)
  perform public._give_balance(v_lot.seller_id, v_total - v_fee);

  -- 3) Отдаём ресурс покупателю
  update public.players set
    bricks_reserve  = case when v_lot.resource='bricks'  then coalesce(bricks_reserve,0)  + p_quantity else bricks_reserve  end,
    steel_reserve   = case when v_lot.resource='steel'   then coalesce(steel_reserve,0)   + p_quantity else steel_reserve   end,
    energy_reserve  = case when v_lot.resource='energy'  then coalesce(energy_reserve,0)  + p_quantity else energy_reserve  end,
    details_reserve = case when v_lot.resource='details' then coalesce(details_reserve,0) + p_quantity else details_reserve end,
    bombs_reserve   = case when v_lot.resource='bombs'   then coalesce(bombs_reserve,0)   + p_quantity else bombs_reserve   end
  where id = v_buyer;

  -- 4) Уменьшаем лот; если пуст — закрываем
  update public.trade_lots set
    quantity = quantity - p_quantity,
    status = case when quantity - p_quantity <= 0 then 'sold' else 'open' end
  where id = p_lot_id;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    -- откатываем: не удалось обновить лот
    raise exception 'Не удалось обновить лот';
  end if;

  -- 5) Записываем сделку
  insert into public.trade_deals
    (lot_id, session_id, seller_id, buyer_id, resource, quantity, price_per_unit, total, fee)
  values
    (p_lot_id, v_sid, v_lot.seller_id, v_buyer, v_lot.resource, p_quantity, v_lot.price_per_unit, v_total, v_fee);

  -- 6) Бухгалтерия: перемещение (масса не меняется) + уничтожение комиссии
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


-- ════════════════════════════════════════════════════════════
--  4. СНЯТЬ ЛОТ (вернуть ресурс продавцу)
-- ════════════════════════════════════════════════════════════
create or replace function public.cancel_lot(p_lot_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pid uuid := public.current_player_id();
  v_lot public.trade_lots;
begin
  if v_pid is null then
    raise exception 'Игрок не найден для текущего аккаунта';
  end if;

  select * into v_lot from public.trade_lots
   where id = p_lot_id and status = 'open' for update;
  if not found then
    raise exception 'Лот не найден или уже продан';
  end if;
  if v_lot.seller_id <> v_pid then
    raise exception 'Это не ваш лот';
  end if;

  -- Возвращаем ресурс продавцу
  perform set_config('nexus.trusted', 'on', true);
  update public.players set
    bricks_reserve  = case when v_lot.resource='bricks'  then coalesce(bricks_reserve,0)  + v_lot.quantity else bricks_reserve  end,
    steel_reserve   = case when v_lot.resource='steel'   then coalesce(steel_reserve,0)   + v_lot.quantity else steel_reserve   end,
    energy_reserve  = case when v_lot.resource='energy'  then coalesce(energy_reserve,0)  + v_lot.quantity else energy_reserve  end,
    details_reserve = case when v_lot.resource='details' then coalesce(details_reserve,0) + v_lot.quantity else details_reserve end,
    bombs_reserve   = case when v_lot.resource='bombs'   then coalesce(bombs_reserve,0)   + v_lot.quantity else bombs_reserve   end
  where id = v_pid;

  update public.trade_lots set quantity = 0, status = 'cancelled' where id = p_lot_id;

  return jsonb_build_object('ok', true, 'returned', v_lot.quantity);
end;
$$;


-- ════════════════════════════════════════════════════════════
--  5. ПРАВА
-- ════════════════════════════════════════════════════════════
alter table public.trade_lots  enable row level security;
alter table public.trade_deals enable row level security;

drop policy if exists "public_all"     on public.trade_lots;
drop policy if exists "trade_lots_read" on public.trade_lots;
drop policy if exists "public_all"     on public.trade_deals;
drop policy if exists "deals_read"     on public.trade_deals;

-- Лоты видны всем вошедшим (нужно для торговли)
create policy "trade_lots_read" on public.trade_lots
  for select to authenticated using (true);

-- Сделки видны всем (история рынка)
create policy "deals_read" on public.trade_deals
  for select to authenticated using (true);

-- Запись — только через серверные функции
revoke insert, update, delete on public.trade_lots  from anon, authenticated;
revoke insert, update, delete on public.trade_deals from anon, authenticated;

revoke execute on function public.create_lot(text,numeric,numeric) from public, anon;
revoke execute on function public.buy_lot(uuid,numeric)            from public, anon;
revoke execute on function public.cancel_lot(uuid)                 from public, anon;
grant  execute on function public.create_lot(text,numeric,numeric) to authenticated;
grant  execute on function public.buy_lot(uuid,numeric)            to authenticated;
grant  execute on function public.cancel_lot(uuid)                 to authenticated;


-- ════════════════════════════════════════════════════════════
--  6. ПРОВЕРКА
-- ════════════════════════════════════════════════════════════
select
  (select count(*) from pg_proc where proname in ('create_lot','buy_lot','cancel_lot')) as "функций торговли (нужно 3)",
  (select count(*) from information_schema.tables
     where table_name in ('trade_lots','trade_deals')) as "таблиц (нужно 2)";

-- ============================================================
--  ЧТО ТЕПЕРЬ МОЖНО:
--   • выставить ресурс на продажу по своей цене
--   • купить ресурс у другого игрока
--   • снять лот и вернуть ресурс
--
--  ЗАЩИТА:
--   • ресурс списывается при выставлении лота (нельзя продать дважды)
--   • при покупке строка лота блокируется (два покупателя не купят одно)
--   • комиссия 2% сгорает — деньги уходят из системы
--   • прямые записи в таблицы запрещены, только через функции
-- ============================================================
