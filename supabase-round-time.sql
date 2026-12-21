-- ============================================================
--  NEXUS — ДЛИТЕЛЬНОСТЬ МАТЧА И УСЛОВИЯ ПОБЕДЫ (E-25, E-29)
--
--  E-25: раунд больше не жёстко 600 секунд. Длительность задаёт хост
--  (game_sessions.round_seconds, p_round_minutes 5..180, по умолчанию 60;
--  в интерфейсе по умолчанию 30 минут), тик завершает партию по времени.
--
--  E-29: вторая цель — уничтожить всех. Если земли остались только у одного
--  игрока, он побеждает досрочно (проверка после каждого тика и хода ботов).
--
--  ЗАПУСК: Supabase → SQL Editor → Run. Идемпотентно.
-- ============================================================

alter table public.game_sessions add column if not exists round_seconds int not null default 3600;

-- ── E-34: ПАРОЛЬ КОМНАТЫ БОЛЬШЕ НЕ В ОТКРЫТОЙ ТАБЛИЦЕ ──────
-- Раньше bcrypt-хэш лежал в game_sessions.join_password_hash, а клиенты
-- читают комнаты через select('*') — значит хэш видел любой желающий
-- (и мог перебирать пароль офлайн). Теперь хэш в отдельной закрытой
-- таблице room_secrets: клиенту не выдано ни чтения, ни записи.
create table if not exists public.room_secrets (
  session_id uuid primary key references public.game_sessions(id) on delete cascade,
  pass_hash  text not null,
  updated_at timestamptz not null default now()
);

alter table public.room_secrets enable row level security;
revoke all on public.room_secrets from anon, authenticated;

-- переносим уже созданные пароли и чистим открытую колонку
insert into public.room_secrets (session_id, pass_hash)
select id, join_password_hash
  from public.game_sessions
 where join_password_hash is not null
on conflict (session_id) do update set pass_hash = excluded.pass_hash, updated_at = now();

update public.game_sessions set join_password_hash = null where join_password_hash is not null;



drop function if exists public.create_game_room(text, text, text, boolean, text, int);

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

  -- E-23: игроков в комнате 2..4
  v_max := least(8, greatest(2, coalesce(p_max_players, 4)));   -- E-36: до 8 игроков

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
  v_next int;                                   -- E-16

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
  v_round   int;                                         -- E-25: длина раунда из комнаты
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

  -- C-09 / E-25: раунд длится столько, сколько задал хост при создании комнаты
  -- (game_sessions.round_seconds; по умолчанию 60 минут). Побеждает игрок
  -- с максимальной казной (money + tax_reserve).
  select started_at, greatest(60, coalesce(round_seconds, 3600)) into v_started, v_round
    from public.game_sessions
   where id = p_session;

  if coalesce(v_started, v_now) + make_interval(secs => greatest(60, coalesce(v_round, 3600))) <= v_now then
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

