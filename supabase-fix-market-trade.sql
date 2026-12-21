-- ============================================================
--  NEXUS — ИСПРАВЛЕНИЕ БИРЖИ: ПРОДАЖА АКЦИЙ И ПОКУПКА ВАЛЮТЫ (E-18, E-19)
--
--  СИМПТОМ 1 (E-18): «Продать акцию» не работает никогда —
--     {"ok":false,"reason":"no_liquidity","available_mm":0}
--  ПРИЧИНА: market_buy_stock увеличивал stock_emission.issued_qty только для
--  IPO-акций (owner_id IS NULL), а market_create_stock ВСЕГДА ставит owner_id
--  эмитента. Значит issued_qty оставался 0, лимит выкупа free = issued − bought = 0,
--  и купленную акцию нельзя было продать вообще. Вдобавок выкуп всегда платила
--  система — то есть печатала деньги.
--  ИСПРАВЛЕНИЕ: issued_qty растёт при любой покупке; обратный выкуп частной акции
--  оплачивает эмитент; если у него нет денег — отказ 'issuer_no_funds'. Деньги
--  при выкупе только переходят от эмитента к держателю.
--
--  СИМПТОМ 2 (E-19): «Купить валюту» всегда падает —
--     {"ok":false,"reason":"insufficient_supply","available":100}
--  ПРИЧИНА: проверка «сумма остатков + покупка ≤ total_supply» не учитывала, что
--  покупка — перевод из резерва эмитента покупателю: сумма остатков не меняется.
--  Эмитент после выпуска держит весь номинал, поэтому 100 + 20 > 100 всегда.
--  ИСПРАВЛЕНИЕ: сравниваем текущую сумму остатков с выпуском (инвариант).
--
--  ЗАПУСК: Supabase → SQL Editor → Run. Идемпотентно, данные не удаляет.
-- ============================================================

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

  -- E-18: учёт проданных инвесторам акций — ДЛЯ ЛЮБОЙ акции, не только IPO.
  -- Раньше для частного эмитента issued_qty не рос, поэтому ликвидность выкупа
  -- всегда была 0 и продать акцию было НЕВОЗМОЖНО («Нет покупателя», available 0).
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

  -- E-18: обратный выкуп частной акции оплачивает ЭМИТЕНТ (у него уже есть деньги
  -- покупателей). Раньше выкуп всегда платила система, то есть печатала деньги.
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
  -- E-19: обмен «резерв эмитента → покупатель» НЕ меняет сумму остатков,
  -- поэтому сравнивать надо текущую сумму с выпуском, а не «сумма + покупка».
  -- Раньше покупка всегда падала: эмитент держит весь выпуск, и 100 + 20 > 100.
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

-- ── Разовый учёт уже проданных акций (чтобы выкуп работал для существующих) ──
insert into public.stock_emission (stock_id, issued_qty)
select stock_id, sum(quantity)::numeric
  from public.user_stocks
 group by stock_id
on conflict (stock_id) do update
  set issued_qty = greatest(coalesce(public.stock_emission.issued_qty, 0), excluded.issued_qty),
      updated_at = now();


revoke execute on function public.market_buy_stock(uuid, int, text, uuid)  from public, anon;
grant  execute on function public.market_buy_stock(uuid, int, text, uuid)  to authenticated;
revoke execute on function public.market_sell_stock(uuid, int, uuid)       from public, anon;
grant  execute on function public.market_sell_stock(uuid, int, uuid)       to authenticated;
revoke execute on function public.market_buy_currency(uuid, numeric, uuid) from public, anon;
grant  execute on function public.market_buy_currency(uuid, numeric, uuid) to authenticated;

notify pgrst, 'reload schema';

-- ── Проверка: обе цифры должны быть 1 ──────────────────────
select
  (select count(*) from pg_proc
    where pronamespace = 'public'::regnamespace and proname = 'market_sell_stock'
      and prosrc like '%issuer_no_funds%')                     as "выкуп платит эмитент (нужно 1)",
  (select count(*) from pg_proc
    where pronamespace = 'public'::regnamespace and proname = 'market_buy_currency'
      and prosrc like '%v_circulating > v_cur.total_supply%')  as "проверка выпуска исправлена (нужно 1)";
