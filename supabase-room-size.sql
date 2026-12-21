-- ============================================================
--  NEXUS — РАЗМЕР КОМНАТЫ ДО 8 ИГРОКОВ (E-36)
--
--  Лимит «4 игрока» был жёстко зашит в create_game_room и add_bot, хотя
--  карта 18×12 (216 гексов) спокойно вмещает больше государств.
--  Теперь:
--    • хост выбирает 2..8 игроков при создании комнаты;
--    • боты добавляются до этого же лимита (имён и цветов хватает на 10);
--    • join_game_room уже читает max_players из комнаты — не менялся.
--
--  ЗАПУСК: Supabase → SQL Editor → Run. Идемпотентно.
-- ============================================================

create or replace function public.create_game_room(
  p_name        text,
  p_color       text    default '#ef4444',
  p_gov         text    default 'republic',
  p_private     boolean default false,
  p_password    text    default null,
  p_max_players int     default 4,
  p_round_minutes int   default 60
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
  v_round int;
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

  -- E-36: игроков в комнате 2..8 (карта 18×12 — места хватает)
  v_max := least(8, greatest(2, coalesce(p_max_players, 4)));

  -- E-25: длительность матча 5..180 минут (по умолчанию 60)
  v_round := least(180, greatest(5, coalesce(p_round_minutes, 60))) * 60;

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
      insert into public.game_sessions (code, status, is_private, max_players, round_seconds)
      values (v_code, 'lobby', coalesce(p_private, false), v_max, v_round)
      returning * into v_sess;
      exit;
    exception when unique_violation then
      if v_try >= 10 then raise; end if;
    end;
  end loop;

  -- E-34: хэш пароля — только в закрытую room_secrets
  if v_hash is not null then
    insert into public.room_secrets (session_id, pass_hash)
    values (v_sess.id, v_hash)
    on conflict (session_id) do update
      set pass_hash = excluded.pass_hash, updated_at = now();
  end if;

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
  v_names  text[] := array['Барон фон Бот', 'Аврора', 'Хан Тимур', 'Канцлер Мерк', 'Сэр Ланселот',
                           'Графиня Лис', 'Маркиз Тень', 'Адмирал Норд', 'Султан Рашид', 'Регент Ольга'];
  v_colors text[] := array['#22c55e', '#3b82f6', '#a855f7', '#f97316', '#14b8a6', '#eab308',
                           '#ec4899', '#0ea5e9', '#84cc16', '#f43f5e'];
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
  -- E-36: лимит берём из комнаты (2..8), а не из старой константы 4
  if v_cnt >= coalesce(v_sess.max_players, 4) then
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

revoke execute on function public.create_game_room(text, text, text, boolean, text, int, int) from public, anon;
grant  execute on function public.create_game_room(text, text, text, boolean, text, int, int) to authenticated;
revoke execute on function public.add_bot(uuid) from public, anon;
grant  execute on function public.add_bot(uuid) to authenticated;

notify pgrst, 'reload schema';

select
  (select count(*) from pg_proc
    where pronamespace = 'public'::regnamespace and proname = 'create_game_room'
      and prosrc like '%least(8%')                                        as "лимит 8 в create (нужно 1)",
  (select count(*) from pg_proc
    where pronamespace = 'public'::regnamespace and proname = 'add_bot'
      and prosrc like '%v_sess.max_players%')                              as "боты по лимиту комнаты (нужно 1)";
