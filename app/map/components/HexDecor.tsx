'use client'
// ДЕКОР КАРТЫ (E-30)
//
// Цель — чтобы карта читалась с первого взгляда и выглядела живой, но не
// «нейрослопно»: только геометрия в стиле остальной игры (плоские фигуры,
// приглушённые цвета), никаких случайных градиентов и лишних бликов.
//
//   • лес    — ели с тенью (очевидно, что это лес);
//   • горы   — гребни и снежные вершины;
//   • столица — флаг цвета государства (видно, где «дом» игрока);
//   • заводы  — медленно поднимающийся дым (промышленность видна издалека).

const rnd = (seed: number, n: number) => {
  const v = Math.sin(seed * 12.9898 + n * 78.233) * 43758.5453
  return v - Math.floor(v)
}

/** Лес: несколько елей разного размера */
export function ForestDecor({ x, y, seed }: { x: number; y: number; seed: number }) {
  const trees = [
    { dx: -12, dy: 6, s: 1.0 },
    { dx: 2, dy: -4, s: 1.25 },
    { dx: 13, dy: 8, s: 0.9 },
    { dx: -4, dy: 13, s: 0.8 },
  ]
  return (
    <g style={{ pointerEvents: 'none', userSelect: 'none' }} opacity={0.85}>
      {trees.map((t, i) => {
        const jx = (rnd(seed, i) - 0.5) * 4
        const jy = (rnd(seed, i + 10) - 0.5) * 3
        const h = 11 * t.s
        const w = 6 * t.s
        const bx = x + t.dx + jx
        const by = y + t.dy + jy
        return (
          <g key={i}>
            <rect x={bx - 0.7} y={by - 3} width={1.4} height={3} fill="#3f2d1b" />
            {/* три яруса кроны */}
            <polygon points={`${bx},${by - h} ${bx - w / 2},${by - h * 0.45} ${bx + w / 2},${by - h * 0.45}`} fill="#14532d" />
            <polygon points={`${bx},${by - h * 0.8} ${bx - w / 2 - 1},${by - h * 0.15} ${bx + w / 2 + 1},${by - h * 0.15}`} fill="#166534" />
            <polygon points={`${bx},${by - h * 0.55} ${bx - w / 2 - 2},${by + 1} ${bx + w / 2 + 2},${by + 1}`} fill="#15803d" opacity={0.85} />
          </g>
        )
      })}
    </g>
  )
}

/** Горы: гребни с заснеженными вершинами */
export function MountainDecor({ x, y, seed }: { x: number; y: number; seed: number }) {
  const peaks = [
    { dx: -11, dy: 4, w: 16, h: 12 },
    { dx: 4, dy: -2, w: 20, h: 15 },
    { dx: 14, dy: 6, w: 12, h: 9 },
  ]
  return (
    <g style={{ pointerEvents: 'none', userSelect: 'none' }} opacity={0.9}>
      {peaks.map((p, i) => {
        const jx = (rnd(seed, i + 3) - 0.5) * 3
        const bx = x + p.dx + jx
        const by = y + p.dy
        const top = by - p.h
        return (
          <g key={i}>
            <polygon points={`${bx},${top} ${bx - p.w / 2},${by} ${bx + p.w / 2},${by}`} fill="#3f3f46" />
            <polygon points={`${bx},${top} ${bx - p.w / 4},${top + p.h * 0.45} ${bx + p.w / 4},${top + p.h * 0.45}`} fill="#e4e4e7" opacity={0.9} />
            <polygon points={`${bx},${top} ${bx - p.w / 2},${by} ${bx},${by}`} fill="#27272a" opacity={0.45} />
          </g>
        )
      })}
    </g>
  )
}

/** Флаг столицы — «здесь мой дом» */
export function CapitalFlag({ x, y, color }: { x: number; y: number; color: string }) {
  return (
    <g style={{ pointerEvents: 'none', userSelect: 'none' }}>
      <line x1={x - 10} y1={y - 10} x2={x - 10} y2={y - 26} stroke="#a1a1aa" strokeWidth={1.2} />
      <path
        d={`M${x - 10},${y - 26} L${x + 4},${y - 23} L${x - 10},${y - 19} Z`}
        fill={color}
        stroke="rgba(0,0,0,0.35)"
        strokeWidth={0.6}
      >
        <animateTransform attributeName="transform" type="scale" values="1 1;0.92 1;1 1"
          dur="3.2s" repeatCount="indefinite" additive="sum" />
      </path>
    </g>
  )
}

/** Дым завода: три медленно поднимающихся клуба */
export function FactorySmoke({ x, y, seed }: { x: number; y: number; seed: number }) {
  return (
    <g style={{ pointerEvents: 'none', userSelect: 'none' }}>
      {[0, 1, 2].map(i => (
        <circle key={i} cx={x + 8 + (rnd(seed, i) - 0.5) * 3} cy={y - 30 - i * 4} r={2.2}
          fill="#9ca3af" opacity={0}>
          <animate attributeName="cy" values={`${y - 26};${y - 46}`}
            dur={`${3.4 + i * 0.5}s`} begin={`${i * 0.7}s`} repeatCount="indefinite" />
          <animate attributeName="opacity" values="0;0.35;0"
            dur={`${3.4 + i * 0.5}s`} begin={`${i * 0.7}s`} repeatCount="indefinite" />
          <animate attributeName="r" values="1.6;3.2"
            dur={`${3.4 + i * 0.5}s`} begin={`${i * 0.7}s`} repeatCount="indefinite" />
        </circle>
      ))}
    </g>
  )
}

/** Какие здания дают дым */
export const SMOKE_BUILDINGS = [
  'factory', 'steel_factory', 'steel_smelter', 'steel_smelter_money',
  'military_factory', 'power_plant', 'concrete_mine',
]
