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
--  ИЗОЛЯЦИЯ КОМНАТ — ИСПРАВЛЕННАЯ ВЕРСИЯ
--
--  ЗАПУСК: Supabase -> SQL Editor
--
--  ЧТО ИСПРАВЛЕНО ПО СРАВНЕНИЮ С ПЕРВОЙ ВЕРСИЕЙ:
--
--   1. Политики удаляются ДИНАМИЧЕСКИ по pg_policies, а не по
--      угаданным именам. Раньше terr_write и public_all оставались —
--      а permissive-политики объединяются через OR, поэтому
--      using(true) полностью перекрывал проверку комнаты.
--
--   2. Уникальные ограничения координат ищутся в pg_indexes и
--      удаляются ВСЕ. Раньше удалялось одно имя, а в базе их два
--      (territories_hex_unique и territories_x_y_unique).
--
--   3. Функция init_session_map ЗАКРЫТА от клиента полностью.
--      Вызывается только триггером при создании комнаты.
--
--   4. Ничего не удаляется вслепую: где удаление нужно — сначала
--      считается, сколько строк будет затронуто.
--
--   5. RLS проверяет ЧЛЕНСТВО в комнате, а не current_session_id()
--      с LIMIT 1 — тот мог вернуть не ту комнату, если аккаунт
--      состоит в нескольких.
--
--  Скрипт безопасный — можно запускать повторно.
-- ============================================================

-- ════════════════════════════════════════════════════════════
--  1. ДОБАВЛЯЕМ session_id (если его нет)
-- ════════════════════════════════════════════════════════════
alter table public.territories   add column if not exists session_id uuid;
alter table public.map_terrain   add column if not exists session_id uuid;
alter table public.hex_resources add column if not exists session_id uuid;
alter table public.buildings     add column if not exists session_id uuid;
alter table public.map_tanks     add column if not exists session_id uuid;

-- ── ЗАПОЛНЕНИЕ: привязываем существующие строки к комнате владельца ──
-- Это НЕ удаление — данные сохраняются и получают комнату.
update public.territories t set session_id = p.game_session_id
  from public.players p
 where t.owner_id = p.id and t.session_id is null;

update public.buildings b set session_id = coalesce(
         (select t.session_id from public.territories t where t.id = b.territory_id),
         (select p.game_session_id from public.players p where p.id = b.owner_id))
 where b.session_id is null;

update public.map_tanks m set session_id = p.game_session_id
  from public.players p
 where m.owner_id = p.id and m.session_id is null;


-- ════════════════════════════════════════════════════════════
--  2. ОТЧЁТ: что осталось без комнаты (ДО любых удалений)
--  Показывает ТОЧНОЕ число строк, которые нельзя привязать.
--  Ничего не удаляет.
-- ════════════════════════════════════════════════════════════
do $$
declare
  v_t int; v_b int; v_m int; v_terr int; v_hr int;
begin
  select count(*) into v_t    from public.territories   where session_id is null;
  select count(*) into v_b    from public.buildings     where session_id is null;
  select count(*) into v_m    from public.map_tanks     where session_id is null;
  select count(*) into v_terr from public.map_terrain   where session_id is null;
  select count(*) into v_hr   from public.hex_resources where session_id is null;
  raise notice '';
  raise notice '=== СТРОКИ БЕЗ КОМНАТЫ ===';
  raise notice '  territories   (занятые гексы):  %', v_t;
  raise notice '  buildings     (здания):         %', v_b;
  raise notice '  map_tanks     (танки):          %', v_m;
  raise notice '  map_terrain   (ландшафт):       %  ← общая карта', v_terr;
  raise notice '  hex_resources (месторождения):  %  ← общая карта', v_hr;
  raise notice '';
  raise notice 'Ландшафт и месторождения ПРИВЯЗЫВАЮТСЯ к существующим';
  raise notice 'комнатам ниже, а не удаляются. Общая карта сохраняется';
  raise notice 'как основа для всех уже созданных комнат.';
  raise notice '';
end $$;

