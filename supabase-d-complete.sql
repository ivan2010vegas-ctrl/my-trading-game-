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

-- ════════════════════════════════════════════════════════════════════════════
--  NEXUS — ЗАКРЫТИЕ ОСТАТКА РАЗДЕЛА D (D-06, D-09, D-10)
--
--  Применять ПОСЛЕ: supabase-p0-complete.sql → supabase-b-complete.sql → supabase-c-complete.sql.
--  Файл идемпотентен (можно запускать повторно). Повторно переопределяет:
--    market_buy_stock, market_sell_stock, market_buy_currency, market_create_currency,
--    market_convert_currency, run_market_ticks
--
--  ── D-06. Валюта не создаётся из воздуха, акции системе не продаются безгранично ──
--  Валюты (market_buy_currency):
--    • резерв — строго у эмитента (custom_currencies.owner_id); если строки
--      остатка нет — резерв 0 (раньше SELECT INTO без проверки FOUND оставлял
--      переменную NULL → проверка пропускалась и валюта печаталась);
--    • списание с резерва эмитента атомарно (UPDATE ... AND amount >= p_amount);
--    • сумма остатков всех держателей не может превысить номинал total_supply;
--    • валюта без эмитента или с неизвестным эмитентом покупателю не продаётся.
--  Акции (market_buy_stock / market_sell_stock):
--    • у частного эмитента (owner_id IS NOT NULL) каждая покупка — встречный
--      платёж ему (деньги всякий раз списываются у него же), поэтому его акции
--      не печатают деньги; продажа системе возможна, только пока у эмитента
--      есть встречный спрос — его акции скупаются обратно в пределах лимита;
--    • у IPO-акции (owner_id IS NULL) нет кошелька-контрагента: продажа системе
--      создавала бы деньги. Разрешён выкуп «маркет-мейкером» не больше
--      лимита ликвидности free = max(0, 2 × issued_qty − buyer_qty), где
--      issued_qty — сколько акций IPO продано инвесторам (stock_emission),
--      buyer_qty — сколько уже выкуплено рынком. Превышение → no_liquidity,
--      позиция при этом не списывается.
--
--  ── D-09. История цен: чистка без лавины id, свежие точки сырья, тик на сервере ──
--    • run_market_ticks — только authenticated: анонимный ключ не ускоряет рынок;
--    • чистка истории одним DELETE через row_number() по каждому активу:
--      на товар / акцию / валюту остаются последние 2500 точек (раньше удалялись
--      старейшие из общей кучи, а свежие точки «старых» активов вытеснялись);
--    • курс валюты записывается в currency_price_history при выпуске, покупке
--      и каждом тике (раз в 55 с) — у графика валюты появляется реальная история;
--    • клиент сырья берёт ПОСЛЕДНИЕ 200 точек (created_at DESC, LIMIT 200 → реверс),
--      а не самые старые.
--
--  ── D-10. Графики акций/валют — только по реальной истории (клиент) ──
--    • акции: stock_price_history (последние 60 точек → свечи), валюты:
--      currency_price_history (последние 120 точек по currency_id); Math.random
--      в графиках больше нет — у всех игроков один и тот же график.
-- ════════════════════════════════════════════════════════════════════════════

-- ── Новые таблицы учёта (D-06 + D-09) ──────────────────────────────────────
create table if not exists public.currency_price_history (
  id          uuid primary key default gen_random_uuid(),
  currency_id uuid not null references public.custom_currencies(id) on delete cascade,
  rate        numeric not null,
  created_at  timestamptz not null default now()
);
create index if not exists currency_price_history_recent_idx
  on public.currency_price_history (currency_id, created_at desc, id desc);
create index if not exists currency_price_history_created_idx
  on public.currency_price_history (created_at desc);

-- учёт эмиссии IPO-акций: сколько продано инвесторам и сколько выкуплено рынком
create table if not exists public.stock_emission (
  stock_id    uuid primary key references public.stocks(id) on delete cascade,
  issued_qty  numeric not null default 0,
  buyer_qty   numeric not null default 0,
  updated_at  timestamptz not null default now()
);

-- ── Права: только чтение для клиента, запись — SECURITY DEFINER RPC ────────
do $$
declare t text;
begin
  foreach t in array array['currency_price_history', 'stock_emission'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke insert, update, delete on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to anon, authenticated', t);
  end loop;
end $$;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public'
                   and tablename = 'currency_price_history' and policyname = 'currency_price_history_select_only') then
    create policy currency_price_history_select_only
      on public.currency_price_history for select to anon, authenticated using (true);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public'
                   and tablename = 'stock_emission' and policyname = 'stock_emission_select_only') then
    create policy stock_emission_select_only
      on public.stock_emission for select to anon, authenticated using (true);
  end if;
