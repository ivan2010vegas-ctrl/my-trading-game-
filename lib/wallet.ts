// Синхронизация денег между картой (таблица players) и биржей (таблица profiles).
//
// ПРОБЛЕМА: карта хранит деньги в players.money, а биржа — в profiles.balance.
// Это две разные таблицы, поэтому балансы расходились.
//
// РЕШЕНИЕ: если игрок пришёл с карты (есть mapPlayerId), биржа работает
// напрямую с players.money. profiles.balance остаётся только для
// «биржевых» профилей, не связанных с картой.

import { supabase } from './supabase'

export type Wallet = {
  /** id игрока в таблице players (карта) — если есть */
  mapPlayerId: string | null
  /** id профиля в таблице profiles (биржа) — если есть */
  profileId: string | null
  /** актуальный баланс */
  balance: number
  /** откуда взят баланс */
  source: 'map' | 'profile' | 'none'
}

/** Какой игрок сейчас активен на карте */
export function getMapPlayerId(): string | null {
  if (typeof window === 'undefined') return null
  return localStorage.getItem('mapPlayerId')
}

/** Какой профиль выбран на бирже */
export function getProfileId(): string | null {
  if (typeof window === 'undefined') return null
  return localStorage.getItem('selectedPlayerId')
}

/**
 * Читает актуальный баланс игрока.
 * Приоритет у карты: если игрок есть в players — берём players.money.
 */
export async function loadWallet(): Promise<Wallet> {
  const mapPlayerId = getMapPlayerId()
  const profileId = getProfileId()

  if (mapPlayerId) {
    const { data } = await supabase
      .from('players')
      .select('id, money, name')
      .eq('id', mapPlayerId)
      .maybeSingle()
    if (data) {
      return { mapPlayerId, profileId, balance: Number(data.money) || 0, source: 'map' }
    }
  }

  if (profileId) {
    const { data } = await supabase
      .from('profiles')
      .select('id, balance')
      .eq('id', profileId)
      .maybeSingle()
    if (data) {
      return { mapPlayerId: null, profileId, balance: Number(data.balance) || 0, source: 'profile' }
    }
  }

  return { mapPlayerId, profileId, balance: 0, source: 'none' }
}

/**
 * Меняет баланс на указанную сумму (может быть отрицательной).
 * Пишет в ту же таблицу, откуда читали.
 * Возвращает новый баланс или null при ошибке.
 *
 * ВАЖНО: операция атомарна. Раньше было «прочитать → прибавить →
 * записать абсолютное значение»: два параллельных действия (две вкладки,
 * быстрый двойной клик) читали одинаковый баланс и одно изменение
 * терялось. Теперь сложение делает база.
 */
export async function changeBalance(delta: number): Promise<number | null> {
  // Только СВОИ деньги. Сервер сам определяет игрока по токену,
  // поэтому подставить чужой id невозможно.
  const amount = Math.round(Math.abs(delta) * 100) / 100
  if (amount === 0) return (await loadWallet()).balance

  if (delta < 0) {
    const { data: ok, error } = await supabase.rpc('spend_my_resources', { d_money: amount })
    if (error) { reportRpcError('spend_my_resources', error); return null }
    if (ok !== true) return null            // не хватило денег
  } else {
    // A-20 / D-01: Прямое начисление денег клиентом запрещено (add_my_resources отозвана).
    // Любое зачисление выполняется только внутри целевых серверных RPC (продажа акций/сырья, налоги).
    console.error('changeBalance(+): прямое начисление денег с клиента запрещено; используйте серверную RPC.')
    return null
  }
  const w = await loadWallet()
  return w.balance
}

/**
 * Устанавливает точный баланс.
 */
export async function setBalance(value: number): Promise<number | null> {
  const w = await loadWallet()
  if (w.source === 'none') return null
  return changeBalance(value - w.balance)
}

/**
 * Меняет баланс КОНКРЕТНОМУ игроку (не текущему).
 * Нужно для дивидендов, выплат продавцу и подобных переводов.
 *
 * Проверяет обе таблицы: если id есть в players — пишем туда,
 * иначе в profiles. Так деньги не «теряются» между картой и биржей.
 */
export async function changeBalanceOf(
  playerId: string,
  delta: number,
): Promise<number | null> {
  if (!playerId) return null

  // ── Списание у ДРУГОГО игрока запрещено ──
  // Раньше клиент мог списать деньги с любого id. Теперь так нельзя:
  // операции над чужим балансом выполняет только сервер.
  if (delta < 0) {
    console.error('changeBalanceOf: списание у другого игрока запрещено. Используйте серверную функцию.')
    return null
  }

  // ── Начисление другому = Я плачу ему ──
  const amount = Math.round(delta * 100) / 100
  if (amount === 0) return (await loadWallet()).balance

  // Если это я сам — обычное начисление
  const w = await loadWallet()
  const selfId = w.mapPlayerId || w.profileId
  if (selfId && selfId === playerId) return changeBalance(amount)

  // Иначе — перевод: сервер спишет у МЕНЯ и начислит получателю
  const { data, error } = await supabase.rpc('transfer_my_money', {
    p_to: playerId, p_amount: amount,
  })
  if (error) { reportRpcError('transfer_my_money', error); return null }
  if (data !== true) return null            // не хватило денег у плательщика
  const after = await loadWallet()
  return after.balance
}

/** Понятное сообщение, если не применены SQL-миграции */
function reportRpcError(fn: string, error: any) {
  if (/function|schema cache|does not exist/i.test(error.message || '')) {
    console.error(
      `⚠ Функция ${fn} не найдена. Запустите supabase-setup-all.sql, ` +
      `supabase-fix-economy.sql, supabase-security.sql и supabase-money-ops.sql.`
    )
  } else {
    console.error(`${fn}:`, error)
  }
}
