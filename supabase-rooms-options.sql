-- ⛔ E-32: защита от отката точечных исправлений.
-- Если в базе уже применены боты (bot_think) или длительность матча
-- (round_seconds), повторный запуск вернул бы старые версии функций
-- (включая хранение пароля комнаты в открытой колонке — E-34).
do $stale$
begin
  if to_regprocedure('public.bot_think(uuid)') is not null
     or exists (
       select 1 from information_schema.columns
        where table_schema = 'public' and table_name = 'game_sessions'
          and column_name = 'round_seconds'
     ) then
    raise exception 'ФАЙЛ УСТАРЕЛ: в базе уже применены точечные исправления (боты/длительность). Актуальный порядок — SQL-ПОРЯДОК.md'
      using errcode = 'P0001';
  end if;
end
$stale$;

-- ============================================================
--  NEXUS — ПАРАМЕТРЫ КОМНАТЫ (E-23): пароль, приватность, размер, цвет
--
--   • закрытая комната (is_private) с паролем (bcrypt в join_password_hash):
--     вход только по коду + пароль; открытая — видна всем, как раньше;
--   • размер комнаты max_players от 2 до 4 (раньше всегда 4);
--   • цвет игрока — любой #rgb/#rrggbb (мусор приводится к дефолтному красному).
--
--  Старые вызовы (3 параметра create / 4 join) продолжают работать:
--  новые параметры имеют значения по умолчанию.
--
--  ЗАПУСК: Supabase → SQL Editor → Run. Идемпотентно.
-- ============================================================

alter table public.game_sessions add column if not exists is_private         boolean not null default false;
alter table public.game_sessions add column if not exists join_password_hash text;
alter table public.game_sessions add column if not exists max_players     int     not null default 4;

-- от старых сигнатур избавляемся, чтобы не было двух перегрузок
drop function if exists public.create_game_room(text, text, text);
drop function if exists public.join_game_room(text, text, text, text);

