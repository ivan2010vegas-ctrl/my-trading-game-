'use client'
import { useEffect, useRef, useState } from 'react'

const DURATION = 850
const easeOut = (t: number) => 1 - Math.pow(1 - t, 4)

export function ExplosionEffect({ x, y, onDone }: { x: number; y: number; onDone: () => void }) {
  const [t, setT] = useState(0)
  const startRef = useRef(0)

  useEffect(() => {
    let raf = 0
    const tick = (ts: number) => {
      if (!startRef.current) startRef.current = ts
      const p = Math.min((ts - startRef.current) / DURATION, 1)
      setT(p)
      if (p < 1) raf = requestAnimationFrame(tick)
      else onDone()
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [])

  if (t >= 1) return null

  const grow = easeOut(Math.min(t / 0.45, 1))
  const fade = t < 0.08 ? t / 0.08 : 1 - Math.pow((t - 0.08) / 0.92, 2)
  const R = 40 * grow

  return (
    <g style={{ pointerEvents: 'none' }}>
      {/* след на земле */}
      <ellipse cx={x} cy={y + 8} rx={R * 0.9} ry={R * 0.3} fill="#0c0a09" opacity={fade * 0.45} />
      {/* дым поднимается и расширяется */}
      {[[-0.5, 1.1], [0.45, 0.95], [0, 1.3]].map(([dx, s], i) => (
        <circle key={i} cx={x + dx * R} cy={y - t * 34 - i * 4} r={R * s * (0.6 + t * 0.5)}
          fill="#374151" opacity={fade * 0.22} />
      ))}
      {/* ударная волна */}
      <circle cx={x} cy={y} r={95 * easeOut(t)} fill="none" stroke="#fbbf24"
        strokeWidth={3 * (1 - t)} opacity={(1 - t) * 0.6} />
      {/* огненный шар */}
      <circle cx={x} cy={y} r={R} fill="#b91c1c" opacity={fade * 0.85} />
      <circle cx={x} cy={y - 2} r={R * 0.75} fill="#ea580c" opacity={fade} />
      <circle cx={x} cy={y - 3} r={R * 0.5} fill="#f59e0b" opacity={fade} />
      <circle cx={x} cy={y - 3} r={R * 0.28 * (1 - t)} fill="#fff7ed" opacity={fade} />
      {/* искры */}
      {Array.from({ length: 12 }, (_, i) => {
        const a = (i / 12) * Math.PI * 2 + (i % 3) * 0.2
        const d = easeOut(t) * (48 + (i % 3) * 16)
        return <circle key={i} cx={x + Math.cos(a) * d} cy={y + Math.sin(a) * d + t * t * 18}
          r={(2.4 - (i % 3) * 0.4) * (1 - t)} fill={i % 2 ? '#f97316' : '#fde047'} />
      })}
      {/* обломки летят по дуге */}
      {Array.from({ length: 6 }, (_, i) => {
        const a = (i / 6) * Math.PI * 2 + 0.5
        const px = x + Math.cos(a) * easeOut(t) * (30 + i * 5)
        const py = y + Math.sin(a) * easeOut(t) * 22 - Math.sin(t * Math.PI) * 24
        return <rect key={i} x={px - 1.5} y={py - 1.5} width={3} height={3} fill="#78350f"
          opacity={1 - t * t} transform={`rotate(${t * 540 + i * 60} ${px} ${py})`} />
      })}
    </g>
  )
}