'use client'

export function CityBuildings({ x, y, seed, count }: { x: number; y: number; seed: number; count: number }) {
  const rng = (n: number) => ((seed * 9301 + n * 49297) % 233280) / 233280
  
  const baseBuildings = [
    { bx: x - 5, by: y + 10, w: 12, h: 20, windows: [[1,2],[5,2],[9,2],[1,6],[5,6],[9,6],[1,10],[5,10],[9,10],[1,14],[5,14],[9,14]], roof: 'flat', color: '#4b5563', antenna: true },
    { bx: x - 20, by: y + 6, w: 9, h: 14, windows: [[1,2],[5,2],[1,5],[5,5],[1,8],[5,8],[1,11],[5,11]], roof: 'point', color: '#374151', balconies: true },
    { bx: x + 9, by: y + 8, w: 10, h: 12, windows: [[1,2],[4,2],[7,2],[1,6],[4,6],[7,6]], roof: 'flat', color: '#6b7280', sign: true },
    { bx: x - 11, by: y + 11, w: 7, h: 8, windows: [[1,2],[4,2],[1,5],[4,5]], roof: 'flat', color: '#52525b', door: true },
  ]

  const buildings = baseBuildings.slice(0, count).map((b, i) => {
    const newW = Math.max(4, Math.floor(b.w * (0.8 + rng(i * 10) * 0.4)))
    const newH = Math.max(6, Math.floor(b.h * (0.8 + rng(i * 10 + 1) * 0.4)))
    return {
      ...b,
      w: newW, h: newH,
      bx: b.bx + (rng(i * 10 + 2) - 0.5) * 4,
      by: b.by + (rng(i * 10 + 3) - 0.5) * 4,
      windows: b.windows.map(([wx, wy]) => [Math.floor(wx * newW / b.w), Math.floor(wy * newH / b.h)]),
    }
  })

  return (
    <g style={{ pointerEvents: 'none', userSelect: 'none' }}>
      {buildings.map((b, bi) => (
        <g key={bi}>
          <rect x={b.bx} y={b.by - b.h} width={b.w} height={b.h} fill={b.color} rx={0.5} opacity={0.85} />
          {b.roof === 'point' && (
            <polygon points={`${b.bx},${b.by - b.h} ${b.bx + b.w / 2},${b.by - b.h - 6} ${b.bx + b.w},${b.by - b.h}`} fill="#374151" opacity={0.9} />
          )}
          {b.windows.map(([wx, wy], wi) => (
            <rect key={wi} x={b.bx + wx} y={b.by - b.h + wy} width={2.5} height={2.5}
              fill={rng(bi * 10 + wi) > 0.3 ? '#fcd34d' : '#1f2937'}
              opacity={rng(bi * 10 + wi) > 0.3 ? 0.95 : 0.7} rx={0.3} />
          ))}
          {b.balconies && [4, 8, 12].map((yoff, i) => (
            <rect key={i} x={b.bx + b.w - 1} y={b.by - b.h + yoff} width={1.5} height={2} fill="#9ca3af" opacity={0.6} rx={0.2} />
          ))}
          {b.antenna && (
            <>
              <line x1={x} y1={b.by - b.h} x2={x} y2={b.by - b.h - 4} stroke="#9ca3af" strokeWidth={0.5} />
              <circle cx={x} cy={b.by - b.h - 4} r={0.8} fill="#ef4444" opacity={0.8} />
            </>
          )}
          {b.sign && <rect x={b.bx + 1} y={b.by - b.h + 1} width={b.w - 2} height={2} fill="#3b82f6" opacity={0.7} rx={0.5} />}
          {b.door && <rect x={b.bx + b.w/2 - 1.5} y={b.by - 3} width={3} height={3} fill="#78350f" opacity={0.9} rx={0.3} />}
          <rect x={b.bx} y={b.by - b.h} width={b.w} height={1.5} fill="white" opacity={0.12} />
        </g>
      ))}
    </g>
  )
}