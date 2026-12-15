'use client'
// АВТОРИЗАЦИЯ через Supabase Auth
//
// Зачем: без входа сервер не знает, кто вызывает функцию. Раньше клиент
// передавал свой id в аргументах — и мог передать ЧУЖОЙ. Теперь игрок
// определяется по подписанному токену (auth.uid()), подделать его нельзя.
//
// Используется анонимный вход: игроку не нужна почта и пароль,
// но у него появляется проверяемая идентичность.
import { supabase } from './supabase'

let cachedUid: string | null = null
let initPromise: Promise<string | null> | null = null

/**
 * Гарантирует, что пользователь вошёл.
 * Возвращает uid или null, если вход не удался.
 */
export async function ensureAuth(): Promise<string | null> {
  if (cachedUid) return cachedUid
  if (initPromise) return initPromise

  initPromise = (async () => {
    try {
      // Уже есть сессия? (после перезагрузки страницы)
      const { data: { session } } = await supabase.auth.getSession()
      if (session?.user) {
        cachedUid = session.user.id
        return cachedUid
      }

      // Иначе входим анонимно
      const { data, error } = await supabase.auth.signInAnonymously()
      if (error) {
        console.error(
          '⚠ Не удалось войти анонимно: ' + error.message +
          '\n  Включите: Supabase → Authentication → Sign In / Providers → Anonymous sign-ins'
        )
        return null
      }
      cachedUid = data.user?.id ?? null
      return cachedUid
    } catch (e) {
      console.error('ensureAuth error:', e)
      return null
    } finally {
      initPromise = null
    }
  })()

  return initPromise
}

/** uid текущего пользователя (если уже вошли) */
export function getAuthUid(): string | null {
  return cachedUid
}

/** Подписка на изменение состояния входа */
export function onAuthChange(cb: (uid: string | null) => void) {
  const { data } = supabase.auth.onAuthStateChange((_event, session) => {
    cachedUid = session?.user?.id ?? null
    cb(cachedUid)
  })
  return () => data.subscription.unsubscribe()
}

/**
 * Привязать существующего игрока к текущему аккаунту.
 * Нужно один раз для игроков, созданных до внедрения Auth.
 */
export async function claimPlayer(playerId: string): Promise<boolean> {
  const uid = await ensureAuth()
  if (!uid) return false
  const { data, error } = await supabase.rpc('claim_player', { p_player: playerId })
  if (error) { console.error('claim_player:', error); return false }
  return data === true
}
