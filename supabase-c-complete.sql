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

-- ════════════════════════════════════════════════════════════════════════════
-- РАЗДЕЛ C — игровая логика и баланс (закрытие пунктов C-01…C-13)
--
-- Порядок применения (жирный):
--   1) supabase-schema.sql
--   2) supabase-p0-complete.sql
--   3) supabase-b-complete.sql
--   4) supabase-sync-contract.sql
--   5) supabase-c-complete.sql  ← этот файл
--
-- Файл идемпотентен: повторное применение ничего не меняет.
-- Все функции — SECURITY DEFINER, search_path = '' (стиль p0).
--
-- ЗАМЕТКИ О ГРАНИЦАХ:
--   * боевые модификаторы форм правления (atk/move/def/capture/trade/loot/diplo)
--     и удорожание строительства по формам (oligarchy ×1.15 / horde ×0.5)
--     остаются клиентской дескрипцией — сервер их не применяет;
--   * ракетный залп «катюшами»: strategic_factory производит 0.25 катюши/тик
--     за уровень; залп fire_rocket тратит 1 ракету + 2 катюши; ПВО перехватывает
--     залп; fortification защищает гекс от ракет.
-- ════════════════════════════════════════════════════════════════════════════

-- ────────────────────────────────────────────────────────────────────────────
-- C-01: слияние дублей и ребаланс стоимости/производства
-- ────────────────────────────────────────────────────────────────────────────

-- Плавильня стали: 70 стали (было 45), цена 5000$/300 кирпичей/800 энергии
update public.building_costs
   set cost_money = 5000, cost_bricks = 300, cost_energy = 800
 where building_type = 'steel_smelter';

-- Лесозаготовительный лагерь: 35 кирпичей (было 50), цена 1500$ (было 2500)
update public.building_costs
   set cost_money = 1500
 where building_type = 'logging_camp';

-- Солнечная станция: 6000$ (было 2500) — больше не «строго лучше» электростанции
update public.building_costs
   set cost_money = 6000
 where building_type = 'solar_plant';

-- tank_factory — дубль strategic_factory: перенос живых построек (только там,
-- где ещё нет strategic_factory — защита от возможного уникального ключа)
update public.buildings b
   set building_type = 'strategic_factory'
 where b.building_type = 'tank_factory'
   and not exists (select 1
                     from public.buildings s
                    where s.territory_id = b.territory_id
                      and s.building_type = 'strategic_factory');

-- строительство tank_factory больше не принимается (нет строки в справочнике)
delete from public.building_costs
 where building_type = 'tank_factory';

-- ────────────────────────────────────────────────────────────────────────────
-- C-08: нормализация ландшафта к типам клиента (mountain, forest, plain)
-- ────────────────────────────────────────────────────────────────────────────

update public.map_terrain
   set terrain = case lower(coalesce(terrain, ''))
                   when 'water'  then 'plain'
                   when 'hills'  then 'mountain'
                   when 'desert' then 'plain'
                   when 'plains' then 'plain'
                   else terrain
                 end
 where lower(coalesce(terrain, '')) in ('water', 'hills', 'desert', 'plains');

-- ────────────────────────────────────────────────────────────────────────────
-- C-02: орда не может строить укрепления
-- ────────────────────────────────────────────────────────────────────────────

create or replace function public._guard_horde_fortifications()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_gov text;
begin
  if new.building_type = 'fortification' and new.owner_id is not null then
    select coalesce(government_type, 'republic') into v_gov
      from public.players
     where id = new.owner_id;

    if v_gov = 'horde' then
      raise exception 'Орда не может строить укрепления'
        using errcode = 'check_violation';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_horde_fortifications on public.buildings;

create trigger trg_horde_fortifications
  before insert on public.buildings
  for each row
  execute function public._guard_horde_fortifications();

-- ────────────────────────────────────────────────────────────────────────────
-- Полная замена тика: C-02 катюши, C-03 формы правления, C-04 потолки юнитов
-- и автоперевод налога, C-06 income_bonus в налоге, C-09 конец раунда,
-- C-12 налог с населения, C-01 новые производственные числа
-- ────────────────────────────────────────────────────────────────────────────

