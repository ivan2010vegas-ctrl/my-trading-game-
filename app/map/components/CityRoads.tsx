'use client'

interface City { x: number; y: number; col: number; row: number }

export function CityRoads({ cities }: { cities: City[] }) {
  if (cities.length < 2) return null

  return (
    <g style={{ pointerEvents: 'none', userSelect: 'none' }}>
      <style>{`
        @keyframes drawRoad { to { stroke-dashoffset: 0; } }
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

            {/* Машинка: едет от города к городу */}
            <style>{`
              @keyframes car-${c1.col}-${c1.row}-${c2.col}-${c2.row} {
                0%   { transform: translate(0px, 0px); opacity: 0; }
                10%  { opacity: 1; }
                90%  { opacity: 1; }
                100% { transform: translate(${c2.x - c1.x}px, ${c2.y - c1.y}px); opacity: 0; }
              }
            `}</style>
            <g style={{ animation: `car-${c1.col}-${c1.row}-${c2.col}-${c2.row} ${Math.max(3, dist / 22)}s ease-in-out ${i * 0.7}s infinite both` }}>
              <g transform={`translate(${c1.x}, ${c1.y + 5}) rotate(${angle})`}>
                <ellipse cx={0} cy={1.5} rx={5} ry={1.5} fill="#000" opacity={0.35} />
                <rect x={-4} y={-2} width={8} height={4} rx={1.2} fill="#fbbf24" />
                <rect x={0} y={-1.5} width={2} height={3} rx={0.4} fill="#1f2937" />
                <circle cx={4.5} cy={0} r={0.9} fill="#fef9c3" />
              </g>
            </g>
          </g>
        )
      })}
    </g>
  )
}