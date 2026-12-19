'use client'
// АВТОРИЗАЦИЯ через Supabase Auth (E-02)
//
// Зачем: без входа сервер не знает, кто вызывает функцию. Раньше клиент
// передавал свой id в аргументах — и мог передать ЧУЖОЙ. Теперь игрок
// определяется по подписанному токену (auth.uid()), подделать его нельзя.
//
// Используется анонимный вход: игроку не нужна почта и пароль,
// но у него появляется проверяемая идентичность.
//
// ЧТО ИСПРАВЛЕНО (E-02), по сравнению с первой версией:
//   1. `cachedUid` больше не «залипает»: при выходе (SIGNED_OUT) и при
//      неудачном/истёкшем токене кэш сбрасывается. Раньше после истечения
//      JWT функция продолжала возвращать старый uid, и все запросы падали с
//      «JWT expired» до перезагрузки страницы.
//   2. `onAuthChange` подключён здесь же: состояние входа синхронизируется
//      с Supabase автоматически, а не только после ручного `ensureAuth()`.
//   3. Вход анонимно ограничен по времени (таймаут). Раньше при «зависшем»
//      запросе экран загрузки висел бесконечно.
//   4. При ошибке входа возвращается ПОНЯТНАЯ причина (см. `ensureAuthDetailed`),
//      чтобы `AuthGate` мог показать её игроку, а не молча открыть пустую игру.
import { supabase, supabaseConfigured, SUPABASE_CONFIG_ERROR } from './supabase'

/** Сколько ждём ответа сервера на вход / проверку сессии */
const AUTH_TIMEOUT_MS = 12_000
/** Сколько ждём восстановления сессии из localStorage (это локальная операция) */
const SESSION_TIMEOUT_MS = 6_000

let cachedUid: string | null = null
let initPromise: Promise<string | null> | null = null
/** Последняя причина неудачи входа — для показа игроку */
let lastError: string | null = null
/** Подписка на изменения входа установлена? (ставится один раз) */
let watchInstalled = false

/** uid, который сейчас подтверждён Supabase */
export function getAuthUid(): string | null {
  return cachedUid
}

/**
 * Сбрасывает закэшированный uid.
 * Нужно, когда сессии больше нет: иначе следующий запрос уйдёт с протухшим токеном.
 */
function resetAuthCache() {
  cachedUid = null
  initPromise = null
}

/**
 * Оборачивает promise в таймаут: «зависший» запрос не должен держать
 * экран загрузки вечно — лучше показать ошибку и дать кнопку «Повторить».
 */
function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T | null> {
  return new Promise<T | null>(resolve => {
    let done = false
    const finish = (v: T | null) => { if (!done) { done = true; clearTimeout(timer); resolve(v) } }
    const timer = setTimeout(() => {
      console.warn(`⚠ ${what}: нет ответа за ${Math.round(ms / 1000)} с`)
      finish(null)
    }, ms)
    p.then(v => finish(v)).catch(e => {
      console.error(`${what} error:`, e)
      finish(null)
    })
  })
}

/**
 * Следим за состоянием входа и держим `cachedUid` в согласии с Supabase.
 * Раньше `onAuthChange` был объявлен, но нигде не вызывался — и кэш
 * расходился с реальной сессией.
 */
function installAuthWatch() {
  if (watchInstalled) return
  watchInstalled = true
  try {
    supabase.auth.onAuthStateChange((event, session) => {
      const uid = session?.user?.id ?? null
      if (uid) {
        cachedUid = uid
        lastError = null
        return
      }
      // Сессии нет: либо выход, либо токен протух и обновить его не удалось.
      // В обоих случаях старый uid использовать нельзя.
      if (event === 'SIGNED_OUT' || event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED' || event === 'INITIAL_SESSION') {
        cachedUid = null
        initPromise = null
      }
    })
  } catch (e) {
    console.warn('Не удалось подписаться на состояние входа:', e)
  }
}

/**
 * Превращает техническое сообщение Supabase в понятную причину.
 * Нужно, чтобы игрок видел «включите Anonymous sign-ins», а не «Anonymous sign-ins are disabled».
 */
export function describeAuthError(message: string | undefined | null): string {
  const msg = String(message || '')
  if (!msg) return 'неизвестная ошибка входа'
  if (!supabaseConfigured) return SUPABASE_CONFIG_ERROR
  if (/anonymous.*(disabled|not enabled)|not enabled|disabled/i.test(msg))
    return 'анонимный вход выключен. Включите: Supabase → Authentication → Sign In / Providers → Anonymous sign-ins'
  if (/invalid api key|apikey/i.test(msg))
    return 'неверный ключ в .env.local (NEXT_PUBLIC_SUPABASE_ANON_KEY) — скопируйте anon public key из настроек проекта'
  if (/jwt expired|token.*expired/i.test(msg))
    return 'сессия истекла — повторите вход (кнопка «Повторить»)'
  if (/fetch failed|failed to fetch|network|load failed/i.test(msg))
    return 'нет связи с Supabase. Проверьте интернет и NEXT_PUBLIC_SUPABASE_URL в .env.local'
  if (/rate limit|too many requests|429/i.test(msg))
    return 'слишком много попыток входа — подождите минуту и повторите'
  return msg
}

