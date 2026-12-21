-- ============================================================
--  NEXUS — БОТЫ v2 (E-24): безопасные действия и более умная игра
--
--  ЧТО ИСПРАВЛЯЕТ (дыры первой версии):
--   1. КРИТИЧНО: падение любого действия бота откатывало ВЕСЬ тик —
--      люди оставались без начисления ресурсов. Теперь каждое действие
--      в своём блоке EXCEPTION, а весь ход бота — в своём: ошибка бота
--      только считается в счётчике и никогда не ломает тик человеку.
--   2. Бот строил ровно одно здание и стоял. Теперь берёт любое доступное
--      из справочника `building_costs` по приоритету (бизнес → шахта →
--      электростанция → сталь → казарма → укрепление), не дублируя типы.
--   3. Не улучшал здания — теперь улучшает, когда в казне с избытком.
--   4. Застревал, если рядом нет свободного гекса: теперь в этом случае
--      пробует захватить соседа.
--   5. Все боты играли одинаково: теперь характер зависит от формы
--      правления (военная хунта/монархия/империя злее, республиканцы
--      экономнее).
--   6. Не было телеметрии — теперь bot_think возвращает число действий
--      и число ошибок (видно в ответе тика: `bots: {actions, errors}`).
--
--  Цены бот берёт из `building_costs` (той же таблицы, что клиент и сервер),
--  поэтому «своих» цен у него нет.
--
--  ЗАПУСК: Supabase → SQL Editor → Run. Идемпотентно.
-- ============================================================

-- ── Безопасные обёртки: никогда не бросают исключение наружу ──
create or replace function public._bot_safe_claim(p_bot uuid, p_x int, p_y int, p_capital boolean, p_soldiers numeric)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare v jsonb;
begin
  v := public.claim_territory(p_x, p_y, p_capital, p_soldiers, p_bot);
  return coalesce((v->>'ok')::boolean, false);
exception when others then
  return false;
end;
$$;

create or replace function public._bot_safe_capture(p_bot uuid, p_x int, p_y int)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare v jsonb;
begin
  v := public.capture_territory(p_x, p_y, p_bot);
  return coalesce((v->>'ok')::boolean, false);
exception when others then
  return false;
end;
$$;

