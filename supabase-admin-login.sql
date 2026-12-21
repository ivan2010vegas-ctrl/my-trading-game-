-- ============================================================
--  NEXUS — ВХОД В /admin ПО ПАРОЛЮ
--
--  ЗАЧЕМ: права админа выдаются аккаунту (auth.uid()). Игроки входят
--  анонимно, и после смены устройства / чистки данных браузера uid
--  становится другим — старый админ «терялся». Теперь админку можно
--  открыть с любого устройства, введя один пароль.
--
--  КАК РАБОТАЕТ (безопасно):
--    • пароль хранится ТОЛЬКО на сервере, в таблице без доступа клиентов,
--      и в виде bcrypt-хэша (pgcrypto) — в JS-бандл он не попадает;
--    • функция admin_login(p_password) проверяет пароль и добавляет
--      ТЕКУЩИЙ auth.uid() в public.admins;
--    • 10 неверных попыток за 10 минут — блокировка для этого аккаунта;
--    • сменить пароль можно только из SQL Editor (admin_set_password),
--      клиенту это право не выдано.
--
--  ЗАПУСК: Supabase → SQL Editor → Run. Файл идемпотентный (можно
--  запускать повторно, пароль останется прежним).
--
--  ⚠ ПАРОЛЬ 12345 — СЛАБЫЙ. Он стоит только как начальный. Смените его:
--     select public.admin_set_password('ваш-новый-пароль');
-- ============================================================

-- bcrypt живёт в схеме extensions (в Supabase pgcrypto уже установлен)
create extension if not exists pgcrypto with schema extensions;

do $crypto$
begin
  if to_regprocedure('extensions.crypt(text,text)') is null then
    raise exception 'Нет pgcrypto в схеме extensions. Включите его: Dashboard → Database → Extensions → pgcrypto';
  end if;
  if to_regprocedure('extensions.gen_salt(text)') is null
     and to_regprocedure('extensions.gen_salt(text,integer)') is null then
    raise exception 'В pgcrypto нет gen_salt — включите pgcrypto заново';
  end if;
end
$crypto$;

-- ── Страховка: таблица админов и is_admin (вдруг supabase-admin.sql не применён) ──
create table if not exists public.admins (
  user_id    uuid primary key,
  note       text,
  created_at timestamptz not null default now()
);

alter table public.admins enable row level security;
-- Политик НЕТ, прав у клиента НЕТ: список админов из браузера не читается и не правится.
revoke all on public.admins from anon, authenticated;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.admins where user_id = auth.uid());
$$;

revoke execute on function public.is_admin() from public, anon;
grant  execute on function public.is_admin() to authenticated;

-- ── Хранилище пароля ────────────────────────────────────────
create table if not exists public.admin_secrets (
  id         text primary key,
  pass_hash  text not null,
  updated_at timestamptz not null default now()
);

alter table public.admin_secrets enable row level security;
-- Политик НЕТ и прав НЕТ: клиент не может ни прочитать, ни записать хэш.
revoke all on public.admin_secrets from anon, authenticated;

-- ── Журнал попыток входа (защита от перебора) ──────────────
create table if not exists public.admin_login_attempts (
  id         bigserial primary key,
  user_id    uuid not null,
  ok         boolean not null default false,
  created_at timestamptz not null default now()
);

alter table public.admin_login_attempts enable row level security;
revoke all on public.admin_login_attempts from anon, authenticated;

create index if not exists admin_login_attempts_uid_time_idx
  on public.admin_login_attempts (user_id, created_at desc);

