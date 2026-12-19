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
--  NEXUS — СЕРВЕРНЫЕ ДЕНЕЖНЫЕ ОПЕРАЦИИ
--
--  ЗАПУСК: после supabase-security.sql
--
--  ЗАЧЕМ: часть операций переводит деньги ОТ одного игрока К другому
--  (покупка акции, дивиденды). Раньше это делал клиент, передавая
--  чужой id, — то есть любой мог начислить деньги кому угодно.
--
--  Теперь такие переводы выполняет ТОЛЬКО сервер:
--   • перевод от себя другому — проверяем, что списываем ИМЕННО у себя;
--   • дивиденды — серверная функция с собственной блокировкой.
-- ============================================================


-- ════════════════════════════════════════════════════════════
--  1. ВНУТРЕННИЕ ПОМОЩНИКИ (клиенту недоступны)
-- ════════════════════════════════════════════════════════════

-- Списать сумму с игрока карты ИЛИ биржевого профиля.
-- Возвращает true только если денег реально хватило.
create or replace function public._take_balance(p_id uuid, p_amount numeric)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_rows int;
begin
  if p_amount <= 0 then return true; end if;

  update public.players
     set money = coalesce(money,0) - p_amount
   where id = p_id
     and coalesce(money,0) >= p_amount;
  get diagnostics v_rows = row_count;
  if v_rows > 0 then return true; end if;

  update public.profiles
     set balance = coalesce(balance,0) - p_amount
   where id = p_id
     and coalesce(balance,0) >= p_amount;
  get diagnostics v_rows = row_count;
  return v_rows > 0;
end;
$$;

-- Начислить сумму игроку карты ИЛИ биржевому профилю
create or replace function public._give_balance(p_id uuid, p_amount numeric)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_rows int;
begin
  if p_amount <= 0 then return true; end if;

  update public.players
     set money = greatest(0, coalesce(money,0) + p_amount)
   where id = p_id;
  get diagnostics v_rows = row_count;
  if v_rows > 0 then return true; end if;

  update public.profiles
     set balance = greatest(0, coalesce(balance,0) + p_amount)
   where id = p_id;
  get diagnostics v_rows = row_count;
  return v_rows > 0;
end;
$$;

-- Узнать баланс игрока (карта или биржа)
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
  if found then return coalesce(v,0); end if;
  select balance into v from public.profiles where id = p_id;
  return coalesce(v,0);
end;
$$;


