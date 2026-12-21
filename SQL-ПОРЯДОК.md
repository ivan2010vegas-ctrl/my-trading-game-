# SQL: порядок применения (B-02)

Источник истины — **этот файл**. Старые инструкции (`ВЫКЛАДКА.md`, `ЭКОНОМИКА-ЗАПУСК.md`) устарели.

## Свежая база (чистый проект Supabase)

Запускать **строго по порядку**, каждый файл целиком (SQL Editor → New query → Run):

| № | Файл | Что даёт |
|---|------|----------|
| 1 | `supabase-schema.sql` | таблицы |
| 2 | `supabase-setup-all.sql` | колонки, атомарные ресурсы, индексы (теперь per-room) |
| 3 | `supabase-fix-economy.sql` | тик, `game_ticks`, `money_ledger`, `try_lock` |
| 4 | `supabase-security.sql` | `owner_user_id`, `current_*_id`, RLS игроков |
| 5 | `supabase-money-ops.sql` | `transfer_my_money`, `run_dividends` (v1) |
| 6 | `supabase-admin.sql` | админ-RPC, защита колонок |
| 7 | `supabase-economy-business.sql` | малый бизнес + детали |
| 8 | `supabase-economy-security.sql` | `building_costs`, атомарные операции |
| 9 | `supabase-rooms.sql` | изоляция комнат, карты по комнатам |
| 10 | `supabase-sync-contract.sql` | контракт клиент↔сервер (группа 1) |
| 11 | `supabase-p0-complete.sql` | **A-12…A-20**: серверные RPC карты и биржи |
| 12 | `supabase-b-complete.sql` | **B-02…B-14**: этот раздел |

Включить анонимный вход: Supabase → Authentication → Sign In / Providers → **Anonymous sign-ins**.

## Уже работающая база

Достаточно, если уже выполнены пп. 1–11: запустить **только** `supabase-b-complete.sql`.

## Вход в /admin по паролю (E-15)

Один раз запустить **`supabase-admin-login.sql`** (идемпотентен, можно повторно). Он:

- создаёт `admin_secrets` (bcrypt-хэш пароля; клиенту доступа нет) и `admin_login_attempts`;
- добавляет `admin_login(p_password)` / `admin_logout()` / `admin_set_password(p_password)`;
- задаёт начальный пароль **12345**, если пароль ещё не задан (повторный запуск его не сбрасывает).

Сменить пароль (только из SQL Editor):

```sql
select public.admin_set_password('новый-пароль');
```

Дальше вход работает так: открыть `/admin` → ввести пароль → сервер проверяет его и выдаёт
права `auth.uid()` текущего браузера. На другом устройстве пароль вводится заново, поэтому
смена устройства или чистка данных браузера больше не «отнимают» админку.

## Правило «один раз и навсегда»

После `supabase-b-complete.sql` в таблице `public.nexus_migrations` появляется запись `b-complete`.
Начиная с этого момента файлы №1–11 **отказываются запускаться** (в начале каждого стоит проверка и
`raise exception`). Это защита: они переопределяют функции и политики более поздних миграций и откатили бы
защиту (отрицательные суммы, флаг `nexus.trusted`, RLS, закрытые права).

Файл `supabase-b-complete.sql` можно запускать повторно (идемпотентен).

## Какие функции где «живут» (дубли)

Финальной считается версия из **последнего** файла, который её определяет:

| Функция | Финальный файл |
|---------|----------------|
| `add_player_resources`, `spend_player_resources` | `supabase-admin.sql` (с `search_path`, флагом `trusted`, запретом отрицательных сумм) |
| `_take_balance`, `_give_balance`, `_get_balance` | `supabase-p0-complete.sql` |
| `run_economy_tick`, `run_my_economy_tick` | `supabase-p0-complete.sql` |
| `claim_territory`, `build_structures`, `claim_hex_bonus` | `supabase-p0-complete.sql` |
| `place_tank` | `supabase-b-complete.sql` |
| `try_lock`, `run_dividends`, `admin_end_session`, `admin_delete_session` | `supabase-b-complete.sql` |
| `create_lot`, `buy_lot`, `cancel_lot` | `supabase-b-complete.sql` (`supabase-trade.sql` — устаревшая копия) |
| `guard_player_columns`, `guard_profile_columns` | `supabase-b-complete.sql` |
| `market_login_profile` | `supabase-b-complete.sql` |
| `market_buy_stock`, `market_sell_stock`, `market_buy_currency`, `market_create_currency`, `market_convert_currency`, `run_market_ticks` | `supabase-d-complete.sql` (D-06, D-09) |
| `leave_game_room`, `admin_session_snapshot`, `admin_sessions_page` | `supabase-e-complete.sql` (E-05, E-09) |

## Новые колонки в таблицах

## Раздел E — как применять

После `supabase-d-complete.sql` запустить **`supabase-e-complete.sql`** (идемпотентна). Она:

- добавляет RPC `leave_game_room` (выход из комнаты: передача хоста, удаление пустой комнаты, запрет выхода из идущей партии);
- **закрывает прямой `DELETE` из `players`** — клиент теперь только через `leave_game_room`
  (внимание: если где-то ещё остался старый код `from('players').delete()`, он начнёт падать —
  единственное такое место уже переведено: `app/lobby/page.tsx`);
- добавляет админские RPC-агрегаты `admin_session_snapshot` / `admin_sessions_page` (по комнате, без лимита 1000 строк);
- создаёт индексы под realtime-фильтры по комнате и под журнал событий.

Права на колонки `players` / `profiles` для UPDATE выданы списком (`name, color, avatar` /
`avatar, status, preferred_currency`). Если добавите колонку, которую клиент должен менять сам, — добавьте её
и в `grant update (...)`, и в белый список триггера (`guard_player_columns` / `guard_profile_columns`).
Остальные колонки клиенту менять нельзя по умолчанию.

## Проверка после установки

Последний запрос `supabase-b-complete.sql` выводит строку проверок. Ожидаемые значения:

| Колонка | Нужно |
|---------|-------|
| функций | 14 |
| claim_player | 0 |
| глобальных (x,y) без условия | 0 |
| комнат без карты | 0 |
| password_hash в profiles | 0 |
| клиент видит profile_secrets | 0 |
| открытых политик | 0 |
