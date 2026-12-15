-- ============================================================
--  ОЧИСТКА МУСОРА ОТ ТЕСТОВ
--
--  Мои тестовые скрипты создавали комнаты с кодами HACK*/NEG*/DEL*
--  и не могли их удалить: RLS блокирует DELETE на game_sessions
--  (это правильно — удалять должен только админ).
--
--  ЗАПУСК: Supabase -> SQL Editor -> Run
-- ============================================================

-- Смотрим, что есть
select code, status, created_at
from public.game_sessions
order by created_at desc;

-- Удаляем тестовые комнаты (в них нет игроков)
delete from public.game_sessions
where code ~ '^(HACK|NEG|DEL)'
  and id not in (select coalesce(game_session_id, '00000000-0000-0000-0000-000000000000'::uuid)
                 from public.players);

-- Проверка: остались только настоящие комнаты
select code, status from public.game_sessions order by created_at desc;
