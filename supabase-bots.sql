-- ⛔ E-37: защита от отката.
-- Файл старше supabase-bots-v2.sql и supabase-round-time.sql: повторный запуск
-- вернул бы бота v1 (без защитных обёрток), лимит ботов 4 и тик без проверки
-- «последний выживший».
do $stale$
begin
  if to_regprocedure('public._bot_safe_claim(uuid,integer,integer,boolean,numeric)') is not null
     or to_regprocedure('public._check_elimination(uuid)') is not null then
    raise exception 'ФАЙЛ УСТАРЕЛ: уже применены supabase-bots-v2.sql и/или supabase-round-time.sql. Повторный запуск откатил бы их. См. SQL-ПОРЯДОК.md'
      using errcode = 'P0001';
  end if;
end
$stale$;

-- ============================================================
--  NEXUS — БОТЫ (E-22)
--
--  ЗАЧЕМ: на старте людей мало, а игра требует 2+ игроков. Бот — обычный
--  игрок комнаты, которым управляет СЕРВЕР: он ходит по тем же правилам,
--  ценам и ограничениям (claim_territory / build_structures / capture_territory),
--  поэтому не может cheat'ить и не требует отдельного хостинга.
--
--  КАК РАБОТАЕТ:
--   • `add_bot(room)` — хост в лобби добавляет бота (до 4 игроков в комнате);
--   • бот живёт как обычная строка players с флагом is_bot = true и
--     owner_user_id = NULL (аккаунта у него нет);
--   • после каждого УСПЕШНОГО экономического тика сервер зовёт `bot_think()`:
--     бот собирает налоги и делает 1–2 действия — основывает государство,
--     строит бизнес/казарму, расширяется, при случае захватывает соседа;
--   • действия идут от имени бота через доверенный флаг `nexus.bot_actor`
--     (транзакционный, выставить его с клиента невозможно).
--
--  ЗАПУСК: Supabase → SQL Editor → Run. Идемпотентно.
-- ============================================================

-- ── 1. Флаг бота у игрока ─────────────────────────────────
alter table public.players add column if not exists is_bot boolean not null default false;
create index if not exists players_is_bot_idx on public.players (game_session_id, is_bot);

-- ── 2. Разрешение действовать от имени бота (только внутри сервера) ──
-- Копия _resolve_player + ветка для бота. Ветка срабатывает ТОЛЬКО когда
-- внутренняя функция выставила транзакционный флаг nexus.bot_actor.
create or replace function public._resolve_player(p_player uuid default null)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v uuid;
  v_bot text := current_setting('nexus.bot_actor', true);
begin
  -- E-22: доверенный вызов из bot_think — бот не имеет auth.uid()
  if p_player is not null and v_bot is not null and v_bot = p_player::text then
    select id into v from public.players
     where id = p_player and is_bot = true;
    if v is null then
      raise exception 'Бот не найден';
    end if;
    return v;
  end if;

  if auth.uid() is null then
    raise exception 'Требуется вход в аккаунт' using errcode = '42501';
  end if;

  if p_player is null then
    v := public.current_player_id();
  else
    select id into v from public.players
     where id = p_player and owner_user_id = auth.uid();
    if v is null then
      raise exception 'Это государство вам не принадлежит' using errcode = '42501';
    end if;
  end if;

  if v is null then
    raise exception 'Игрок не найден для текущего аккаунта';
  end if;
  return v;
end;
$$;

revoke execute on function public._resolve_player(uuid) from public, anon, authenticated;

