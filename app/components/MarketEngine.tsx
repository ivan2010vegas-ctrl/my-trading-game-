'use client'
// РЫНОЧНЫЙ ДВИЖОК — движение цен и запись истории
//
// ВАЖНО (исправление корневой дыры):
// Раньше цены двигались в браузере КАЖДОГО игрока. При 4 игроках онлайн
// цены менялись ×4 быстрее, а волатильность зависела от числа вкладок.
//
// ТЕПЕРЬ работу выполняет только ОДИН клиент за период: перед началом
// он спрашивает у базы блокировку (try_lock). Остальные получают false
// и выходят. Цены двигаются ровно раз в 30 секунд, независимо от числа
// игроков и вкладок.
import { useEffect, useRef } from 'react'
import { supabase } from '@/lib/supabase'
import { COMMODITIES } from '@/lib/commodities'
import { ensureAuth } from '@/lib/auth'

const TICK_SECONDS = 30

export default function MarketEngine() {
  const busy = useRef(false)

  useEffect(() => {
    let stopped = false

    const tick = async () => {
      if (busy.current || stopped) return

      const sessionId = localStorage.getItem('gameSessionId')
      if (!sessionId) return

      busy.current = true
      try {
        const uid = await ensureAuth()
        if (!uid) return

        // Спрашиваем блокировку: true получит только один клиент
        const { data: gotLock, error: lockErr } = await supabase.rpc('try_lock', {
          p_name: 'market_prices',
          p_seconds: TICK_SECONDS - 5,
        })
        if (lockErr) {
          if (/function|schema cache/i.test(lockErr.message)) {
            console.error('⚠ Запустите supabase-fix-economy.sql — иначе цены не двигаются.')
          }
          return
        }
        if (!gotLock) return   // другой клиент уже обновил цены

        const { data: cur } = await supabase.from('commodity_current_prices').select('*')
        if (!cur?.length) return

        const updates: any[] = []
        const history: any[] = []

        for (const row of cur) {
          const meta = COMMODITIES.find(c => c.id === row.commodity_id)
          const base = meta?.basePrice ?? Number(row.price) ?? 100
          const old = Number(row.price) || base

          // Мягкое блуждание + возврат к базовой цене (чтобы не улетало)
          const drift = ((base - old) / base) * 0.15
          const noise = (Math.random() * 2 - 1) * 0.035
          let next = old * (1 + drift + noise)
          next = Math.max(base * 0.25, Math.min(base * 4, next))
          next = Math.round(next * 1000) / 1000

          const pct = Math.round(((next - old) / old) * 10000) / 100
          updates.push({
            commodity_id: row.commodity_id,
            price: next,
            change_24h: pct,
            high_24h: Math.max(Number(row.high_24h) || old, next),
            low_24h: Math.min(Number(row.low_24h) || old, next),
            updated_at: new Date().toISOString(),
          })
          history.push({ commodity_id: row.commodity_id, price: next, change_percent: pct })
        }

        await supabase.from('commodity_current_prices').upsert(updates, { onConflict: 'commodity_id' })
        await supabase.from('commodity_prices').insert(history)

        // Чистим старую историю, чтобы база не росла бесконечно
        const { count } = await supabase
          .from('commodity_prices').select('*', { count: 'exact', head: true })
        if (count && count > 3000) {
          const { data: oldRows } = await supabase
            .from('commodity_prices')
            .select('id')
            .order('created_at', { ascending: true })
            .limit(count - 2000)
          if (oldRows?.length) {
            await supabase.from('commodity_prices').delete().in('id', oldRows.map(r => r.id))
          }
        }
      } catch (e) {
        console.error('MarketEngine error:', e)
      } finally {
        busy.current = false
      }
    }

    const first = setTimeout(tick, 6000)
    const iv = setInterval(tick, 12_000)

    return () => { stopped = true; clearTimeout(first); clearInterval(iv) }
  }, [])

  return null
}
