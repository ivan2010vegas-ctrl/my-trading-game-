// app/map/constants.ts
export const SIZE = 36
export const COLS = 18
export const ROWS = 12
export const ROUND_DURATION = 600  // 10 минут в секундах

// Центр карты — позиция Мирового дерева
export const WORLD_TREE_COL = Math.floor(COLS / 2)  // 9
export const WORLD_TREE_ROW = Math.floor(ROWS / 2)  // 6

export const BUILDING_CATEGORIES = {
  military: {
    label: '⚔️ Военная пром.',
    ids: ['military_factory', 'barracks', 'rocket_launcher', 'strategic_factory',
          'fortification', 'strategic_point', 'airbase', 'pvo']
  },
  infrastructure: {
    label: '🏗️ Инфраструктура',
    ids: ['road', 'port']
  },
  industry: {
    label: '🏭 Промышленность',
    ids: ['factory', 'small_business', 'power_plant', 'concrete_mine',
          'steel_factory', 'steel_smelter', 'logging_camp', 'steel_smelter_money', 'solar_plant']
  },
}

export const INFRA_BUILDING_IDS = new Set(['road', 'port', 'strategic_point'])

export const BUILDING_TYPES = [
  // ── ПРОМЫШЛЕННОСТЬ ──
  { id: 'factory',             icon: '🏭', label: 'Завод деталей',      produces: 'details',    produceAmount: 3,     costMoney: 2000,  costBricks: 400,  costSteel: 0,    costEnergy: 150,  income_bonus: 10 },
  { id: 'small_business',      icon: '💵', label: 'Малый бизнес',       produces: 'tax',        produceAmount: 40,    costMoney: 1500,  costBricks: 250,  costSteel: 0,    costEnergy: 0,    income_bonus: 15 },
  { id: 'power_plant',         icon: '⚡', label: 'Электростанция',     produces: 'energy',     produceAmount: 60,    costMoney: 2500,  costBricks: 400,  costSteel: 500,  costEnergy: 0,    income_bonus: 5  },
  { id: 'concrete_mine',       icon: '⛰️', label: 'Шахта бетона',       produces: 'bricks',     produceAmount: 70,    costMoney: 1800,  costBricks: 0,    costSteel: 400,  costEnergy: 0,    income_bonus: 5  },
  { id: 'steel_factory',       icon: '🔩', label: 'Металлург. завод',   produces: 'steel',      produceAmount: 45,    costMoney: 3000,  costBricks: 800,  costSteel: 0,    costEnergy: 400,  income_bonus: 8  },
  { id: 'steel_smelter',       icon: '🔥', label: 'Плавильня стали',    produces: 'steel',      produceAmount: 70,    costMoney: 5000,  costBricks: 300,  costSteel: 0,    costEnergy: 800,  income_bonus: 8  },
  { id: 'logging_camp',        icon: '🌲', label: 'Лесозагот. лагерь', produces: 'bricks',     produceAmount: 35,    costMoney: 1500,  costBricks: 0,    costSteel: 0,    costEnergy: 0,    income_bonus: 0  },
  { id: 'steel_smelter_money', icon: '🏗️', label: 'Плавильня ($$)',    produces: 'steel',      produceAmount: 30,    costMoney: 2500,  costBricks: 0,    costSteel: 0,    costEnergy: 0,    income_bonus: 0  },
  { id: 'solar_plant',         icon: '☀️', label: 'Солнечная станция',  produces: 'energy',     produceAmount: 80,    costMoney: 6000,  costBricks: 0,    costSteel: 0,    costEnergy: 0,    income_bonus: 0  },

  // ── ВОЕННАЯ ПРОМ. ──
  { id: 'military_factory',    icon: '⚔️', label: 'Военный завод',     produces: 'bombs',      produceAmount: 2,     costMoney: 3500,  costBricks: 0,    costSteel: 600,  costEnergy: 250,  income_bonus: 5  },
  { id: 'barracks',            icon: '🪖', label: 'Казарма',            produces: 'soldiers',   produceAmount: 1.5,   costMoney: 2000,  costBricks: 300,  costSteel: 200,  costEnergy: 100,  income_bonus: 0  },
  { id: 'rocket_launcher',     icon: '🚀', label: 'Ракетная установка', produces: 'rockets',    produceAmount: 0.15,  costMoney: 5000,  costBricks: 500,  costSteel: 800,  costEnergy: 400,  income_bonus: 0  },
  {
    id: 'strategic_factory',
    icon: '🏭',
    label: 'Стратег. завод',
    produces: 'tanks',          // производит и танки
    produceAmount: 0.4,
    alsoProduces: 'katyushas',   // C-02: катюши — заряды для ракетного залпа
    alsoProduceAmount: 0.25,    // 0.25 катюши за тик за уровень завода (сервер)
    costMoney: 6000,
    costBricks: 800,
    costSteel: 1000,
    costEnergy: 500,
    income_bonus: 0,
    // C-02: катюши производит сервер (run_economy_tick); залп fire_rocket = 2 катюши + 1 ракета
  },
  // C-01: tank_factory — дубль strategic_factory. Живые постройки перенесены миграцией
  // (supabase-c-complete.sql), строительство этого типа сервером больше не принимается.
  { id: 'tank_factory',        icon: '🛡️', label: 'Завод танков (уст.)', produces: 'tanks',     produceAmount: 0.4,  costMoney: 6000,  costBricks: 800,  costSteel: 1000, costEnergy: 500,  income_bonus: 0  },
  { id: 'fortification',       icon: '🧱', label: 'Укрепление',         produces: null,         produceAmount: 0,    costMoney: 4000,  costBricks: 600,  costSteel: 600,  costEnergy: 200,  income_bonus: 0  },
  { id: 'strategic_point',     icon: '🔺', label: 'Стратег. узел',     produces: null,         produceAmount: 0,    costMoney: 4000,  costBricks: 400,  costSteel: 400,  costEnergy: 200,  income_bonus: 25 },

  // ── АВИАЦИЯ ──
  {
    id: 'airbase',
    icon: '✈️',
    label: 'Авиабаза',
    produces: 'planes',
    produceAmount: 0.5,      // самолётов за тик (как в run_economy_tick)
    costMoney: 5000,
    costBricks: 800,
    costSteel: 1000,
    costEnergy: 600,
    income_bonus: 0,
  },
  {
    id: 'pvo',
    icon: '🎯',
    label: 'ПВО',
    produces: null,
    produceAmount: 0,
    costMoney: 3000,
    costBricks: 400,
    costSteel: 600,
    costEnergy: 300,
    income_bonus: 0,
    // Радиус поражения самолётов — 2 гекса (логика в checkPVO)
    pvo_range: 2,
  },

  // ── ИНФРАСТРУКТУРА ──
  { id: 'road',    icon: '🛤️', label: 'Дорога', produces: null, produceAmount: 0, costMoney: 1200, costBricks: 300, costSteel: 100, costEnergy: 0,   income_bonus: 8  },
  { id: 'port',    icon: '⚓', label: 'Порт',   produces: null, produceAmount: 0, costMoney: 3000, costBricks: 500, costSteel: 400, costEnergy: 150, income_bonus: 20 },
  { id: 'capital', icon: '⭐', label: 'Столица', produces: null, produceAmount: 0, costMoney: 0,    costBricks: 0,   costSteel: 0,   costEnergy: 0,   income_bonus: 30 },
]

