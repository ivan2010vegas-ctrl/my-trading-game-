'use client'

interface City { x: number; y: number; col: number; row: number }

export function CityRoads({ cities }: { cities: City[] }) {
  if (cities.length < 2) return null

  return (
    <g style={{ pointerEvents: 'none', userSelect: 'none' }}>
      <style>{`
        @keyframes drawRoad { to { stroke-dashoffset: 0; } }
        @keyframes carMove {
          0%   { opacity: 0; }
          5%   { opacity: 1; }
          95%  { opacity: 1; }
          100% { opacity: 0; }
        }
        .road-animate { animation: drawRoad 1.5s ease forwards; }
      `}</style>

      {cities.map((c1, i) => {
        if (i === cities.length - 1) return null
        const c2 = cities[i + 1]
        const dist = Math.sqrt((c2.x - c1.x) ** 2 + (c2.y - c1.y) ** 2)
        if (dist > 150) return null

        const angle = Math.atan2(c2.y - c1.y, c2.x - c1.x) * 180 / Math.PI

        return (
          <g key={i}>
            {/* Тень дороги */}
            <line x1={c1.x} y1={c1.y + 7} x2={c2.x} y2={c2.y + 7}
              stroke="#000" strokeWidth={6} opacity={0.15} strokeLinecap="round" />

            {/* Основная дорога */}
            <line x1={c1.x} y1={c1.y + 5} x2={c2.x} y2={c2.y + 5}
              stroke="#374151" strokeWidth={5} opacity={0.85} strokeLinecap="round" />

            {/* Обочины */}
            <line x1={c1.x} y1={c1.y + 3} x2={c2.x} y2={c2.y + 3}
              stroke="#1f2937" strokeWidth={1} opacity={0.6} strokeLinecap="round" />
            <line x1={c1.x} y1={c1.y + 7} x2={c2.x} y2={c2.y + 7}
              stroke="#1f2937" strokeWidth={1} opacity={0.6} strokeLinecap="round" />

            {/* Центральная разметка с анимацией */}
            <line x1={c1.x} y1={c1.y + 5} x2={c2.x} y2={c2.y + 5}
              stroke="#fbbf24" strokeWidth={0.8} opacity={0.5}
              strokeDasharray={`8,8`}
              strokeDashoffset={dist}
              strokeLinecap="round"
              className="road-animate" />

            {/* Машинка */}
            <g style={{
              animation: `carMove ${3 + (i % 3)}s ${i * 0.7}s infinite`,
              transformOrigin: `${c1.x}px ${c1.y + 5}px`
            }}>
              <rect
                x={c1.x + (c2.x - c1.x) * 0.4 - 3}
                y={c1.y + (c2.y - c1.y) * 0.4 + 2}
                width={6} height={3} rx={1}
                fill="#fbbf24" opacity={0.9}
              />
            </g>
          </g>
        )
      })}
    </g>
  )
}