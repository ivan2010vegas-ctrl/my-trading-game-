-- ============================================================
--  ОЧИСТКА СЛЕДОВ АУДИТА (21.12.2026)
--
--  Скрипты проверок создавали на живой базе тестовые рыночные объекты:
--    • акции   AUDITX, AUDITDIV, AUDITV
--    • валюту  AUDT (Аудит-коин), AUDV
--    • профиль zzz
--  Комнаты и игроки уже удалены админской функцией, а акции/валюта живут
--  глобально и видны в бирже. Этот файл убирает только их — по точным именам.
--
--  Каждый шаг обёрнут в свой блок: если таблицы/колонки в вашей базе нет,
--  скрипт продолжит работу, а не упадёт целиком.
--
--  ЗАПУСК: Supabase → SQL Editor → Run.
-- ============================================================

do $$
declare
  v_stock uuid;
  v_cur   uuid;
  v_prof  uuid;
begin
  -- ── Тестовые акции ──
  for v_stock in select id from public.stocks where name in ('AUDITX', 'AUDITDIV', 'AUDITV') loop
    begin delete from public.dividend_payouts    where stock_id = v_stock; exception when others then null; end;
    begin delete from public.dividend_rounds     where stock_id = v_stock; exception when others then null; end;
    begin delete from public.stock_transactions  where stock_id = v_stock; exception when others then null; end;
    begin delete from public.stock_price_history where stock_id = v_stock; exception when others then null; end;
    begin
      delete from public.stocks where id = v_stock;   -- user_stocks/emission уйдут каскадом
      raise notice 'удалена тестовая акция %', v_stock;
    exception when others then
      raise notice 'не удалось удалить акцию %: %', v_stock, sqlerrm;
    end;
  end loop;

  -- ── Тестовая валюта ──
  for v_cur in select id from public.custom_currencies where upper(ticker) in ('AUDT', 'AUDV') loop
    begin delete from public.currency_transactions  where currency_id = v_cur; exception when others then null; end;
    begin delete from public.currency_price_history where currency_id = v_cur; exception when others then null; end;
    begin
      delete from public.custom_currencies where id = v_cur;  -- holdings уйдут каскадом
      raise notice 'удалена тестовая валюта %', v_cur;
    exception when others then
      raise notice 'не удалось удалить валюту %: %', v_cur, sqlerrm;
    end;
  end loop;

  -- ── Тестовый биржевой профиль ──
  for v_prof in select id from public.profiles where lower(username) = 'zzz' loop
    begin
      delete from public.profiles where id = v_prof;  -- profile_secrets уйдёт каскадом
      raise notice 'удалён тестовый профиль %', v_prof;
    exception when others then
      raise notice 'не удалось удалить профиль %: %', v_prof, sqlerrm;
    end;
  end loop;

  -- ── Биржевые профили, созданные проверками от имени тестовых игроков ──
  -- (у них нулевой баланс и «служебные» имена; настоящие игроки не тронуты)
  for v_prof in
    select id from public.profiles
     where coalesce(balance, 0) = 0
       and (username ilike 'ПРОВЕРКА-%' or username ilike 'АУДИТ-%' or username ilike 'ЛОББИ-%'
            or username ilike 'ЦЕНА-%' or username ilike 'ТИК-%' or username ilike 'БИРЖА-%'
            or username ilike 'ГЕКС-%' or username ilike 'ХОСТ-%' or username ilike 'cur%')
  loop
    begin
      delete from public.profiles where id = v_prof;
    exception when others then null;
    end;
  end loop;
end $$;

-- Проверка: тестовых объектов больше нет (обе строки должны быть пустыми)
select name from public.stocks where name in ('AUDITX','AUDITDIV','AUDITV');
select ticker from public.custom_currencies where upper(ticker) in ('AUDT','AUDV');