export const RESOURCE_ICONS: Record<string, string> = {
  bricks: '🧱', steel: '🔩', energy: '⚡',
  bombs: '💣',  details: '⚙️', tax: '💰',
  soldiers: '🪖', rockets: '🚀', tanks: '🛡️',
  planes: '✈️',  katyushas: '🔴',
}
export const RESOURCE_TYPES = ['bricks', 'steel', 'energy']

/**
 * Зеркало баланса серверного run_economy_tick (supabase-economy-business.sql).
 * Все значения — «за тик» (тик ≈ 1 минута). Если меняете цифры в SQL —
 * меняйте и здесь, иначе интерфейс снова начнёт показывать неверное производство.
 */
export const SERVER_BALANCE = {
  TICK_SECONDS: 60,
  /** базовая добыча одного гекса при стабильности ≥ 50% (×0.5 при ≥25%, ×1.5 при 100%) */
  TERRITORY_BASE: { bricks: 40, steel: 20, energy: 30, tax: 25 },
  /** добавка за гекс с месторождением */
  DEPOSIT_BONUS: { bricks: 60, steel: 30, energy: 45 },
  /** сколько деталей в тик нужно одному малому бизнесу */
  DETAILS_PER_BUSINESS: 2,
  /** население за тик с гекса со стабильностью ≥ 50% */
  POP_PER_STABLE_HEX: 0.05,
  /** содержание армии за тик на единицу */
  UPKEEP: { soldiers: 0.5, tanks: 15, rockets: 40, planes: 25 },
  /** C-02: катюши — заряды для ракетного залпа (сервер: run_economy_tick / fire_rocket) */
  KATYUSHA: {
    perFactoryLevel: 0.25,     // производится за тик за уровень strategic_factory
    salvoKatyushas: 2,         // зарядов на один залп
    salvoRockets: 1,           // ракет на один залп
    range: 6,                  // макс. дальность залпа (гексов)
    blastRadius: 2,            // радиус поражения (гексов)
    interceptChance: 0.6,      // шанс перехвата ПВО без авиации
    interceptWithPlanes: 0.3,  // шанс перехвата ПВО при подавлении своей авиацией
  },
  /** C-04: потолок юнитов = base + perBuilding × (профильные здания) */
  UNIT_CAPS: {
    soldiers:  { base: 15, perBuilding: 10, building: 'barracks' },
    tanks:     { base: 3,  perBuilding: 2,  building: 'strategic_factory' },
    planes:    { base: 2,  perBuilding: 2,  building: 'airbase' },
    rockets:   { base: 10, perBuilding: 5,  building: 'rocket_launcher' },
    bombs:     { base: 20, perBuilding: 10, building: 'military_factory' },
    katyushas: { base: 20, perBuilding: 10, building: 'strategic_factory' },
  },
  /** C-05: цена гекса = base × (1 + growthPerHex × (занято гексов − 1)) */
  HEX_PRICE: { base: 500, growthPerHex: 0.25 },
  /** C-09: длительность раунда с момента старта (сек) */
  ROUND_SECONDS: 600,
}

