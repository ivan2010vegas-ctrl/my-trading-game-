-- ⛔ B-02: ЗАЩИТА ОТ ПОВТОРНОГО ЗАПУСКА УСТАРЕВШЕГО СКРИПТА
-- Этот файл переопределяет функции/политики более поздних миграций и после
-- supabase-b-complete.sql ОТКАТИЛ БЫ защиту БД. Поэтому он отказывается запускаться.
-- Актуальный порядок установки — в файле SQL-ПОРЯДОК.md.
do $guard$
begin
  if to_regclass('public.nexus_migrations') is not null then
    if exists (select 1 from public.nexus_migrations where name = 'b-complete') then
      raise exception 'ФАЙЛ УСТАРЕЛ: база уже обновлена до supabase-b-complete.sql. Повторный запуск откатил бы защиту. См. SQL-ПОРЯДОК.md'
        using errcode = 'P0001';
    end if;
  end if;
end
$guard$;
-- ============================================================
--  NEXUS — БЕЗОПАСНОСТЬ: Supabase Auth + RLS + права на функции
--
--  ЗАПУСК: Supabase -> SQL Editor -> New query -> вставить -> Run
--  ЗАПУСКАТЬ ПОСЛЕ supabase-setup-all.sql и supabase-fix-economy.sql
--
--  ЧТО ЛЕЧИТ (найдено при аудите):
--   1. Открытые политики public_all на money_ledger / game_ticks /
--      global_locks — позволяли подделывать бухгалтерию и сбрасывать
--      блокировки экономики.
--   2. add_balance / add_player_resources без проверки владельца —
--      позволяли начислить деньги ЛЮБОМУ игроку.
--   3. EXECUTE у PUBLIC по умолчанию — любой клиент мог вызвать
--      привилегированные функции.
--   4. Клиент передавал p_id — сервер не знал, кто именно вызывает.
--
--  ГЛАВНЫЙ ПРИНЦИП: сервер сам определяет игрока по auth.uid().
--  Клиент больше НЕ передаёт id — он его не знает.
-- ============================================================


-- ════════════════════════════════════════════════════════════
--  1. ПРИВЯЗКА ИГРОКА К АККАУНТУ AUTH
--  Добавляем owner_user_id. Существующий players.id НЕ трогаем —
--  сохранения и игровые идентификаторы остаются рабочими.
-- ════════════════════════════════════════════════════════════
alter table public.players
  add column if not exists owner_user_id uuid;

alter table public.profiles
  add column if not exists owner_user_id uuid;

create index if not exists players_owner_user_idx  on public.players (owner_user_id);
create index if not exists profiles_owner_user_idx on public.profiles (owner_user_id);


-- ════════════════════════════════════════════════════════════
--  2. КТО Я? — сервер определяет игрока по токену
--  Эти функции НЕ принимают id: они смотрят на auth.uid().
--  Подделать нельзя — токен подписан Supabase.
-- ════════════════════════════════════════════════════════════
create or replace function public.current_player_id()
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select id from public.players
  where owner_user_id = auth.uid()
  limit 1;
$$;

create or replace function public.current_profile_id()
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select id from public.profiles
  where owner_user_id = auth.uid()
  limit 1;
$$;

-- Игровая сессия текущего игрока (нужна для тика экономики)
create or replace function public.current_session_id()
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select game_session_id from public.players
  where owner_user_id = auth.uid()
  limit 1;
$$;


