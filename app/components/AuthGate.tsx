'use client'
// ГАРАНТИЯ ВХОДА ПЕРЕД ЗАГРУЗКОЙ ДАННЫХ (E-02)
//
// Зачем: после внедрения RLS запросы разрешены только вошедшим.
// Если страница начнёт загружать данные раньше, чем завершится
// анонимный вход, запросы вернут пустоту и игра покажется «сломанной».
//
// Компонент держит загрузку, пока вход не завершён, и только потом
// показывает страницу. Вход кэшируется, поэтому задержка — один раз.
//
// ЧТО ИСПРАВЛЕНО: раньше при НЕУДАЧЕ входа (анонимный вход выключен,
// нет связи, неверный ключ) компонент молча открывал приложение —
// игрок видел пустую карту, пустое лобби и «Ошибка создания комнаты»
// без объяснения причины. Теперь показывается экран с причиной
// и кнопкой «Повторить».
import { useCallback, useEffect, useRef, useState } from 'react'
import { ensureAuthDetailed } from '@/lib/auth'
import { LoadingScreen, type LoadStage } from './LoadingScreen'

export default function AuthGate({ children }: { children: React.ReactNode }) {
  const [ready, setReady] = useState(false)
  const [stage, setStage] = useState<LoadStage>('connect')
  const [hint, setHint] = useState('Устанавливаем соединение')
  /** Причина, по которой войти не удалось (null — вход идёт или прошёл) */
  const [authError, setAuthError] = useState<string | null>(null)
  const [retrying, setRetrying] = useState(false)
  /** Номер попытки — по нему перезапускается эффект входа */
  const [attempt, setAttempt] = useState(0)
  /** Смонтирован ли компонент (защита от setState после размонтирования) */
  const aliveRef = useRef(true)

  useEffect(() => {
    aliveRef.current = true
    return () => { aliveRef.current = false }
  }, [])

  useEffect(() => {
    let cancelled = false

    // Показываем игроку, что именно происходит — иначе кажется, что зависло.
    const t1 = setTimeout(() => { if (!cancelled) { setStage('auth'); setHint('Создаём аккаунт') } }, 450)
    const t2 = setTimeout(() => { if (!cancelled) { setStage('session'); setHint('Проверяем сессию') } }, 1300)

    // force=true только для повторной попытки: иначе используем общий
    // уже идущий/закэшированный вход и не создаём вторую анонимную сессию.
    ensureAuthDetailed(attempt > 0)
      .then(res => {
        if (cancelled) return
        if (!res.uid) {
          // Вход не удался: НЕ пускаем в игру с пустыми данными.
          setAuthError(res.error || 'не удалось войти в аккаунт')
          setRetrying(false)
          return
        }
        setAuthError(null)
        setStage('data')
        setHint('Загружаем данные')
        // Небольшая пауза: резкий «прыжок» из загрузки в игру
        // выглядит как сбой, плавный переход — как готовность
        setTimeout(() => { if (!cancelled) { setReady(true); setRetrying(false) } }, 300)
      })
      .catch(e => {
        console.warn('AuthGate: вход не удался', e)
        if (cancelled) return
        setAuthError('не удалось войти в аккаунт: ' + (e?.message || String(e)))
        setRetrying(false)
      })

    return () => { cancelled = true; clearTimeout(t1); clearTimeout(t2) }
  }, [attempt])

  const retry = useCallback(() => {
    setRetrying(true)
    setAuthError(null)
    setStage('auth')
    setHint('Повторяем вход')
    setAttempt(a => a + 1)
  }, [])

  // Ошибка входа: показываем причину и кнопку повтора.
  if (authError) {
    return (
      <AuthErrorScreen
        error={authError}
        retrying={retrying}
        onRetry={retry}
        onContinue={() => { if (aliveRef.current) setReady(true) }}
      />
    )
  }

  if (!ready) return <LoadingScreen stage={stage} hint={hint} />

  return <>{children}</>
}

/**
 * Экран «войти не удалось».
 *
 * Кнопка «Продолжить без входа» остаётся намеренно: часть разделов
 * (например, обменник) читает публичные данные и без сессии, а RLS всё
 * равно не пустит закрытые запросы. Игрок получает выбор, а не пустоту.
 */
function AuthErrorScreen({ error, retrying, onRetry, onContinue }: {
  error: string
  retrying: boolean
  onRetry: () => void
  onContinue: () => void
}) {
  // Что подсказать — зависит от причины
  const hint = /Anonymous sign-ins/i.test(error)
    ? 'Supabase → Authentication → Sign In / Providers → включите «Anonymous sign-ins»'
    : /\.env\.local|API key|подключени/i.test(error)
    ? 'Проверьте файл .env.local в корне проекта и перезапустите dev-сервер'
    : /интернет|связи|не ответил|сеть/i.test(error)
    ? 'Проверьте подключение к интернету и VPN/прокси'
    : null

  return (
    <div className="fixed inset-0 z-[9999] bg-[#0b0e11] flex items-center justify-center overflow-auto p-4">
      <div className="absolute inset-0 pointer-events-none">
        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[520px] h-[520px] rounded-full bg-red-500/[0.05] blur-[90px]" />
      </div>

      <div className="relative w-full max-w-md bg-[#12161b] border border-red-900/50 rounded-2xl p-6 shadow-2xl">
        <div className="flex items-start gap-3 mb-4">
          <div className="w-11 h-11 shrink-0 rounded-xl bg-red-500/10 border border-red-800/40 flex items-center justify-center text-2xl">
            ⚠️
          </div>
          <div className="min-w-0">
            <h1 className="text-white font-black text-lg leading-tight">Не удалось войти в аккаунт</h1>
            <p className="text-[11px] text-zinc-500 mt-0.5">
              Без входа игра не может загрузить ваши данные — сервер не знает, кто вы.
            </p>
          </div>
        </div>

        <div className="bg-black/40 border border-zinc-800 rounded-xl p-3 mb-4">
          <p className="text-[10px] font-black text-zinc-500 uppercase tracking-widest mb-1">Причина</p>
          <p className="text-[13px] text-red-300 leading-snug break-words">{error}</p>
          {hint && <p className="text-[11px] text-zinc-400 mt-2 leading-snug">Как исправить: {hint}</p>}
        </div>

        <div className="flex flex-col gap-2">
          <button
            onClick={onRetry}
            disabled={retrying}
            className="w-full py-3 rounded-xl bg-yellow-500 hover:bg-yellow-400 disabled:opacity-50 disabled:cursor-not-allowed text-black font-black text-sm transition-colors"
          >
            {retrying ? 'Повторяем вход…' : 'Повторить'}
          </button>
          <button
            onClick={onContinue}
            className="w-full py-2.5 rounded-xl border border-zinc-700 hover:border-zinc-500 text-zinc-400 hover:text-zinc-200 font-bold text-xs transition-colors"
          >
            Продолжить без входа (данные будут недоступны)
          </button>
        </div>

        <p className="text-[10px] text-zinc-600 mt-4 leading-relaxed text-center">
          Если не помогает — перезагрузите страницу: Ctrl+F5 (Windows) или ⌘+Shift+R (macOS).
        </p>
      </div>
    </div>
  )
}
