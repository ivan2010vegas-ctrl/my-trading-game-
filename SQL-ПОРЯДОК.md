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

## Исправление экономического тика (E-16)

Если в шапке карты таймер замирает на `⏳ 0:00`, а ресурсы/налоги не растут у всех игроков
сразу — запустить **`supabase-fix-economy-tick.sql`** (идемпотентен). Он переопределяет
`run_economy_tick(uuid)`: в версии из `supabase-c-complete.sql` имя `b` было занято и
переменной цикла (`b record`), и алиасом таблицы (`from public.buildings b`), из-за чего
Postgres падал с `42702: column reference "b.building_type" is ambiguous` и весь тик не выполнялся.
Тот же файл теперь возвращает `next_in` в ответе `too_soon`, чтобы клиент мог перезапустить отсчёт.

Внимание: если у активной партии уже истекли 600 секунд раунда, первый успешный тик сразу
завершит её (`C-09`, победитель по казне) — это ожидаемо.

## Исправление биржи (E-18, E-19)

Запустить **`supabase-fix-market-trade.sql`** (идемпотентен). Он переопределяет
`market_buy_stock`, `market_sell_stock`, `market_buy_currency`:

- продажа акции снова работает: при покупке ведётся учёт `stock_emission.issued_qty`
  для ЛЮБОЙ акции (раньше — только для IPO, которых текущий выпуск не создаёт);
- обратный выкуп частной акции оплачивает **эмитент**, а не «система из воздуха»
  (при нехватке денег — отказ `issuer_no_funds`, деньги не печатаются);
- покупка валюты проходит: проверка выпуска сравнивает текущую сумму остатков
  с `total_supply`, а не «сумму + покупку» (покупка — перевод от эмитента).

Файл также разово заполняет `stock_emission` по уже проданным акциям, чтобы выкуп
заработал для существующих позиций.

После проверок на живой базе остались тестовые объекты — убрать их можно
файлом **`supabase-cleanup-audit.sql`** (удаляет акции `AUDITX`/`AUDITDIV`,
валюту `AUDT`, профиль `zzz`; каждый шаг защищён от ошибок).

## Обмен валют (E-21)

Запустить **`supabase-fix-convert-currency.sql`** (идемпотентен). Он переопределяет
`market_convert_currency(uuid)`: раньше функция падала на любом обмене
(`55000: record "v_to_cur" is not assigned yet`), потому что писала историю через
«первый непустой» из двух record-переменных, а одна из них всегда оставалась
неприсвоенной. Теперь валюта и курс выбираются обычным `if`.
Логика списания/начисления не менялась.

## Боты (E-22)

Запустить **`supabase-bots.sql`** (идемпотентен). Что появляется:

- колонка `players.is_bot`;
- `add_bot(room)` — хост в лобби добавляет бота кнопкой «🤖 + Бот» (до 4 игроков);
- `bot_think(room)` — «мозг» бота, вызывается СЕРВЕРОМ после каждого успешного
  экономического тика: собирает налоги, основывает государство, строит
  малый бизнес/казарму, расширяется, раз в 3 тика пробует захватить соседа;
- `_resolve_player` научился работать от имени бота по транзакционному флагу
  `nexus.bot_actor` (клиент выставить его не может).

Боты не требуют отдельного хостинга и аккаунтов: это обычные строки `players`
с `owner_user_id = NULL`, действующие теми же RPC, что и люди, поэтому правила
и цены для них такие же. Ходят они раз в тик (≈55–60 с) — то есть примерно
как человек, который успевает подумать.

## Приватность комнат (E-20)

Запустить **`supabase-fix-privacy.sql`** (идемпотентен). Закрывает чтение `players`
пределами своей комнаты:

- `my_room_ids()` — комнаты текущего аккаунта (без рекурсии RLS);
- политика `players_select_own_room`: свой игрок + своя комната + `is_admin()`,
  легаси-строки без комнаты остаются видны;
- `lobby_rooms()` — список «Открытых комнат» с числом игроков одним запросом
  (раньше счётчик считался выборкой `players` по всем комнатам);
- `room_has_player(код, имя)` — подсказка «вы уже играли в этой комнате».

Клиент (`app/lobby/page.tsx`) сначала вызывает эти функции, а при их отсутствии
откатывается на старый способ — поэтому порядок «SQL → клиент» и «клиент → SQL»
оба безопасны. После применения чужие ники/деньги из других партий не читаются.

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
