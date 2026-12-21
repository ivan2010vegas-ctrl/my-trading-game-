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

-- ============================================================
--  NEXUS — РАЗДЕЛ E «ЗАКРЫТИЕ E-03 / E-05 / E-08 / E-09 / E-11»
--
--  ЗАПУСК: Supabase -> SQL Editor -> New query -> вставить -> Run.
--  ТРЕБУЕТ: выполненные supabase-p0-complete.sql → supabase-b-complete.sql
--           → supabase-c-complete.sql → supabase-d-complete.sql.
--  Скрипт ИДЕМПОТЕНТНЫЙ (можно запускать повторно).
--
--  ЧТО ДЕЛАЕТ
--   E-05  RPC leave_game_room — единственный легальный способ ВЫЙТИ из комнаты.
--         • проверяет, что игрок принадлежит auth.uid();
--         • в lobby: удаляет только СВОЮ строку players (и личные данные),
--           при уходе хоста передаёт хостел следующему по времени входа игроку,
--           при пустой комнате — удаляет комнату целиком;
--         • в active/finished: отказ reason='game_in_progress' (партию не ломаем);
--         • прямой DELETE из players клиентом закрывается (ревокаем DELETE).
--   E-08  чат: send_chat_message + chat_read_room уже корректны; добавлена
--         только забота об изоляции (см. п. 2) — новых RPC не требуется.
--   E-09  admin_session_snapshot(p_session) — статистика админки ПО КОМНАТЕ
--         одним вызовом без лимита 1000 строк PostgREST; + admin_sessions_page
--         для постраничного списка комнат.
--   E-11  event_log: индекс (player_id, created_at desc, id desc) для чистки и списка;
--         log_my_event переопределён — теперь возвращает вставленную запись
--         { ok:true, event:{ id, player_id, type, title, message, data, created_at } }:
--         клиент кладёт её в список сразу, без перечитывания (дубли с realtime отсекаются по id).
--   E-03  realtime карты: индексы (session_id, …) для фильтров
--         `session_id=eq.<sid>`; publications и replica identity не трогаем.
-- ============================================================


-- ════════════════════════════════════════════════════════════
--  0. ПРЕДУСЛОВИЯ И РЕЕСТР МИГРАЦИЙ
-- ════════════════════════════════════════════════════════════
do $pre$
begin
  if to_regprocedure('public.create_game_room(text,text,text)') is null
     or to_regprocedure('public.join_game_room(text,text,text,text)') is null then
    raise exception 'Сначала выполните supabase-p0-complete.sql (нет create_game_room/join_game_room).';
  end if;
  if to_regprocedure('public._guard_session_columns()') is null then
    raise exception 'Сначала выполните supabase-b-complete.sql (_guard_session_columns).';
  end if;
  if to_regprocedure('public._resolve_player(uuid)') is null then
    raise exception 'Сначала выполните supabase-p0-complete.sql (_resolve_player).';
  end if;
  if to_regclass('public.players') is null then
    raise exception 'Не найдена таблица public.players';
  end if;
end
$pre$;


-- ════════════════════════════════════════════════════════════
--  1. E-05: ВЫХОД ИЗ КОМНАТЫ (leave_game_room)
--
--  Контракт:
--    leave_game_room()                 — уйти из своей текущей комнаты
--    leave_game_room(p_player_id)      — уйти конкретным государством
--
--  Возвращает jsonb:
--    { ok:true,  reason:'left',   session_deleted:bool, new_host:<uuid|null>,
--      session_id:<uuid> }
--    { ok:false, reason:'not_authenticated' | 'not_found' | 'not_owner'
--                | 'game_in_progress' | 'not_in_room' }
--
--  ПОЧЕМУ SECURITY DEFINER + set_config('nexus.trusted'):
--    • _guard_session_columns (b-complete, §5) блокирует UPDATE/DELETE
--      game_sessions от клиента — поднимаем флаг доверия ВНУТРИ функции;
--    • guard_player_columns (b-complete, §6) блокирует INSERT/UPDATE players
--      без флага. DELETE он НЕ проверяет (for insert or update only),
--      но мы всё равно ставим флаг: он нужен для update game_sessions.
--    • Флаг ставим ПОСЛЕ всех проверок прав, чтобы ошибка прав не оставила
--      транзакцию «доверенной» для вызывающего кода (set_config(..., true)
--      транзакционный — откатывается вместе с исключением).
-- ════════════════════════════════════════════════════════════

