// E-14: ОБЁРТКА НАД БАЗОЙ, КОТОРАЯ НЕ ТЕРЯЕТ ВХОД
//
// Что случилось (жалоба с телефона): игрок жмёт «Войти», а в ответ —
// «Ошибка входа: запрещено правилами доступа (RLS) — нужна политика».
// Политики при этом целы. Причина другая: запрос к серверу ушёл БЕЗ
// подтверждённого входа. Наши функции в этом случае отдают ошибку с кодом
// 42501 и текстом «Требуется вход в аккаунт», а клиент видел код 42501 и
// переводил его как «нужна политика RLS» — отсюда неверное сообщение.
//
// На телефоне вход теряется типично так: сеть моргнула (Wi-Fi → LTE, метро),
// Supabase не успел обновить токен, и очередной запрос ушёл без Authorization.
//
// Здесь мы один раз обновляем ИМЕННО ТУ ЖЕ сессию (`refreshSession`) и
// повторяем запрос. Новый анонимный аккаунт НЕ создаётся: иначе игрок
// получил бы второе государство вместо возврата в своё.
import { supabase as sb } from './supabase'

// Сообщения, когда запрос пришёл без подтверждённого входа:
//  • «Требуется вход в аккаунт» — понятный текст из наших функций (auth.uid() = null);
//  • No API key — supabase-js отправил запрос вообще без apikey;
//  • JWT expired / invalid JWT / not_authenticated — токен есть, но недействителен.
const BAD_AUTH_MSG = /Требуется вход в аккаунт|no api key|invalid api key|invalid jwt|jwt expired|not_authenticated/i

/** Похож ли ответ на «запрос ушёл без действительного входа»? */
export function isUnauthorizedError(err: any): boolean {
  if (!err) return false
  const msg = String(err.message || err)
  // Нет функции в базе — это не про вход, сообщение должно остаться прежним
  if (/PGRST202|schema cache|Could not find the function/i.test(msg)) return false
  return BAD_AUTH_MSG.test(msg)
}

/**
 * Обновляет ту же сессию, что уже есть в браузере.
 * Возвращает false, если сессии нет вовсе (тогда повтор бессмысленен:
 * без сессии помог бы только новый вход = новый аккаунт).
 */
async function refreshExistingSession(): Promise<boolean> {
  try {
    const { data } = await sb.auth.getSession()
    if (!data?.session) return false
    const res = await sb.auth.refreshSession()
    return !!res?.data?.session
  } catch {
    return false
  }
}

/** Вызвать серверную функцию; при отказе по входу — обновить сессию и повторить */
export async function callRpc(fnName: string, args: Record<string, any> = {}) {
  const call = () => sb.rpc(fnName as any, args as any)
  const first = (await call()) as { data: any; error: any }
  if (!first.error || !isUnauthorizedError(first.error)) return first

  console.warn(`E-14: ${fnName} ответил без входа — обновляю сессию и повторяю:`, first.error.message)
  if (!(await refreshExistingSession())) return first
  return (await call()) as { data: any; error: any }
}

/** То же для чтения таблиц: select / insert / update / delete */
export async function callTable(table: string, build: (q: any) => any) {
  const run = () => build(sb.from(table))
  const first = await run()
  if (!first?.error || !isUnauthorizedError(first.error)) return first

  console.warn(`E-14: запрос к ${table} вернулся без входа — обновляю сессию:`, first.error.message)
  if (!(await refreshExistingSession())) return first
  return await run()
}