/** Множитель добычи гекса от стабильности (как в тике). */
export function stabilityMult(stability: number): number {
  if (stability >= 100) return 1.5
  if (stability >= 50) return 1
  if (stability >= 25) return 0.5
  return 0
}

/**
 * Цены зданий: ИСТОЧНИК ИСТИНЫ — таблица building_costs на сервере
 * (именно по ней build_structures списывает ресурсы). Числа в BUILDING_TYPES —
 * лишь запасной вариант, пока справочник не загрузился. Раньше клиент и сервер
 * имели разные цены: кнопка «Построить» была активна, а сервер отказывал.
 */
export type BuildingCostRow = {
  building_type: string
  cost_money: number
  cost_bricks: number
  cost_steel: number
  cost_energy: number
}

export function applyServerCosts<T extends { id: string; costMoney: number; costBricks: number; costSteel: number; costEnergy: number }>(
  types: T[],
  rows: BuildingCostRow[] | null | undefined,
): T[] {
  if (!rows || rows.length === 0) return types
  const byType = new Map(rows.map(r => [r.building_type, r]))
  return types.map(bt => {
    const r = byType.get(bt.id)
    if (!r) return bt
    return {
      ...bt,
      costMoney:  Number(r.cost_money)  || 0,
      costBricks: Number(r.cost_bricks) || 0,
      costSteel:  Number(r.cost_steel)  || 0,
      costEnergy: Number(r.cost_energy) || 0,
    }
  })
}

// ── СТАТЫ ЮНИТОВ (авиация) ──
// Пока не используется в интерфейсе, но нужны для будущей панели авиации.
export const UNIT_STATS: Record<'fighter' | 'bomber', {
  name: string
  emoji: string
  attack: number
  range: number
  fuel: number
}> = {
  fighter: { name: 'Истребитель', emoji: '✈️', attack: 30, range: 4, fuel: 100 },
  bomber:  { name: 'Бомбардировщик', emoji: '💥', attack: 60, range: 3, fuel: 100 },
}


export const PLAYER_NAMES  = ['Артем', 'Богдан', 'Руслан', 'Ваня']
export const PRESET_COLORS = [
  '#ef4444','#3b82f6','#22c55e','#a855f7',
  '#f97316','#06b6d4','#f43f5e','#eab308','#8b5cf6','#10b981'
]

