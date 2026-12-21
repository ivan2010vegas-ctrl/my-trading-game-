// КАНОНИЧЕСКИЙ ПОРЯДОК SQL-ФАЙЛОВ
//
// Единый список для всех проверок: именно в этом порядке файлы применяются
// в Supabase, и именно последнее определение функции считается «живым».
// Если запустить файл из этого списка РАНЬШЕ, чем его финальную версию,
// он откатит более новые правки (это проверяет audit-migrations.mjs).

export const SQL_ORDER = [
  'supabase-schema.sql',
  'supabase-setup-all.sql',
  'supabase-fix-economy.sql',
  'supabase-security.sql',
  'supabase-money-ops.sql',
  'supabase-admin.sql',
  'supabase-economy-business.sql',
  'supabase-economy-security.sql',
  'supabase-rooms.sql',
  'supabase-sync-contract.sql',
  'supabase-p0-complete.sql',
  'supabase-b-complete.sql',
  'supabase-c-complete.sql',
  'supabase-d-complete.sql',
  'supabase-e-complete.sql',
  'supabase-trade.sql',
  // ── точечные исправления (порядок важен!) ──
  'supabase-fix-economy-tick.sql',
  'supabase-fix-market-trade.sql',
  'supabase-fix-privacy.sql',
  'supabase-admin-login.sql',
  'supabase-rooms-options.sql',
  'supabase-bots.sql',
  'supabase-bots-v2.sql',
  'supabase-round-time.sql',
  'supabase-room-size.sql',
]
