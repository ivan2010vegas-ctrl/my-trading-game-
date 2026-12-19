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