-- ── Смена пароля (только SQL Editor / service_role) ────────
create or replace function public.admin_set_password(p_password text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pwd text := coalesce(p_password, '');
begin
  if length(v_pwd) < 5 then
    raise exception 'Пароль слишком короткий (минимум 5 символов)';
  end if;

  insert into public.admin_secrets (id, pass_hash, updated_at)
  values ('admin', extensions.crypt(v_pwd, extensions.gen_salt('bf')), now())
  on conflict (id) do update
    set pass_hash  = excluded.pass_hash,
        updated_at = now();
end;
$$;

-- Начальный пароль: 12345. Если он уже задан — НЕ перезаписываем
-- (иначе повторный запуск файла сбрасывал бы ваш новый пароль).
do $seed$
begin
  if not exists (select 1 from public.admin_secrets where id = 'admin') then
    perform public.admin_set_password('12345');
  end if;
end
$seed$;

revoke execute on function public.admin_set_password(text) from public, anon, authenticated;

-- ── Вход по паролю ─────────────────────────────────────────
create or replace function public.admin_login(p_password text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := auth.uid();
  v_hash  text;
  v_fails int;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'reason', 'no_auth');
  end if;

  -- 10 неудач за 10 минут — пауза (пароль вроде 12345 иначе перебирается мгновенно)
  select count(*) into v_fails
    from public.admin_login_attempts
   where user_id = v_uid
     and ok = false
     and created_at > now() - interval '10 minutes';

  if v_fails >= 10 then
    return jsonb_build_object('ok', false, 'reason', 'too_many_attempts');
  end if;

  select pass_hash into v_hash from public.admin_secrets where id = 'admin';
  if v_hash is null then
    return jsonb_build_object('ok', false, 'reason', 'no_password_set');
  end if;

  if extensions.crypt(coalesce(p_password, ''), v_hash) <> v_hash then
    insert into public.admin_login_attempts (user_id, ok) values (v_uid, false);
    return jsonb_build_object('ok', false, 'reason', 'bad_password');
  end if;

  insert into public.admin_login_attempts (user_id, ok) values (v_uid, true);

  insert into public.admins (user_id, note)
  values (v_uid, 'вход по паролю ' || to_char(now(), 'YYYY-MM-DD'))
  on conflict (user_id) do nothing;

  return jsonb_build_object('ok', true);
end;
$$;

revoke execute on function public.admin_login(text) from public, anon;
grant  execute on function public.admin_login(text) to authenticated;

-- ── Выход из админки (снять права с ТЕКУЩЕГО аккаунта) ─────
create or replace function public.admin_logout()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'reason', 'no_auth');
  end if;
  delete from public.admins where user_id = v_uid;
  return jsonb_build_object('ok', true);
end;
$$;

revoke execute on function public.admin_logout() from public, anon;
grant  execute on function public.admin_logout() to authenticated;

-- ── Права на уже существующие админ-функции ────────────────
-- (на случай, если supabase-admin.sql применялся частично:
--  без GRANT функция есть, но клиент получит «функция не найдена»)
do $grants$
declare
  f text;
begin
  for f in select unnest(array[
    'admin_update_player(uuid,text,text,numeric,numeric)',
    'admin_adjust_money(uuid,numeric)',
    'admin_delete_player(uuid)',
    'admin_delete_territory(uuid)',
    'admin_delete_territories_of(uuid)',
    'admin_toggle_capital(uuid)',
    'admin_set_territory_owner(uuid,uuid)',
    'admin_update_stock(uuid,numeric,jsonb)',
    'admin_end_session(uuid,uuid)',
    'admin_delete_session(uuid)'
  ]) loop
    begin
      execute format('grant execute on function public.%s to authenticated', f);
    exception when undefined_function then
      raise notice 'Нет функции public.% — пропускаю (примените supabase-admin.sql)', f;
    end;
  end loop;
end
$grants$;

notify pgrst, 'reload schema';

-- ── Проверка ───────────────────────────────────────────────
select
  (select count(*) from public.admin_secrets where id = 'admin')          as "пароль задан (нужно 1)",
  (select count(*) from pg_proc
    where pronamespace = 'public'::regnamespace
      and proname in ('admin_login','admin_logout','admin_set_password'))  as "функции входа (нужно 3)",
  (select count(*) from public.admins)                                    as "админов сейчас";