-- ── 3. Добавить бота в комнату ────────────────────────────
create or replace function public.add_bot(p_session_id uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := auth.uid();
  v_sid    uuid := p_session_id;
  v_sess   public.game_sessions;
  v_me     uuid;
  v_cnt    int;
  v_names  text[] := array['Барон фон Бот', 'Аврора', 'Хан Тимур', 'Канцлер Мерк', 'Сэр Ланселот', 'Графиня Лис'];
  v_colors text[] := array['#22c55e', '#3b82f6', '#a855f7', '#f97316', '#14b8a6', '#eab308'];
  v_govs   text[] := array['republic', 'monarchy', 'military_junta', 'merchant_republic', 'oligarchy'];
  v_idx    int;
  v_name   text;
  v_pl     public.players;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'reason', 'not_authenticated');
  end if;

  if v_sid is null then
    v_sid := public.current_session_id();
  end if;
  if v_sid is null then
    return jsonb_build_object('ok', false, 'reason', 'no_session');
  end if;

  select * into v_sess from public.game_sessions where id = v_sid for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if v_sess.status = 'finished' then
    return jsonb_build_object('ok', false, 'reason', 'finished');
  end if;

  -- добавлять может только хост
  select id into v_me from public.players
   where game_session_id = v_sid and owner_user_id = v_uid limit 1;
  if v_me is null then
    return jsonb_build_object('ok', false, 'reason', 'not_member');
  end if;
  if v_sess.host_id is distinct from v_me then
    return jsonb_build_object('ok', false, 'reason', 'not_host');
  end if;

  select count(*) into v_cnt from public.players where game_session_id = v_sid;
  if v_cnt >= 4 then
    return jsonb_build_object('ok', false, 'reason', 'room_full');
  end if;

  v_idx := (select count(*) from public.players where game_session_id = v_sid and is_bot = true) % array_length(v_names, 1) + 1;
  v_name := v_names[v_idx];

  -- имя должно быть уникальным в комнате
  while exists (select 1 from public.players where game_session_id = v_sid and lower(name) = lower(v_name)) loop
    v_name := v_name || ' II';
  end loop;

  perform set_config('nexus.trusted', 'on', true);

  insert into public.players (
    name, color, government_type, game_session_id, owner_user_id, is_bot,
    is_active, money, bricks_reserve, steel_reserve, energy_reserve,
    population, stability, avatar, is_admin
  ) values (
    v_name, v_colors[v_idx], v_govs[(v_idx % array_length(v_govs, 1)) + 1], v_sid, null, true,
    true, 15000, 800, 600, 600,
    10, 100, '🤖', false
  )
  returning * into v_pl;

  return jsonb_build_object('ok', true, 'player', to_jsonb(v_pl));
end;
$$;

revoke execute on function public.add_bot(uuid) from public, anon;
grant  execute on function public.add_bot(uuid) to authenticated;

