
'use client'

// 19 микро-ячеек внутри одного большого гекса.
//
// Структура:
//   1 центральная ячейка
//   6 ячеек первого кольца
//   12 ячеек внешнего кольца
//
// Внутренние ячейки — правильные шестиугольники.
// Внешние ячейки автоматически подстраиваются под
// границу большого гекса.
//
// Весь гекс разбивается на 19 областей методом Вороного.
// SVG clipPath не используется.
// Ячейки не имеют промежутков и не перекрываются.

import { SIZE } from '../constants'

type Point = {
  x: number
  y: number
}

// --------------------------------------------------
// 1. 19 позиций микро-ячеек
// --------------------------------------------------

const MICRO_OFFSETS: { q: number; r: number }[] = (() => {
  const out: { q: number; r: number }[] = []

  for (let q = -2; q <= 2; q++) {
    for (
      let r = Math.max(-2, -q - 2);
      r <= Math.min(2, -q + 2);
      r++
    ) {
      out.push({ q, r })
    }
  }

  return out
})()

// --------------------------------------------------
// 2. Положение центров ячеек
// --------------------------------------------------

export const MICRO_R = SIZE / 5.2

const SITE_DISTANCE = Math.sqrt(3) * MICRO_R
const SITE_ROTATION = Math.PI / 6

const MICRO_SITES: Point[] = MICRO_OFFSETS.map(({ q, r }) => {
  const baseX = SITE_DISTANCE * (q + r / 2)
  const baseY = SITE_DISTANCE * (Math.sqrt(3) / 2) * r

  // Поворот сетки на 30 градусов
  const cos = Math.cos(SITE_ROTATION)
  const sin = Math.sin(SITE_ROTATION)

  return {
    x: baseX * cos - baseY * sin,
    y: baseX * sin + baseY * cos,
  }
})

// --------------------------------------------------
// 3. Контур большого гекса
// --------------------------------------------------

const BIG_HEX: Point[] = Array.from({ length: 6 }, (_, k) => {
  const angle = Math.PI / 3 * k - Math.PI / 6

  return {
    x: SIZE * Math.cos(angle),
    y: SIZE * Math.sin(angle),
  }
})

// --------------------------------------------------
// 4. Геометрическое построение ячеек Вороного
// --------------------------------------------------

const EPSILON = 1e-9

function clipByBisector(
  polygon: Point[],
  site: Point,
  other: Point
): Point[] {
  if (polygon.length < 3) return []

  // Все точки, расположенные ближе к site, чем к other.
  const A = 2 * (other.x - site.x)
  const B = 2 * (other.y - site.y)

  const C =
    other.x * other.x +
    other.y * other.y -
    site.x * site.x -
    site.y * site.y

  const value = (p: Point) => A * p.x + B * p.y - C

  const result: Point[] = []

  let previous = polygon[polygon.length - 1]
  let previousValue = value(previous)
  let previousInside = previousValue <= EPSILON

  for (const current of polygon) {
    const currentValue = value(current)
    const currentInside = currentValue <= EPSILON

    // Пересечение границы полигона с биссектрисой.
    if (previousInside !== currentInside) {
      const denominator = previousValue - currentValue

      if (Math.abs(denominator) > EPSILON) {
        const t = previousValue / denominator

        result.push({
          x: previous.x + (current.x - previous.x) * t,
          y: previous.y + (current.y - previous.y) * t,
        })
      }
    }

    if (currentInside) {
      result.push(current)
    }

    previous = current
    previousValue = currentValue
    previousInside = currentInside
  }

  return result
}

// Строим отдельную область для каждого из 19 центров.
const MICRO_CELLS: Point[][] = MICRO_SITES.map((site, index) => {
  let polygon = BIG_HEX.map(p => ({ ...p }))

  for (let j = 0; j < MICRO_SITES.length; j++) {
    if (j === index) continue

    polygon = clipByBisector(
      polygon,
      site,
      MICRO_SITES[j]
    )

    if (polygon.length < 3) return []
  }

  return polygon
})

// --------------------------------------------------
// 5. Собираем общие границы без дублирования
// --------------------------------------------------

function pointKey(p: Point): string {
  return `${Math.round(p.x * 100000)},${Math.round(p.y * 100000)}`
}

function buildUniqueEdges(cells: Point[][]): string {
  const edges = new Map<string, { a: Point; b: Point }>()

  for (const polygon of cells) {
    if (polygon.length < 3) continue

    for (let i = 0; i < polygon.length; i++) {
      const a = polygon[i]
      const b = polygon[(i + 1) % polygon.length]

      const ka = pointKey(a)
      const kb = pointKey(b)

      if (ka === kb) continue

      const key = ka < kb
        ? `${ka}|${kb}`
        : `${kb}|${ka}`

      if (!edges.has(key)) {
        edges.set(key, { a, b })
      }
    }
  }

  let path = ''

  for (const { a, b } of edges.values()) {
    path +=
      `M${a.x.toFixed(3)},${a.y.toFixed(3)}` +
      `L${b.x.toFixed(3)},${b.y.toFixed(3)}`
  }

  return path
}

const MICRO_PATH = buildUniqueEdges(MICRO_CELLS)

// --------------------------------------------------
// 6. SVG-компоненты
// --------------------------------------------------

export const MICRO_HEX_ID = 'nexus-micro-grid'

export function MicroHexDefs() {
  return (
    <path
      id={MICRO_HEX_ID}
      d={MICRO_PATH}
      fill="none"
    />
  )
}

interface Props {
  cx: number
  cy: number
  visible?: boolean
  stroke?: string
  strokeWidth?: number
}

export function MicroHexGrid({
  cx,
  cy,
  visible = true,
  stroke = 'rgba(255,255,255,0.10)',
  strokeWidth = 0.5,
}: Props) {
  if (!visible) return null

  return (
    <use
      href={`#${MICRO_HEX_ID}`}
      x={cx}
      y={cy}
      stroke={stroke}
      strokeWidth={strokeWidth}
      strokeLinejoin="round"
      style={{ pointerEvents: 'none' }}
    />
  )
}

export {
  MICRO_OFFSETS,
  MICRO_PATH,
  MICRO_CELLS,
  MICRO_SITES,
}
