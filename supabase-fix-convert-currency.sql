-- ============================================================
--  NEXUS — ОБМЕН ВАЛЮТ: падение «record "v_to_cur" is not assigned yet» (E-21)
--
--  СИМПТОМ: обмен валюты из биржи/обменника не работает —
--     {"code":"55000","message":"record \"v_to_cur\" is not assigned yet"}
--  Причина: в конце market_convert_currency история писалась запросом
--     coalesce(v_from_cur.id, v_to_cur.id), coalesce(v_from_cur.current_rate, 1)
--  а PL/pgSQL падает при обращении к полю НЕприсвоенной record-переменной,
--  даже внутри coalesce. При обмене В USD не заполняется v_to_cur, при
--  обмене ИЗ USD — v_from_cur. То есть ломался любой обмен.
--
--  ЧТО ДЕЛАЕТ ФАЙЛ: переопределяет market_convert_currency(uuid) —
--  валюта и курс для истории выбираются обычным if, без обращения
--  к неприсвоенной переменной. Логика списания/начисления не менялась.
--
--  ЗАПУСК: Supabase → SQL Editor → Run. Идемпотентно.
-- ============================================================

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
  v_cur_id   uuid;      -- E-21: какую валюту писать в историю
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

  -- E-21: id и курс валюты выбираем обычным if. Раньше здесь выбирали через
  -- «первый непустой» из двух record-переменных, а обращение к полю НЕприсвоенной
  -- record-переменной роняло обмен с 55000 «record ... is not assigned yet»:
  -- при обмене В USD не заполнялась v_to_cur, при обмене ИЗ USD — v_from_cur.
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

revoke execute on function public.market_convert_currency(text, text, numeric, uuid) from public, anon;
grant  execute on function public.market_convert_currency(text, text, numeric, uuid) to authenticated;

notify pgrst, 'reload schema';

-- Проверка: должно быть 1 (в теле функции больше нет coalesce по record)
select
  (select count(*) from pg_proc
    where pronamespace = 'public'::regnamespace and proname = 'market_convert_currency'
      and prosrc like '%v_cur_id%')                                  as "исправленная версия (нужно 1)",
  (select count(*) from pg_proc
    where pronamespace = 'public'::regnamespace and proname = 'market_convert_currency'
      and prosrc like '%coalesce(v_from_cur.id%')                    as "старый coalesce (нужно 0)";
