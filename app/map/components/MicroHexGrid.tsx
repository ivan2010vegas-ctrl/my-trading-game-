'use client'
// МИКРО-СЕТКА ВНУТРИ ГЕКСА
//
// Рисует 19 маленьких гексов внутри одного большого (гекс радиуса 2).
// Это чисто визуальный слой: логика игры по-прежнему работает с ОДНИМ
// большим гексом, поэтому ничего не ломается. В будущем эти ячейки
// можно использовать для рек, дорог и микро-рельефа.
//
// Оптимизация: все 19 гексов рисуются ОДНИМ элементом <path>,
// а не 19 отдельными <polygon>. Это в разы меньше узлов DOM.
import { SIZE } from '../constants'

// Смещения 19 микро-гексов (гексагональная сетка радиуса 2)
const MICRO_OFFSETS: { q: number; r: number }[] = (() => {
  const out: { q: number; r: number }[] = []
  for (let q = -2; q <= 2; q++) {
    for (let r = Math.max(-2, -q - 2); r <= Math.min(2, -q + 2); r++) {
      out.push({ q, r })
    }
  }
  return out   // ровно 19 штук
})()

const MICRO_R = SIZE / 2.65
const MICRO_W = Math.sqrt(3) * MICRO_R

/** Собирает один SVG-путь со всеми 19 микро-гексами */
function buildMicroPath(cx: number, cy: number): string {
  let d = ''
  for (const { q, r } of MICRO_OFFSETS) {
    const x = cx + MICRO_W * (q + r / 2)
    const y = cy + MICRO_R * 1.5 * r
    for (let k = 0; k < 6; k++) {
      const a = (Math.PI / 3) * k - Math.PI / 6
      const px = x + MICRO_R * Math.cos(a)
      const py = y + MICRO_R * Math.sin(a)
      d += (k === 0 ? 'M' : 'L') + px.toFixed(1) + ',' + py.toFixed(1)
    }
    d += 'Z'
  }
  return d
}

interface Props {
  cx: number
  cy: number
  visible?: boolean
  stroke?: string
  strokeWidth?: number
}

export function MicroHexGrid({
  cx, cy,
  visible = true,
  stroke = 'rgba(255,255,255,0.09)',
  strokeWidth = 0.5,
}: Props) {
  if (!visible) return null
  return (
    <path
      d={buildMicroPath(cx, cy)}
      fill="none"
      stroke={stroke}
      strokeWidth={strokeWidth}
      style={{ pointerEvents: 'none' }}
    />
  )
}

export { MICRO_OFFSETS }