-- Перегрузка по игроку (совместима с вызовами leave_game_room() без аргументов)
create or replace function public.leave_game_room(
  p_player_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid      uuid := auth.uid();
  v_pid      uuid;
  v_owner    uuid;
  v_sid      uuid;
  v_status   text;
  v_host     uuid;
  v_next     uuid;
  v_left     int;
  v_deleted  boolean := false;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'reason', 'not_authenticated');
  end if;

  -- ── 1. Кто уходит ──────────────────────────────────────────
  if p_player_id is null then
    v_pid := public.current_player_id();
    if v_pid is null then
      return jsonb_build_object('ok', false, 'reason', 'not_found');
    end if;
  else
    select id into v_pid from public.players where id = p_player_id;
    if v_pid is null then
      return jsonb_build_object('ok', false, 'reason', 'not_found');
    end if;
  end if;

  -- ── 2. Принадлежность игрока текущему аккаунту ─────────────
  --    Штатно: owner_user_id = auth.uid().
  --    Плюс — уходить из лобби можно за «бесхозного» игрока в СВОЕЙ
  --    комнате (старое сохранение, owner_user_id is null), иначе такие
  --    строки нельзя было бы вообще убрать из комнаты.
  select owner_user_id, game_session_id
    into v_owner, v_sid
    from public.players
   where id = v_pid;

  if v_owner is distinct from v_uid then
    if v_owner is not null then
      return jsonb_build_object('ok', false, 'reason', 'not_owner');
    end if;
    -- owner_user_id is null: разрешаем, только если аккаунт УЖЕ в этой комнате
    if v_sid is null or not exists (
         select 1 from public.players
          where game_session_id = v_sid and owner_user_id = v_uid
       ) then
      return jsonb_build_object('ok', false, 'reason', 'not_owner');
    end if;
  end if;

  if v_sid is null then
    -- строка «вне комнаты» — просто удаляем её
    perform set_config('nexus.trusted', 'on', true);
    delete from public.players where id = v_pid;
    return jsonb_build_object('ok', true, 'reason', 'left',
                              'session_id', null,
                              'session_deleted', false, 'new_host', null);
  end if;

  -- ── 3. Блокируем комнату (двое одновременно уходят — не гоняемся за хостелом)
  select status, host_id
    into v_status, v_host
    from public.game_sessions
   where id = v_sid
     for update;
  if not found then
    -- комнаты уже нет: подчищаем «сироту»
    perform set_config('nexus.trusted', 'on', true);
    delete from public.players where id = v_pid;
    return jsonb_build_object('ok', true, 'reason', 'left',
                              'session_id', null,
                              'session_deleted', false, 'new_host', null);
  end if;

  -- ── 4. Из идущей / завершённой партии не выходят ────────────
  --    active   — уход ломал бы игру (нет победителя, чужие войска);
  --    finished — история партии должна остаться целой.
  if v_status is not null and v_status <> 'lobby' then
    return jsonb_build_object('ok', false, 'reason', 'game_in_progress',
                              'session_id', v_sid, 'status', v_status);
  end if;

  -- ── 5. Выход из lobby ───────────────────────────────────────
  perform set_config('nexus.trusted', 'on', true);

  -- 5.1 личные данные этого игрока в этой комнате
  --     Только те таблицы, у которых есть нужные колонки (event_log без
  --     type/title при неустановленной b-complete; в этом случае удаление
  --     делаем проще — по player_id там достаточно). Каждый блок вложенным
  --     DO/EXCEPTION, чтобы отсутствие необязательной таблицы не ломало выход.
  begin
    delete from public.diplomacy where from_player = v_pid or to_player = v_pid;
  exception when undefined_table then null;
  end;
  begin
    delete from public.notifications where player_id = v_pid;
  exception when undefined_table then null;
  end;
  begin
    delete from public.event_log where player_id = v_pid;
  exception when undefined_table then null;
  end;
  begin
    delete from public.map_tanks   where owner_id = v_pid;
    delete from public.buildings   where owner_id = v_pid;
    delete from public.territories where owner_id = v_pid;
  exception when undefined_table then null;
  end;

  delete from public.players where id = v_pid;
  get diagnostics v_left = row_count;
  if v_left = 0 then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  -- 5.2 ушёл хост — назначаем нового (первый по времени входа)
  if v_host = v_pid then
    select id into v_next
      from public.players
     where game_session_id = v_sid
       and id <> v_pid
     order by created_at asc nulls last, id asc
     limit 1;

    update public.game_sessions
       set host_id = v_next
     where id = v_sid;
    v_host := v_next;
  end if;

  -- 5.3 никого не осталось — комнату удаляем (карта уходит каскадом/следом).
  --     Каждая таблица — в своём блоке с перехватом undefined_table:
  --     на «частично накатанной» базе (без tic/trade/ledger) выход всё равно
  --     должен происходить, а не падать с «relation does not exist».
  if not exists (select 1 from public.players where game_session_id = v_sid) then
    begin delete from public.chat_messages where session_id = v_sid; exception when undefined_table or undefined_column then null; end;
    begin delete from public.trade_deals   where session_id = v_sid; exception when undefined_table or undefined_column then null; end;
    begin delete from public.trade_lots    where session_id = v_sid; exception when undefined_table or undefined_column then null; end;
    begin delete from public.money_ledger  where session_id = v_sid; exception when undefined_table or undefined_column then null; end;
    begin delete from public.game_ticks    where session_id = v_sid; exception when undefined_table or undefined_column then null; end;
    begin delete from public.hex_resources where session_id = v_sid; exception when undefined_table or undefined_column then null; end;
    begin delete from public.map_terrain   where session_id = v_sid; exception when undefined_table or undefined_column then null; end;
    begin delete from public.territories   where session_id = v_sid; exception when undefined_table or undefined_column then null; end;
    begin delete from public.buildings     where session_id = v_sid; exception when undefined_table or undefined_column then null; end;
    begin delete from public.map_tanks     where session_id = v_sid; exception when undefined_table or undefined_column then null; end;
    delete from public.game_sessions where id = v_sid;
    v_deleted := true;
  end if;

  return jsonb_build_object(
    'ok', true,
    'reason', 'left',
    'session_id', v_sid,
    'session_deleted', v_deleted,
    'new_host', case when v_deleted then null else v_host end
  );
