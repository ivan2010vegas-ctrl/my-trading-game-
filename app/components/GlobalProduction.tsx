'use client'
// ГЛОБАЛЬНЫЙ ЭКОНОМИЧЕСКИЙ ТИК
//
// ВАЖНО (исправление корневой дыры):
// Раньше производство считалось ЗДЕСЬ, в браузере. Каждый клиент начислял
// ресурсы ВСЕМ игрокам комнаты, поэтому при 4 игроках онлайн экономика
// шла ×4. localStorage-защита помогала только внутри одного браузера.
//
// ТЕПЕРЬ вся экономика считается на СЕРВЕРЕ (функция run_economy_tick).
// Клиент только «просит» базу сделать тик. База сама решает, прошла ли
// минута, и блокировка строки гарантирует ровно одно начисление —
// сколько бы клиентов ни вызвало функцию одновременно.
import { useEffect, useRef } from 'react'
import { supabase } from '@/lib/supabase'
import { ensureAuth } from '@/lib/auth'

export default function GlobalProduction() {
  const busy = useRef(false)

  useEffect(() => {
    let stopped = false

    const tick = async () => {
      if (busy.current || stopped) return

      const sessionId = localStorage.getItem('gameSessionId')
      if (!sessionId) return

      busy.current = true
      try {
        // Нужен вход: сервер определяет игрока и сессию по токену,
        // а не по аргументам (иначе можно было указать чужую сессию).
        const uid = await ensureAuth()
        if (!uid) return

        // Всю работу делает база. Если минута ещё не прошла,
        // функция вернёт { ok: false, reason: 'too_soon' } и ничего не изменит.
        const { data, error } = await supabase.rpc('run_my_economy_tick')
        if (error) {
          // Понятная подсказка, если не применены SQL-миграции
          if (/function|schema cache/i.test(error.message)) {
            console.error('⚠ Запустите supabase-fix-economy.sql и supabase-security.sql')
          } else {
            console.error('run_my_economy_tick error:', error)
          }
        } else if (data && (data as any).ok) {
          console.debug('Экономический тик выполнен:', data)
        }
      } catch (e) {
        console.error('GlobalProduction error:', e)
      } finally {
        busy.current = false
      }
    }

    // Первый вызов — с небольшой задержкой, чтобы не мешать загрузке
    const first = setTimeout(tick, 4000)
    // Проверяем каждые 20 секунд. Частота не важна: база сама решает,
    // прошла ли минута — лишние вызовы просто выходят.
    const iv = setInterval(tick, 20_000)

    return () => { stopped = true; clearTimeout(first); clearInterval(iv) }
  }, [])

  return null
}