end $$;

-- Индексы под «последние N точек по активу» и под чистку
do $$
begin
  if exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
              where n.nspname = 'public' and c.relname = 'commodity_prices') then
    create index if not exists commodity_prices_recent_idx
      on public.commodity_prices (commodity_id, created_at desc, id desc);
    create index if not exists commodity_prices_created_idx
      on public.commodity_prices (created_at desc);
  end if;
  if exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
              where n.nspname = 'public' and c.relname = 'stock_price_history') then
    create index if not exists stock_price_history_recent_idx
      on public.stock_price_history (stock_id, created_at desc, id desc);
    create index if not exists stock_price_history_created_idx
      on public.stock_price_history (created_at desc);
  end if;
end $$;

-- Запись точки курса (только из серверных функций)
create or replace function public._record_currency_rate(p_currency uuid, p_rate numeric)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.currency_price_history (currency_id, rate)
  select p_currency, coalesce(p_rate, 1)
   where p_currency is not null and coalesce(p_rate, 0) > 0;
$$;
revoke execute on function public._record_currency_rate(uuid, numeric) from public, anon, authenticated;

-- Начальные точки курса для уже существующих валют (однократно: если у валюты истории ещё нет)
insert into public.currency_price_history (currency_id, rate)
select c.id, c.current_rate
  from public.custom_currencies c
 where coalesce(c.current_rate, 0) > 0
   and not exists (select 1 from public.currency_price_history h where h.currency_id = c.id);

-- Начальный учёт по уже проданным IPO-акциям (однократно: только для акций без строки учёта)
insert into public.stock_emission (stock_id, issued_qty)
select t.stock_id, sum(t.quantity)
  from public.stock_transactions t
  join public.stocks s on s.id = t.stock_id and s.owner_id is null
 where t.transaction_type = 'buy'
   and not exists (select 1 from public.stock_emission e where e.stock_id = t.stock_id)
 group by t.stock_id
on conflict (stock_id) do nothing;

-- ════════════════════════════════════════════════════════════
--  D-06: покупка валюты за USD — только из резерва эмитента, в пределах выпуска
-- ════════════════════════════════════════════════════════════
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
  v_actor       uuid := public._resolve_market_actor(p_actor_id);
  v_cur         record;
  v_cost        numeric;
  v_to_owner    numeric;
  v_new_rate    numeric;
  v_owner_amt   numeric := 0;
  v_circulating numeric := 0;
  v_rows        int := 0;
begin
  if p_amount is null or p_amount <= 0 or p_amount > 1000000000 then
    return jsonb_build_object('ok', false, 'reason', 'bad_amount');
  end if;

  -- блокируем выпуск: покупки, конвертация и тик по этой валюте идут последовательно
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
  if v_cur.owner_id is null then
    -- у валюты нет эмитента: продавать некому, покупка создала бы валюту из воздуха
    return jsonb_build_object('ok', false, 'reason', 'insufficient_supply', 'available', 0);
  end if;

  -- Резерв строго у эмитента. Строки нет → резерв 0 (переменная обнуляется явно).
  v_owner_amt := 0;
  select coalesce(amount, 0) into v_owner_amt
    from public.currency_holdings
   where user_id = v_cur.owner_id
     and currency_id = v_cur.id
     for update;
  if not found then
    v_owner_amt := 0;
  end if;
  if coalesce(v_owner_amt, 0) < p_amount then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_supply',
                              'available', greatest(0, coalesce(v_owner_amt, 0)));
  end if;

  -- Общий выпуск: сумма остатков всех держателей + продажа не превышает номинал total_supply
  select coalesce(sum(amount), 0) into v_circulating
    from public.currency_holdings
   where currency_id = v_cur.id;
  -- E-19: покупка — перевод из резерва эмитента, сумма остатков не меняется
  if coalesce(v_cur.total_supply, 0) > 0 and v_circulating > v_cur.total_supply + 0.0001 then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_supply',
                              'available', greatest(0, coalesce(v_owner_amt, 0)));
  end if;

  v_cost := round(p_amount * v_cur.current_rate, 2);
  if v_cost < 0.01 then
    return jsonb_build_object('ok', false, 'reason', 'too_small');
  end if;

  if not public._take_balance(v_actor, v_cost) then
    return jsonb_build_object('ok', false, 'reason', 'no_funds', 'need', v_cost);
  end if;

  -- Атомарное списание с эмитента (UPDATE ... AND amount >= p_amount + проверка ROW_COUNT)
  update public.currency_holdings
     set amount = round((amount - p_amount)::numeric, 4)
   where user_id = v_cur.owner_id
     and currency_id = v_cur.id
     and coalesce(amount, 0) >= p_amount;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    raise exception 'Недостаточно валютного резерва у эмитента' using errcode = 'PX001';
  end if;

  v_to_owner := round(v_cost * 0.98, 2);
  if v_to_owner > 0 and not public._give_balance(v_cur.owner_id, v_to_owner) then
    raise exception 'Не удалось зачислить средства эмитенту';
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
    perform public._record_currency_rate(v_cur.id, greatest(0.0001, v_new_rate));
  end if;

  return jsonb_build_object('ok', true, 'cost_usd', v_cost);
