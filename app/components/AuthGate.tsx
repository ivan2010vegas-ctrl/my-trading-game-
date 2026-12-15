'use client'
// ГАРАНТИЯ ВХОДА ПЕРЕД ЗАГРУЗКОЙ ДАННЫХ
//
// Зачем: после внедрения RLS запросы разрешены только вошедшим.
// Если страница начнёт загружать данные раньше, чем завершится
// анонимный вход, запросы вернут пустоту и игра покажется «сломанной».
//
// Компонент держит загрузку, пока вход не завершён, и только потом
// показывает страницу. Вход кэшируется, поэтому задержка — один раз.
import { useEffect, useState } from 'react'
import { ensureAuth } from '@/lib/auth'
import { LoadingScreen, type LoadStage } from './LoadingScreen'

export default function AuthGate({ children }: { children: React.ReactNode }) {
  const [ready, setReady] = useState(false)
  const [stage, setStage] = useState<LoadStage>('connect')
  const [hint, setHint] = useState('Устанавливаем соединение')

  useEffect(() => {
    let cancelled = false

    // Показываем игроку, что именно происходит — иначе кажется, что зависло.
    const t1 = setTimeout(() => { if (!cancelled) { setStage('auth'); setHint('Создаём аккаунт') } }, 450)
    const t2 = setTimeout(() => { if (!cancelled) { setStage('session'); setHint('Проверяем сессию') } }, 1300)

    ensureAuth()
      .catch(() => null)
      .finally(() => {
        if (cancelled) return
        setStage('data')
        setHint('Загружаем данные')
        // Небольшая пауза: резкий «прыжок» из загрузки в игру
        // выглядит как сбой, плавный переход — как готовность
        setTimeout(() => { if (!cancelled) setReady(true) }, 300)
      })

    return () => { cancelled = true; clearTimeout(t1); clearTimeout(t2) }
  }, [])

  if (!ready) return <LoadingScreen stage={stage} hint={hint} />

  return <>{children}</>
}