-- ════════════════════════════════════════════════════════════
--  3. ПРИВЯЗКА СУЩЕСТВУЮЩЕГО ИГРОКА (миграция)
--  Игроки, созданные до внедрения Auth, не имеют owner_user_id.
--  Функция позволяет «забрать» СВОЕГО игрока один раз.
--  Забрать можно только игрока без владельца.
-- ════════════════════════════════════════════════════════════
create or replace function public.claim_player(p_player uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'Требуется вход в аккаунт';
  end if;

  update public.players
     set owner_user_id = v_uid
   where id = p_player
     and owner_user_id is null;   -- только бесхозного

  return found;
end;
$$;


-- ════════════════════════════════════════════════════════════
--  4. БЕЗОПАСНЫЕ ОПЕРАЦИИ НАД СВОИМИ РЕСУРСАМИ
--  Клиент вызывает их БЕЗ id — сервер сам знает, кто это.
-- ════════════════════════════════════════════════════════════
create or replace function public.add_my_resources(
  d_money    numeric default 0,
  d_bricks   numeric default 0,
  d_steel    numeric default 0,
  d_energy   numeric default 0,
  d_bombs    numeric default 0,
  d_details  numeric default 0,
  d_tax      numeric default 0,
  d_pop      numeric default 0,
  d_soldiers numeric default 0,
  d_rockets  numeric default 0,
  d_tanks    numeric default 0,
  d_planes   numeric default 0
)
returns public.players
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pid uuid := public.current_player_id();
begin
  if v_pid is null then
    raise exception 'Игрок не найден для текущего аккаунта';
  end if;

  -- Отрицательные суммы через эту функцию запрещены:
  -- для списания есть spend_my_resources (она проверяет достаток).
  if d_money < 0 or d_bricks < 0 or d_steel < 0 or d_energy < 0
     or d_bombs < 0 or d_details < 0 or d_tax < 0 or d_pop < 0
     or d_soldiers < 0 or d_rockets < 0 or d_tanks < 0 or d_planes < 0 then
    raise exception 'add_my_resources принимает только неотрицательные значения';
  end if;

  return public.add_player_resources(
    v_pid, d_money, d_bricks, d_steel, d_energy, d_bombs,
    d_details, d_tax, d_pop, d_soldiers, d_rockets, d_tanks
  );
end;
$$;

create or replace function public.spend_my_resources(
  d_money    numeric default 0,
  d_bricks   numeric default 0,
  d_steel    numeric default 0,
  d_energy   numeric default 0,
  d_soldiers numeric default 0,
  d_rockets  numeric default 0,
  d_tanks    numeric default 0,
  d_bombs    numeric default 0,
  d_details  numeric default 0
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pid uuid := public.current_player_id();
begin
  if v_pid is null then
    raise exception 'Игрок не найден для текущего аккаунта';
  end if;
  return public.spend_player_resources(
    v_pid, d_money, d_bricks, d_steel, d_energy,
    d_soldiers, d_rockets, d_tanks, d_bombs, d_details
  );
end;
$$;

-- Тик экономики для СВОЕЙ сессии (клиент не передаёт чужую)
create or replace function public.run_my_economy_tick()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sid uuid := public.current_session_id();
begin
  if v_sid is null then
    return jsonb_build_object('ok', false, 'reason', 'no_session');
  end if;
  return public.run_economy_tick(v_sid);
end;
$$;

-- Запись в бухгалтерию ТОЛЬКО от своего имени
create or replace function public.log_my_money(
  p_kind text, p_source text, p_amount numeric
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pid uuid := public.current_player_id();
  v_sid uuid := public.current_session_id();
begin
  if v_pid is null then
    raise exception 'Игрок не найден для текущего аккаунта';
  end if;
  if p_kind not in ('faucet','transfer','sink') then
    raise exception 'Недопустимая категория: %', p_kind;
  end if;
  if p_amount < 0 then
    raise exception 'Сумма не может быть отрицательной';
  end if;
  insert into public.money_ledger (session_id, player_id, kind, source, amount)
  values (v_sid, v_pid, p_kind, p_source, p_amount);
end;
$$;


-- ════════════════════════════════════════════════════════════
--  5. ПРАВА НА ФУНКЦИИ
--  PostgreSQL по умолчанию даёт EXECUTE роли PUBLIC.
--  Отзываем у клиентских ролей всё привилегированное.
-- ════════════════════════════════════════════════════════════

-- Внутренние функции: клиент вызывать НЕ должен
revoke execute on function public.add_player_resources(uuid,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric) from public, anon, authenticated;
revoke execute on function public.spend_player_resources(uuid,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric) from public, anon, authenticated;
revoke execute on function public.add_profile_balance(uuid,numeric) from public, anon, authenticated;
revoke execute on function public.add_balance(uuid,numeric)         from public, anon, authenticated;
revoke execute on function public.log_money(uuid,uuid,text,text,numeric) from public, anon, authenticated;
revoke execute on function public.run_economy_tick(uuid)            from public, anon, authenticated;
revoke execute on function public.try_lock(text,int)                from public, anon, authenticated;
revoke execute on function public.claim_player(uuid)                from public, anon;
revoke execute on function public.check_building_limit()            from public, anon, authenticated;

-- Безопасные обёртки: доступны только вошедшим
grant execute on function public.current_player_id()  to authenticated;
grant execute on function public.current_profile_id() to authenticated;
grant execute on function public.current_session_id() to authenticated;
grant execute on function public.claim_player(uuid)   to authenticated;
grant execute on function public.add_my_resources(numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric) to authenticated;
grant execute on function public.spend_my_resources(numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric) to authenticated;
grant execute on function public.run_my_economy_tick() to authenticated;
grant execute on function public.log_my_money(text,text,numeric) to authenticated;

-- try_lock нужен клиенту для планировщика рынка. Оставляем,
-- но только вошедшим и только для известных задач.
grant execute on function public.try_lock(text,int) to authenticated;


-- ════════════════════════════════════════════════════════════
--  6. RLS: доступ по владельцу
-- ════════════════════════════════════════════════════════════

-- ── players ──
-- Читать могут все вошедшие: карте нужны данные других стран.
-- Изменять — только свою строку.
alter table public.players enable row level security;
drop policy if exists "public_all"        on public.players;
drop policy if exists "players_read"      on public.players;
drop policy if exists "players_insert_own" on public.players;
drop policy if exists "players_update_own" on public.players;
drop policy if exists "players_delete_own" on public.players;

create policy "players_read" on public.players
  for select to authenticated using (true);

create policy "players_insert_own" on public.players
  for insert to authenticated
  with check (owner_user_id = auth.uid());

create policy "players_update_own" on public.players
  for update to authenticated
  using (owner_user_id = auth.uid())
  with check (owner_user_id = auth.uid());

create policy "players_delete_own" on public.players
  for delete to authenticated
  using (owner_user_id = auth.uid());

-- ── profiles ──
-- Список игроков нужен бирже, но менять можно только свой профиль.
alter table public.profiles enable row level security;
drop policy if exists "public_all"          on public.profiles;
drop policy if exists "profiles_read"       on public.profiles;
drop policy if exists "profiles_insert_own" on public.profiles;
drop policy if exists "profiles_update_own" on public.profiles;

create policy "profiles_read" on public.profiles
  for select to authenticated using (true);

create policy "profiles_insert_own" on public.profiles
  for insert to authenticated
  with check (owner_user_id = auth.uid());

create policy "profiles_update_own" on public.profiles
  for update to authenticated
  using (owner_user_id = auth.uid())
  with check (owner_user_id = auth.uid());

-- ── money_ledger ──
-- Игрок видит ТОЛЬКО свои записи. Вставка — через log_my_money.
alter table public.money_ledger enable row level security;
drop policy if exists "public_all"       on public.money_ledger;
drop policy if exists "ledger_read_own"  on public.money_ledger;

create policy "ledger_read_own" on public.money_ledger
  for select to authenticated
  using (player_id = public.current_player_id());

-- game_ticks и global_locks остаются БЕЗ политик:
-- прямого доступа нет ни у кого, только через SECURITY DEFINER.


-- ════════════════════════════════════════════════════════════
--  7. ПРОВЕРКА
-- ════════════════════════════════════════════════════════════

-- Политики: у money_ledger/game_ticks/global_locks НЕ должно быть public_all
select tablename, policyname, cmd, roles
from pg_policies
where schemaname = 'public'
  and tablename in ('money_ledger','game_ticks','global_locks','players','profiles')
order by tablename, policyname;

-- Права: у add_player_resources/add_balance НЕ должно быть anon/authenticated
select p.proname as "функция",
       coalesce(array_to_string(p.proacl, ' | '), '(по умолчанию: EXECUTE у PUBLIC)') as "права"
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in ('add_player_resources','spend_player_resources','add_balance',
                    'log_money','run_economy_tick','add_my_resources','spend_my_resources')
order by p.proname;

-- ============================================================
--  ПОСЛЕ ЗАПУСКА:
--  1. Включите анонимный вход: Supabase -> Authentication ->
--     Sign In / Providers -> Anonymous sign-ins -> Enable
--  2. Перезапустите игру. Клиент сам войдёт анонимно.
-- ============================================================
