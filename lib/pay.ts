// ОПЛАТА В ЛЮБОЙ ВАЛЮТЕ
//
// Игрок может держать собственные валюты (например ARTH) и платить ими.
// Модуль считает, сколько единиц валюты нужно на покупку, и списывает
// именно её — по текущему курсу.
//
// Курс хранится в custom_currencies.current_rate (сколько USD за 1 единицу).

import { supabase } from './supabase'
import { getMapPlayerId, getProfileId } from './wallet'

export interface CurrencyOption {
  /** 'USD' либо тикер валюты */
  code: string
  /** Название для интерфейса */
  label: string
  emoji: string
  /** Сколько USD стоит 1 единица (для USD всегда 1) */
  rate: number
  /** Сколько единиц у игрока */
  amount: number
  /** id записи в currency_holdings (нужен для списания) */
  holdingId?: string
  /** id самой валюты */
  currencyId?: string
}

/** Текущий игрок (карта или биржа) */
function currentPlayerId(): string | null {
  return getMapPlayerId() || getProfileId()
}

/** Все валюты, которыми игрок может платить */
export async function loadPayCurrencies(): Promise<CurrencyOption[]> {
  const pid = currentPlayerId()
  const out: CurrencyOption[] = []

  // USD — базовый баланс
  let usd = 0
  if (pid) {
    const { data: mp } = await supabase.from('players').select('money').eq('id', pid).maybeSingle()
    if (mp) usd = Number(mp.money) || 0
    else {
      const { data: pr } = await supabase.from('profiles').select('balance').eq('id', pid).maybeSingle()
      usd = Number(pr?.balance) || 0
    }
  }
  out.push({ code: 'USD', label: 'Доллар', emoji: '💵', rate: 1, amount: usd })

  // Собственные валюты игрока
  if (pid) {
    const { data: hold } = await supabase
      .from('currency_holdings')
      .select('id, amount, currency_id, custom_currencies(id, name, ticker, emoji, current_rate, is_active)')
      .eq('user_id', pid)

    for (const h of hold || []) {
      const c: any = (h as any).custom_currencies
      if (!c || !c.is_active) continue
      const rate = Number(c.current_rate) || 0
      if (rate <= 0) continue
      out.push({
        code: c.ticker,
        label: c.name,
        emoji: c.emoji || '🪙',
        rate,
        amount: Number(h.amount) || 0,
        holdingId: h.id,
        currencyId: c.id,
      })
    }
  }

  return out
}

/** Сколько единиц валюты нужно, чтобы покрыть сумму в USD */
export function usdToCurrency(usd: number, rate: number): number {
  if (rate <= 0) return Infinity
  return Math.round((usd / rate) * 10000) / 10000
}

/**
 * Списывает сумму в USD, оплачивая выбранной валютой.
 * Возвращает { ok, error } — при нехватке средств ничего не меняется.
 */
export async function payWith(
  usdAmount: number,
  currency: CurrencyOption,
): Promise<{ ok: boolean; error?: string; spent?: number }> {
  const pid = currentPlayerId()
  if (!pid) return { ok: false, error: 'Игрок не найден' }
  if (usdAmount <= 0) return { ok: true, spent: 0 }

  // Оплата долларами — через общий кошелёк
  if (currency.code === 'USD') {
    const { changeBalance } = await import('./wallet')
    const nb = await changeBalance(-usdAmount)
    if (nb === null) return { ok: false, error: 'Не удалось списать доллары' }
    return { ok: true, spent: usdAmount }
  }

  const need = usdToCurrency(usdAmount, currency.rate)
  if (!isFinite(need)) return { ok: false, error: 'Некорректный курс валюты' }
  if (currency.amount < need) {
    return {
      ok: false,
      error: `Нужно ${need.toFixed(4)} ${currency.code}, у вас ${currency.amount.toFixed(4)}`,
    }
  }
  if (!currency.holdingId) return { ok: false, error: 'Валюта не найдена в кошельке' }

  // Списываем атомарно: обновляем только если средств всё ещё хватает
  const { data, error } = await supabase
    .from('currency_holdings')
    .update({ amount: Math.round((currency.amount - need) * 10000) / 10000 })
    .eq('id', currency.holdingId)
    .gte('amount', need)
    .select()

  if (error) return { ok: false, error: error.message }
  if (!data || data.length === 0) return { ok: false, error: 'Недостаточно средств (обновите страницу)' }

  return { ok: true, spent: need }
}