-- ════════════════════════════════════════════════════════════
--  2. ПЕРЕВОД ОТ СЕБЯ ДРУГОМУ ИГРОКУ
--  Клиент НЕ передаёт, с кого списывать — только кому и сколько.
--  Сервер сам определяет плательщика по auth.uid().
--  Используется при покупке акций и валют.
-- ════════════════════════════════════════════════════════════
create or replace function public.transfer_my_money(
  p_to     uuid,
  p_amount numeric
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_from uuid := public.current_player_id();
  v_sid  uuid := public.current_session_id();
begin
  if v_from is null then
    raise exception 'Игрок не найден для текущего аккаунта';
  end if;
  if p_amount is null or p_amount <= 0 then
    return false;
  end if;
  if p_to is null or p_to = v_from then
    raise exception 'Нельзя перевести деньги самому себе';
  end if;

  -- Списываем у СЕБЯ; если не хватило — ничего не меняем
  if not public._take_balance(v_from, p_amount) then
    return false;
  end if;

  -- Начисляем получателю
  if not public._give_balance(p_to, p_amount) then
    -- Получатель не найден — возвращаем деньги, чтобы не потерять
    perform public._give_balance(v_from, p_amount);
    return false;
  end if;

  -- Бухгалтерия: это ПЕРЕМЕЩЕНИЕ, масса денег не меняется
  insert into public.money_ledger (session_id, player_id, kind, source, amount)
  values (v_sid, v_from, 'transfer', 'out', p_amount),
         (v_sid, p_to,   'transfer', 'in',  p_amount);

  return true;
end;
$$;


-- ════════════════════════════════════════════════════════════
--  3. ДИВИДЕНДЫ — ПОЛНОСТЬЮ НА СЕРВЕРЕ
--  Раньше клиент начислял держателям полную сумму, а с эмитента
--  списывал «сколько было» — разница создавалась из воздуха.
--  Теперь: списываем ровно столько, сколько распределим.
-- ════════════════════════════════════════════════════════════
create or replace function public.run_dividends()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_locked boolean;
  st       record;
  h        record;
  v_round  record;
  v_dps    numeric;
  v_need   numeric;
  v_avail  numeric;
  v_pay    numeric;
  v_ratio  numeric;
  v_actual numeric;
  v_paid   numeric;
  v_holders int := 0;
  v_stocks  int := 0;
begin
  -- Выполняет только один клиент за период
  v_locked := public.try_lock('dividends', 55);
  if not v_locked then
    return jsonb_build_object('ok', false, 'reason', 'too_soon');
  end if;

  for st in
    select id, name, price, dividend_percent, dividend_rounds,
           dividend_infinite, owner_id
    from public.stocks
    where coalesce(dividend_percent, 0) > 0
      and owner_id is not null
  loop
    v_stocks := v_stocks + 1;

    -- Состояние раундов
    select last_round, is_paused into v_round
    from public.dividend_rounds where stock_id = st.id;

    if v_round.is_paused then continue; end if;

    if not coalesce(st.dividend_infinite, false)
       and st.dividend_rounds is not null
       and coalesce(v_round.last_round, 0) >= st.dividend_rounds then
      continue;
    end if;

    -- Сколько нужно всего
    v_dps := (coalesce(st.price,0) * coalesce(st.dividend_percent,0)) / 100;
    if v_dps <= 0 then continue; end if;

    select coalesce(sum(v_dps * coalesce(quantity,0)), 0) into v_need
    from public.user_stocks where stock_id = st.id;

    if v_need <= 0 then continue; end if;

    -- Сколько реально есть у эмитента
    v_avail := public._get_balance(st.owner_id);
    v_pay   := least(v_need, greatest(0, v_avail));

    if v_pay <= 0 then
      insert into public.dividend_rounds (stock_id, last_round, is_paused, pause_reason)
      values (st.id, coalesce(v_round.last_round,0), true, 'Нет средств')
      on conflict (stock_id) do update
        set is_paused = true, pause_reason = 'Нет средств';
      continue;
    end if;

    -- Атомарно списываем ровно ту сумму, которую распределим
    if not public._take_balance(st.owner_id, v_pay) then
      continue;
    end if;

    v_ratio := v_pay / v_need;
    v_paid  := 0;

    for h in
      select user_id, quantity from public.user_stocks
      where stock_id = st.id and coalesce(quantity,0) > 0
    loop
      v_actual := floor(v_dps * h.quantity * v_ratio * 100) / 100;
      if v_actual <= 0 then continue; end if;

      if public._give_balance(h.user_id, v_actual) then
        v_paid := v_paid + v_actual;
        v_holders := v_holders + 1;

        insert into public.dividend_payouts
          (stock_id, issuer_id, recipient_id, amount, shares_count,
           price_at_time, pct_at_time, status, payout_round)
        values
          (st.id, st.owner_id, h.user_id, v_actual, h.quantity,
           st.price, st.dividend_percent,
           case when v_pay >= v_need then 'paid' else 'partial' end,
           coalesce(v_round.last_round,0) + 1);

        insert into public.notifications
          (player_id, notification_type, title, message, priority)
        values
          (h.user_id, 'dividend', '✨ Дивиденды!',
           '+$' || to_char(v_actual, 'FM999999990.00') || ' по ' || st.name, 'low');
      end if;
    end loop;

    -- Бухгалтерия: перемещение, масса не меняется
    insert into public.money_ledger (session_id, player_id, kind, source, amount)
    values (null, st.owner_id, 'transfer', 'dividends_out', v_paid);

    update public.dividend_rounds
       set last_round  = coalesce(v_round.last_round,0) + 1,
           last_payout = now(),
           is_paused   = false,
           pause_reason = null
     where stock_id = st.id;
    if not found then
      insert into public.dividend_rounds (stock_id, last_round, last_payout, is_paused)
      values (st.id, 1, now(), false);
    end if;
  end loop;

  return jsonb_build_object('ok', true, 'stocks', v_stocks, 'payouts', v_holders);
end;
$$;


-- ════════════════════════════════════════════════════════════
--  4. ПРАВА
-- ════════════════════════════════════════════════════════════
revoke execute on function public._take_balance(uuid,numeric)  from public, anon, authenticated;
revoke execute on function public._give_balance(uuid,numeric)  from public, anon, authenticated;
revoke execute on function public._get_balance(uuid)           from public, anon, authenticated;

revoke execute on function public.transfer_my_money(uuid,numeric) from public, anon;
revoke execute on function public.run_dividends()                 from public, anon;
grant  execute on function public.transfer_my_money(uuid,numeric) to authenticated;
grant  execute on function public.run_dividends()                 to authenticated;


-- ════════════════════════════════════════════════════════════
--  5. ПРОВЕРКА
-- ════════════════════════════════════════════════════════════
select p.proname as "функция",
       coalesce(array_to_string(p.proacl, ' | '), '(EXECUTE у PUBLIC)') as "права"
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in ('transfer_my_money','run_dividends','_take_balance','_give_balance')
order by p.proname;