end;
$$;

revoke execute on function public.leave_game_room(uuid) from public, anon;
grant  execute on function public.leave_game_room(uuid) to authenticated;


-- ── ПРИМЕЧАНИЕ О СИГНАТУРЕ ───────────────────────────────────
--  Перегрузка «по комнате» leave_game_room(p_session_id uuid) НЕ создаётся:
--  в Postgres сигнатура public.leave_game_room(uuid) уже занята версией
--  по p_player_id — одноимённые параметры с одинаковым типом дают конфликт.
--  Поэтому комнату задаём иначе:
--     rpc('leave_game_room')                        -- уйти из текущей комнаты
--     rpc('leave_game_room', { p_player_id: id })   -- уйти конкретным государством
--  Если нужно именно «по комнате» — клиент сначала находит своего игрока
--  этой комнаты и передаёт его id. Прямой SQL-эквивалент:
--     select public.leave_game_room(
--       (select id from public.players
--         where game_session_id = '<sid>' and owner_user_id = auth.uid()));



-- ════════════════════════════════════════════════════════════
--  2. E-05 (продолжение): закрыть прямой DELETE из players клиентом
--  Раньше клиент мог: sb.from('players').delete().eq('id', …) — то есть
--  обойти любую серверную логику (и удалить себя посреди партии).
--  Теперь DELETE — только через leave_game_room (SECURITY DEFINER
--  работает от владельца функции, гранты клиента ему не мешают).
-- ════════════════════════════════════════════════════════════
do $pd$
declare pol record;
begin
  for pol in select policyname from pg_policies
              where schemaname = 'public' and tablename = 'players'
  loop
    execute format('drop policy if exists %I on public.players', pol.policyname);
  end loop;
  alter table public.players enable row level security;

  -- читать могут все вошедшие: карте нужны чужие страны
  create policy "players_read" on public.players
    for select to authenticated using (true);

  -- INSERT/UPDATE клиентом запрещены и раньше (b-complete §6):
  -- создание — через create_game_room / join_game_room,
  -- правка name/color/avatar — через GRANT UPDATE (колонки).
  -- DELETE клиентом — запрещён полностью:
  --   политики DELETE нет  +  право DELETE отозвано ниже.
  revoke delete on public.players from anon, authenticated;