create or replace function public.run_economy_tick(p_session uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := now();
  v_status text;
  v_players int := 0;
  v_destroyed numeric := 0;
  r record;
  b record;
  v_next int;                                            -- E-16

  v_bricks numeric; v_steel numeric; v_energy numeric;
  v_bombs numeric; v_details numeric; v_tax numeric;
  v_soldiers numeric; v_rockets numeric; v_tanks numeric; v_planes numeric;
  v_katyushas numeric;                                   -- C-02
  v_rb numeric; v_rs numeric; v_re numeric;
  v_upkeep numeric; v_pop numeric; v_paid numeric;

  v_sb_count int;
  v_sb_tax numeric;
  v_details_need numeric;
  v_details_avail numeric;
  v_ratio numeric;
  v_details_used numeric;

  v_gov text;                                            -- C-03
  v_gov_money numeric;
  v_gov_res numeric;
  v_gov_mil numeric;
  v_gov_feudal numeric;
  v_gov_upkeep numeric;
  v_gov_pop numeric;
  v_gov_stab numeric;
  v_empire_bonus numeric;
  v_hex_cnt int;
  v_bonus_tax numeric;                                   -- C-06

  v_transfer numeric;                                    -- C-04
  v_barracks_cnt int;
  v_sfact_cnt int;
  v_airb_cnt int;
  v_rlaunch_cnt int;
  v_mfact_cnt int;

  v_started timestamptz;                                 -- C-09
  v_winner uuid;
  n record;

  c_details_per_business constant numeric := 2;
  c_factory_rate constant numeric := 3;
begin
  if p_session is null then
    return jsonb_build_object('ok', false, 'reason', 'no_session');
  end if;

  -- A-18: тик идёт ТОЛЬКО в активной партии
  select status into v_status from public.game_sessions where id = p_session;
  if v_status is null then
    return jsonb_build_object('ok', false, 'reason', 'no_session');
  end if;
  if v_status <> 'active' then
    return jsonb_build_object('ok', false, 'reason', 'session_' || v_status);
  end if;

  perform set_config('nexus.trusted', 'on', true);

  -- C-09: через 600 секунд после старта раунд завершается —
  -- побеждает игрок с максимальной казной (money + tax_reserve)
  select started_at into v_started
    from public.game_sessions
   where id = p_session;

  if coalesce(v_started, v_now) + interval '600 seconds' <= v_now then
    select p.id into v_winner
      from public.players p
     where p.game_session_id = p_session
     order by coalesce(p.money, 0) + coalesce(p.tax_reserve, 0) desc
     limit 1;

    update public.game_sessions
       set status = 'finished', winner_id = v_winner, ends_at = v_now
     where id = p_session
       and status = 'active';

    if found then
      for n in select id from public.players where game_session_id = p_session loop
        insert into public.notifications (player_id, notification_type, title, message, priority)
        values (n.id, 'game_end', '🏁 ИГРА ЗАВЕРШЕНА',
                '🏆 Время раунда истекло — победитель определён по итоговой казне', 'high');
      end loop;
    end if;

    return jsonb_build_object('ok', false, 'reason', 'round_finished', 'winner', v_winner);
  end if;

  insert into public.game_ticks (session_id) values (p_session)
  on conflict (session_id) do nothing;

  update public.game_ticks
     set last_tick = v_now, tick_count = tick_count + 1
   where session_id = p_session
     and last_tick < v_now - interval '55 seconds';

  if not found then
    -- E-16: сообщаем клиенту, сколько ждать; без next_in таймер замирает на 0:00
    select greatest(0, ceil(extract(epoch from (last_tick + interval '55 seconds' - v_now))))::int
      into v_next
      from public.game_ticks
     where session_id = p_session;
    return jsonb_build_object('ok', false, 'reason', 'too_soon', 'next_in', coalesce(v_next, 0));
  end if;

  for r in
    select id, money, soldiers, tanks, rockets, planes,
           coalesce(details_reserve, 0) as details_reserve,
           coalesce(tax_reserve, 0) as tax_reserve,
           coalesce(population, 0) as population,
           coalesce(government_type, 'republic') as government_type
      from public.players
     where game_session_id = p_session
  loop
    v_bricks := 0; v_steel := 0; v_energy := 0;
    v_bombs := 0; v_details := 0; v_tax := 0;
    v_soldiers := 0; v_rockets := 0; v_tanks := 0; v_planes := 0;
    v_katyushas := 0;
    v_sb_tax := 0; v_sb_count := 0;

    -- C-03: модификаторы формы правления игрока
    v_gov := r.government_type;
    v_gov_money := case v_gov
                      when 'republic'            then 1.10
                      when 'feudal_principality' then 0.75
                      when 'monarchy'            then 1.25
                      when 'military_junta'      then 0.65
                      when 'theocracy'           then 0.85
                      when 'oligarchy'           then 1.25
                      when 'anarchy'             then 0.70
                      when 'empire'              then 1.20
                      when 'merchant_republic'  then 1.50
                      else 1.0
                    end;
    v_gov_res := case v_gov
                   when 'republic'          then 1.10
                   when 'monarchy'          then 0.80
                   when 'theocracy'         then 1.15
                   when 'oligarchy'         then 1.35
                   when 'anarchy'           then 0.80
                   when 'empire'            then 0.85
                   when 'merchant_republic' then 0.75
                   else 1.0
                 end;
    v_gov_feudal := case v_gov
                      when 'feudal_principality' then 1.30
                      else 1.0
                    end;
    v_gov_mil := case v_gov
                   when 'feudal_principality' then 0.80
                   when 'monarchy'            then 0.90
                   when 'military_junta'     then 1.40
                   when 'theocracy'           then 0.70
                   when 'oligarchy'           then 0.65
                   when 'merchant_republic'  then 0.60
                   else 1.0
                 end;
    v_gov_upkeep := case v_gov
                      when 'anarchy' then 0.40
                      else 1.0
                    end;
    v_gov_pop := case v_gov
                   when 'feudal_principality' then 1.15
                   when 'military_junta'     then 0.80
                   when 'theocracy'          then 1.25
                   when 'oligarchy'          then 0.85
                   else 1.0
                 end;
    v_gov_stab := case v_gov
                    when 'monarchy'       then 1.20
                    when 'military_junta' then 0.75
                    when 'theocracy'      then 1.40
                    when 'oligarchy'      then 0.80
                    when 'anarchy'        then 0.60
                    when 'empire'         then 0.80
                    when 'horde'          then 0.70
                    else 1.0
                  end;

    -- C-03: империя — +5% денег и ресурсов за каждые 3 гекса
    select count(*) into v_hex_cnt
      from public.territories
     where owner_id = r.id
       and (session_id = p_session or session_id is null);
    v_empire_bonus := case v_gov
                        when 'empire' then floor(v_hex_cnt / 3) * 0.05
                        else 0
                      end;

    -- 1) Территории: базовое производство (зависит от стабильности;
    --    C-03: эффективная стабильность = стабильность × форма правления, ≤ 100)
    select
      coalesce(sum(case when least(coalesce(stability,0) * v_gov_stab, 100) >= 100 then 40*1.5
                        when least(coalesce(stability,0) * v_gov_stab, 100) >= 50  then 40*1.0
                        when least(coalesce(stability,0) * v_gov_stab, 100) >= 25  then 40*0.5 else 0 end),0),
      coalesce(sum(case when least(coalesce(stability,0) * v_gov_stab, 100) >= 100 then 20*1.5
                        when least(coalesce(stability,0) * v_gov_stab, 100) >= 50  then 20*1.0
                        when least(coalesce(stability,0) * v_gov_stab, 100) >= 25  then 20*0.5 else 0 end),0),
      coalesce(sum(case when least(coalesce(stability,0) * v_gov_stab, 100) >= 100 then 30*1.5
                        when least(coalesce(stability,0) * v_gov_stab, 100) >= 50  then 30*1.0
                        when least(coalesce(stability,0) * v_gov_stab, 100) >= 25  then 30*0.5 else 0 end),0),
      coalesce(sum(case when least(coalesce(stability,0) * v_gov_stab, 100) >= 100 then 25*1.5
                        when least(coalesce(stability,0) * v_gov_stab, 100) >= 50  then 25*1.0
                        when least(coalesce(stability,0) * v_gov_stab, 100) >= 25  then 25*0.5 else 0 end),0),
      coalesce(count(*) filter (where least(coalesce(stability,0) * v_gov_stab, 100) >= 50),0) * 0.05
    into v_bricks, v_steel, v_energy, v_tax, v_pop
    from public.territories
    where owner_id = r.id
      and (session_id = p_session or session_id is null);

    -- 2) A-19: бонусы месторождений строго в рамках комнаты (без суммирования чужих комнат)
    select
      coalesce(sum(case when hr.resource_type = 'bricks' then 60 else 0 end), 0),
      coalesce(sum(case when hr.resource_type = 'steel'  then 30 else 0 end), 0),
      coalesce(sum(case when hr.resource_type = 'energy' then 45 else 0 end), 0)
    into v_rb, v_rs, v_re
    from public.territories t
    join lateral (
      select h.resource_type
        from public.hex_resources h
       where h.x = t.x and h.y = t.y
         and (h.session_id = p_session or h.session_id is null)
       order by (h.session_id = p_session) desc nulls last
       limit 1
    ) hr on true
    where t.owner_id = r.id
      and (t.session_id = p_session or t.session_id is null);

    v_bricks := v_bricks + v_rb;
    v_steel  := v_steel  + v_rs;
    v_energy := v_energy + v_re;

    -- 3) Производство зданий (уровень зажат в 1..3)
    for b in
      select building_type, least(3, greatest(1, coalesce(level, 1))) as lvl
        from public.buildings
       where owner_id = r.id
         and coalesce(status, 'completed') = 'completed'
    loop
      if    b.building_type = 'factory'             then v_details  := v_details  + c_factory_rate * b.lvl;
      elsif b.building_type = 'small_business'      then
        v_sb_count := v_sb_count + 1;
        v_sb_tax   := v_sb_tax + 40 * b.lvl;
      elsif b.building_type = 'power_plant'         then v_energy   := v_energy   + 60  * b.lvl;   -- C-01: 50 → 60
      elsif b.building_type = 'concrete_mine'       then v_bricks   := v_bricks   + 70  * b.lvl;
      elsif b.building_type = 'steel_factory'       then v_steel    := v_steel    + 45  * b.lvl;
      elsif b.building_type = 'steel_smelter'       then v_steel    := v_steel    + 70  * b.lvl;   -- C-01: 45 → 70
      elsif b.building_type = 'logging_camp'        then v_bricks   := v_bricks   + 35  * b.lvl;   -- C-01: 50 → 35
      elsif b.building_type = 'steel_smelter_money' then v_steel    := v_steel    + 30  * b.lvl;   -- C-01: 60 → 30
      elsif b.building_type = 'solar_plant'         then v_energy   := v_energy   + 80  * b.lvl;
      elsif b.building_type = 'military_factory'    then v_bombs    := v_bombs    + 2   * b.lvl;
      elsif b.building_type = 'barracks'            then v_soldiers := v_soldiers + 1.5 * b.lvl;
      elsif b.building_type = 'rocket_launcher'     then v_rockets  := v_rockets  + 0.15* b.lvl;
      elsif b.building_type = 'strategic_factory'   then            -- C-02: танки + катюши (заряды залпа)
        v_tanks     := v_tanks     + 0.4  * b.lvl;
        v_katyushas := v_katyushas + 0.25 * b.lvl;
      elsif b.building_type = 'tank_factory'        then v_tanks    := v_tanks    + 0.4 * b.lvl;   -- легаси-постройки (C-01)
      elsif b.building_type = 'airbase'             then v_planes   := v_planes   + 0.5 * b.lvl;
      end if;
    end loop;

    -- 4) Снабжение предприятий деталями
    if v_sb_count > 0 then
      v_details_need  := v_sb_count * c_details_per_business;
      v_details_avail := coalesce(r.details_reserve, 0) + v_details;

      if v_details_avail >= v_details_need then
        v_ratio := 1;
        v_details_used := v_details_need;
      else
        v_ratio := v_details_avail / v_details_need;
        v_details_used := v_details_avail;
      end if;

      v_tax := v_tax + round(v_sb_tax * v_ratio);
      v_details := v_details - v_details_used;
    end if;

    -- C-03: применение модификаторов формы правления к добыче
    v_bricks    := v_bricks    * v_gov_res * v_gov_feudal * (1 + v_empire_bonus);
    v_steel     := v_steel     * v_gov_res * v_gov_feudal * (1 + v_empire_bonus);
    v_energy    := v_energy    * v_gov_res * (1 + v_empire_bonus);
    v_soldiers  := v_soldiers  * v_gov_mil;
    v_rockets   := v_rockets   * v_gov_mil;
    v_tanks     := v_tanks     * v_gov_mil;
    v_planes    := v_planes    * v_gov_mil;
    v_bombs     := v_bombs     * v_gov_mil;
    v_katyushas := v_katyushas * v_gov_mil;
    v_pop       := v_pop       * v_gov_pop;

    -- C-06: income_bonus завершённых зданий добавляется к налогу
    -- E-16: алиас «bd», а не «b»: имя «b» занято переменной цикла (b record),
    -- иначе Postgres падает с 42702 «column reference b.building_type is ambiguous»
    select coalesce(sum(case bd.building_type
                          when 'factory'           then 10
                          when 'small_business'    then 15
                          when 'power_plant'       then 5
                          when 'concrete_mine'     then 5
                          when 'steel_factory'     then 8
                          when 'steel_smelter'     then 8
                          when 'military_factory'  then 5
                          when 'strategic_point'   then 25
                          when 'road'              then 8
                          when 'port'              then 20
                          when 'capital'           then 30
                          else 0
                        end), 0)
      into v_bonus_tax
      from public.buildings bd
     where bd.owner_id = r.id
       and coalesce(bd.status, 'completed') = 'completed';

    -- Налог: × форма правления + империя (C-03) + бонусы зданий (C-06)
    --        + 0.5$ за единицу населения (C-12) + 2$ за самолёт (C-02)
    v_tax := v_tax * v_gov_money * (1 + v_empire_bonus)
           + v_bonus_tax
           + round(r.population * 0.5)
           + 2 * coalesce(r.planes, 0);

    -- 5) Содержание армии (C-03: анархия платит 40%)
    v_upkeep := round((
        coalesce(r.soldiers,0)*0.5 + coalesce(r.tanks,0)*15 +
        coalesce(r.rockets,0)*40  + coalesce(r.planes,0)*25
      ) * v_gov_upkeep, 2);

    -- C-04: автоперевод налога в деньги на содержание (до дезертирства)
    v_transfer := 0;
    if coalesce(r.money, 0) < v_upkeep and r.tax_reserve > 0 then
      v_transfer := least(r.tax_reserve, v_upkeep - coalesce(r.money, 0));

      update public.players
         set money      = coalesce(money, 0) + v_transfer,
             tax_reserve = greatest(0, coalesce(tax_reserve, 0) - v_transfer)
       where id = r.id;

      insert into public.money_ledger (session_id, player_id, kind, source, amount)
      values (p_session, r.id, 'sink', 'tax_auto_transfer', v_transfer);

      r.money := coalesce(r.money, 0) + v_transfer;
    end if;

    v_paid := least(v_upkeep, greatest(0, coalesce(r.money, 0)));

    -- C-04: количество профильных зданий для потолков юнитов
    select coalesce(count(*) filter (where building_type = 'barracks'), 0),
           coalesce(count(*) filter (where building_type = 'strategic_factory'), 0),
           coalesce(count(*) filter (where building_type = 'airbase'), 0),
           coalesce(count(*) filter (where building_type = 'rocket_launcher'), 0),
           coalesce(count(*) filter (where building_type = 'military_factory'), 0)
      into v_barracks_cnt, v_sfact_cnt, v_airb_cnt, v_rlaunch_cnt, v_mfact_cnt
      from public.buildings
     where owner_id = r.id
       and coalesce(status, 'completed') = 'completed';

    -- 6) Начисление (C-04: потолки юнитов = база + за профильное здание)
    update public.players set
      bricks_reserve  = greatest(0, coalesce(bricks_reserve,0)  + round(v_bricks)),
      steel_reserve   = greatest(0, coalesce(steel_reserve,0)   + round(v_steel)),
      energy_reserve  = greatest(0, coalesce(energy_reserve,0)   + round(v_energy)),
      bombs_reserve   = least(greatest(0, coalesce(bombs_reserve,0)   + round(v_bombs)),
                              20 + 10 * v_mfact_cnt),
      details_reserve = greatest(0, coalesce(details_reserve,0) + v_details),
      tax_reserve     = greatest(0, coalesce(tax_reserve,0)    + round(v_tax)),
      population      = greatest(0, coalesce(population,0)       + v_pop),
      soldiers        = least(greatest(0, coalesce(soldiers,0)         + round(v_soldiers*100)/100),
                              15 + 10 * v_barracks_cnt),
      rockets         = least(greatest(0, coalesce(rockets,0)         + round(v_rockets *100)/100),
                              10 + 5 * v_rlaunch_cnt),
      tanks           = least(greatest(0, coalesce(tanks,0)           + round(v_tanks   *100)/100),
                              3 + 2 * v_sfact_cnt),
      planes          = least(greatest(0, coalesce(planes,0)          + round(v_planes  *100)/100),
                              2 + 2 * v_airb_cnt),
      katyushas       = least(greatest(0, coalesce(katyushas,0)        + round(v_katyushas*100)/100),
                              20 + 10 * v_sfact_cnt),
      money           = greatest(0, coalesce(money,0)            - v_upkeep)
    where id = r.id;

    -- 7) Дезертирство (по деньгам ПОСЛЕ автоперевода налога)
    if coalesce(r.money,0) < v_upkeep then
      update public.players set
        soldiers = greatest(0, floor(coalesce(soldiers,0)*0.75)),
        tanks    = greatest(0, floor(coalesce(tanks,0)    *0.75)),
        rockets  = greatest(0, floor(coalesce(rockets,0)  *0.75)),
        planes   = greatest(0, floor(coalesce(planes,0)   *0.75))
      where id = r.id;
    end if;

    -- 8) Бухгалтерия
    if v_paid > 0 then
      insert into public.money_ledger (session_id, player_id, kind, source, amount)
      values (p_session, r.id, 'sink', 'army_upkeep', v_paid);
      v_destroyed := v_destroyed + v_paid;
    end if;

    v_players := v_players + 1;
  end loop;

  return jsonb_build_object('ok', true, 'players', v_players, 'destroyed', v_destroyed);