-- ── B-04: СНАЧАЛА снимаем глобальные уникальные (x,y), ПОТОМ копируем карту ──
-- Раньше копирование шло до удаления индексов: «on conflict do nothing» молча
-- ничего не вставлял (координаты уже были заняты общей картой).
do $$
declare r record;
begin
  for r in
    select c.conrelid::regclass::text as tbl, c.conname as nm
      from pg_constraint c
     where c.contype = 'u'
       and c.conrelid in ('public.territories'::regclass, 'public.map_terrain'::regclass, 'public.hex_resources'::regclass)
       and (select array_agg(a.attname::text order by a.attname::text)
              from unnest(c.conkey) k
              join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k)
           = array['x','y']
  loop
    execute format('alter table %s drop constraint %I', r.tbl, r.nm);
  end loop;

  for r in
    select i.relname as nm
      from pg_index x
      join pg_class i on i.oid = x.indexrelid
     where x.indrelid in ('public.territories'::regclass, 'public.map_terrain'::regclass, 'public.hex_resources'::regclass)
       and x.indisunique and not x.indisprimary and x.indnatts = 2
       and (select array_agg(a.attname::text order by a.attname::text)
              from unnest(x.indkey) k
              join pg_attribute a on a.attrelid = x.indrelid and a.attnum = k)
           = array['x','y']
       and not exists (select 1 from pg_constraint c where c.conindid = x.indexrelid)
  loop
    execute format('drop index if exists public.%I', r.nm);
  end loop;
end $$;

-- ── Привязываем общую карту к существующим комнатам ──
-- Старая карта была одна на всех. Чтобы ничего не потерять,
-- копируем её в каждую комнату, где ещё нет своей карты.
do $$
declare r record; v_n int := 0;
begin
  for r in
    select id from public.game_sessions
     where not exists (select 1 from public.map_terrain mt where mt.session_id = game_sessions.id)
  loop
    -- Ландшафт: копия существующей карты (или пусто — тогда создаст триггер)
    insert into public.map_terrain (session_id, x, y, terrain, seed)
    select r.id, x, y, terrain, seed
      from public.map_terrain
     where session_id is null
    on conflict do nothing;

    -- Месторождения: копия
    insert into public.hex_resources (session_id, x, y, resource_type, bonus_percent, is_claimed, claimed_by)
    select r.id, x, y, resource_type, bonus_percent, false, null
      from public.hex_resources
     where session_id is null
    on conflict do nothing;

    v_n := v_n + 1;
  end loop;
  raise notice 'Карта скопирована в % комнат(ы)', v_n;
end $$;

-- Удаляем ТОЛЬКО исходные общие строки, и только если они
-- действительно скопированы (иначе оставляем как есть).
do $$
declare v_terr int; v_hr int;
begin
  select count(*) into v_terr from public.map_terrain   where session_id is null;
  select count(*) into v_hr   from public.hex_resources where session_id is null;

  -- Ничего не удаляем, если карта не привязалась ни к одной комнате
  if v_terr > 0 and exists (select 1 from public.map_terrain where session_id is not null) then
    delete from public.map_terrain where session_id is null;
    raise notice 'Общая карта ландшафта (% строк) удалена после копирования', v_terr;
  elsif v_terr > 0 then
    raise notice 'ВНИМАНИЕ: общий ландшафт (% строк) оставлен — нет комнат для копии', v_terr;
  end if;

  if v_hr > 0 and exists (select 1 from public.hex_resources where session_id is not null) then
    delete from public.hex_resources where session_id is null;
    raise notice 'Общие месторождения (% строк) удалены после копирования', v_hr;
  elsif v_hr > 0 then
    raise notice 'ВНИМАНИЕ: общие месторождения (% строк) оставлены', v_hr;
  end if;
end $$;


-- ════════════════════════════════════════════════════════════
--  3. УДАЛЯЕМ ВСЕ СТАРЫЕ УНИКАЛЬНЫЕ ОГРАНИЧЕНИЯ ПО (x,y)
--  Ищем их в системном каталоге, а не угадываем имена.
-- ════════════════════════════════════════════════════════════
do $$
declare
  r record;