create or replace function public._bot_safe_build(p_bot uuid, p_terr uuid, p_x int, p_y int, p_type text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare v jsonb;
begin
  v := public.build_structures(p_terr, p_x, p_y, p_type, 1, p_bot);
  return coalesce((v->>'ok')::boolean, false);
exception when others then
  return false;
end;
$$;

create or replace function public._bot_safe_upgrade(p_bot uuid, p_building uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare v jsonb;
begin
  v := public.upgrade_building(p_building, p_bot);
  return coalesce((v->>'ok')::boolean, false);
exception when others then
  return false;
end;
$$;

revoke execute on function public._bot_safe_claim(uuid, int, int, boolean, numeric) from public, anon, authenticated;
revoke execute on function public._bot_safe_capture(uuid, int, int)                from public, anon, authenticated;
revoke execute on function public._bot_safe_build(uuid, uuid, int, int, text)       from public, anon, authenticated;
revoke execute on function public._bot_safe_upgrade(uuid, uuid)                     from public, anon, authenticated;

-- ── «Мозг» бота v2 ────────────────────────────────────────
create or replace function public.bot_think(p_session uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_bot       record;
  v_tick      int := 0;
  v_seed      int;
  v_owned     int;
  v_money     numeric;
  v_bricks    numeric;
  v_steel     numeric;
  v_energy    numeric;
  v_soldiers  numeric;
  v_cap_id    uuid;
  v_cap_x     int;
  v_cap_y     int;
  v_cost      numeric;
  v_actions   int;
  v_done      int := 0;
  v_errors    int := 0;
  v_aggr      int;
  v_i         int;
  v_x         int;
  v_y         int;
  v_type      text;
  v_c         record;
  v_lvl       int;
  v_bid       uuid;
  v_free_found boolean;
begin
  select coalesce(tick_count, 0) into v_tick
    from public.game_ticks where session_id = p_session;

  for v_bot in
    select * from public.players
     where game_session_id = p_session and is_bot = true
     order by created_at nulls last, id
  loop
    -- E-24: ход бота целиком в защитном блоке — сбой бота не отменяет тик людям
    begin
      perform set_config('nexus.bot_actor', v_bot.id::text, true);

      begin
        perform public.collect_my_taxes(v_bot.id);
      exception when others then null;
      end;

      select coalesce(money,0), coalesce(bricks_reserve,0), coalesce(steel_reserve,0),
             coalesce(energy_reserve,0), coalesce(soldiers,0)
        into v_money, v_bricks, v_steel, v_energy, v_soldiers
        from public.players where id = v_bot.id;

      select count(*) into v_owned from public.territories where owner_id = v_bot.id;

      -- характер: военные формы правления захватывают чаще
      v_aggr := case v_bot.government_type
                  when 'military_junta' then 2
                  when 'monarchy'       then 2
                  when 'empire'         then 2
                  when 'oligarchy'      then 3
                  else 4
                end;

      v_seed := abs(('x' || substr(md5(p_session::text || v_bot.id::text || v_tick::text), 1, 8))::bit(32)::int);
      v_actions := 0;

      -- (1) государства нет — основать столицу
      if v_owned = 0 then
        for v_i in 0..215 loop
          v_x := (v_seed + v_i) % 18;
          v_y := ((v_seed / 18) + v_i) % 12;
          if not exists (select 1 from public.territories
                          where session_id = p_session and x = v_x and y = v_y) then
            if public._bot_safe_claim(v_bot.id, v_x, v_y, true, 0) then
              v_done := v_done + 1;
            end if;
            exit;
          end if;
        end loop;
        perform set_config('nexus.bot_actor', '', true);
        continue;
      end if;

      select id, x, y into v_cap_id, v_cap_x, v_cap_y
        from public.territories where owner_id = v_bot.id limit 1;

      -- (2) экономика: берём первый доступный тип, которого у бота ещё нет
      if v_actions < 2 then
        foreach v_type in array array['small_business', 'concrete_mine', 'power_plant',
                                      'steel_factory', 'steel_smelter', 'logging_camp', 'barracks']
        loop
          exit when v_actions >= 2;
          select cost_money, cost_bricks, cost_steel, cost_energy into v_c
            from public.building_costs where building_type = v_type;
          if not found then continue; end if;
          if exists (select 1 from public.buildings
                      where owner_id = v_bot.id and building_type = v_type) then continue; end if;
          if v_money >= v_c.cost_money and v_bricks >= v_c.cost_bricks
             and v_steel >= v_c.cost_steel and v_energy >= v_c.cost_energy then
            if public._bot_safe_build(v_bot.id, v_cap_id, v_cap_x, v_cap_y, v_type) then
              v_actions := v_actions + 1;
              v_done := v_done + 1;
              select coalesce(money,0), coalesce(bricks_reserve,0), coalesce(steel_reserve,0),
                     coalesce(energy_reserve,0)
                into v_money, v_bricks, v_steel, v_energy
                from public.players where id = v_bot.id;
            end if;
          end if;
        end loop;
      end if;

      -- (3) улучшение: только когда в казне явный избыток
      if v_actions < 2 and v_money > 12000 then
        select b.id, coalesce(b.level,1) into v_bid, v_lvl
          from public.buildings b
         where b.owner_id = v_bot.id
           and coalesce(b.status,'completed') = 'completed'
           and coalesce(b.level,1) < 3
         order by coalesce(b.level,1), b.id
         limit 1;
        if v_bid is not null then
          if public._bot_safe_upgrade(v_bot.id, v_bid) then
            v_actions := v_actions + 1;
            v_done := v_done + 1;
          end if;
        end if;
      end if;

      -- (4) расширение в радиусе 2
      v_free_found := false;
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
              v_free_found := true;
              if public._bot_safe_claim(v_bot.id, v_x, v_y, false, 1) then
                v_actions := v_actions + 1;
                v_done := v_done + 1;
              end if;
              exit;
            end if;
          end loop;
        end if;
      end if;

      -- (5) захват соседа: по характеру, а если расширяться некуда — сразу
      if v_actions < 2 and v_soldiers >= 3 and v_money >= 800
         and ((v_tick % v_aggr) = 0 or not v_free_found) then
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
          if public._bot_safe_capture(v_bot.id, v_x, v_y) then
            v_actions := v_actions + 1;
            v_done := v_done + 1;
          end if;
        end loop;
      end if;

      perform set_config('nexus.bot_actor', '', true);
    exception when others then
      v_errors := v_errors + 1;
      perform set_config('nexus.bot_actor', '', true);
    end;
  end loop;

  return jsonb_build_object('ok', true, 'actions', v_done, 'errors', v_errors);
end;
$$;

revoke execute on function public.bot_think(uuid) from public, anon, authenticated;

notify pgrst, 'reload schema';

-- ── Проверка: все три цифры должны быть 1 ─────────────────
select
  (select count(*) from pg_proc
    where pronamespace = 'public'::regnamespace
      and proname in ('_bot_safe_claim','_bot_safe_capture','_bot_safe_build','_bot_safe_upgrade'))  as "обёртки бота (нужно 4)",
  (select count(*) from pg_proc
    where pronamespace = 'public'::regnamespace and proname = 'bot_think'
      and prosrc like '%v_errors%')                                                                 as "bot_think v2 (нужно 1)",
  (select count(*) from pg_proc
    where pronamespace = 'public'::regnamespace and proname = 'bot_think'
      and prosrc like '%v_bot.government_type%')                                                    as "характер бота (нужно 1)";