// ── ФОРМЫ ПРАВЛЕНИЯ ──
// Каждая форма: сумма бонусов ≈ сумме штрафов (баланс ±0)
// Модификаторы: 1.0 = норма, 1.2 = +20%, 0.8 = -20%

export const GOVERNMENT_TYPES = [
  {
    id: 'republic',
    icon: '🏛️',
    name: 'Республика',
    desc: 'Сбалансированное управление. Подходит новичкам.',
    bonuses: ['+10% все ресурсы', '+10% доход'],
    penalties: ['Нет особых штрафов'],
    modifiers: {
      resMult: 1.10,
      moneyMult: 1.10,
    },
  },
  {
    id: 'feudal_principality',
    icon: '🏰',
    name: 'Феодальное Княжество',
    desc: 'Земля и верность. Сельское хозяйство и оборона превыше всего.',
    bonuses: ['+30% производство бетона и стали', '+25% защита при обороне', '+15% прирост населения'],
    penalties: ['-25% доход денег', '-20% военное производство'],
    modifiers: {
      bricksMult: 1.30,
      steelMult: 1.30,
      defMult: 1.25,
      popMult: 1.15,
      moneyMult: 0.75,
      milMult: 0.80,
    },
  },
  {
    id: 'monarchy',
    icon: '👑',
    name: 'Монархия',
    desc: 'Сильная рука правителя. Стабильность и богатство.',
    bonuses: ['+25% доход денег', '+20% стабильность территорий'],
    penalties: ['-20% производство ресурсов', '-10% военная мощь'],
    modifiers: {
      moneyMult: 1.25,
      stabMult: 1.20,
      resMult: 0.80,
      milMult: 0.90,
    },
  },
  {
    id: 'military_junta',
    icon: '⚔️',
    name: 'Военная Хунта',
    desc: 'Вся власть армии. Максимальная военная мощь.',
    bonuses: ['+40% военное производство', '+30% атака войск', '+20% скорость захвата'],
    penalties: ['-35% экономика', '-25% стабильность', '-20% прирост населения'],
    modifiers: {
      milMult: 1.40,
      atkMult: 1.30,
      captureMult: 1.20,
      moneyMult: 0.65,
      stabMult: 0.75,
      popMult: 0.80,
    },
  },
  {
    id: 'theocracy',
    icon: '🕌',
    name: 'Теократия',
    desc: 'Вера объединяет народ. Стабильность и рост населения.',
    bonuses: ['+40% прирост стабильности', '+25% население', '+15% все ресурсы'],
    penalties: ['-30% военная мощь', '-15% доход денег'],
    modifiers: {
      stabMult: 1.40,
      popMult: 1.25,
      resMult: 1.15,
      milMult: 0.70,
      moneyMult: 0.85,
    },
  },
  {
    id: 'oligarchy',
    icon: '🏭',
    name: 'Олигархия',
    desc: 'Промышленные магнаты у власти. Максимальная экономика.',
    bonuses: ['+35% производство ресурсов', '+25% доход денег', '+15% строительство'],
    penalties: ['-35% военная мощь', '-20% стабильность', '-15% население'],
    modifiers: {
      resMult: 1.35,
      moneyMult: 1.25,
      buildMult: 1.15,
      milMult: 0.65,
      stabMult: 0.80,
      popMult: 0.85,
    },
  },
  {
    id: 'anarchy',
    icon: '🌿',
    name: 'Анархия',
    desc: 'Полная свобода. Хаотично, но смертоносно.',
    bonuses: ['-60% содержание армии', '+50% сила атаки', '+20% скорость движения войск'],
    penalties: ['-40% стабильность', '-30% экономика', '-20% производство ресурсов'],
    modifiers: {
      upkeepMult: 0.40,
      atkMult: 1.50,
      moveMult: 1.20,
      stabMult: 0.60,
      moneyMult: 0.70,
      resMult: 0.80,
    },
  },
  {
    id: 'empire',
    icon: '🦅',
    name: 'Империя',
    desc: 'Экспансия и величие. Сильнее с каждой новой территорией.',
    bonuses: ['+5% ко всему за каждые 3 территории', '+20% доход', '+15% атака'],
    penalties: ['-20% стабильность', '-15% ресурсы на старте'],
    modifiers: {
      // масштабируется динамически в коде: +5% за каждые 3 территории
      perTerrBonus: 0.05,
      perTerrStep: 3,
      moneyMult: 1.20,
      atkMult: 1.15,
      stabMult: 0.80,
      resMult: 0.85,
    },
  },
  {
    id: 'merchant_republic',
    icon: '⚖️',
    name: 'Торговая Республика',
    desc: 'Торговля — основа государства. Богатство через дипломатию.',
    bonuses: ['+50% доход денег', '+30% эффективность торговли', '+20% дипломатия'],
    penalties: ['-40% военная мощь', '-25% производство ресурсов'],
    modifiers: {
      moneyMult: 1.50,
      tradeMult: 1.30,
      diploMult: 1.20,
      milMult: 0.60,
      resMult: 0.75,
    },
  },
  {
    id: 'horde',
    icon: '🐎',
    name: 'Орда',
    desc: 'Кочевники. Быстрые набеги, трофеи с захваченных земель.',
    bonuses: ['+60% скорость движения', '+40% добыча ресурсов при захвате', '+20% атака'],
    penalties: ['-50% производство зданий', '-30% стабильность', 'Нельзя строить укрепления'],
    modifiers: {
      moveMult: 1.60,
      lootMult: 1.40,
      atkMult: 1.20,
      buildMult: 0.50,
      stabMult: 0.70,
      noFortification: true,
    },
  },
]
// ── ГЕОМЕТРИЯ ──
export function hexCenter(col: number, row: number) {
  const w = Math.sqrt(3) * SIZE
  return { x: col * w + (row % 2) * (w / 2) + SIZE * 2, y: row * SIZE * 1.5 + SIZE * 1.5 }
}
export function hexPoints(cx: number, cy: number) {
  return Array.from({ length: 6 }, (_, i) => {
    const a = (Math.PI / 3) * i - Math.PI / 6
    return `${cx + SIZE * Math.cos(a)},${cy + SIZE * Math.sin(a)}`
  }).join(' ')
}