begin
  -- ── territories ──
  for r in
    select c.conname
      from pg_constraint c
      join pg_class t on t.oid = c.conrelid
      join pg_namespace n on n.oid = t.relnamespace
     where n.nspname = 'public' and t.relname = 'territories'
       and c.contype = 'u'
       and (select array_agg(a.attname::text order by a.attname::text)
              from unnest(c.conkey) k
              join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k)
           = array['x','y']
  loop
    execute format('alter table public.territories drop constraint %I', r.conname);
    raise notice 'Удалено ограничение territories.%', r.conname;
  end loop;

  -- уникальные индексы (не ограничения) по (x,y)
  for r in
    select i.relname
      from pg_index x
      join pg_class i on i.oid = x.indexrelid
      join pg_class t on t.oid = x.indrelid
      join pg_namespace n on n.oid = t.relnamespace
     where n.nspname = 'public' and t.relname = 'territories'
       and x.indisunique and not x.indisprimary
       and x.indnatts = 2
       and (select array_agg(a.attname::text order by a.attname::text)
              from unnest(x.indkey) k
              join pg_attribute a on a.attrelid = x.indrelid and a.attnum = k)
           = array['x','y']
       and not exists (select 1 from pg_constraint c where c.conindid = x.indexrelid)
  loop
    execute format('drop index if exists public.%I', r.relname);
    raise notice 'Удалён индекс public.%', r.relname;
  end loop;

  -- ── map_terrain и hex_resources ──
  for r in
    select t.relname as tbl, i.relname as idx
      from pg_index x
      join pg_class i on i.oid = x.indexrelid
      join pg_class t on t.oid = x.indrelid
      join pg_namespace n on n.oid = t.relnamespace
     where n.nspname = 'public' and t.relname in ('map_terrain','hex_resources')
       and x.indisunique and not x.indisprimary
       and x.indnatts = 2
       and (select array_agg(a.attname::text order by a.attname::text)
              from unnest(x.indkey) k
              join pg_attribute a on a.attrelid = x.indrelid and a.attnum = k)
           = array['x','y']
       and not exists (select 1 from pg_constraint c where c.conindid = x.indexrelid)
  loop
    execute format('drop index if exists public.%I', r.idx);
    raise notice 'Удалён индекс public.%', r.idx;
  end loop;
end $$;

-- ── Новые уникальные индексы: координата уникальна ВНУТРИ комнаты ──
-- Нужен partial-индекс: строки без session_id не мешают.
create unique index if not exists territories_session_hex_unique
  on public.territories (session_id, x, y) where session_id is not null;

create unique index if not exists map_terrain_session_xy_unique
  on public.map_terrain (session_id, x, y) where session_id is not null;

create unique index if not exists hex_resources_session_xy_unique
  on public.hex_resources (session_id, x, y) where session_id is not null;

-- ── Для buildings и map_tanks уникальность НЕ нужна ──
-- На одном гексе может стоять несколько зданий (лимит 6).
-- Нужны обычные индексы для скорости.
create index if not exists buildings_session_hex_idx
  on public.buildings (session_id, hex_x, hex_y);

create index if not exists map_tanks_session_hex_idx
  on public.map_tanks (session_id, hex_x, hex_y);


-- ════════════════════════════════════════════════════════════
--  4. УДАЛЯЕМ ВСЕ СТАРЫЕ ПОЛИТИКИ (динамически, по pg_policies)
--  Это ключевое исправление: раньше terr_write и public_all
--  оставались, а permissive-политики объединяются через OR —
--  значит using(true) полностью перекрывал проверку комнаты.
-- ════════════════════════════════════════════════════════════
do $$
declare r record;
begin
  for r in
    select policyname, tablename
      from pg_policies
     where schemaname = 'public'
       and tablename in ('territories','map_terrain','hex_resources','buildings','map_tanks')
  loop
    execute format('drop policy if exists %I on public.%I', r.policyname, r.tablename);
    raise notice 'Удалена политика %.%', r.tablename, r.policyname;
  end loop;
end $$;

alter table public.territories   enable row level security;
alter table public.map_terrain   enable row level security;
alter table public.hex_resources enable row level security;
alter table public.buildings     enable row level security;
alter table public.map_tanks     enable row level security;

-- ── Проверка членства в комнате ──
-- Надёжнее, чем current_session_id() с LIMIT 1: если аккаунт
-- состоит в нескольких комнатах, LIMIT 1 вернул бы случайную.
create or replace function public.is_member_of(p_session uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.players
     where game_session_id = p_session
       and owner_user_id = auth.uid()
  );