-- ── E-29: ПОБЕДА «ПОСЛЕДНИЙ ВЫЖИВШИЙ» ─────────────────────
--  Цель игры — либо уничтожить всех (захватить чужие земли), либо к концу
--  времени иметь самую большую казну. Здесь проверяется первое: если земли
--  остались только у одного игрока, он побеждает досрочно.
create or replace function public._check_elimination(p_session uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_total  int;
  v_alive  int;
  v_winner uuid;
  v_winner_terr int;
  v_started timestamptz;
  n record;
begin
  select count(*) into v_total from public.players where game_session_id = p_session;
  if v_total < 2 then
    return jsonb_build_object('finished', false);
  end if;

  select count(*) into v_alive
    from public.players p
   where p.game_session_id = p_session
     and exists (select 1 from public.territories t where t.owner_id = p.id);

  if v_alive <> 1 then
    return jsonb_build_object('finished', false);
  end if;

  select p.id into v_winner
    from public.players p
   where p.game_session_id = p_session
     and exists (select 1 from public.territories t where t.owner_id = p.id)
   limit 1;

  -- E-29: НЕ заканчиваем игру на старте. Иначе выходило так: бот за первый тик
  -- основал столицу, человек ещё не успел — и партия тут же завершалась
  -- «победой по землям». Считаем победой реальный захват: у победителя должно
  -- быть хотя бы 2 гекса (столица + отнятая земля), либо с начала матча
  -- прошло 3 минуты (тогда «пустые» игроки считаются выбывшими).
  select count(*) into v_winner_terr from public.territories where owner_id = v_winner;
  select started_at into v_started from public.game_sessions where id = p_session;
  if v_winner_terr < 2
     and coalesce(v_started, now()) + interval '180 seconds' > now() then
    return jsonb_build_object('finished', false, 'reason', 'grace');
  end if;

  update public.game_sessions
     set status = 'finished', winner_id = v_winner, ends_at = now()
   where id = p_session and status = 'active';

  if found then
    for n in select id from public.players where game_session_id = p_session loop
      insert into public.notifications (player_id, notification_type, title, message, priority)
      values (n.id, 'game_end', '🏁 ИГРА ЗАВЕРШЕНА',
              'Противник потерял все земли — победитель определён', 'high');
    end loop;
  end if;

  return jsonb_build_object('finished', true, 'reason', 'last_standing', 'winner', v_winner);
end;
$$;

revoke execute on function public._check_elimination(uuid) from public, anon, authenticated;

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
  if coalesce((v_res->>'ok')::boolean, false) then
    v_res := v_res || jsonb_build_object('bots', public.bot_think(v_sid));
    -- E-29: победа «последний выживший» — если у всех, кроме одного, нет земель
    v_res := v_res || public._check_elimination(v_sid);
  end if;

  return v_res;
end;
$$;

-- ── Список комнат: длительность (E-25) ─────────────────────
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
             coalesce(s.is_private, false)     as is_private,
             coalesce(s.max_players, 4)        as max_players,
             coalesce(s.round_seconds, 3600)   as round_seconds,
             (select count(*) from public.players p where p.game_session_id = s.id) as players
        from public.game_sessions s
       where s.status in ('lobby', 'active')
       order by s.created_at desc
       limit 30
    ) x;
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
  v_hash  text;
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

  -- E-23 / E-34: закрытая комната — только по паролю, хэш берём из закрытой таблицы
  if coalesce(v_sess.is_private, false) then
    select pass_hash into v_hash from public.room_secrets where session_id = v_sess.id;
    if v_hash is null or extensions.crypt(coalesce(p_password, ''), v_hash) <> v_hash then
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

revoke execute on function public.create_game_room(text, text, text, boolean, text, int, int) from public, anon;
revoke execute on function public.join_game_room(text, text, text, text, text) from public, anon;
grant  execute on function public.join_game_room(text, text, text, text, text) to authenticated;
grant  execute on function public.create_game_room(text, text, text, boolean, text, int, int) to authenticated;
revoke execute on function public.run_my_economy_tick(uuid) from public, anon;
grant  execute on function public.run_my_economy_tick(uuid) to authenticated;

notify pgrst, 'reload schema';

select
  (select count(*) from information_schema.columns
    where table_schema = 'public' and table_name = 'game_sessions'
      and column_name = 'round_seconds')                       as "round_seconds (нужно 1)",
  (select count(*) from pg_proc
    where pronamespace = 'public'::regnamespace and proname = 'run_economy_tick'
      and prosrc like '%round_seconds%')                       as "тик по времени комнаты (нужно 1)",
  (select count(*) from information_schema.tables
    where table_schema = 'public' and table_name = 'room_secrets')       as "закрытые пароли комнат (нужно 1)",
  (select count(*) from pg_proc
    where pronamespace = 'public'::regnamespace and proname = '_check_elimination') as "победа по землям (нужно 1)",
  (select count(*) from pg_proc
    where pronamespace = 'public'::regnamespace and proname = 'run_my_economy_tick'
      and prosrc like '%_check_elimination%')                  as "проверка после тика (нужно 1)";