/** Причина последней неудачи входа (null — всё в порядке) */
export function getAuthError(): string | null {
  return lastError
}

export interface AuthResult {
  /** uid или null при неудаче */
  uid: string | null
  /** Понятное объяснение неудачи (null при успехе) */
  error: string | null
}

/**
 * То же, что `ensureAuth`, но с причиной ошибки.
 * Используется экраном загрузки, чтобы не пускать игрока в пустую игру молча.
 */
export async function ensureAuthDetailed(force = false): Promise<AuthResult> {
  if (!supabaseConfigured) {
    lastError = SUPABASE_CONFIG_ERROR
    return { uid: null, error: lastError }
  }

  installAuthWatch()

  // force = игрок нажал «Повторить»: переспрашиваем сервер заново.
  // Ссылку на промис держим обязательно: иначе параллельный вызов (их много:
  // лобби, карта, биржа) начнёт СВОЙ вход и получит вторую анонимную сессию —
  // именно на этом игрок терял государство.
  let uid: string | null
  if (force) {
    uid = await (initPromise = doEnsureAuth())
  } else if (cachedUid) {
    return { uid: cachedUid, error: null }
  } else if (initPromise) {
    // Вход уже идёт — ждём его, а не запускаем второй.
    uid = await initPromise
  } else {
    uid = await (initPromise = doEnsureAuth())
  }

  if (uid) { lastError = null; return { uid, error: null } }
  if (!lastError) lastError = 'не удалось войти в аккаунт'
  return { uid: null, error: lastError }
}

/** Внутренняя работа входа (без защиты от повторного запуска) */
async function doEnsureAuth(): Promise<string | null> {
  try {
    // 1. Уже есть сессия? (после перезагрузки страницы) — это локальное
    // чтение, поэтому ждём недолго. Таймаут тоже нужен: если хранилище
    // браузера недоступно, промис может не завершиться.
    const sessionRes = await withTimeout(
      supabase.auth.getSession(),
      SESSION_TIMEOUT_MS,
      'getSession'
    )
    const session = sessionRes?.data?.session
    if (session?.user) {
      cachedUid = session.user.id
      return cachedUid
    }

    // 2. Иначе входим анонимно
    const signRes = await withTimeout(
      supabase.auth.signInAnonymously(),
      AUTH_TIMEOUT_MS,
      'signInAnonymously'
    )

    if (!signRes) {
      lastError = 'сервер входа не ответил — проверьте интернет и повторите'
      return null
    }

    const { data, error } = signRes
    if (error) {
      lastError = describeAuthError(error.message)
      console.error('⚠ Не удалось войти анонимно: ' + error.message + '\n  → ' + lastError)
      return null
    }
    if (!data.user?.id) {
      lastError = 'сервер входа не вернул пользователя — повторите вход'
      return null
    }

    cachedUid = data.user.id
    lastError = null
    return cachedUid
  } catch (e: any) {
    lastError = describeAuthError(e?.message || String(e))
    console.error('ensureAuth error:', e)
    return null
  } finally {
    initPromise = null
  }
}

/**
 * Гарантирует, что пользователь вошёл.
 * Возвращает uid или null, если вход не удался.
 */
export async function ensureAuth(force = false): Promise<string | null> {
  const res = await ensureAuthDetailed(force)
  return res.uid
}

/** Подписка на изменение состояния входа. Возвращает функцию отписки. */
export function onAuthChange(cb: (uid: string | null) => void) {
  const { data } = supabase.auth.onAuthStateChange((event, session) => {
    const uid = session?.user?.id ?? null
    cachedUid = uid
    if (!uid && (event === 'SIGNED_OUT' || event === 'TOKEN_REFRESHED')) initPromise = null
    cb(cachedUid)
  })
  return () => data.subscription.unsubscribe()
}

/**
 * Разовый выход — на случай «залипшей» сессии (JWT expired и обновить не удалось).
 * Сбрасывает кэш и локальную сессию; следующий `ensureAuth()` создаст новую.
 */
export async function resetAuth(): Promise<string | null> {
  resetAuthCache()
  try {
    await withTimeout(supabase.auth.signOut({ scope: 'local' }), SESSION_TIMEOUT_MS, 'signOut')
  } catch (e) {
    console.warn('signOut error:', e)
  }
  return ensureAuth()
}

// claimPlayer удалён (B-14): серверная claim_player позволяла любому забрать «бесхозного»
// игрока. Возврат в комнату выполняет join_game_room.