$$;
grant execute on function public.is_member_of(uuid) to authenticated;

-- ── НОВЫЕ политики: доступ только к своей комнате ──
create policy "terr_read" on public.territories
  for select to authenticated
  using (public.is_member_of(session_id));

create policy "terr_insert" on public.territories
  for insert to authenticated
  with check (public.is_member_of(session_id));

create policy "terr_update" on public.territories
  for update to authenticated
  using (public.is_member_of(session_id))
  with check (public.is_member_of(session_id));

create policy "terr_delete" on public.territories
  for delete to authenticated
  using (public.is_member_of(session_id));

create policy "terrain_read" on public.map_terrain
  for select to authenticated
  using (public.is_member_of(session_id));

create policy "hexres_read" on public.hex_resources
  for select to authenticated
  using (public.is_member_of(session_id));

create policy "build_read" on public.buildings
  for select to authenticated
  using (public.is_member_of(session_id));

create policy "build_insert" on public.buildings
  for insert to authenticated
  with check (public.is_member_of(session_id));

create policy "build_update" on public.buildings
  for update to authenticated
  using (public.is_member_of(session_id))
  with check (public.is_member_of(session_id));

create policy "build_delete" on public.buildings
  for delete to authenticated
  using (public.is_member_of(session_id));

create policy "tanks_read" on public.map_tanks
  for select to authenticated
  using (public.is_member_of(session_id));

create policy "tanks_insert" on public.map_tanks
  for insert to authenticated
  with check (public.is_member_of(session_id));

create policy "tanks_update" on public.map_tanks
  for update to authenticated
  using (public.is_member_of(session_id))
  with check (public.is_member_of(session_id));

create policy "tanks_delete" on public.map_tanks
  for delete to authenticated
  using (public.is_member_of(session_id));


-- ════════════════════════════════════════════════════════════
--  5. СЕРВЕР САМ СТАВИТ session_id ПРИ СОЗДАНИИ ОБЪЕКТОВ
--  Клиент не должен присылать комнату — иначе её можно подделать.
-- ════════════════════════════════════════════════════════════

-- ── territories: комната из players по owner_id ──
create or replace function public.set_territory_session()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.session_id is null then
    select game_session_id into new.session_id
      from public.players where id = new.owner_id;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_territory_session on public.territories;
create trigger trg_territory_session
  before insert or update of owner_id on public.territories
  for each row execute function public.set_territory_session();

-- ── buildings: комната из территории по territory_id ──
create or replace function public.set_building_session()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.session_id is null then
    select session_id into new.session_id
      from public.territories where id = new.territory_id;
  end if;
  if new.session_id is null then
    select game_session_id into new.session_id
      from public.players where id = new.owner_id;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_building_session on public.buildings;
create trigger trg_building_session
  before insert on public.buildings
  for each row execute function public.set_building_session();

-- ── map_tanks: комната из players по owner_id ──
create or replace function public.set_tank_session()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.session_id is null then
    select game_session_id into new.session_id
      from public.players where id = new.owner_id;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_tank_session on public.map_tanks;
create trigger trg_tank_session
  before insert on public.map_tanks
  for each row execute function public.set_tank_session();