create or replace function public.create_game_room(
  p_name        text,
  p_color       text    default '#ef4444',
  p_gov         text    default 'republic',
  p_private     boolean default false,
  p_password    text    default null,
  p_max_players int     default 4
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := auth.uid();
  v_chars constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_code  text;
  v_sess  public.game_sessions;
  v_pl    public.players;
  v_try   int := 0;
  i       int;
  v_color text;
  v_max   int;
  v_hash  text;
begin
  if v_uid is null then
    raise exception 'Требуется вход в аккаунт' using errcode = '42501';
  end if;
  if nullif(trim(p_name), '') is null then
    return jsonb_build_object('ok', false, 'reason', 'empty_name');
  end if;

  -- E-23: цвет принимаем только в формате #rgb/#rrggbb (иначе дефолт)
  v_color := lower(trim(coalesce(p_color, '')));
  if v_color !~ '^#[0-9a-f]{6}' and v_color !~ '^#[0-9a-f]{3}' then
    v_color := '#ef4444';
  end if;

  -- E-23: игроков в комнате 2..4
  v_max := least(4, greatest(2, coalesce(p_max_players, 4)));

  -- E-23: закрытая комната требует пароль (минимум 4 символа), хэш — bcrypt
  if coalesce(p_private, false) then
    if length(coalesce(p_password, '')) < 4 then
      return jsonb_build_object('ok', false, 'reason', 'bad_password');
    end if;
    v_hash := extensions.crypt(p_password, extensions.gen_salt('bf'));
  end if;

  perform set_config('nexus.trusted', 'on', true);

  loop
    v_try := v_try + 1;
    v_code := '';
    for i in 1..6 loop
      v_code := v_code || substr(v_chars, 1 + floor(random() * length(v_chars))::int, 1);
    end loop;
    begin
      insert into public.game_sessions (code, status, is_private, join_password_hash, max_players)
      values (v_code, 'lobby', coalesce(p_private, false), v_hash, v_max)
      returning * into v_sess;
      exit;
    exception when unique_violation then
      if v_try >= 10 then raise; end if;
    end;
  end loop;

  insert into public.players (
    name, color, government_type, game_session_id, owner_user_id,
    is_active, money, bricks_reserve, steel_reserve, energy_reserve,
    population, stability, avatar, is_admin
  ) values (
    left(trim(p_name), 20),
    v_color,
    coalesce(nullif(trim(p_gov), ''), 'republic'),
    v_sess.id, v_uid,
    true, 15000, 800, 600, 600,
    10, 100, '🏛️', false
  )
  returning * into v_pl;

  update public.game_sessions
     set host_id = v_pl.id
   where id = v_sess.id
  returning * into v_sess;

  return jsonb_build_object(
    'ok', true,
    'session', to_jsonb(v_sess),
    'player',  to_jsonb(v_pl)
  );
end;
$$;

create or replace function public.join_game_room(
  p_code     text,
  p_name     text,
  p_color    text default '#ef4444',
  p_gov      text default 'republic',
  p_password text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := auth.uid();
  v_code  text := upper(trim(coalesce(p_code, '')));
  v_name  text := left(trim(coalesce(p_name, '')), 20);
  v_sess  public.game_sessions;
  v_pl    public.players;
  v_cnt   int;
  v_color text;
begin
  if v_uid is null then
    raise exception 'Требуется вход в аккаунт' using errcode = '42501';
  end if;
  if v_code = '' then
    return jsonb_build_object('ok', false, 'reason', 'empty_code');
  end if;
  if v_name = '' then
    return jsonb_build_object('ok', false, 'reason', 'empty_name');
  end if;

  v_color := lower(trim(coalesce(p_color, '')));
  if v_color !~ '^#[0-9a-f]{6}' and v_color !~ '^#[0-9a-f]{3}' then
    v_color := '#ef4444';
  end if;

  select * into v_sess
    from public.game_sessions
   where code = v_code
     for update;

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  -- E-23: закрытая комната — только по паролю
  if coalesce(v_sess.is_private, false) and v_sess.join_password_hash is not null then
    if extensions.crypt(coalesce(p_password, ''), v_sess.join_password_hash) <> v_sess.join_password_hash then
      return jsonb_build_object('ok', false, 'reason', 'bad_password');
    end if;
  end if;

  perform set_config('nexus.trusted', 'on', true);

  -- 1. «Найти или создать»: если у этого аккаунта УЖЕ есть игрок в этой комнате — возвращаем его!
  select * into v_pl
    from public.players
   where game_session_id = v_sess.id
     and owner_user_id   = v_uid
   limit 1;

  if found then
    return jsonb_build_object(
      'ok', true,
      'rejoined', true,
      'session', to_jsonb(v_sess),
      'player',  to_jsonb(v_pl)
    );
  end if;

  -- 2. Если есть бесхозный игрок с таким же именем (старое сохранение) — привязываем его
  update public.players
     set owner_user_id = v_uid
   where id = (
     select id from public.players
      where game_session_id = v_sess.id
        and owner_user_id is null
        and lower(trim(name)) = lower(v_name)
      limit 1
   )
  returning * into v_pl;

  if found then
    return jsonb_build_object(
      'ok', true,
      'rejoined', true,
      'session', to_jsonb(v_sess),
      'player',  to_jsonb(v_pl)
    );
  end if;

  -- 3. Создание нового участника: проверяем статус и лимит комнаты
  if v_sess.status = 'finished' then
    return jsonb_build_object('ok', false, 'reason', 'finished');
  end if;

  select count(*) into v_cnt from public.players where game_session_id = v_sess.id;
  if v_cnt >= coalesce(v_sess.max_players, 4) then
    return jsonb_build_object('ok', false, 'reason', 'room_full');
  end if;

  insert into public.players (
    name, color, government_type, game_session_id, owner_user_id,
    is_active, money, bricks_reserve, steel_reserve, energy_reserve,
    population, stability, avatar, is_admin
  ) values (
    v_name,
    v_color,
    coalesce(nullif(trim(p_gov), ''), 'republic'),
    v_sess.id, v_uid,
    true, 15000, 800, 600, 600,
    10, 100, '🏛️', false
  )
  returning * into v_pl;

  if v_sess.host_id is null then
    update public.game_sessions set host_id = v_pl.id where id = v_sess.id returning * into v_sess;
  end if;

  return jsonb_build_object(
    'ok', true,
    'rejoined', false,
    'session', to_jsonb(v_sess),
    'player',  to_jsonb(v_pl)
  );
end;
$$;

-- ── Список комнат: приватность и размер ───────────────────
create or replace function public.lobby_rooms()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(row_to_json(x)::jsonb), '[]'::jsonb)
    from (
      select s.id, s.code, s.status, s.created_at,
             coalesce(s.is_private, false) as is_private,
             coalesce(s.max_players, 4)    as max_players,
             (select count(*) from public.players p where p.game_session_id = s.id) as players
        from public.game_sessions s
       where s.status in ('lobby', 'active')
       order by s.created_at desc
       limit 30
    ) x;
$$;

revoke execute on function public.lobby_rooms() from public, anon;
grant  execute on function public.lobby_rooms() to authenticated;


revoke execute on function public.create_game_room(text, text, text, boolean, text, int) from public, anon;
grant  execute on function public.create_game_room(text, text, text, boolean, text, int) to authenticated;
revoke execute on function public.join_game_room(text, text, text, text, text) from public, anon;
grant  execute on function public.join_game_room(text, text, text, text, text) to authenticated;

notify pgrst, 'reload schema';

select
  (select count(*) from information_schema.columns
    where table_schema = 'public' and table_name = 'game_sessions'
      and column_name in ('is_private', 'join_password_hash', 'max_players'))      as "колонки комнаты (нужно 3)",
  (select count(*) from pg_proc
    where pronamespace = 'public'::regnamespace and proname = 'create_game_room'
      and pronargs = 6)                                                            as "create_game_room (нужно 1)",
  (select count(*) from pg_proc
    where pronamespace = 'public'::regnamespace and proname = 'join_game_room'
      and pronargs = 5)                                                            as "join_game_room (нужно 1)";
