-- ============================================================
--  ОПЦИЯ: СДЕЛАТЬ ВОЕННЫЕ ЗАВОДЫ ДОСТИЖИМЫМИ (по желанию владельца)
--
--  ПОЧЕМУ ЭТОТ ФАЙЛ СУЩЕСТВУЕТ.
--  При текущих ценах и 10-минутном раунде танки и ракеты практически
--  недостижимы. Арифметика старта:
--    старт: 15 000 $, 800 🧱, 600 ⚙, 600 ⚡, 0 солдат
--    казарма:      2 000 $, 300 🧱, 200 ⚙, 100 ⚡   → остаётся 500 🧱
--    strategic_factory (танки): 6 000 $, 800 🧱, 1000 ⚙, 500 ⚡
--    rocket_launcher (ракеты):  5 000 $, 500 🧱,  800 ⚙, 400 ⚡
--  Кирпич даёт только территория: 40 × стабильность за тик (≈10-20 при
--  одном здании), тик раз в 55-60 с. Значит на завод нужно ~20-30 тиков,
--  а раунд — 600 с (≈10 тиков).
--
--  ВАРИАНТ 1 (ниже, раскомментируйте): удешевить ТОЛЬКО военные заводы,
--  чтобы первый танковый/ракетный завод можно было поставить к 3-4-й минуте.
--  Цены читаются и клиентом, и сервером из одной таблицы, поэтому правка
--  таблицы меняет всё сразу.
--
--  ВАРИАНТ 2: удлинить раунд до 20 минут — отдельный файл
--  `supabase-optional-round-20min.sql` (+ поменять ROUND_DURATION в
--  app/map/constants.ts и задеплоить).
--
--  Ни один вариант не обязателен. Ничего не меняется, пока не выполнить
--  раскомментированные строки.
-- ============================================================

-- Что сейчас:
select building_type, cost_money, cost_bricks, cost_steel, cost_energy
  from public.building_costs
 where building_type in ('strategic_factory', 'rocket_launcher', 'barracks')
 order by cost_money desc;

-- ── ВАРИАНТ 1: удешевить военные заводы ───────────────────
-- update public.building_costs
--    set cost_bricks = 500, cost_steel = 600
--  where building_type = 'strategic_factory';
--
-- update public.building_costs
--    set cost_bricks = 350, cost_steel = 500
--  where building_type = 'rocket_launcher';

-- После правки (для проверки):
select building_type, cost_money, cost_bricks, cost_steel, cost_energy
  from public.building_costs
 where building_type in ('strategic_factory', 'rocket_launcher')
 order by cost_money desc;