end;
$$;

revoke execute on function public.run_economy_tick(uuid) from public, anon;

-- ────────────────────────────────────────────────────────────────────────────
-- C-05: удорожание захвата гексов (полная замена claim_territory)
-- ────────────────────────────────────────────────────────────────────────────

create or replace function public.claim_territory(
  p_x         int,
  p_y         int,
  p_capital   boolean default false,
  p_soldiers  numeric default 0,
  p_player_id uuid    default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pid     uuid := public._resolve_player(p_player_id);
  v_sid     uuid;
  v_cost    numeric;                                   -- C-05: цена зависит от числа гексов
  v_radius  constant int := 2;
  v_soldier numeric;
  v_owned   int;
  v_has_own boolean;
  v_near    boolean;
  v_id      uuid;
begin
  if p_x is null or p_y is null or p_x < 0 or p_x > 17 or p_y < 0 or p_y > 11 then
    return jsonb_build_object('ok', false, 'reason', 'out_of_bounds');
  end if;

  select game_session_id into v_sid from public.players where id = v_pid;
  if v_sid is null then
    raise exception 'Игрок не привязан к комнате';
  end if;
  if public._is_session_finished(v_sid) then
    return jsonb_build_object('ok', false, 'reason', 'game_finished');
  end if;

  perform set_config('nexus.trusted', 'on', true);

  -- C-05: цена гекса = 500 × (1 + 0.25 × (занято гексов − 1)); столица при 0 гексов — 500
  select count(*) into v_owned
    from public.territories
   where owner_id = v_pid;
  v_has_own := v_owned > 0;
  v_cost := 500 * (1 + 0.25 * greatest(0, v_owned - 1));

  if coalesce(p_capital, false) then
    if v_has_own then
      return jsonb_build_object('ok', false, 'reason', 'already_founded');
    end if;
    v_soldier := 0;
  else
    if not v_has_own then
      return jsonb_build_object('ok', false, 'reason', 'no_settlement');
    end if;

    select exists (
      select 1 from public.territories t
       where t.owner_id = v_pid
         and public._hex_dist(t.x, t.y, p_x, p_y) <= v_radius
    ) into v_near;

    if not v_near then
      return jsonb_build_object('ok', false, 'reason', 'too_far', 'radius', v_radius);
    end if;

    v_soldier := 1;
  end if;

  if exists (
    select 1 from public.territories
     where session_id = v_sid and x = p_x and y = p_y
  ) then
    return jsonb_build_object('ok', false, 'reason', 'occupied');
  end if;

  if not public.spend_player_resources(v_pid, v_cost, 0, 0, 0, v_soldier, 0, 0, 0, 0) then
    return jsonb_build_object('ok', false, 'reason', 'no_resources', 'need_money', v_cost, 'need_soldiers', v_soldier);
  end if;

  begin
    insert into public.territories (session_id, x, y, owner_id, base_income, stability, has_capital)
    values (v_sid, p_x, p_y, v_pid, 100, 0, coalesce(p_capital, false))
    returning id into v_id;
  exception when unique_violation then
    return jsonb_build_object('ok', false, 'reason', 'occupied');
  end;

  insert into public.money_ledger (session_id, player_id, kind, source, amount)
  values (v_sid, v_pid, 'sink', case when p_capital then 'found_state' else 'expand' end, v_cost);

  return jsonb_build_object('ok', true, 'territory_id', v_id, 'paid', v_cost);
end;
$$;

revoke execute on function public.claim_territory(int,int,boolean,numeric,uuid) from public, anon;
grant  execute on function public.claim_territory(int,int,boolean,numeric,uuid) to authenticated;

-- ────────────────────────────────────────────────────────────────────────────
-- C-02 + C-10: ракетный залп «катюшами» (полная переработка fire_rocket)
-- ────────────────────────────────────────────────────────────────────────────

create or replace function public.fire_rocket(
  p_src_x int,
  p_src_y int,
  p_target_x int,
  p_target_y int,
  p_player_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pid       uuid := public._resolve_player(p_player_id);
  v_sid       uuid;
  v_pvo       boolean;
  v_planes    numeric;
  v_range     constant int := 6;       -- C-10: дальность залпа
  v_blast     constant int := 2;       -- C-10: радиус поражения
  v_intercept double precision;
  v_destroyed int;
begin
  if p_src_x is null or p_src_y is null or p_target_x is null or p_target_y is null then
    return jsonb_build_object('ok', false, 'reason', 'bad_request');
  end if;

  select game_session_id into v_sid from public.players where id = v_pid;
  if v_sid is null then
    raise exception 'Игрок не привязан к комнате';
  end if;
  if public._is_session_finished(v_sid) then
    return jsonb_build_object('ok', false, 'reason', 'game_finished');
  end if;

  -- Пусковая установка должна стоять на СВОЕЙ территории (completed rocket_launcher)
  if not exists (
    select 1
      from public.territories t
      join public.buildings b on b.territory_id = t.id
     where t.owner_id = v_pid
       and (t.session_id = v_sid or t.session_id is null)
       and t.x = p_src_x and t.y = p_src_y
       and b.building_type = 'rocket_launcher'
       and coalesce(b.status, 'completed') = 'completed'
  ) then
    return jsonb_build_object('ok', false, 'reason', 'no_launcher');
  end if;

  -- Цель — гекс ВРАЖЕСКОЙ территории в этой же партии
  if not exists (
    select 1 from public.territories
     where session_id = v_sid and x = p_target_x and y = p_target_y
       and owner_id is not null and owner_id <> v_pid
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_enemy');
  end if;

  -- C-10: проверка дальности ДО списания боезапаса
  if public._hex_dist(p_src_x, p_src_y, p_target_x, p_target_y) > v_range then
    return jsonb_build_object('ok', false, 'reason', 'out_of_range', 'max_range', v_range);
  end if;

  -- Залп = 1 ракета + 2 катюши (C-02); предварительная проверка боезапаса
  if not exists (
    select 1 from public.players
     where id = v_pid
       and coalesce(rockets, 0) >= 1
       and coalesce(katyushas, 0) >= 2
  ) then
    return jsonb_build_object('ok', false, 'reason', 'no_ammo', 'need_rockets', 1, 'need_katyushas', 2);
  end if;

  -- своя авиация подавляет ПВО (снижает шанс перехвата)
  select coalesce(planes, 0) into v_planes from public.players where id = v_pid;

  -- ПВО врага перехватывает залп в радиусе 2 гексов от цели
  select exists (
    select 1
      from public.territories t
      join public.buildings b on b.territory_id = t.id
     where t.owner_id is not null and t.owner_id <> v_pid
       and (t.session_id = v_sid or t.session_id is null)
       and b.building_type = 'pvo'
       and coalesce(b.status, 'completed') = 'completed'
       and public._hex_dist(t.x, t.y, p_target_x, p_target_y) <= v_blast
  ) into v_pvo;

  perform set_config('nexus.trusted', 'on', true);

  -- атомарное списание боезапаса (защита от гонки)
  update public.players
     set rockets   = coalesce(rockets, 0)   - 1,
         katyushas = coalesce(katyushas, 0) - 2
   where id = v_pid
     and coalesce(rockets, 0) >= 1
     and coalesce(katyushas, 0) >= 2;

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'no_ammo', 'need_rockets', 1, 'need_katyushas', 2);
  end if;

  -- перехват ПВО: 60% (30%, если у атакующего есть авиация)
  v_intercept := case when coalesce(v_planes, 0) >= 1 then 0.3 else 0.6 end;
  if v_pvo and random() < v_intercept then
    return jsonb_build_object('ok', true, 'intercepted', true, 'destroyed', 0);
  end if;

  -- C-10: урон — максимум 1 постройка на вражеский гекс в радиусе 2 от цели;
  -- гексы с завершённым укреплением защищены от ракет (C-02)
  with victims as (
    select t.id as terr_id
      from public.territories t
     where t.owner_id is not null and t.owner_id <> v_pid
       and (t.session_id = v_sid or t.session_id is null)
       and public._hex_dist(t.x, t.y, p_target_x, p_target_y) <= v_blast
       and not exists (select 1 from public.buildings f
                        where f.territory_id = t.id
                          and f.building_type = 'fortification'
                          and coalesce(f.status, 'completed') = 'completed')
       and exists (select 1 from public.buildings bb
                    where bb.territory_id = t.id
                      and coalesce(bb.status, 'completed') = 'completed')
  ),
  hits as (
    select v.terr_id,
           (select fb.id from public.buildings fb
             where fb.territory_id = v.terr_id
               and coalesce(fb.status, 'completed') = 'completed'
             order by fb.id limit 1) as building_id
      from victims v
  )
  delete from public.buildings b using hits h where b.id = h.building_id;

  get diagnostics v_destroyed = row_count;

  return jsonb_build_object('ok', true, 'intercepted', false, 'destroyed', v_destroyed,
                            'radius', v_blast);
end;
$$;

revoke execute on function public.fire_rocket(int,int,int,int,uuid) from public, anon;
grant  execute on function public.fire_rocket(int,int,int,int,uuid) to authenticated;