end
$pd$;


-- ════════════════════════════════════════════════════════════
--  3. E-08: ЧАТ — проверка, что серверной части хватает
--  Ничего НЕ МЕНЯЕМ, только фиксируем инварианты (идемпотентно):
--    • send_chat_message (b-complete §8): длина 1..500, антифлуд 1/сек,
--      session_id берётся СЕРВЕРОМ из players.game_session_id — клиент
--      не может написать в чужую комнату;
--    • политика chat_read_room — session_id is null or is_member_of(session_id);
--    • индекс chat_messages_session_idx (session_id, created_at desc) есть.
--  Ниже — только «страховка» прав, если старый файл их вернул.
-- ════════════════════════════════════════════════════════════
do $chat$
begin
  -- клиент пишет только через RPC
  execute 'revoke insert, update, delete on public.chat_messages from anon, authenticated';
  execute 'grant select on public.chat_messages to authenticated';
  execute 'revoke execute on function public.send_chat_message(text, uuid) from public, anon';
  execute 'grant  execute on function public.send_chat_message(text, uuid) to authenticated';
end
$chat$;

create index if not exists chat_messages_session_created_idx
  on public.chat_messages (session_id, created_at desc);


-- ════════════════════════════════════════════════════════════
--  4. E-11: EVENT_LOG — производительность чистки и порядок
--  log_my_event (b-complete §8) после каждой записи удаляет всё, кроме
--  200 последних событий игрока. Запрос сортирует по created_at — индекс
--  по (player_id, created_at desc) уже есть (event_log_player_idx), но
--  id как стабильный tie-breaker не индексирован. Добавляем:
-- ════════════════════════════════════════════════════════════
create index if not exists event_log_player_created_id_idx
  on public.event_log (player_id, created_at desc, id desc);

-- RLS/политики event_log уже закрыты в b-complete §8 (event_log_read_own).
-- Лишний раз фиксируем, что клиент только читает свои события.
do $el$
begin
  execute 'revoke insert, update, delete on public.event_log from anon, authenticated';
  execute 'grant select on public.event_log to authenticated';
end
$el$;