-- ── 4. «Мозг» бота: 1–2 действия за тик ────────────────────
create or replace function public.bot_think(p_session uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_bot      record;
  v_tick     int := 0;
  v_seed     int;
  v_owned    int;
  v_builds   int;
  v_cap_id   uuid;
  v_cap_x    int;
  v_cap_y    int;
  v_money    numeric;
  v_bricks   numeric;
  v_steel    numeric;
  v_energy   numeric;
  v_soldiers numeric;
  v_cost     numeric;
  v_actions  int;
  v_i        int;
  v_x        int;
  v_y        int;
  v_res      jsonb;
  v_done     int := 0;
begin
  select coalesce(tick_count, 0) into v_tick
    from public.game_ticks where session_id = p_session;

  for v_bot in
    select * from public.players
     where game_session_id = p_session and is_bot = true
     order by created_at nulls last, id
  loop
    -- доверенный флаг: _resolve_player пропустит именно этого бота
    perform set_config('nexus.bot_actor', v_bot.id::text, true);

    -- налоги → в казну (иначе боту не на что строиться)
    perform public.collect_my_taxes(v_bot.id);

    select coalesce(money,0), coalesce(bricks_reserve,0), coalesce(steel_reserve,0),
           coalesce(energy_reserve,0), coalesce(soldiers,0)
      into v_money, v_bricks, v_steel, v_energy, v_soldiers
      from public.players where id = v_bot.id;

    select count(*) into v_owned  from public.territories where owner_id = v_bot.id;
    select count(*) into v_builds from public.buildings
     where owner_id = v_bot.id and coalesce(status, 'completed') = 'completed';

    -- детерминированное «куда смотреть»: зависит от комнаты, бота и номера тика
    v_seed := abs(('x' || substr(md5(p_session::text || v_bot.id::text || v_tick::text), 1, 8))::bit(32)::int);
    v_actions := 0;

    -- (1) государства нет — основать столицу на свободной соте
    if v_owned = 0 then
      for v_i in 0..215 loop
        v_x := (v_seed + v_i) % 18;
        v_y := ((v_seed / 18) + v_i) % 12;
        if not exists (select 1 from public.territories
                        where session_id = p_session and x = v_x and y = v_y) then
          v_res := public.claim_territory(v_x, v_y, true, 0, v_bot.id);
          if coalesce((v_res->>'ok')::boolean, false) then v_done := v_done + 1; end if;
          exit;
        end if;
      end loop;
      continue;
    end if;

    select id, x, y into v_cap_id, v_cap_x, v_cap_y
      from public.territories where owner_id = v_bot.id limit 1;

    -- (2) первое здание — малый бизнес (налоги + стабильность)
    if v_actions < 2 and v_builds = 0 and v_money >= 1500 and v_bricks >= 250 then
      v_res := public.build_structures(v_cap_id, v_cap_x, v_cap_y, 'small_business', 1, v_bot.id);
      if coalesce((v_res->>'ok')::boolean, false) then
        v_actions := v_actions + 1; v_done := v_done + 1;
        select count(*) into v_builds from public.buildings where owner_id = v_bot.id;
      end if;
    end if;

    -- (3) казарма — без солдат нельзя расширяться
    if v_actions < 2 and v_money >= 2000 and v_bricks >= 300 and v_steel >= 200 and v_energy >= 100
       and not exists (select 1 from public.buildings where owner_id = v_bot.id and building_type = 'barracks') then
      v_res := public.build_structures(v_cap_id, v_cap_x, v_cap_y, 'barracks', 1, v_bot.id);
      if coalesce((v_res->>'ok')::boolean, false) then v_actions := v_actions + 1; v_done := v_done + 1; end if;
    end if;

    -- (4) расширение: свободная сота в радиусе 2 и хватает денег/солдата
    if v_actions < 2 and v_soldiers >= 1 then
      v_cost := 500 * (1 + 0.25 * greatest(0, v_owned - 1));
      if v_money >= v_cost then
        for v_i in 0..215 loop
          v_x := (v_seed + v_i) % 18;
          v_y := ((v_seed / 18) + v_i) % 12;
          if not exists (select 1 from public.territories
                          where session_id = p_session and x = v_x and y = v_y)
             and exists (select 1 from public.territories t
                          where t.owner_id = v_bot.id
                            and public._hex_dist(t.x, t.y, v_x, v_y) <= 2) then
            v_res := public.claim_territory(v_x, v_y, false, 1, v_bot.id);
            if coalesce((v_res->>'ok')::boolean, false) then
              v_actions := v_actions + 1; v_done := v_done + 1;
            end if;
            exit;
          end if;
        end loop;
      end if;
    end if;

    -- (5) изредка захват соседа (не каждый тик, чтобы не давить людей)
    if v_actions < 2 and v_soldiers >= 3 and v_money >= 800 and (v_tick % 3) = 0 then
      for v_x, v_y in
        select t.x, t.y from public.territories t
         where t.session_id = p_session
           and t.owner_id is not null
           and t.owner_id <> v_bot.id
           and exists (select 1 from public.territories mine
                        where mine.owner_id = v_bot.id
                          and public._hex_dist(mine.x, mine.y, t.x, t.y) = 1)
         order by t.x, t.y
         limit 1
      loop
        v_res := public.capture_territory(v_x, v_y, v_bot.id);
        if coalesce((v_res->>'ok')::boolean, false) then
          v_actions := v_actions + 1; v_done := v_done + 1;
        end if;
      end loop;
    end if;
  end loop;

  perform set_config('nexus.bot_actor', '', true);
  return jsonb_build_object('ok', true, 'bot_actions', v_done);
end;
$$;

revoke execute on function public.bot_think(uuid) from public, anon, authenticated;

-- ── 5. Тик: после успешного начисления боты делают ход ─────
create or replace function public.run_my_economy_tick(p_session_id uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sid uuid;
  v_res jsonb;
begin
  if auth.uid() is null then
    return jsonb_build_object('ok', false, 'reason', 'not_authenticated');
  end if;

  if p_session_id is not null then
    if not exists (
      select 1 from public.players
       where game_session_id = p_session_id
         and owner_user_id = auth.uid()
    ) then
      return jsonb_build_object('ok', false, 'reason', 'not_member');
    end if;
    v_sid := p_session_id;
  else
    v_sid := public.current_session_id();
  end if;

  if v_sid is null then
    return jsonb_build_object('ok', false, 'reason', 'no_session');
  end if;

  v_res := public.run_economy_tick(v_sid);

  -- E-22: боты ходят ровно раз в тик, вместе с начислением ресурсов.
  -- Если тик не прошёл (too_soon / партия завершена) — боты не двигаются.
  if coalesce((v_res->>'ok')::boolean, false) then
    v_res := v_res || jsonb_build_object('bots', public.bot_think(v_sid));
  end if;

  return v_res;
end;
$$;

revoke execute on function public.run_my_economy_tick(uuid) from public, anon;
grant  execute on function public.run_my_economy_tick(uuid) to authenticated;

notify pgrst, 'reload schema';




-- ── 6. Выход из комнаты с ботами (E-22) ───────────────────
--  Хостом становится человек, а не бот; комната закрывается, когда не
--  осталось людей (иначе она висела бы с ботом-хостом и её нельзя начать).
--  Убирать бота может только хост комнаты.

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

  -- E-22: бот «бесхозный» (owner_user_id is null), но убирать его может только хост
  if exists (select 1 from public.players where id = v_pid and is_bot = true) then
    if v_sid is null or not exists (
      select 1 from public.game_sessions s
        join public.players h on h.id = s.host_id
       where s.id = v_sid and h.owner_user_id = v_uid
    ) then
      return jsonb_build_object('ok', false, 'reason', 'not_owner');
    end if;
  end if;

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
    -- E-22: хостом становится ЧЕЛОВЕК: боты (owner_user_id is null)
    -- идут последними, иначе комнату с ботами нельзя было бы начать.
    select id into v_next
      from public.players
     where game_session_id = v_sid
       and id <> v_pid
     order by (owner_user_id is null) asc, created_at asc nulls last, id asc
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
  if not exists (select 1 from public.players where game_session_id = v_sid and owner_user_id is not null) then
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
    -- E-22: вместе с комнатой уходят и оставшиеся боты
    begin
      delete from public.territories where session_id = v_sid;
      delete from public.buildings   where session_id = v_sid;
      delete from public.map_tanks   where session_id = v_sid;
      delete from public.players     where game_session_id = v_sid;
    exception when undefined_table or undefined_column then null;
    end;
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

-- ── Проверка ──────────────────────────────────────────────
select
  (select count(*) from information_schema.columns
    where table_schema = 'public' and table_name = 'players' and column_name = 'is_bot')  as "колонка is_bot (нужно 1)",
  (select count(*) from pg_proc
    where pronamespace = 'public'::regnamespace
      and proname in ('add_bot', 'bot_think'))                                            as "функции ботов (нужно 2)",
  (select count(*) from pg_proc
    where pronamespace = 'public'::regnamespace and proname = 'leave_game_room'
      and prosrc like '%is_bot = true%')                                                    as "выход с ботами (нужно 1)";
