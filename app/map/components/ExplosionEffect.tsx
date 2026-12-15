'use client'
import { useEffect, useState } from 'react'

export function ExplosionEffect({ x, y, onDone }: { x: number; y: number; onDone: () => void }) {
  const [frame, setFrame] = useState(0)

  useEffect(() => {
    const interval = setInterval(() => {
      setFrame(f => {
        if (f >= 16) { clearInterval(interval); onDone(); return f }
        return f + 1
      })
    }, 50)
    return () => clearInterval(interval)
  }, [])

  const r1 = [0,4,10,18,26,34,40,45,48,50,49,46,42,37,30,20,10,0][frame] || 0
  const r2 = [0,0,5,12,20,28,35,40,44,46,45,42,38,33,26,18,8,0][frame]  || 0
  const r3 = [0,0,0,6,14,22,29,35,39,42,41,38,34,29,22,14,6,0][frame]  || 0
  const op = [0,1,0.95,0.9,0.88,0.85,0.8,0.75,0.7,0.6,0.5,0.4,0.3,0.2,0.15,0.1,0.05,0][frame] || 0

  const sparks = 12
  const debris = 6

  return (
    <g style={{ pointerEvents: 'none' }}>
      {/* Дымовое облако */}
      <circle cx={x} cy={y - r1 * 0.3} r={r1 * 2.5} fill="#1f2937" opacity={op * 0.12} />
      <circle cx={x - r1 * 0.4} cy={y - r1 * 0.5} r={r1 * 1.8} fill="#374151" opacity={op * 0.10} />
      <circle cx={x + r1 * 0.3} cy={y - r1 * 0.4} r={r1 * 1.5} fill="#1f2937" opacity={op * 0.08} />

      {/* Ударная волна */}
      <circle cx={x} cy={y} r={r1 * 2.8} fill="none"
        stroke="#f97316" strokeWidth={2} opacity={op * 0.3} />
      <circle cx={x} cy={y} r={r1 * 2.2} fill="none"
        stroke="#fbbf24" strokeWidth={1.5} opacity={op * 0.4} />

      {/* Внешнее зарево */}
      <circle cx={x} cy={y} r={r1 * 1.8} fill="#7f1d1d" opacity={op * 0.2} />

      {/* Огненный шар */}
      <circle cx={x} cy={y} r={r1} fill="#b91c1c" opacity={op * 0.9} />
      <circle cx={x} cy={y} r={r2} fill="#ea580c" opacity={op} />
      <circle cx={x} cy={y} r={r3} fill="#f97316" opacity={op} />

      {/* Ядро */}
      {r3 > 0 && (
        <circle cx={x} cy={y} r={r3 * 0.5} fill="#fcd34d" opacity={op} />
      )}
      {r3 > 0 && (
        <circle cx={x} cy={y} r={r3 * 0.2} fill="white" opacity={op * 0.9} />
      )}

      {/* Искры */}
      {frame > 1 && frame < 14 && Array.from({ length: sparks }, (_, i) => {
        const angle = (i / sparks) * Math.PI * 2 + frame * 0.1
        const dist = r1 * (1.3 + (i % 3) * 0.3)
        const size = 1.5 + (i % 3)
        return (
          <circle key={i}
            cx={x + Math.cos(angle) * dist}
            cy={y + Math.sin(angle) * dist}
            r={size} fill={i % 2 === 0 ? '#fbbf24' : '#f97316'}
            opacity={op * 0.95} />
        )
      })}

      {/* Обломки */}
      {frame > 3 && frame < 14 && Array.from({ length: debris }, (_, i) => {
        const angle = (i / debris) * Math.PI * 2
        const dist = r1 * (0.8 + i * 0.15)
        return (
          <rect key={i}
            x={x + Math.cos(angle) * dist - 1.5}
            y={y + Math.sin(angle) * dist - 1.5}
            width={3} height={3} rx={0.5}
            fill="#78350f" opacity={op * 0.8}
            transform={`rotate(${frame * 20 + i * 60}, ${x + Math.cos(angle) * dist}, ${y + Math.sin(angle) * dist})`}
          />
        )
      })}

      {/* Световые лучи */}
      {frame < 5 && Array.from({ length: 8 }, (_, i) => {
        const angle = (i / 8) * Math.PI * 2
        return (
          <line key={i}
            x1={x} y1={y}
            x2={x + Math.cos(angle) * r1 * 3}
            y2={y + Math.sin(angle) * r1 * 3}
            stroke="#fcd34d" strokeWidth={1.5}
            opacity={op * 0.4 * (1 - frame / 5)}
            strokeLinecap="round" />
        )
      })}
    </g>
  )
}