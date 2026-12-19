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
--  РЫНОК СЫРЬЯ: новые товары + история цен
--
--  ЗАПУСК: Supabase -> SQL Editor -> New query -> вставить -> Run
--  Скрипт безопасный, можно запускать повторно.
-- ============================================================

-- 1. Заводим цены для всех товаров (новые добавятся, старые не тронутся)
insert into public.commodity_current_prices (commodity_id, price, high_24h, low_24h) values
  ('gold',2100,2100,2100), ('silver',28,28,28), ('platinum',1050,1050,1050),
  ('palladium',1400,1400,1400), ('copper',9200,9200,9200), ('aluminium',2450,2450,2450),
  ('nickel',16800,16800,16800), ('zinc',2800,2800,2800),
  ('oil',82,82,82), ('gas',3.2,3.2,3.2), ('coal',135,135,135),
  ('uranium',95,95,95), ('lithium',14500,14500,14500),
  ('wheat',5.8,5.8,5.8), ('corn',4.3,4.3,4.3), ('soybean',11.4,11.4,11.4),
  ('coffee',2.4,2.4,2.4), ('sugar',0.22,0.22,0.22), ('cotton',0.78,0.78,0.78),
  ('lumber',520,520,520), ('steel',780,780,780), ('cement',120,120,120), ('rubber',1650,1650,1650),
  ('cobalt',33000,33000,33000), ('titanium',9800,9800,9800), ('diamond',5400,5400,5400)
on conflict (commodity_id) do nothing;

-- 2. История цен: нужна для графиков.
--    Если таблицы ещё нет — создаём.
create table if not exists public.commodity_prices (
  id              uuid primary key default gen_random_uuid(),
  commodity_id    text not null,
  price           numeric not null,
  change_percent  numeric default 0,
  created_at      timestamptz not null default now()
);

create index if not exists commodity_prices_lookup
  on public.commodity_prices (commodity_id, created_at desc);

-- 3. Права на запись истории
alter table public.commodity_prices enable row level security;
drop policy if exists "public_all" on public.commodity_prices;
create policy "public_all" on public.commodity_prices
  for all to anon, authenticated using (true) with check (true);

-- 4. Realtime для мгновенного обновления графиков
do $$
begin
  begin
    alter publication supabase_realtime add table public.commodity_prices;
  exception when duplicate_object then null;
  end;
end $$;

-- 5. Засеваем немного истории, чтобы графики не были пустыми сразу
--    (по 30 точек с небольшим разбросом вокруг текущей цены)
insert into public.commodity_prices (commodity_id, price, change_percent, created_at)
select
  p.commodity_id,
  round((p.price * (1 + (random() - 0.5) * 0.06))::numeric, 3),
  0,
  now() - (s.i * interval '1 minute')
from public.commodity_current_prices p
cross join generate_series(1, 30) as s(i)
where not exists (
  select 1 from public.commodity_prices cp where cp.commodity_id = p.commodity_id
);

-- 6. Проверка
select
  (select count(*) from public.commodity_current_prices) as "товаров с ценой",
  (select count(*) from public.commodity_prices)         as "точек истории",
  (select count(distinct commodity_id) from public.commodity_prices) as "товаров с историей";

-- Готово! Графики будут наполняться автоматически.
