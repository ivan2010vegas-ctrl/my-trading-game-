// Общие данные по сырьевым товарам.
// Используется страницами app/commodities/page.tsx и app/commodities/[id]/page.tsx.

export interface Commodity {
  id: string
  name: string
  emoji: string
  unit: string
  color: string
  basePrice: number
  description: string
  /** Категория для группировки на рынке */
  category?: 'metals' | 'energy' | 'agriculture' | 'industry' | 'rare'
}

export const COMMODITIES: Commodity[] = [
  // ── МЕТАЛЛЫ ──
  { id: 'gold',      name: 'Золото',        emoji: '🥇', unit: 'унц',    color: '#f59e0b', basePrice: 2100,  description: 'Драгоценный металл, надёжный актив', category: 'metals' },
  { id: 'silver',    name: 'Серебро',       emoji: '🥈', unit: 'унц',    color: '#94a3b8', basePrice: 28,    description: 'Промышленный и инвестиционный металл', category: 'metals' },
  { id: 'platinum',  name: 'Платина',       emoji: '💠', unit: 'унц',    color: '#e2e8f0', basePrice: 1050,  description: 'Редкий металл платиновой группы', category: 'metals' },
  { id: 'palladium', name: 'Палладий',      emoji: '🔮', unit: 'унц',    color: '#7c3aed', basePrice: 1400,  description: 'Металл для автокатализаторов', category: 'metals' },
  { id: 'copper',    name: 'Медь',          emoji: '🔶', unit: 'т',      color: '#ea580c', basePrice: 9200,  description: 'Незаменимый металл в электронике', category: 'metals' },
  { id: 'aluminium', name: 'Алюминий',      emoji: '⬜', unit: 'т',      color: '#cbd5e1', basePrice: 2450,  description: 'Лёгкий металл для авиации и тары', category: 'metals' },
  { id: 'nickel',    name: 'Никель',        emoji: '🔘', unit: 'т',      color: '#a1a1aa', basePrice: 16800, description: 'Ключевой металл для аккумуляторов', category: 'metals' },
  { id: 'zinc',      name: 'Цинк',          emoji: '⚙️', unit: 'т',      color: '#71717a', basePrice: 2800,  description: 'Антикоррозийное покрытие стали', category: 'metals' },

  // ── ЭНЕРГИЯ ──
  { id: 'oil',       name: 'Нефть',         emoji: '🛢️', unit: 'барр',   color: '#78350f', basePrice: 82,    description: 'Чёрное золото, основа энергетики', category: 'energy' },
  { id: 'gas',       name: 'Природный газ', emoji: '🔥', unit: 'MMBtu',  color: '#f97316', basePrice: 3.2,   description: 'Голубое топливо для энергосистем', category: 'energy' },
  { id: 'coal',      name: 'Уголь',         emoji: '⚫', unit: 'т',      color: '#3f3f46', basePrice: 135,   description: 'Ключевое топливо для металлургии', category: 'energy' },
  { id: 'uranium',   name: 'Уран',          emoji: '☢️', unit: 'ф.у235', color: '#16a34a', basePrice: 95,    description: 'Ядерное топливо будущего', category: 'energy' },
  { id: 'lithium',   name: 'Литий',         emoji: '🔋', unit: 'т',      color: '#22d3ee', basePrice: 14500, description: 'Основа современных батарей', category: 'energy' },

  // ── СЕЛЬСКОЕ ХОЗЯЙСТВО ──
  { id: 'wheat',     name: 'Пшеница',       emoji: '🌾', unit: 'буш',    color: '#ca8a04', basePrice: 5.8,   description: 'Стратегический продовольственный актив', category: 'agriculture' },
  { id: 'corn',      name: 'Кукуруза',      emoji: '🌽', unit: 'буш',    color: '#eab308', basePrice: 4.3,   description: 'Основа кормопроизводства и биотоплива', category: 'agriculture' },
  { id: 'soybean',   name: 'Соя',           emoji: '🫘', unit: 'буш',    color: '#84cc16', basePrice: 11.4,  description: 'Ключевая масличная культура', category: 'agriculture' },
  { id: 'coffee',    name: 'Кофе',          emoji: '☕', unit: 'фунт',   color: '#78350f', basePrice: 2.4,   description: 'Биржевой товар с высокой волатильностью', category: 'agriculture' },
  { id: 'sugar',     name: 'Сахар',         emoji: '🍬', unit: 'фунт',   color: '#fbcfe8', basePrice: 0.22,  description: 'Сырьё для пищевой промышленности', category: 'agriculture' },
  { id: 'cotton',    name: 'Хлопок',        emoji: '🧵', unit: 'фунт',   color: '#e5e7eb', basePrice: 0.78,  description: 'Текстильное сырьё', category: 'agriculture' },

  // ── ПРОМЫШЛЕННОСТЬ ──
  { id: 'lumber',    name: 'Лесоматериал',  emoji: '🪵', unit: 'тб/ф',   color: '#92400e', basePrice: 520,   description: 'Строительный ресурс для зданий', category: 'industry' },
  { id: 'steel',     name: 'Сталь',         emoji: '🔩', unit: 'т',      color: '#64748b', basePrice: 780,   description: 'Основа машиностроения и стройки', category: 'industry' },
  { id: 'cement',    name: 'Цемент',        emoji: '🧱', unit: 'т',      color: '#a8a29e', basePrice: 120,   description: 'Базовый строительный материал', category: 'industry' },
  { id: 'rubber',    name: 'Каучук',        emoji: '⭕', unit: 'т',      color: '#1f2937', basePrice: 1650,  description: 'Сырьё для шин и промышленности', category: 'industry' },

  // ── РЕДКИЕ ──
  { id: 'cobalt',    name: 'Кобальт',       emoji: '🔵', unit: 'т',      color: '#3b82f6', basePrice: 33000, description: 'Критический металл для батарей', category: 'rare' },
  { id: 'titanium',  name: 'Титан',         emoji: '🛡️', unit: 'т',      color: '#94a3b8', basePrice: 9800,  description: 'Прочный и лёгкий металл', category: 'rare' },  { id: 'diamond',   name: 'Алмазы',        emoji: '💎', unit: 'карат',  color: '#67e8f9', basePrice: 5400,  description: 'Драгоценные камни высшей пробы', category: 'rare' },
]

export const COMMODITY_CATEGORIES = [
  { id: 'metals',      label: '🔩 Металлы' },
  { id: 'energy',      label: '⚡ Энергия' },
  { id: 'agriculture', label: '🌾 Сельское хозяйство' },
  { id: 'industry',    label: '🏭 Промышленность' },
  { id: 'rare',        label: '💎 Редкие' },
] as const

export function formatPrice(p: number) {
  if (!p && p !== 0) return '...'
  if (p >= 10000) return `$${(p / 1000).toFixed(1)}k`
  if (p >= 1000)  return `$${p.toLocaleString('ru')}`
  return `$${p.toFixed(p < 10 ? 3 : 2)}`
}