end;
$$;

-- Выпуск валюты: та же логика p0 + первая точка курса в истории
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

  -- сериализуем выпуск одного эмитента (два параллельных запроса не создадут две валюты)
  perform pg_advisory_xact_lock(hashtextextended('currency-issue:' || v_actor::text, 0));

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

  perform public._record_currency_rate(v_cur_id, p_rate);

  insert into public.notifications (player_id, notification_type, title, message, priority)
  values (
    v_actor, 'info', '🪙 Валюта выпущена!',
    'Выпущено ' || p_supply || ' ' || v_ticker || ' на $' || v_cost_usd, 'low'
  );

  return jsonb_build_object('ok', true, 'currency_id', v_cur_id, 'cost_usd', v_cost_usd);
end;
$$;

-- Обмен валют (логика p0 без изменений; вынесена, чтобы новые точки истории писались только через RPC)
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
  v_cur_id   uuid;      -- E-21
  v_cur_rate numeric;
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
    if v_out > 0 and not public._give_balance(v_actor, v_out) then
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

  -- E-21: валюту и курс выбираем обычным if: обращение к полю НЕприсвоенной
  -- record-переменной (v_to_cur при обмене В USD, v_from_cur при обмене ИЗ USD)
  -- роняло функцию с 55000 «record ... is not assigned yet».
  if v_from = 'USD' then
    v_cur_id   := v_to_cur.id;
    v_cur_rate := v_to_cur.current_rate;
  else
    v_cur_id   := v_from_cur.id;
    v_cur_rate := v_from_cur.current_rate;
  end if;

  insert into public.currency_transactions (
    from_user_id, to_user_id, currency_id, amount, rate_at_time, usd_equivalent, tx_type
  ) values (
    v_actor, v_actor, v_cur_id,
    p_amount, coalesce(v_cur_rate, 1), round(v_usd, 2), 'convert'
  );

  return jsonb_build_object('ok', true, 'received', v_out);
end;
$$;

-- ════════════════════════════════════════════════════════════
--  D-06: акции — эмиссия и ликвидность выкупа
-- ════════════════════════════════════════════════════════════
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

  -- Учёт эмиссии (D-06): покупка акции частного эмитента — встречный платёж ему
  -- (деньги списаны у него же), ликвидность выкупа не растёт. Покупка акции IPO
  -- — первичное размещение: issued_qty растёт, а с ним и лимит выкупа.
  -- E-18: issued_qty растёт при ЛЮБОЙ покупке (не только IPO): иначе лимит
  -- выкупа у частного эмитента всегда 0 и продать акцию невозможно.
  insert into public.stock_emission (stock_id, issued_qty)
  values (v_stock.id, p_qty)
  on conflict (stock_id) do update
    set issued_qty = coalesce(public.stock_emission.issued_qty, 0) + excluded.issued_qty,
        updated_at = now();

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
  v_issued numeric := 0;
  v_bought numeric := 0;
  v_free   numeric := 0;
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

  select id, name, price, owner_id into v_stock
    from public.stocks
   where id = p_stock_id
     for update;

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  -- D-06: продажа системе — только в пределах ликвидности выкупа.
  --   • Частный эмитент (owner_id IS NOT NULL) платит сам (деньги у него уже
  --     собраны с покупателей): система выкупает у держателя, пока эмитент не
  --     исчерпал встречный спрос — не больше проданного инвесторам за вычетом
  --     уже выкупленного.
  --   • IPO-акция (owner_id IS NULL) не имеет контрагента: выкуп ограничен
  --     лимитом маркет-мейкера free = 2 × issued_qty − buyer_qty.
  -- Превышение → отказ, позиция держателя не списывается.
  select coalesce(issued_qty, 0), coalesce(buyer_qty, 0)
    into v_issued, v_bought
    from public.stock_emission
   where stock_id = p_stock_id
     for update;
  if not found then
    v_issued := 0;
    v_bought := 0;
  end if;

  if v_stock.owner_id is not null then
    v_free := greatest(0, coalesce(v_issued, 0) - coalesce(v_bought, 0));
  else
    v_free := greatest(0, 2 * coalesce(v_issued, 0) - coalesce(v_bought, 0));
  end if;

  if p_qty > v_free then
    return jsonb_build_object('ok', false, 'reason', 'no_liquidity', 'available_mm', v_free);
  end if;

  v_gross  := round(coalesce(v_stock.price, 0) * p_qty, 2);
  v_payout := greatest(0, round(v_gross * 0.98, 2));

  -- E-18: выкуп частной акции оплачивает ЭМИТЕНТ (иначе система печатала деньги)
  if v_stock.owner_id is not null and v_payout > 0 then
    if not public._take_balance(v_stock.owner_id, v_payout) then
      return jsonb_build_object('ok', false, 'reason', 'issuer_no_funds');
    end if;
  end if;

  update public.stock_emission
     set buyer_qty = coalesce(buyer_qty, 0) + p_qty, updated_at = now()
   where stock_id = p_stock_id;

  if v_hold.quantity = p_qty then
    delete from public.user_stocks where id = v_hold.id;
  else
    update public.user_stocks
       set quantity = v_hold.quantity - p_qty
     where id = v_hold.id;
  end if;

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

