'use client'
import { useEffect, useRef, useState } from 'react'

const DURATION = 550

export function TankShellAnimation({ from, to, onDone }: {
  from: { x: number; y: number }
  to: { x: number; y: number }
  onDone: () => void
}) {
  const [progress, setProgress] = useState(0)
  const startRef = useRef(0)

  useEffect(() => {
    let raf = 0
    const animate = (ts: number) => {
      if (!startRef.current) startRef.current = ts
      const p = Math.min((ts - startRef.current) / DURATION, 1)
      setProgress(p)
      if (p < 1) raf = requestAnimationFrame(animate)
      else {
        try {
          const audio = new Audio('/sounds/explosion.mp3')
          audio.volume = 0.5
          audio.play().catch(() => {}) // автоплей может быть запрещён браузером
        } catch {}
        onDone()
      }
    }
    raf = requestAnimationFrame(animate)
    return () => cancelAnimationFrame(raf)
  }, [])

  const dx = to.x - from.x
  const dy = to.y - from.y
  const arc = Math.min(Math.hypot(dx, dy) * 0.14, 36)
  const pos = (p: number) => ({ x: from.x + dx * p, y: from.y + dy * p - Math.sin(p * Math.PI) * arc })

  const head = pos(progress)
  const prev = pos(Math.max(0, progress - 0.02))
  const next = pos(Math.min(1, progress + 0.02))
  const angle = Math.atan2(next.y - prev.y, next.x - prev.x) * 180 / Math.PI
  const flash = Math.max(0, 1 - progress / 0.25) // вспышка у дула

  return (
    <g style={{ pointerEvents: 'none' }}>
      {flash > 0 && <circle cx={from.x} cy={from.y - 6} r={6 + (1 - flash) * 12} fill="#fde047" opacity={flash * 0.8} />}
      {Array.from({ length: 12 }, (_, i) => {
        const tp = progress - (i + 1) * 0.035
        if (tp < 0) return null
        const q = pos(tp)
        const k = 1 - i / 12
        return (
          <g key={i}>
            <circle cx={q.x} cy={q.y} r={2 + i * 0.45} fill="#9ca3af" opacity={k * 0.18} />
            <circle cx={q.x} cy={q.y} r={3 * k} fill={i < 3 ? '#fde047' : '#f97316'} opacity={k * 0.8} />
          </g>
        )
      })}
      <g transform={`translate(${head.x}, ${head.y}) rotate(${angle})`}>
        <ellipse rx={11} ry={6} fill="#f97316" opacity={0.2} />
        <rect x={-6} y={-2.5} width={10} height={5} rx={1} fill="#52525b" />
        <path d="M4,-2.5 Q10,0 4,2.5 Z" fill="#fbbf24" />
        <rect x={-5} y={-1.8} width={8} height={1} fill="#fff" opacity={0.3} />
      </g>
    </g>
  )
}