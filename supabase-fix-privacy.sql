-- ============================================================
--  NEXUS — ПРИВАТНОСТЬ КОМНАТ (E-20)
--
--  ЧТО НЕ ТАК: таблица players была видна любому вошедшему целиком —
--  можно было прочитать ники, деньги и армию игроков ЧУЖИХ партий.
--  Для игры с друзьями терпимо, для публичного запуска — утечка.
--
--  ЧТО ДЕЛАЕТ ЭТОТ ФАЙЛ:
--   1. my_room_ids() — комнаты текущего аккаунта (SECURITY DEFINER, без рекурсии RLS);
--   2. политика players: игрок видит СВОЮ комнату + себя + админ видит всё;
--      легаси-строки без комнаты (game_session_id IS NULL) остаются видны;
--   3. lobby_rooms() — список «Открытых комнат» с числом игроков одним запросом
--      (замена двум выборкам, которые после закрытия политики не работают);
--   4. room_has_player(код, имя) — подсказка «вы уже играли в этой комнате»,
--      не раскрывая остальных данных.
--
--  ВАЖНО: применять ВМЕСТЕ с новым клиентом. Старый клиент без этих RPC
--  будет показывать «0 игроков» в списке комнат (сами комнаты видны).
--  Новый клиент умеет откатываться на старый способ, поэтому порядок
--  «клиент → SQL» тоже безопасен.
--
--  ЗАПУСК: Supabase → SQL Editor → Run. Идемпотентно.
-- ============================================================

-- ── 1. Комнаты текущего аккаунта ───────────────────────────
create or replace function public.my_room_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select distinct game_session_id
    from public.players
   where owner_user_id = auth.uid()
     and game_session_id is not null;
$$;

revoke execute on function public.my_room_ids() from public, anon;
grant  execute on function public.my_room_ids() to authenticated;

-- ── 2. Политика: только своя комната (и админ — всё) ───────
do $policies$
declare
  pol record;
begin
  -- снимаем прежние политики ЧТЕНИЯ на players (запись идёт только через RPC)
  for pol in
    select policyname from pg_policies
     where schemaname = 'public'
       and tablename = 'players'
       and cmd in ('SELECT', 'ALL')
  loop
    execute format('drop policy if exists %I on public.players', pol.policyname);
  end loop;
end
$policies$;

alter table public.players enable row level security;

drop policy if exists players_select_own_room on public.players;
create policy players_select_own_room on public.players
  for select
  to authenticated
  using (
    game_session_id is null                                  -- легаси-строки без комнаты
    or owner_user_id = auth.uid()                            -- свой игрок
    or public.is_admin()                                     -- админка видит всё
    or game_session_id in (select * from public.my_room_ids()) -- своя комната
  );

revoke select on public.players from anon;

-- ── 3. Список открытых комнат с числом игроков ────────────
create or replace function public.lobby_rooms()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(row_to_json(x)::jsonb), '[]'::jsonb)
    from (
      select s.id,
             s.code,
             s.status,
             s.created_at,
             (select count(*) from public.players p where p.game_session_id = s.id) as players
        from public.game_sessions s
       where s.status in ('lobby', 'active')
       order by s.created_at desc
       limit 30
    ) x;
$$;

revoke execute on function public.lobby_rooms() from public, anon;
grant  execute on function public.lobby_rooms() to authenticated;

-- ── 4. «В этой комнате есть игрок с таким именем?» ────────
create or replace function public.room_has_player(p_code text, p_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
      from public.players p
      join public.game_sessions s on s.id = p.game_session_id
     where upper(trim(s.code)) = upper(trim(coalesce(p_code, '')))
       and lower(trim(p.name)) = lower(trim(coalesce(p_name, '')))
       and length(trim(coalesce(p_name, ''))) >= 2
  );
$$;

revoke execute on function public.room_has_player(text, text) from public, anon;
grant  execute on function public.room_has_player(text, text) to authenticated;

notify pgrst, 'reload schema';

-- ── Проверка: обе цифры должны быть 1 ─────────────────────
select
  (select count(*) from pg_policies
    where schemaname = 'public' and tablename = 'players'
      and policyname = 'players_select_own_room')        as "новая политика players (нужно 1)",
  (select count(*) from pg_proc
    where pronamespace = 'public'::regnamespace
      and proname in ('my_room_ids', 'lobby_rooms', 'room_has_player')) as "функции приватности (нужно 3)";