-- ════════════════════════════════════════════════════════════
--  6. ГЕНЕРАЦИЯ КАРТЫ — ТОЛЬКО ВНУТРЕННЯЯ
--  Клиент не вызывает её напрямую. Работает через триггер
--  создания комнаты.
-- ════════════════════════════════════════════════════════════
create or replace function public.init_session_map(p_session uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_terrain int := 0;
  v_res     int := 0;
  v_x int; v_y int;
  v_kind text;
  v_rand float;
begin
  if p_session is null then
    raise exception 'Не указана комната';
  end if;

  if exists (select 1 from public.map_terrain where session_id = p_session) then
    return jsonb_build_object('ok', true, 'already', true);
  end if;

  -- Ландшафт
  for v_x in 0..17 loop
    for v_y in 0..11 loop
      v_rand := random();
      v_kind := case
        when v_rand < 0.08 then 'water'
        when v_rand < 0.33 then 'forest'
        when v_rand < 0.48 then 'hills'
        when v_rand < 0.55 then 'desert'
        else 'plains'
      end;
      insert into public.map_terrain (session_id, x, y, terrain)
      values (p_session, v_x, v_y, v_kind)
      on conflict do nothing;
      v_terrain := v_terrain + 1;
    end loop;
  end loop;

  -- Месторождения: не на воде
  for v_x in 0..17 loop
    for v_y in 0..11 loop
      if random() < 0.30 and not exists (
           select 1 from public.map_terrain
            where session_id = p_session and x = v_x and y = v_y and terrain = 'water')
      then
        v_rand := random();
        v_kind := case
          when v_rand < 0.40 then 'bricks'
          when v_rand < 0.70 then 'steel'
          else 'energy'
        end;
        insert into public.hex_resources (session_id, x, y, resource_type, bonus_percent, is_claimed)
        values (p_session, v_x, v_y, v_kind, 15, false)
        on conflict do nothing;
        v_res := v_res + 1;
      end if;
    end loop;
  end loop;

  return jsonb_build_object('ok', true, 'terrain', v_terrain, 'deposits', v_res);
end;
$$;

-- ── Триггер создания комнаты ──
create or replace function public.on_session_created()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.init_session_map(new.id);
  return new;
end;
$$;

drop trigger if exists trg_session_map on public.game_sessions;
create trigger trg_session_map
  after insert on public.game_sessions
  for each row execute function public.on_session_created();

-- ── ЗАКРЫВАЕМ ПРЯМОЙ ДОСТУП ──
-- Функция внутренняя: вызывается только триггером (он security definer,
-- поэтому прав хватает). Клиент вызвать её не может.
revoke execute on function public.init_session_map(uuid) from public, anon, authenticated;
revoke execute on function public.on_session_created()   from public, anon, authenticated;
revoke execute on function public.is_member_of(uuid)     from public, anon;
grant  execute on function public.is_member_of(uuid)     to authenticated;


-- ════════════════════════════════════════════════════════════
--  7. СОЗДАЁМ КАРТЫ ДЛЯ КОМНАТ, ГДЕ ИХ НЕТ
--  (для комнат, созданных до этой миграции)
-- ════════════════════════════════════════════════════════════
do $$
declare r record; v_n int := 0;
begin
  for r in
    select id from public.game_sessions
     where not exists (select 1 from public.map_terrain mt where mt.session_id = game_sessions.id)
  loop
    perform public.init_session_map(r.id);
    v_n := v_n + 1;
  end loop;
  raise notice 'Карта создана для % комнат(ы)', v_n;
end $$;


-- ════════════════════════════════════════════════════════════
--  8. ПРОВЕРКА
-- ════════════════════════════════════════════════════════════
select 'политики на картах' as "проверка",
       count(*)::text as "значение"
  from pg_policies
 where schemaname='public'
   and tablename in ('territories','map_terrain','hex_resources','buildings','map_tanks')
union all
select 'из них с using(true)',
       count(*)::text
  from pg_policies
 where schemaname='public'
   and tablename in ('territories','map_terrain','hex_resources','buildings','map_tanks')
   and (coalesce(qual,'') = 'true' or coalesce(with_check,'') = 'true')
union all
select 'глобальные уникальные (x,y)',
       count(*)::text
  from pg_index x
  join pg_class i on i.oid = x.indexrelid
  join pg_class t on t.oid = x.indrelid
 where t.relname in ('territories','map_terrain','hex_resources')
   and x.indisunique and x.indnatts = 2
   and (select array_agg(a.attname::text order by a.attname::text)
          from unnest(x.indkey) k join pg_attribute a on a.attrelid=x.indrelid and a.attnum=k)
       = array['x','y']
union all
select 'комнат с картой', count(distinct session_id)::text from public.map_terrain
union all
select 'строк без комнаты',
       ((select count(*) from public.map_terrain where session_id is null) +
        (select count(*) from public.hex_resources where session_id is null))::text;

-- ============================================================
--  ЧТО ДОЛЖНО ПОЛУЧИТЬСЯ:
--   • «из них с using(true)» = 0
--   • «глобальные уникальные (x,y)» = 0
--   • каждая комната со своей картой
--   • строк без комнаты = 0
-- ============================================================