export function hexesInRadius(col: number, row: number, radius: number): {col:number, row:number}[] {
  // Раньше здесь q/r складывались с offset-координатами напрямую,
  // хотя формула задана для axial — «круг» получался перекошенным,
  // и радиус 3 накрывал до 37 гексов вместо 19 (а UI обещал 7).
  // Теперь честно перебираем все гексы карты и берём те, что в радиусе.
  const result: {col:number, row:number}[] = []
  for (let c = 0; c < COLS; c++) {
    for (let r = 0; r < ROWS; r++) {
      if (hexDistance(col, row, c, r) <= radius) {
        result.push({ col: c, row: r })
      }
    }
  }
  return result
}

export function hexDistance(c1: number, r1: number, c2: number, r2: number): number {
  // Карта использует odd-r offset (см. hexCenter, где нечётные ряды
  // сдвинуты на полшага). Чтобы расстояние было верным, сначала
  // переводим offset в кубические координаты, а потом считаем.
  // Раньше формула была для axial — на нечётных рядах ошибка до 1 гекса,
  // и захват расходился с тем, что игрок видит на карте.
  const toCube = (col: number, row: number) => {
    const x = col - (row - (row & 1)) / 2
    const z = row
    const y = -x - z
    return { x, y, z }
  }
  const a = toCube(c1, r1)
  const b = toCube(c2, r2)
  return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y), Math.abs(a.z - b.z))
}

/** Соседи гекса для odd-r offset — их 6, а не 8. */
export function hexNeighbors(col: number, row: number): { col: number; row: number }[] {
  const odd = row & 1
  const deltas = odd
    ? [[1, 0], [1, -1], [0, -1], [-1, 0], [0, 1], [1, 1]]
    : [[1, 0], [0, -1], [-1, -1], [-1, 0], [-1, 1], [0, 1]]
  return deltas
    .map(([dc, dr]) => ({ col: col + dc, row: row + dr }))
    .filter(n => n.col >= 0 && n.col < COLS && n.row >= 0 && n.row < ROWS)
}

/** Являются ли два гекса соседями (6 направлений). */
export function areNeighbors(c1: number, r1: number, c2: number, r2: number): boolean {
  return hexDistance(c1, r1, c2, r2) === 1
} 
