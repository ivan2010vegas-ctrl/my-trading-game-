'use client'
import { useEffect, useRef, useState } from 'react'

export function TankShellAnimation({ from, to, onDone }: {
  from: { x: number; y: number }
  to: { x: number; y: number }
  onDone: () => void
}) {
  const [progress, setProgress] = useState(0)
  const rafRef = useRef<number | null>(null)
  const startRef = useRef<number>(0)
  const DURATION = 500

  useEffect(() => {
    const animate = (ts: number) => {
      if (!startRef.current) startRef.current = ts
      const p = Math.min((ts - startRef.current) / DURATION, 1)
      setProgress(p)
      if (p < 1) rafRef.current = requestAnimationFrame(animate)
      else {
  try {
    const audio = new Audio('/sounds/explosion.mp3')
    audio.volume = 0.5
    audio.play()
  } catch {}
  onDone()
}
    }
    rafRef.current = requestAnimationFrame(animate)
    return () => { if (rafRef.current) cancelAnimationFrame(rafRef.current) }
  }, [])

  const cx = from.x + (to.x - from.x) * progress
  const cy = from.y + (to.y - from.y) * progress

  // Угол полёта снаряда
  const angle = Math.atan2(to.y - from.y, to.x - from.x) * 180 / Math.PI

  // Хвост — несколько затухающих точек позади
  const trail = Array.from({ length: 8 }, (_, i) => {
    const tp = Math.max(0, progress - i * 0.06)
    return {
      x: from.x + (to.x - from.x) * tp,
      y: from.y + (to.y - from.y) * tp,
      r: Math.max(0.5, 4 - i * 0.5),
      op: (1 - i / 8) * 0.7,
      color: i < 2 ? '#fcd34d' : i < 5 ? '#f97316' : '#ef4444',
    }
  })

  // Искры сбоку при полёте
  const sparks = Array.from({ length: 4 }, (_, i) => {
    const offset = (i % 2 === 0 ? 1 : -1) * (2 + i)
    const perpAngle = Math.atan2(to.y - from.y, to.x - from.x) + Math.PI / 2
    return {
      x: cx + Math.cos(perpAngle) * offset,
      y: cy + Math.sin(perpAngle) * offset,
      r: 1 + Math.random(),
      op: 0.6 * (1 - progress),
    }
  })

  return (
    <g style={{ pointerEvents: 'none' }}>
      {/* Хвост огня */}
      {trail.map((t, i) => (
        <circle key={i} cx={t.x} cy={t.y} r={t.r}
          fill={t.color} opacity={t.op} />
      ))}

      {/* Дымовой след */}
      {trail.slice(3).map((t, i) => (
        <circle key={`smoke-${i}`} cx={t.x} cy={t.y} r={t.r * 2}
          fill="#6b7280" opacity={t.op * 0.2} />
      ))}

      {/* Боковые искры */}
      {progress > 0.1 && progress < 0.9 && sparks.map((s, i) => (
        <circle key={`spark-${i}`} cx={s.x} cy={s.y} r={s.r}
          fill="#fbbf24" opacity={s.op} />
      ))}

      {/* Сам снаряд — вытянутый по направлению */}
      <g transform={`translate(${cx}, ${cy}) rotate(${angle})`}>
        {/* Корпус снаряда */}
        <ellipse cx={0} cy={0} rx={7} ry={3} fill="#dc2626" opacity={0.95} />
        {/* Блик */}
        <ellipse cx={-1} cy={-1} rx={4} ry={1.2} fill="white" opacity={0.25} />
        {/* Нос */}
        <ellipse cx={6} cy={0} rx={3} ry={2} fill="#fbbf24" opacity={1} />
        {/* Огненное ядро */}
        <circle cx={5} cy={0} r={1.5} fill="white" opacity={0.9} />
      </g>

      {/* Свечение вокруг снаряда */}
      <circle cx={cx} cy={cy} r={10} fill="#f97316" opacity={0.08} />
      <circle cx={cx} cy={cy} r={6} fill="#fbbf24" opacity={0.12} />
    </g>
  )
}