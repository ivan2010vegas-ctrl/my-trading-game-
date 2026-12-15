'use client'

export function TankIcon({ x, y, color }: { x: number; y: number; color: string }) {
  const darkColor = '#1f2937'
  const lightColor = '#9ca3af'

  return (
    <g style={{ pointerEvents: 'none', userSelect: 'none' }}>
      <ellipse cx={x} cy={y + 6} rx={14} ry={3} fill="#000" opacity={0.3} />
      <rect x={x - 13} y={y - 3} width={26} height={6} rx={3} fill={darkColor} opacity={0.9} />
      <rect x={x - 12} y={y - 2} width={24} height={4} rx={2} fill={lightColor} opacity={0.5} />
      {[-9, -3, 3, 9].map((offset, i) => (
        <circle key={i} cx={x + offset} cy={y} r={2.5} fill={darkColor} stroke={lightColor} strokeWidth={0.5} />
      ))}
      <rect x={x - 11} y={y - 9} width={22} height={7} rx={1.5} fill={color} opacity={0.95} />
      <rect x={x - 10} y={y - 8.5} width={20} height={1} fill="white" opacity={0.2} />
      <ellipse cx={x} cy={y - 6} rx={8} ry={5} fill={color} opacity={0.98} />
      <ellipse cx={x} cy={y - 7} rx={6} ry={3.5} fill={color} opacity={1} />
      <ellipse cx={x} cy={y - 7.5} rx={4} ry={2} fill="white" opacity={0.15} />
      <rect x={x + 4} y={y - 8} width={12} height={2} rx={1} fill={darkColor} opacity={0.9} />
      <rect x={x + 14} y={y - 7.5} width={3} height={1} fill={lightColor} opacity={0.7} />
      <circle cx={x - 1} cy={y - 7} r={1.5} fill={darkColor} opacity={0.8} />
      <rect x={x - 9} y={y - 4} width={2} height={1} rx={0.5} fill={lightColor} opacity={0.6} />
      <rect x={x + 7} y={y - 4} width={2} height={1} rx={0.5} fill={lightColor} opacity={0.6} />
    </g>
  )
}