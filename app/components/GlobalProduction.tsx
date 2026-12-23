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
  const finishedSessionRef = useRef<string | null>(null)
  const lastRequestEventAt = useRef(0)

  useEffect(() => {
    let stopped = false

    const emitTickEvent = (detail: {
      ok: boolean
      reason?: string | null
      nextIn?: number | null
      ts: number
      data?: any
    }) => {
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('nexus:economy-tick', { detail }))
      }
    }

    const tick = async () => {
      if (busy.current || stopped) return

      const sessionId = localStorage.getItem('gameSessionId')
      const mapPlayerId = localStorage.getItem('mapPlayerId')
      if (!sessionId && !mapPlayerId) return
      if (sessionId && finishedSessionRef.current === sessionId) return

      busy.current = true
      try {
        // Нужен вход: сервер определяет игрока и сессию по токену,
        // а не по аргументам (иначе можно было указать чужую сессию).
        const uid = await ensureAuth()
        if (!uid) return

        // Передаём текущую комнату (сервер проверит членство и что статус = 'active').
        const rpcArgs = sessionId ? { p_session_id: sessionId } : {}
        let { data, error } = await supabase.rpc('run_my_economy_tick', rpcArgs)
        if (error && /function|schema cache/i.test(error.message)) {
          // Обратная совместимость со старой 0-аргументной сигнатурой до применения миграции
          const fallback = await supabase.rpc('run_my_economy_tick')
          data = fallback.data
          error = fallback.error
        }

        if (error) {
          if (/function|schema cache/i.test(error.message)) {
            console.error('⚠ Запустите supabase-p0-complete.sql')
          } else {
            console.error('run_my_economy_tick error:', error)
          }
          // E-16: сообщаем карте о сбое, иначе таймер молча замирает на 0:00
          emitTickEvent({ ok: false, reason: 'rpc_error', nextIn: null, ts: Date.now(), data: { message: error.message } })
        } else if (data) {
          const res = data as any
          const reason: string | undefined = res.reason
          const nextIn: number | null = typeof res.next_in === 'number' ? res.next_in : null
          const now = Date.now()

          if (reason === 'session_finished' || reason === 'round_finished') {
            if (sessionId) finishedSessionRef.current = sessionId
            emitTickEvent({ ok: false, reason, nextIn: 0, ts: now, data: res })
          } else if (res.ok) {
            try { sessionStorage.setItem('nexusLastTickAt', String(now)) } catch {}
            // QoL: налог сам переезжает в казну — не нужно жать «Собрать налоги»
            // каждую минуту. Резерв всё равно виден в «Моих ресурсах».
            if (mapPlayerId) {
              try { await supabase.rpc('collect_my_taxes', { p_player_id: mapPlayerId }) } catch {}
            }
            emitTickEvent({ ok: true, reason: null, nextIn: nextIn ?? 60, ts: now, data: res })
            console.debug('Экономический тик выполнен:', data)
          } else if (reason === 'too_soon') {
            if (nextIn !== null && nextIn > 0) {
              const approxLast = now - Math.max(0, 60 - nextIn) * 1000
              try { sessionStorage.setItem('nexusLastTickAt', String(approxLast)) } catch {}
            }
            emitTickEvent({ ok: false, reason: 'too_soon', nextIn, ts: now, data: res })
          } else {
            // no_session / not_authenticated / not_member / game_finished / неизвестное:
            // событие всё равно отправляем — карта покажет причину вместо замершего 0:00
            emitTickEvent({ ok: false, reason: reason ?? 'unknown', nextIn: null, ts: now, data: res })
          }
        }
      } catch (e) {
        console.error('GlobalProduction error:', e)
      } finally {
        busy.current = false
      }
    }

    const onRequestTick = () => {
      const now = Date.now()
      if (now - lastRequestEventAt.current < 5000) return
      lastRequestEventAt.current = now
      tick()
    }

    window.addEventListener('nexus:request-economy-tick', onRequestTick)

    // Первый вызов — с небольшой задержкой, чтобы не мешать загрузке
    const first = setTimeout(tick, 2500)
    // Проверяем каждые 15 секунд + мгновенно по событию от таймера карты.
    const iv = setInterval(tick, 15_000)

    return () => {
      stopped = true
      window.removeEventListener('nexus:request-economy-tick', onRequestTick)
      clearTimeout(first)
      clearInterval(iv)
    }
  }, [])

  return null
}
