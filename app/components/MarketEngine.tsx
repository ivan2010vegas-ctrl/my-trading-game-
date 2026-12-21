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
import { ensureAuth } from '@/lib/auth'

export default function MarketEngine() {
  const busy = useRef(false)

  useEffect(() => {
    let stopped = false

    const tick = async () => {
      if (busy.current || stopped) return

      const sessionId = localStorage.getItem('gameSessionId')
      const profileId = localStorage.getItem('selectedPlayerId')
      const mapPlayerId = localStorage.getItem('mapPlayerId')
      if (!sessionId && !profileId && !mapPlayerId) return

      busy.current = true
      try {
        const uid = await ensureAuth()
        if (!uid) return

        // A-20: Движение цен сырья, акций и валют + очистка истории выполняется на сервере,
        // чтобы клиент не имел прямого доступа на запись в таблицы цен.
        const { error } = await supabase.rpc('run_market_ticks')
        if (error) {
          if (/function|schema cache/i.test(error.message)) {
            console.error('⚠ Запустите supabase-p0-complete.sql — иначе рыночные цены не двигаются.')
          } else {
            console.error('run_market_ticks error:', error)
          }
        }
      } catch (e) {
        console.error('MarketEngine error:', e)
      } finally {
        busy.current = false
      }
    }

    // D-09: run_market_ticks идемпотентен (сервер сам решает, прошёл ли период по try_lock: 25/25/55 с).
    // Опрашиваем раз в 25 с, чтобы тики сырья и акций (25 с) не задерживались при одном игроке онлайн.
    const first = setTimeout(tick, 5000)
    const iv = setInterval(tick, 25_000)

    return () => { stopped = true; clearTimeout(first); clearInterval(iv) }
  }, [])

  return null
}
