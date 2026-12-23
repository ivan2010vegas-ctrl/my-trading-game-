'use client'
// ДОМА НА ГЕКСЕ: 8 архитектурных стилей. Набор зданий выбирается по seed,
// поэтому соседние города разные, а один и тот же гекс всегда выглядит одинаково.
// Сколько домов показывать (1–4), по-прежнему решает map/page.tsx.
// Появление — класс nexus-building-rise из globals.css.
import type { ReactNode } from 'react'

const rnd = (seed: number, n: number) => {
  const v = Math.sin(seed * 12.9898 + n * 78.233) * 43758.5453
  return v - Math.floor(v)
}

type Kind = 'tower' | 'apartment' | 'shop' | 'cottage' | 'mansard' | 'watertank' | 'stepped' | 'glass'
type Archetype = { kind: Kind; wall: string; roof: string; w: number; h: number }

const ARCHETYPES: Archetype[] = [
  { kind: 'tower',     wall: '#4b5563', roof: '#374151', w: 12, h: 22 },
  { kind: 'apartment', wall: '#8b7e74', roof: '#7c2d12', w: 13, h: 18 },
  { kind: 'shop',      wall: '#6b7280', roof: '#4b5563', w: 15, h: 11 },
  { kind: 'cottage',   wall: '#a8a29e', roof: '#9a3412', w: 11, h: 9 },
  { kind: 'mansard',   wall: '#78716c', roof: '#334155', w: 12, h: 15 },
  { kind: 'watertank', wall: '#57534e', roof: '#44403c', w: 11, h: 18 },
  { kind: 'stepped',   wall: '#52525b', roof: '#71717a', w: 14, h: 17 },
  { kind: 'glass',     wall: '#1e4e6e', roof: '#0f2a3d', w: 10, h: 23 },
]

// 4 места на гексе: крупные и мелкие дома, чтобы читалась улица
const SLOTS = [
  { dx: 0,   dy: 10, scale: 1.0 },
  { dx: -15, dy: 6,  scale: 0.82 },
  { dx: 14,  dy: 8,  scale: 0.85 },
  { dx: -7,  dy: 14, scale: 0.68 },
]

function Windows({ a, left, top, w, h, seed, slot }: {
  a: Archetype; left: number; top: number; w: number; h: number; seed: number; slot: number
}) {
  const glass = a.kind === 'glass'
  const ground = a.kind === 'shop' || a.kind === 'cottage' ? 4.5 : 3 // место под дверь
  const cols = Math.max(2, Math.floor(w / 3.8))
  const rows = Math.max(1, Math.floor((h - ground) / 3.8))
  const stepX = w / cols
  const stepY = (h - ground) / rows
  const out: ReactNode[] = []
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const on = rnd(seed, slot * 97 + row * 11 + col) > 0.35
      const ww = Math.min(2.2, stepX * 0.6)
      const wh = Math.min(2.2, stepY * 0.65)
      out.push(
        <rect key={`${row}-${col}`}
          x={left + col * stepX + (stepX - ww) / 2}
          y={top + row * stepY + (stepY - wh) / 2 + 0.6}
          width={ww} height={wh} rx={0.3}
          fill={on ? (glass ? '#7dd3fc' : '#fcd34d') : (glass ? '#0c4a6e' : '#1f2937')}
          opacity={on ? 0.95 : 0.8} />
      )
    }
  }
  return <>{out}</>
}

