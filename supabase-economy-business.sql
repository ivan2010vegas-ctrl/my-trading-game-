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
--  ЭКОНОМИКА: МАЛЫЙ БИЗНЕС ТРЕБУЕТ ДЕТАЛИ
--
--  ЗАПУСК: Supabase -> SQL Editor -> после supabase-admin.sql
--
--  ЧТО МЕНЯЕТСЯ (два параметра, обоснованы симуляцией):
--   1. Завод деталей производит 3/мин вместо 2/мин
--   2. Малый бизнес требует 2 детали за тик; без снабжения
--      его доход падает пропорционально
--
--  ЗАЧЕМ (результат симуляции, 8 прогонов на конфигурацию):
--   • разрыв между стратегиями: 4.74× → 1.63×
--   • сделок между игроками:        4 → 82
--   • доход промышленника:     $1 882 → $20 992
--
--  ПРИНЦИП: предприниматель нуждается в том, что производит
--  только промышленник. Возникает настоящая зависимость.
--
--  Скрипт безопасный — можно запускать повторно.
-- ============================================================

-- ── Настройки (менять здесь) ──
-- DETAILS_PER_BUSINESS — сколько деталей требует одно предприятие за тик
-- FACTORY_DETAILS_RATE — сколько деталей даёт один завод за тик