-- E-11: log_my_event возвращает вставленную запись, чтобы клиент не перечитывал
-- весь журнал после каждой записи (и не получал дубль вместе с realtime).
create or replace function public.log_my_event(
  p_type      text,
  p_title     text,
  p_message   text,
  p_data      jsonb default '{}'::jsonb,
  p_player_id uuid  default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pid uuid := public._resolve_player(p_player_id);
  v_row public.event_log;
begin
  insert into public.event_log (player_id, type, title, message, data)
  values (
    v_pid,
    left(coalesce(p_type, 'info'), 24),
    left(coalesce(p_title, ''), 80),
    left(coalesce(p_message, ''), 300),
    coalesce(p_data, '{}'::jsonb)
  )
  returning * into v_row;

  -- журнал не растёт бесконечно: храним 200 последних событий игрока
  delete from public.event_log
   where player_id = v_pid
     and id not in (select id from public.event_log
                     where player_id = v_pid order by created_at desc limit 200);

  return jsonb_build_object('ok', true, 'event', to_jsonb(v_row));
end;
$$;

revoke execute on function public.log_my_event(text, text, text, jsonb, uuid) from public, anon;
grant  execute on function public.log_my_event(text, text, text, jsonb, uuid) to authenticated;


-- ════════════════════════════════════════════════════════════
--  5. E-09: АДМИН-СТАТИСТИКА ПО КОМНАТЕ БЕЗ ЛИМИТА 1000 СТРОК
--
--  Проблема: /admin (E-09, клиентский агент) грузит
--    from('players').select('*'), from('territories').select('*') — БЕЗ
--    фильтра по комнате. PostgREST по умолчанию отдаёт максимум
--    db-max-rows = 1000 строк, поэтому большая база обрезается молча.
--  Решение (серверное): один RPC, который считает агрегаты НА СЕРВЕРЕ
--  и возвращает маленький jsonb — лимит строк его не задевает.
--
--  Вызов из клиента:
--    supabase.rpc('admin_session_snapshot', { p_session: null })     -- все комнаты
--    supabase.rpc('admin_session_snapshot', { p_session: '<uuid>' }) -- одна комната
-- ════════════════════════════════════════════════════════════
create or replace function public.admin_session_snapshot(p_session uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_sessions jsonb;
  v_players  jsonb;
  v_map      jsonb;
  v_econ     jsonb;
  v_chat     jsonb;
begin
  if not public.is_admin() then
    raise exception 'Требуются права администратора' using errcode = '42501';
  end if;

  -- 5.1 комнаты + число игроков (сразу и списком, и фильтром)
  select coalesce(jsonb_agg(s order by s.created_at desc), '[]'::jsonb)
    into v_sessions
    from (
      select gs.id,
             gs.code,
             gs.status,
             gs.host_id,
             gs.winner_id,
             gs.started_at,
             gs.ends_at,
             gs.created_at,
             (select count(*) from public.players p where p.game_session_id = gs.id) as players,
             (select count(*) from public.territories t where t.session_id = gs.id) as territories
        from public.game_sessions gs
       where p_session is null or gs.id = p_session
    ) s;

  -- 5.2 агрегаты по игрокам (одна строка на комнату)
  select coalesce(jsonb_agg(x order by x.session_id nulls last), '[]'::jsonb)
    into v_players
    from (
      select p.game_session_id as session_id,
             count(*)                                                    as players,
             count(*) filter (where p.is_active)                          as active_players,
             coalesce(sum(coalesce(p.money, 0)), 0)                       as money_total,
             coalesce(round(avg(coalesce(p.money, 0)), 2), 0)             as money_avg,
             coalesce(max(coalesce(p.money, 0)), 0)                       as money_max,
             coalesce(sum(coalesce(p.soldiers, 0)), 0)                    as soldiers,
             coalesce(sum(coalesce(p.tanks, 0)), 0)                       as tanks,
             coalesce(sum(coalesce(p.planes, 0)), 0)                      as planes,
             coalesce(sum(coalesce(p.rockets, 0)), 0)                     as rockets,
             coalesce(sum(coalesce(p.bricks_reserve, 0)), 0)              as bricks,
             coalesce(sum(coalesce(p.steel_reserve, 0)), 0)               as steel,
             coalesce(sum(coalesce(p.energy_reserve, 0)), 0)              as energy,
             coalesce(round(avg(coalesce(p.stability, 0)), 2), 0)         as stability_avg,
             coalesce(max(coalesce(p.stability, 0)), 0)                   as stability_max
        from public.players p
       where (p_session is null or p.game_session_id = p_session)
         and coalesce(p.is_admin, false) = false
       group by p.game_session_id
    ) x;

  -- 5.3 состояние карты (одна строка на комнату)
  select coalesce(jsonb_agg(m order by m.session_id nulls last), '[]'::jsonb)
    into v_map
    from (
      select t.session_id,
             count(*)                                        as territories,
             count(distinct t.owner_id)                      as owners,
             coalesce(sum(case when t.has_capital then 1 else 0 end), 0) as capitals,
             coalesce(round(avg(coalesce(t.stability, 0)), 2), 0)        as stability_avg,
             (select count(*) from public.buildings b
               where b.session_id = t.session_id)            as buildings,
             (select count(*) from public.map_tanks mt
               where mt.session_id = t.session_id)           as tanks_on_map,
             (select count(*) from public.hex_resources hr
               where hr.session_id = t.session_id)           as deposits,
             (select count(*) from public.trade_lots tl
               where tl.session_id = t.session_id and tl.status = 'open') as open_lots
        from public.territories t
       where (p_session is null or t.session_id = p_session)
       group by t.session_id
    ) m;

  -- 5.4 деньги: из ledger (faucet/sink) — без лимита строк
  select coalesce(jsonb_agg(e order by e.session_id nulls last), '[]'::jsonb)
    into v_econ
    from (
      select l.session_id,
             l.unit,
             coalesce(sum(case when l.kind = 'faucet' then l.amount end), 0) as created,
             coalesce(sum(case when l.kind = 'sink'   then l.amount end), 0) as destroyed,
             coalesce(sum(case when l.kind = 'faucet' then l.amount
                               when l.kind = 'sink'   then -l.amount else 0 end), 0) as net
        from public.money_ledger l
       where p_session is null or l.session_id = p_session
       group by l.session_id, l.unit
    ) e;

  -- 5.5 чат: сколько и сколько за сутки
  select coalesce(jsonb_agg(c order by c.session_id nulls last), '[]'::jsonb)
    into v_chat
    from (
      select c.session_id,
             count(*)                                                  as messages,
             count(*) filter (where c.created_at > now() - interval '1 day') as messages_24h,
             max(c.created_at)                                         as last_message_at
        from public.chat_messages c
       where p_session is null or c.session_id = p_session
       group by c.session_id
    ) c;

  return jsonb_build_object(
    'ok', true,
    'session', p_session,
    'sessions', v_sessions,
    'players', v_players,
    'map', v_map,
    'economy', v_econ,
    'chat', v_chat
  );
end;
$$;

revoke execute on function public.admin_session_snapshot(uuid) from public, anon;
grant  execute on function public.admin_session_snapshot(uuid) to authenticated;


-- Постраничный список комнат (когда комнат много и даже список не влезает
-- в 1000 строк). Вызов:
--   supabase.rpc('admin_sessions_page', { p_limit: 50, p_offset: 0 })
create or replace function public.admin_sessions_page(
  p_limit  int default 50,
  p_offset int default 0
)
returns table (
  id          uuid,
  code        text,
  status      text,
  host_id     uuid,
  players     bigint,
  territories bigint,
  created_at  timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_limit  int := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_offset int := greatest(coalesce(p_offset, 0), 0);
begin
  if not public.is_admin() then
    raise exception 'Требуются права администратора' using errcode = '42501';
  end if;

  return query
  select gs.id,
         gs.code,
         gs.status,
         gs.host_id,
         (select count(*) from public.players p where p.game_session_id = gs.id),
         (select count(*) from public.territories t where t.session_id = gs.id),
         gs.created_at
    from public.game_sessions gs
   order by gs.created_at desc
   limit v_limit
  offset v_offset;
end;
$$;

revoke execute on function public.admin_sessions_page(int, int) from public, anon;
grant  execute on function public.admin_sessions_page(int, int) to authenticated;


-- ════════════════════════════════════════════════════════════
--  6. E-03: REALTIME КАРТЫ — ИНДЕКСЫ ДЛЯ ФИЛЬТРА ПО КОМНАТЕ
--
--  Клиент (app/map/page.tsx) подписан на ВСЕ строки
--  territories/buildings/hex_resources/map_tanks/map_terrain без фильтра и
--  отсекает чужие комнаты уже на клиенте — трафик и CPU впустую.
--
--  Postgres Changes умеет фильтровать только по ОТДЕЛЬНЫМ колонкам,
--  поэтому «или session_id is null» выразить нельзя. Каждая строка карты
--  в комнате уже имеет session_id (триггеры set_*_session, b-complete §3.2),
--  значит фильтр session_id=eq.<sid> безопасен.
--
--  SQL-часть: индексы по (session_id, …) — Realtime бьёт по ним при фильтре.
--  Публикация и replica identity уже настроены (schema.sql + fix-sync.sql):
--  добавлять таблицы в supabase_realtime НЕ нужно.
-- ════════════════════════════════════════════════════════════
create index if not exists territories_session_owner_idx
  on public.territories (session_id, owner_id);
create index if not exists buildings_session_owner_idx
  on public.buildings (session_id, owner_id);
create index if not exists buildings_session_territory_idx
  on public.buildings (session_id, territory_id);
create index if not exists map_tanks_session_owner_idx
  on public.map_tanks (session_id, owner_id);
create index if not exists hex_resources_session_claimed_idx
  on public.hex_resources (session_id, is_claimed);
create index if not exists players_session_created_idx
  on public.players (game_session_id, created_at asc);
create index if not exists players_owner_idx
  on public.players (owner_user_id);

-- Оговорка по players: у players колонка называется game_session_id,
-- НЕ session_id. Фильтр realtime для них: `game_session_id=eq.<sid>`.
-- Для тестовых/бесхозных строк (game_session_id is null) клиент должен
-- оставить клиентскую фильтрацию — это допускается.


-- ════════════════════════════════════════════════════════════
--  7. РЕГИСТРАЦИЯ МИГРАЦИИ + ПЕРЕЗАГРУЗКА СХЕМЫ POSTGREST
-- ════════════════════════════════════════════════════════════
insert into public.nexus_migrations (name, note)
values ('e-complete', 'E-03/E-05/E-08/E-09/E-11: leave_game_room, admin snapshot, индексы realtime')
on conflict (name) do update set applied_at = now(), note = excluded.note;

notify pgrst, 'reload schema';


-- ════════════════════════════════════════════════════════════
--  8. ПРОВЕРКА (все значения должны совпасть с «нужно»)
-- ════════════════════════════════════════════════════════════
select
  (select count(*) from pg_proc
    where pronamespace = 'public'::regnamespace
      and proname in ('leave_game_room', 'admin_session_snapshot', 'admin_sessions_page'))
                                                                  as "функций E (нужно 3)",
  (select count(*) from pg_proc
    where pronamespace = 'public'::regnamespace
      and proname = 'leave_game_room' and pronargs = 1)
                                                                  as "leave_game_room(uuid) (нужно 1)",
  (select count(*) from pg_policies
    where schemaname = 'public' and tablename = 'players' and cmd = 'DELETE')
                                                                  as "политик DELETE на players (нужно 0)",
  (select count(*) from information_schema.table_privileges
    where table_schema = 'public' and table_name = 'players'
      and privilege_type = 'DELETE' and grantee in ('anon', 'authenticated'))
                                                                  as "прав DELETE на players (нужно 0)",
  (select count(*) from pg_indexes
    where schemaname = 'public'
      and indexname in ('territories_session_owner_idx', 'buildings_session_owner_idx',
                        'buildings_session_territory_idx', 'map_tanks_session_owner_idx',
                        'hex_resources_session_claimed_idx', 'players_session_created_idx',
                        'players_owner_idx', 'event_log_player_created_id_idx',
                        'chat_messages_session_created_idx'))
                                                                  as "индексов E (нужно 9)",
  (select count(*) from public.nexus_migrations where name = 'e-complete')
                                                                  as "миграция e-complete (нужно 1)";


-- ════════════════════════════════════════════════════════════
--  9. КЛИЕНТСКИЕ ИЗМЕНЕНИЯ (делает агент клиента/E-09 — для справки)
--
--  app/lobby/page.tsx, leaveRoom():
--    было:  await sb.from('players').delete().eq('id', myPlayer.id)
--    стало:
--      const { data, error } = await sb.rpc('leave_game_room', { p_player_id: myPlayer.id })
--      if (error) { setError('Не удалось выйти: ' + error.message); return }
--      if (!(data as any)?.ok && (data as any)?.reason === 'game_in_progress') {
--        setError('Партия уже идёт — выйти из комнаты нельзя'); return
--      }
--      // дальше как раньше: чистим localStorage, setScreen('home')
--    Т.к. перегрузка одна, можно и без аргумента: rpc('leave_game_room') —
--    выйдет из текущей комнаты.
--
--  app/map/page.tsx, fetchAll():
--    было:  sb.from('territories').select('*')  (и buildings/hex_resources/map_tanks/map_terrain)
--    стало: q = sid ? q.eq('session_id', sid) : q   — лимит 1000 строк
--           PostgREST больше не выбивает: карта 18×12=216 гексов.
--
--  app/map/page.tsx, realtime-подписки (строки ~479–488):
--    было:  { event:'*', schema:'public', table:'territories' }
--    стало: { event:'*', schema:'public', table:'territories',
--             filter: `session_id=eq.${sid}` }
--    ⚠ players фильтруется по game_session_id:
--      filter: `game_session_id=eq.${sid}`
--    ⚠ game_sessions — по id: filter: `id=eq.${sid}`
--    ⚠ diplomacy сюда не относится (нет session_id) — оставить как есть.
--
--  app/admin/page.tsx (E-09):
--    было:  from('players').select('*') / from('territories').select('*')
--    стало: const { data } = await supabase.rpc('admin_session_snapshot', { p_session: null })
--           → data.players / data.map / data.economy / data.sessions — агрегаты,
--             влезают в один JSON независимо от размера базы.
--           Если нужен список комнат постранично:
--             supabase.rpc('admin_sessions_page', { p_limit: 50, p_offset: 0 })
-- ============================================================
