// ЕДИНЫЙ КЛИЕНТ SUPABASE (E-01)
//
// Зачем: раньше каждый экран делал свой `createClient(...)` с тем же ключом
// (`map`, `market`, `exchange`, `commodities`, `admin`, `FloatingChat`).
// Несколько клиентов на странице = несколько независимых хранилищ сессии:
//   • каждый тянет свой refresh-token и перезаписывает общий localStorage —
//     анонимного игрока могло выкинуть из аккаунта посреди игры (потеря государства);
//   • каждый открывает свой WebSocket-realtime и тратит соединения;
//   • сессия, восстановленная одним клиентом, не видна другому.
//
// ТЕПЕРЬ: один модуль = один экземпляр на всё приложение.
// Везде используется `import { supabase } from '@/lib/supabase'`
// (в страницах с локальной переменной `sb` — `import { supabase as sb }`).
//
// `createClient` вызывается ровно один раз — на уровне модуля. Модуль
// кэшируется браузером, поэтому все страницы и компоненты делят один клиент.
import { createClient } from '@supabase/supabase-js'

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY

/**
 * Понятный текст вместо «supabaseUrl is required» из недр библиотеки.
 * Пустой .env.local — самая частая причина «белого экрана» при первом запуске.
 */
export const SUPABASE_CONFIG_ERROR =
  'Не настроено подключение к Supabase: в файле .env.local нужны переменные ' +
  'NEXT_PUBLIC_SUPABASE_URL и NEXT_PUBLIC_SUPABASE_ANON_KEY. ' +
  'После правки перезапустите dev-сервер (npm run dev).'

if (!supabaseUrl || !supabaseKey) {
  console.error('⚠ ' + SUPABASE_CONFIG_ERROR)
}

/**
 * Единственный экземпляр клиента.
 *
 * Если переменных окружения нет, подставляем заглушки: `createClient` иначе
 * бросит исключение прямо при импорте модуля — тогда упадёт вообще вся страница
 * (даже экран с объяснением ошибки). С заглушкой приложение загружается,
 * а запросы просто вернут ошибку, которую UI покажет игроку.
 */
export const supabase = createClient(
  supabaseUrl || 'https://supabase-not-configured.invalid',
  supabaseKey || 'public-anon-key-not-configured',
  {
    auth: {
      // Сессия анонимного игрока живёт в localStorage: после перезагрузки
      // страницы он возвращается в своё государство, а не создаёт новое.
      persistSession: true,
      autoRefreshToken: true,
      // Вход у нас только анонимный (parsing адресной строки не нужен); после
      // redirect (например, подтверждение почты в будущем) сессию восстановим
      // через getSession() — он читает localStorage.
      detectSessionInUrl: false,
    },
  }
)

/** Настроен ли проект (заполнены .env.local) */
export const supabaseConfigured = Boolean(supabaseUrl && supabaseKey)

export type SupabaseClientType = typeof supabase