create or replace function public.run_economy_tick(p_session uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := now();
  v_players int := 0;
  v_destroyed numeric := 0;
  r record; b record;

  -- производство
  v_bricks numeric; v_steel numeric; v_energy numeric;
  v_bombs numeric; v_details numeric; v_tax numeric;
  v_soldiers numeric; v_rockets numeric; v_tanks numeric; v_planes numeric;

  -- бонусы месторождений
  v_rb numeric; v_rs numeric; v_re numeric;

  -- прочее
  v_upkeep numeric; v_pop numeric; v_paid numeric; v_stab numeric;

  -- ── НОВОЕ: малый бизнес и детали ──
  v_sb_count int;           -- сколько предприятий у игрока
  v_sb_tax numeric;         -- сколько денег просят предприятия (полный доход)
  v_details_need numeric;   -- сколько деталей нужно
  v_details_avail numeric;  -- сколько есть (после производства этого тика)
  v_ratio numeric;          -- коэффициент снабжения (0..1)
  v_details_used numeric;

  -- параметры баланса
  c_details_per_business constant numeric := 2;
  c_factory_rate constant numeric := 3;
begin
  perform set_config('nexus.trusted', 'on', true);

  insert into public.game_ticks (session_id) values (p_session)
  on conflict (session_id) do nothing;

  update public.game_ticks
     set last_tick = v_now, tick_count = tick_count + 1
   where session_id = p_session
     and last_tick < v_now - interval '55 seconds';

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'too_soon');
  end if;

  for r in
    select id, money, soldiers, tanks, rockets, planes,
           coalesce(details_reserve, 0) as details_reserve
    from public.players where game_session_id = p_session
  loop
    v_bricks := 0; v_steel := 0; v_energy := 0;
    v_bombs := 0; v_details := 0; v_tax := 0;
    v_soldiers := 0; v_rockets := 0; v_tanks := 0; v_planes := 0;
    v_sb_tax := 0; v_sb_count := 0;

    -- 1) Базовое производство с территорий (стабильность влияет)
    select
      coalesce(sum(case when coalesce(stability,0) >= 100 then 40*1.5
                        when coalesce(stability,0) >= 50  then 40*1.0
                        when coalesce(stability,0) >= 25  then 40*0.5 else 0 end),0),
      coalesce(sum(case when coalesce(stability,0) >= 100 then 20*1.5
                        when coalesce(stability,0) >= 50  then 20*1.0
                        when coalesce(stability,0) >= 25  then 20*0.5 else 0 end),0),
      coalesce(sum(case when coalesce(stability,0) >= 100 then 30*1.5
                        when coalesce(stability,0) >= 50  then 30*1.0
                        when coalesce(stability,0) >= 25  then 30*0.5 else 0 end),0),
      coalesce(sum(case when coalesce(stability,0) >= 100 then 25*1.5
                        when coalesce(stability,0) >= 50  then 25*1.0
                        when coalesce(stability,0) >= 25  then 25*0.5 else 0 end),0),
      coalesce(count(*) filter (where coalesce(stability,0) >= 50),0) * 0.05
    into v_bricks, v_steel, v_energy, v_tax, v_pop
    from public.territories where owner_id = r.id;

    -- 2) Бонусы месторождений (ПРИБАВЛЯЕМ)
    select
      coalesce(sum(case when hr.resource_type='bricks' then 60 else 0 end),0),
      coalesce(sum(case when hr.resource_type='steel'  then 30 else 0 end),0),
      coalesce(sum(case when hr.resource_type='energy' then 45 else 0 end),0)
    into v_rb, v_rs, v_re
    from public.territories t
    join public.hex_resources hr on hr.x = t.x and hr.y = t.y
    where t.owner_id = r.id;

    v_bricks := v_bricks + v_rb;
    v_steel  := v_steel  + v_rs;
    v_energy := v_energy + v_re;

    -- 3) Производство зданий
    for b in
      select building_type, coalesce(level,1) as lvl
      from public.buildings
      where owner_id = r.id and status = 'completed'
    loop
      if    b.building_type = 'factory'             then v_details  := v_details  + c_factory_rate * b.lvl;
      elsif b.building_type = 'small_business'      then
        -- ВАЖНО: доход НЕ начисляется сразу — он зависит от снабжения деталями
        v_sb_count := v_sb_count + 1;
        v_sb_tax   := v_sb_tax + 40 * b.lvl;
      elsif b.building_type = 'power_plant'         then v_energy   := v_energy   + 50  * b.lvl;
      elsif b.building_type = 'concrete_mine'       then v_bricks   := v_bricks   + 70  * b.lvl;
      elsif b.building_type = 'steel_factory'       then v_steel    := v_steel    + 45  * b.lvl;
      elsif b.building_type = 'steel_smelter'       then v_steel    := v_steel    + 45  * b.lvl;
      elsif b.building_type = 'logging_camp'        then v_bricks   := v_bricks   + 50  * b.lvl;
      elsif b.building_type = 'steel_smelter_money' then v_steel    := v_steel    + 60  * b.lvl;
      elsif b.building_type = 'solar_plant'         then v_energy   := v_energy   + 80  * b.lvl;
      elsif b.building_type = 'military_factory'    then v_bombs    := v_bombs    + 2   * b.lvl;
      elsif b.building_type = 'barracks'            then v_soldiers := v_soldiers + 1.5 * b.lvl;
      elsif b.building_type = 'rocket_launcher'     then v_rockets  := v_rockets  + 0.15* b.lvl;
      elsif b.building_type = 'strategic_factory'   then v_tanks    := v_tanks    + 0.4 * b.lvl;
      elsif b.building_type = 'tank_factory'        then v_tanks    := v_tanks    + 0.4 * b.lvl;
      elsif b.building_type = 'airbase'             then v_planes   := v_planes   + 0.5 * b.lvl;
      end if;
    end loop;

    -- ── 4) НОВОЕ: снабжение предприятий деталями ──
    -- Каждое предприятие требует c_details_per_business деталей.
    -- Если деталей не хватает — доход падает пропорционально.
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

      -- Доход только за обеспеченную часть
      v_tax := v_tax + round(v_sb_tax * v_ratio);
      -- Списание: из нового производства, остаток — из запаса
      v_details := v_details - v_details_used;
    end if;

    -- 5) Содержание армии
    v_upkeep := round((
        coalesce(r.soldiers,0)*0.5 + coalesce(r.tanks,0)*15 +
        coalesce(r.rockets,0)*40  + coalesce(r.planes,0)*25
      )::numeric, 2);
    v_paid := least(v_upkeep, greatest(0, coalesce(r.money,0)));

    -- 6) Применяем всё атомарно
    update public.players set
      bricks_reserve  = greatest(0, coalesce(bricks_reserve,0)  + round(v_bricks)),
      steel_reserve   = greatest(0, coalesce(steel_reserve,0)   + round(v_steel)),
      energy_reserve  = greatest(0, coalesce(energy_reserve,0)  + round(v_energy)),
      bombs_reserve   = greatest(0, coalesce(bombs_reserve,0)   + round(v_bombs)),
      details_reserve = greatest(0, coalesce(details_reserve,0) + v_details),
      tax_reserve     = greatest(0, coalesce(tax_reserve,0)     + round(v_tax)),
      population      = greatest(0, coalesce(population,0)      + v_pop),
      soldiers        = greatest(0, coalesce(soldiers,0)        + round(v_soldiers*100)/100),
      rockets         = greatest(0, coalesce(rockets,0)         + round(v_rockets *100)/100),
      tanks           = greatest(0, coalesce(tanks,0)           + round(v_tanks   *100)/100),
      planes          = greatest(0, coalesce(planes,0)          + round(v_planes  *100)/100),
      money           = greatest(0, coalesce(money,0)           - v_upkeep)
    where id = r.id;

    -- 7) Дезертирство
    if coalesce(r.money,0) < v_upkeep then
      update public.players set
        soldiers = greatest(0, floor(coalesce(soldiers,0)*0.75)),
        tanks    = greatest(0, floor(coalesce(tanks,0)   *0.75)),
        rockets  = greatest(0, floor(coalesce(rockets,0) *0.75)),
        planes   = greatest(0, floor(coalesce(planes,0)  *0.75))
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


-- ════════════════════════════════════════════════════════════
--  ПРОВЕРКА
-- ════════════════════════════════════════════════════════════
select
  (select count(*) from pg_proc where proname = 'run_economy_tick') as "функция обновлена",
  'завод деталей: 3/мин, предприятие требует 2 детали' as "новые параметры";

-- ============================================================
--  ЧТО ИЗМЕНИЛОСЬ В ИГРЕ:
--   • Малый бизнес теперь требует ДЕТАЛИ (⚙️)
--   • Без деталей его доход падает пропорционально
--   • Завод деталей производит больше (3/мин вместо 2)
--
--  ЭФФЕКТ (по симуляции):
--   • предприниматель становится покупателем у промышленника
--   • торговля между игроками оживает
--   • разрыв между стратегиями сокращается с 4.74× до 1.63×
-- ============================================================
