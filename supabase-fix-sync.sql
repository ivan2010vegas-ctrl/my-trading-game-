-- ============================================================
--  ГЛАВНОЕ ИСПРАВЛЕНИЕ: СИНХРОНИЗАЦИЯ МЕЖДУ ИГРОКАМИ + ЧАТ
--
--  КАК ЗАПУСТИТЬ:
--    Supabase -> SQL Editor -> New query -> вставить всё -> Run
--
--  ЧТО ЛЕЧИТ:
--    • Рассинхронизацию: игроки не видели изменения друг друга
--    • Чат: сообщения не долетали до других игроков
--    • Мигание карты
--
--  Скрипт безопасный — можно запускать повторно.
-- ============================================================

-- 1. Публикация realtime должна существовать
do $$
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;
end $$;

-- 2. Добавляем ВСЕ таблицы игры в публикацию.
--    Каждая таблица — в своём блоке, чтобы ошибка одной
--    не блокировала остальные (это была прошлая проблема).
do $$
declare
  t text;
  tables text[] := array[
    'game_sessions', 'players', 'territories', 'buildings', 'hex_resources',
    'map_terrain', 'map_tanks', 'diplomacy', 'event_log', 'notifications',
    'chat_messages', 'profiles', 'stocks', 'stock_price_history', 'user_stocks',
    'stock_transactions', 'dividend_rounds', 'dividend_payouts',
    'custom_currencies', 'currency_holdings', 'currency_transactions',
    'commodity_holdings', 'commodity_prices', 'commodity_current_prices',
    'commodity_transactions'
  ];
begin
  foreach t in array tables loop
    begin
      execute format('alter publication supabase_realtime add table public.%I', t);
      raise notice '✅ добавлено: %', t;
    exception
      when duplicate_object then raise notice '• уже было: %', t;
      when undefined_table  then raise notice '• нет таблицы: %', t;
      when others           then raise notice '• пропуск % (%): %', t, sqlstate, sqlerrm;
    end;
  end loop;
end $$;

-- 3. Полный образ строки для UPDATE/DELETE.
--    Без этого клиент не получает старые значения и не может
--    правильно обновить состояние — отсюда мигание и рассинхрон.
alter table public.players                 replica identity full;
alter table public.territories             replica identity full;
alter table public.buildings               replica identity full;
alter table public.hex_resources           replica identity full;
alter table public.map_tanks               replica identity full;
alter table public.map_terrain             replica identity full;
alter table public.game_sessions           replica identity full;
alter table public.diplomacy               replica identity full;
alter table public.chat_messages           replica identity full;
alter table public.notifications           replica identity full;
alter table public.commodity_holdings      replica identity full;
alter table public.commodity_current_prices replica identity full;

-- 4. Проверка — покажет список таблиц, попавших в realtime
select tablename as "таблица в realtime"
from pg_publication_tables
where pubname = 'supabase_realtime'
order by tablename;

-- ============================================================
--  ПОСЛЕ ЗАПУСКА: перезапустите игру (npm run dev) и обновите
--  страницы в обоих окнах. Игроки должны видеть изменения сразу.
-- ============================================================
