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

export default function AuthGate({ children }: { children: React.ReactNode }) {
  const [ready, setReady] = useState(false)

  useEffect(() => {
    let cancelled = false
    ensureAuth()
      .catch(() => null)
      .finally(() => { if (!cancelled) setReady(true) })
    return () => { cancelled = true }
  }, [])

  if (!ready) {
    return (
      <div className="min-h-screen bg-[#0b0e11] flex items-center justify-center">
        <div className="text-center">
          <div className="w-10 h-10 border-2 border-zinc-700 border-t-yellow-500 rounded-full animate-spin mx-auto mb-4" />
          <p className="text-zinc-500 text-sm font-bold uppercase tracking-widest">Подключение...</p>
        </div>
      </div>
    )
  }

  return <>{children}</>
}