-- ════════════════════════════════════════════════════════════
--  D-09: тик рынка — только authenticated, история по-активу, без потери свежих точек
-- ════════════════════════════════════════════════════════════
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
  if auth.uid() is null then
    return jsonb_build_object('ok', false, 'reason', 'not_authenticated');
  end if;

  -- 1) Сырьё (раз в 25 с). Внутренний период try_lock = 25 с (B-06: p_seconds
  --    у функции больше не читается, период берётся из белого списка).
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

    -- Чистка: по каждому товару держим только последние 2500 точек (одним DELETE, без списка id)
    delete from public.commodity_prices cp
     where cp.id in (
       select id from (
         select id, row_number() over (partition by commodity_id order by created_at desc, id desc) as rn
           from public.commodity_prices
       ) x where x.rn > 2500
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

    delete from public.stock_price_history h
     where h.id in (
       select id from (
         select id, row_number() over (partition by stock_id order by created_at desc, id desc) as rn
           from public.stock_price_history
       ) x where x.rn > 2500
     );
  end if;

  -- 3) Пользовательские валюты (раз в 55 с): курс + точка истории
  if public.try_lock('currency_prices', 55) then
    v_did_curs := true;
    for r in select id, current_rate from public.custom_currencies where coalesce(is_active, true) = true loop
      v_old   := greatest(0.0001, coalesce(r.current_rate, 1));
      v_delta := (random() * 2 - 1) * v_old * 0.02 * random();
      v_next  := greatest(0.0001, round((v_old + v_delta)::numeric, 5));
      update public.custom_currencies set current_rate = v_next where id = r.id;
      perform public._record_currency_rate(r.id, v_next);
    end loop;

    delete from public.currency_price_history h
     where h.id in (
       select id from (
         select id, row_number() over (partition by currency_id order by created_at desc, id desc) as rn
           from public.currency_price_history
       ) x where x.rn > 2500
     );
  end if;

  return jsonb_build_object(
    'ok', true,
    'commodities', v_did_comm,
    'stocks', v_did_stocks,
    'currencies', v_did_curs
  );
end;
$$;

-- ── Права ──────────────────────────────────────────────────────────────────
revoke execute on function public.run_market_ticks()                              from public, anon;
grant  execute on function public.run_market_ticks()                              to authenticated;
revoke execute on function public.market_buy_stock(uuid, int, text, uuid)         from public, anon;
grant  execute on function public.market_buy_stock(uuid, int, text, uuid)         to authenticated;
revoke execute on function public.market_sell_stock(uuid, int, uuid)              from public, anon;
grant  execute on function public.market_sell_stock(uuid, int, uuid)              to authenticated;
revoke execute on function public.market_buy_currency(uuid, numeric, uuid)        from public, anon;
grant  execute on function public.market_buy_currency(uuid, numeric, uuid)        to authenticated;
revoke execute on function public.market_create_currency(text, text, text, int, numeric, uuid) from public, anon;
grant  execute on function public.market_create_currency(text, text, text, int, numeric, uuid) to authenticated;
revoke execute on function public.market_convert_currency(text, text, numeric, uuid) from public, anon;
grant  execute on function public.market_convert_currency(text, text, numeric, uuid) to authenticated;

notify pgrst, 'reload schema';

-- ════════════════════════════════════════════════════════════
--  Проверка
-- ════════════════════════════════════════════════════════════
select
  (select count(*) from information_schema.tables
    where table_schema = 'public' and table_name in ('currency_price_history','stock_emission')) as "новые таблицы (нужно 2)",
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in ('run_market_ticks','market_buy_currency','market_sell_stock','market_buy_stock','market_create_currency','market_convert_currency')
      and p.prosecdef) as "SECURITY DEFINER функций (нужно 6)",
  (select count(*) from public.currency_price_history) as "точек истории валют";
