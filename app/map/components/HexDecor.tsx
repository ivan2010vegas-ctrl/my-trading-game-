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

/**
 * Флаг столицы — «здесь мой дом».
 *
 * ВАЖНО: раньше здесь была анимация `animateTransform type="scale"`, и SVG
 * масштабирует ОТ НАЧАЛА КООРДИНАТ (0,0) — треугольник уезжал от древка
 * на несколько процентов карты и выглядел как «летающий треугольник».
 * Теперь флаг статичный и всегда прикреплён к древку.
 */
export function CapitalFlag({ x, y, color }: { x: number; y: number; color: string }) {
  const px = x - 9           // древко
  const top = y - 27
  const bot = y - 8
  return (
    <g style={{ pointerEvents: 'none', userSelect: 'none' }}>
      {/* древко и навершие */}
      <line x1={px} y1={bot} x2={px} y2={top} stroke="#d4d4d8" strokeWidth={1.1} />
      <circle cx={px} cy={top} r={1.3} fill="#fbbf24" />
      {/* полотнище: две «волны», привязанные к древку */}
      <path
        d={`M${px},${top + 1} L${px + 9},${top + 2.5} L${px + 12},${top + 5} L${px + 9},${top + 7.5} L${px},${top + 8} Z`}
        fill={color}
        stroke="rgba(0,0,0,0.4)"
        strokeWidth={0.5}
        opacity={0.95}
      />
      {/* лёгкая тень полотнища, чтобы флаг читался на любом цвете гекса */}
      <path
        d={`M${px + 1},${top + 4} L${px + 8},${top + 4.6} L${px + 9.5},${top + 5.2} L${px + 8},${top + 7} L${px + 1},${top + 7.4} Z`}
        fill="rgba(255,255,255,0.18)"
      />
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

/**
 * Значок месторождения на свободном гексе.
 *
 * Раньше здесь был эмодзи: 🔩 (сталь) на карте читался как «серый танк»,
 * а 🧱/⚡ вообще не сочетались со стилем карты. Теперь простые фигуры:
 * штабель кирпичей, слитки стали, молния энергии.
 */
export function DepositIcon({ x, y, type }: { x: number; y: number; type: string }) {
  const g = { pointerEvents: 'none' as const, userSelect: 'none' as const }

  if (type === 'bricks') {
    // три кирпича в штабеле
    return (
      <g style={g} opacity={0.9}>
        <rect x={x - 9} y={y + 1} width={7} height={3.4} rx={0.6} fill="#b45309" />
        <rect x={x + 1} y={y + 1} width={7} height={3.4} rx={0.6} fill="#92400e" />
        <rect x={x - 4} y={y - 3} width={7} height={3.4} rx={0.6} fill="#c2410c" />
        <rect x={x - 9} y={y + 1} width={7} height={0.8} fill="#f59e0b" opacity={0.55} />
        <rect x={x + 1} y={y + 1} width={7} height={0.8} fill="#f59e0b" opacity={0.45} />
      </g>
    )
  }

  if (type === 'steel') {
    // два слитка с бликом
    return (
      <g style={g} opacity={0.92}>
        <polygon points={`${x - 10},${y + 3} ${x + 2},${y + 3} ${x},${y - 1} ${x - 12},${y - 1}`} fill="#64748b" />
        <polygon points={`${x - 2},${y + 5} ${x + 10},${y + 5} ${x + 8},${y + 1} ${x - 4},${y + 1}`} fill="#94a3b8" />
        <polygon points={`${x - 9},${y} ${x - 1},${y} ${x - 2},${y - 0.8} ${x - 10},${y - 0.8}`} fill="#e2e8f0" opacity={0.6} />
      </g>
    )
  }

  if (type === 'energy') {
    // молния
    return (
      <g style={g} opacity={0.95}>
        <polygon points={`${x + 2},${y - 7} ${x - 5},${y + 1} ${x - 1},${y + 1} ${x - 3},${y + 7} ${x + 5},${y - 1} ${x + 1},${y - 1}`}
          fill="#fbbf24" stroke="#b45309" strokeWidth={0.4} />
      </g>
    )
  }

  // прочие типы — прежний эмодзи оставляем как есть (редкость)
  return null
}