function Details({ a, left, top, w, h }: { a: Archetype; left: number; top: number; w: number; h: number }) {
  const mid = left + w / 2
  const base = top + h
  const door = <rect x={mid - 1.3} y={base - 3.6} width={2.6} height={3.6} rx={0.4} fill="#451a03" />

  switch (a.kind) {
    case 'tower':
      return (
        <>
          <rect x={left - 0.5} y={top - 1.2} width={w + 1} height={1.6} fill={a.roof} />
          <line x1={mid} y1={top - 1} x2={mid} y2={top - 7} stroke="#9ca3af" strokeWidth={0.6} />
          <circle cx={mid} cy={top - 7} r={1} fill="#ef4444" className="nexus-breathe" />
          <rect x={left + w - 4} y={top - 3} width={3} height={2} fill="#9ca3af" />
          {door}
        </>
      )
    case 'apartment':
      return (
        <>
          <polygon points={`${left - 1},${top} ${mid},${top - 6} ${left + w + 1},${top}`} fill={a.roof} />
          {Array.from({ length: Math.max(1, Math.floor(h / 6)) }, (_, i) => (
            <g key={i}>
              <rect x={left + w - 0.5} y={top + 4 + i * 5.5} width={2.2} height={0.7} fill="#d6d3d1" />
              <rect x={left + w + 1.2} y={top + 2.4 + i * 5.5} width={0.5} height={2.3} fill="#d6d3d1" />
            </g>
          ))}
          {door}
        </>
      )
    case 'shop': {
      const n = Math.max(3, Math.floor(w / 3))
      const s = (w + 1) / n
      return (
        <>
          <rect x={left - 0.5} y={top - 1} width={w + 1} height={1.4} fill={a.roof} />
          <rect x={mid - w * 0.3} y={top - 4} width={w * 0.6} height={3} rx={0.6} fill="#1d4ed8" />
          <rect x={mid - w * 0.2} y={top - 2.9} width={w * 0.4} height={0.8} fill="#e0f2fe" />
          <rect x={left + 1} y={base - 4} width={w - 2} height={3.4} fill="#bae6fd" opacity={0.75} />
          {Array.from({ length: n }, (_, i) => (
            <rect key={i} x={left - 0.5 + i * s} y={base - 5.5} width={s} height={2} rx={0.6}
              fill={i % 2 ? '#f4f4f5' : '#dc2626'} />
          ))}
          {door}
        </>
      )
    }
    case 'cottage':
      return (
        <>
          <rect x={left + w - 3.2} y={top - 5} width={1.8} height={4} fill="#57534e" />
          <polygon points={`${left - 1.5},${top} ${mid},${top - 5.5} ${left + w + 1.5},${top}`} fill={a.roof} />
          <circle cx={left + w - 2} cy={top - 6.5} r={1.1} fill="#d4d4d8" opacity={0.4} />
          <circle cx={left + w - 0.8} cy={top - 8.6} r={1.5} fill="#d4d4d8" opacity={0.22} />
          {door}
        </>
      )
    case 'mansard':
      return (
        <>
          <polygon points={`${left - 1},${top} ${left + 2},${top - 5} ${left + w - 2},${top - 5} ${left + w + 1},${top}`} fill={a.roof} />
          <polygon points={`${mid - 2},${top - 3} ${mid},${top - 5.5} ${mid + 2},${top - 3}`} fill="#94a3b8" />
          <rect x={mid - 1.3} y={top - 3} width={2.6} height={2.4} fill="#fcd34d" />
          <rect x={left} y={top} width={w} height={0.9} fill="#e7e5e4" opacity={0.6} />
          {door}
        </>
      )
    case 'watertank':
      return (
        <>
          <rect x={left - 0.5} y={top - 1} width={w + 1} height={1.4} fill={a.roof} />
          <line x1={mid - 2.5} y1={top - 1} x2={mid - 2} y2={top - 4} stroke="#a1a1aa" strokeWidth={0.7} />
          <line x1={mid + 2.5} y1={top - 1} x2={mid + 2} y2={top - 4} stroke="#a1a1aa" strokeWidth={0.7} />
          <rect x={mid - 3.5} y={top - 9} width={7} height={5} rx={1} fill="#92400e" />
          <polygon points={`${mid - 4},${top - 9} ${mid},${top - 11.5} ${mid + 4},${top - 9}`} fill="#78350f" />
          {door}
        </>
      )
    case 'stepped':
      return (
        <>
          <rect x={left + w * 0.15} y={top - 5} width={w * 0.7} height={5} fill={a.roof} />
          <rect x={left + w * 0.3} y={top - 9} width={w * 0.4} height={4} fill={a.wall} />
          {[0.28, 0.46, 0.64].map(f => (
            <rect key={f} x={left + w * f} y={top - 3.6} width={1.6} height={1.8} fill="#fcd34d" />
          ))}
          <line x1={mid} y1={top - 9} x2={mid} y2={top - 12} stroke="#d4d4d8" strokeWidth={0.6} />
          {door}
        </>
      )
    case 'glass':
      return (
        <>
          <polygon points={`${left},${top} ${left},${top - 4} ${left + w},${top - 1.5} ${left + w},${top}`} fill="#38bdf8" opacity={0.8} />
          <polygon points={`${left + 1},${top} ${left + 3},${top} ${left + 1},${base - 4}`} fill="#fff" opacity={0.18} />
          {door}
        </>
      )
  }
}

export function CityBuildings({ x, y, seed, count }: { x: number; y: number; seed: number; count: number }) {
  // сидированная перетасовка: у каждого гекса свой набор из 4 разных стилей
  const picked = ARCHETYPES
    .map((a, i) => ({ a, k: rnd(seed, i + 1) }))
    .sort((p, q) => p.k - q.k)
    .slice(0, Math.min(count, SLOTS.length))

  const buildings = picked
    .map(({ a }, slot) => {
      const s = SLOTS[slot]
      const w = a.w * s.scale * (0.9 + rnd(seed, slot + 20) * 0.2)
      const h = a.h * s.scale * (0.85 + rnd(seed, slot + 30) * 0.3)
      const left = x + s.dx - w / 2 + (rnd(seed, slot + 40) - 0.5) * 3
      const base = y + s.dy + (rnd(seed, slot + 50) - 0.5) * 2
      return { a, slot, w, h, left, top: base - h, depth: s.dy }
    })
    .sort((p, q) => p.depth - q.depth) // дальние рисуются первыми

  return (
    <g style={{ pointerEvents: 'none', userSelect: 'none' }}>
      {buildings.map(b => (
        <g key={b.slot} className="nexus-building-rise">
          <ellipse cx={b.left + b.w / 2 + 1.5} cy={b.top + b.h} rx={b.w * 0.7} ry={2} fill="#000" opacity={0.3} />
          <rect x={b.left} y={b.top} width={b.w} height={b.h} rx={0.5} fill={b.a.wall} />
          <rect x={b.left + b.w * 0.72} y={b.top} width={b.w * 0.28} height={b.h} fill="#000" opacity={0.2} />
          <Windows a={b.a} left={b.left} top={b.top} w={b.w} h={b.h} seed={seed} slot={b.slot} />
          <Details a={b.a} left={b.left} top={b.top} w={b.w} h={b.h} />
        </g>
      ))}
    </g>
  )
}