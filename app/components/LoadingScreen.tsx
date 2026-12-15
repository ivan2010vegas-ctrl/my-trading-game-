'use client'
// ЭКРАН ЗАГРУЗКИ NEXUS
//
// Показывает, что именно происходит: подключение, вход, загрузка данных.
// Раньше был просто спиннер — игрок не понимал, идёт процесс или всё зависло.
import { useEffect, useState } from 'react'

export type LoadStage = 'connect' | 'auth' | 'session' | 'data' | 'ready'

const STAGES: { id: LoadStage; label: string; icon: string }[] = [
  { id: 'connect', label: 'Подключение к серверу', icon: '🔌' },
  { id: 'auth',    label: 'Вход в аккаунт',        icon: '🔐' },
  { id: 'session', label: 'Поиск игровой сессии',  icon: '🎮' },
  { id: 'data',    label: 'Загрузка мира',         icon: '🌍' },
]

/** Позиция этапа в списке (для прогресса) */
const stageIndex = (s: LoadStage) => {
  const i = STAGES.findIndex(x => x.id === s)
  return i < 0 ? STAGES.length : i
}

export function LoadingScreen({ stage = 'connect', hint }: { stage?: LoadStage; hint?: string }) {
  const [dots, setDots] = useState('')
  const [progress, setProgress] = useState(0)

  // Анимированные точки — признак, что процесс жив
  useEffect(() => {
    const t = setInterval(() => setDots(d => (d.length >= 3 ? '' : d + '.')), 420)
    return () => clearInterval(t)
  }, [])

  // Плавный прогресс: до 90% по этапам, остальное — по времени
  const target = Math.min(92, (stageIndex(stage) / STAGES.length) * 100 + 12)
  useEffect(() => {
    const t = setInterval(() => {
      setProgress(p => (p < target ? Math.min(target, p + 1.4) : p))
    }, 28)
    return () => clearInterval(t)
  }, [target])

  const currentIdx = stageIndex(stage)

  return (
    <div className="fixed inset-0 z-[9999] bg-[#0b0e11] flex items-center justify-center overflow-hidden">
      {/* Фоновое свечение */}
      <div className="absolute inset-0 pointer-events-none">
        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[560px] h-[560px] rounded-full bg-yellow-500/[0.04] blur-[90px] animate-pulse" />
        <div className="absolute top-1/3 left-1/3 w-[320px] h-[320px] rounded-full bg-amber-600/[0.05] blur-[70px]" />
      </div>

      {/* Сетка на фоне */}
      <div
        className="absolute inset-0 opacity-[0.16] pointer-events-none"
        style={{
          backgroundImage:
            'linear-gradient(rgba(255,255,255,.05) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,.05) 1px, transparent 1px)',
          backgroundSize: '52px 52px',
          maskImage: 'radial-gradient(ellipse at center, black 20%, transparent 72%)',
          WebkitMaskImage: 'radial-gradient(ellipse at center, black 20%, transparent 72%)',
        }}
      />

      <div className="relative w-full max-w-sm px-6">
        {/* ── ЛОГОТИП ── */}
        <div className="text-center mb-10">
          <div className="relative inline-block">
            {/* Пульсирующее кольцо */}
            <div className="absolute inset-0 rounded-2xl bg-yellow-500/20 blur-xl animate-pulse" />
            <div className="relative w-20 h-20 mx-auto mb-5 rounded-2xl bg-gradient-to-br from-yellow-400 to-amber-600 flex items-center justify-center shadow-lg shadow-yellow-500/20 nexus-logo-in">
              <span className="text-4xl font-black text-black italic">N</span>
            </div>
          </div>

          <h1 className="text-3xl font-black italic tracking-tight text-white nexus-fade-up">
            NEX<span className="text-yellow-500">US</span>
          </h1>
          <p className="text-[10px] text-zinc-600 uppercase tracking-[0.35em] mt-1.5 font-bold nexus-fade-up">
            Экономическая стратегия
          </p>
        </div>

        {/* ── ЭТАПЫ ── */}
        <div className="space-y-2.5 mb-7">
          {STAGES.map((s, i) => {
            const done = i < currentIdx
            const active = i === currentIdx
            return (
              <div
                key={s.id}
                className={`flex items-center gap-3 px-3.5 py-2.5 rounded-xl border transition-all duration-500 nexus-fade-up ${
                  done
                    ? 'border-green-800/40 bg-green-900/10'
                    : active
                    ? 'border-yellow-600/50 bg-yellow-900/10'
                    : 'border-zinc-800/60 bg-transparent'
                }`}
                style={{ animationDelay: `${i * 90}ms` }}
              >
                <span className={`text-base transition-all duration-300 ${active ? 'scale-110' : ''}`}>
                  {done ? '✓' : s.icon}
                </span>
                <span
                  className={`text-[12px] font-bold transition-colors duration-300 flex-1 ${
                    done ? 'text-green-500' : active ? 'text-yellow-400' : 'text-zinc-600'
                  }`}
                >
                  {s.label}
                  {active && !done && <span className="text-yellow-500/60">{dots}</span>}
                </span>
                {done && <span className="text-[9px] text-green-600 font-black uppercase">готово</span>}
              </div>
            )
          })}
        </div>

        {/* ── ПОЛОСА ПРОГРЕССА ── */}
        <div className="relative h-1 bg-zinc-900 rounded-full overflow-hidden mb-3">
          <div
            className="absolute inset-y-0 left-0 rounded-full transition-all duration-200 ease-out"
            style={{
              width: `${progress}%`,
              background: 'linear-gradient(90deg, #f59e0b, #fbbf24, #f59e0b)',
              backgroundSize: '200% 100%',
              animation: 'nexus-shimmer 1.6s linear infinite',
            }}
          />
        </div>

        <div className="flex justify-between items-center">
          <p className="text-[10px] text-zinc-600 font-bold uppercase tracking-wider">
            {hint || 'Пожалуйста, подождите'}
          </p>
          <p className="text-[10px] text-yellow-600 font-black font-mono">{Math.round(progress)}%</p>
        </div>

        {/* Подсказка для долгого ожидания */}
        <p className="text-center text-[10px] text-zinc-700 mt-8 leading-relaxed">
          Первый запуск может занять несколько секунд
        </p>
      </div>
    </div>
  )
}

/** Компактный вариант — для встраивания в страницу */
export function InlineLoader({ label = 'Загрузка' }: { label?: string }) {
  return (
    <div className="flex flex-col items-center justify-center py-20 gap-4">
      <div className="relative w-12 h-12">
        <div className="absolute inset-0 rounded-full border-2 border-zinc-800" />
        <div className="absolute inset-0 rounded-full border-2 border-transparent border-t-yellow-500 animate-spin" />
      </div>
      <p className="text-zinc-600 text-xs font-bold uppercase tracking-widest">{label}</p>
    </div>
  )
}

/** Скелетон-карточка для списков */
export function SkeletonCard({ className = '' }: { className?: string }) {
  return <div className={`bg-[#1e2329] rounded-xl animate-pulse nexus-fade-up ${className}`} />
}
