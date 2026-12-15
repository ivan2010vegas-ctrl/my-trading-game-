// ПРОИЗВОДСТВЕННО-ВОЕННАЯ ЭКОНОМИКА — СИМУЛЯЦИЯ
//
// Главное отличие от прошлых симуляций: считаем НЕ ТОЛЬКО НАЛИЧНОСТЬ,
// но и СТОИМОСТЬ АКТИВОВ. Промышленник с $1000 и 57 000 ресурсов
// не банкрот — он богат, просто неликвиден.
//
//   ЧИСТЫЕ АКТИВЫ = деньги + стоимость ресурсов + стоимость зданий
//                   + стоимость территорий (по доходу)
//
// ВАЖНО: это ПРОЕКТ. Ничего в игре не изменено.

// ─────────────────────────────────────────────────────────────
// ЦЕНЫ РЕСУРСОВ (предложение для обмена между игроками)
// ─────────────────────────────────────────────────────────────
const PRICE = { bricks: 3, steel: 8, energy: 4, details: 25, bombs: 40 }

// ─────────────────────────────────────────────────────────────
// РЕЦЕПТЫ ВООРУЖЕНИЯ (предложение)
// Сейчас: юниты производятся зданиями БЕЗ ресурсов.
// Предлагается: требуют ресурсы на создание.
// ─────────────────────────────────────────────────────────────
const RECIPE = {
  soldier: { details: 2 },                              // снаряжение
  tank:    { steel: 40, details: 20, energy: 10 },
  rocket:  { steel: 30, details: 25, bombs: 5 },
  plane:   { steel: 35, details: 30, energy: 20 },
}

// Содержание (деньги за тик) — как сейчас в SQL
const UPKEEP = { soldier: 0.5, tank: 15, rocket: 40, plane: 25 }

// ─────────────────────────────────────────────────────────────
// ЗДАНИЯ: стоимость, производство
// ─────────────────────────────────────────────────────────────
const B = {
  small_business: { money: 1500, bricks: 250, steel: 0,    energy: 0,   out: { tax: 40 } },
  concrete_mine:  { money: 1800, bricks: 0,   steel: 400,  energy: 0,   out: { bricks: 70 } },
  logging_camp:   { money: 2500, bricks: 0,   steel: 0,    energy: 0,   out: { bricks: 50 } },
  steel_factory:  { money: 3000, bricks: 800, steel: 0,    energy: 400, out: { steel: 45 } },
  steel_smelter:  { money: 3000, bricks: 500, steel: 0,    energy: 500, out: { steel: 45 } },
  power_plant:    { money: 2500, bricks: 400, steel: 500,  energy: 0,   out: { energy: 50 } },
  solar_plant:    { money: 2500, bricks: 0,   steel: 0,    energy: 0,   out: { energy: 80 } },
  factory:        { money: 2000, bricks: 400, steel: 0,    energy: 150, out: { details: 2 } },
  military_factory:{money: 3500, bricks: 0,   steel: 600,  energy: 250, out: { bombs: 2 } },
  barracks:       { money: 2000, bricks: 300, steel: 200,  energy: 100, out: { soldiers: 1.5 } },
  rocket_launcher:{ money: 5000, bricks: 500, steel: 800,  energy: 400, out: { rockets: 0.15 } },
  strategic_factory:{money: 6000,bricks: 800, steel: 1000, energy: 500, out: { tanks: 0.4 } },
  airbase:        { money: 5000, bricks: 800, steel: 1000, energy: 600, out: { planes: 0.5 } },
}

const TERR = { bricks: 40, steel: 20, energy: 30, tax: 25 }  // база с гекса
const UPKEEP_MONEY_TICK = 0
const START = { money: 15000, bricks: 800, steel: 600, energy: 0, details: 0, bombs: 0 }
const EXPAND_GEO = 500, CAPTURE_GEO = 800
const TICK_MIN = 1

// ─────────────────────────────────────────────────────────────
// Игрок
// ─────────────────────────────────────────────────────────────
function newPlayer() {
  return {
    money: START.money,
    res: { bricks: START.bricks, steel: START.steel, energy: START.energy, details: 0, bombs: 0 },
    terr: 1,
    buildings: {},                 // id -> count
    units: { soldier: 0, tank: 0, rocket: 0, plane: 0 },
    created: 0, destroyed: 0,
    taxReserve: 0,
    spentOnBuildings: 0,
    starvation: 0,
  }
}

function stabOf(buildings, terr) {
  const total = Object.values(buildings).reduce((a, b) => a + b, 0)
  const perHex = terr > 0 ? total / terr : 0
  return Math.min(100, 25 * perHex)
}

function tick(p) {
  const stab = stabOf(p.buildings, p.terr)
  const mult = stab >= 100 ? 1.5 : stab >= 50 ? 1.0 : 0.5

  // Территории
  p.res.bricks += Math.round(TERR.bricks * mult) * p.terr
  p.res.steel  += Math.round(TERR.steel  * mult) * p.terr
  p.res.energy += Math.round(TERR.energy * mult) * p.terr
  p.taxReserve += Math.round(TERR.tax    * mult) * p.terr

  // Здания
  for (const [id, n] of Object.entries(p.buildings)) {
    const out = B[id].out
    for (const [k, v] of Object.entries(out)) {
      if (k === 'tax') p.taxReserve += v * n
      else if (k in p.res) p.res[k] += v * n
      else if (k in p.units) p.units[k] += v * n
    }
  }

  // Содержание армии (деньги)
  const upkeep = p.units.soldier * UPKEEP.soldier + p.units.tank * UPKEEP.tank +
                 p.units.rocket * UPKEEP.rocket + p.units.plane * UPKEEP.plane
  const paid = Math.min(upkeep, p.money)
  p.money -= upkeep
  p.destroyed += paid
  if (p.money < 0) {
    p.money = 0
    p.starvation++
    for (const k of Object.keys(p.units)) p.units[k] = Math.floor(p.units[k] * 0.75)
  }
}

function canBuild(p, id) {
  const b = B[id]
  const total = Object.values(p.buildings).reduce((a, c) => a + c, 0)
  if (total >= p.terr * 6) return false            // лимит 6 на гекс
  return p.money >= b.money && p.res.bricks >= b.bricks &&
         p.res.steel >= b.steel && p.res.energy >= b.energy
}

function build(p, id) {
  if (!canBuild(p, id)) return false
  const b = B[id]
  p.money -= b.money; p.destroyed += b.money; p.spentOnBuildings += b.money
  p.res.bricks -= b.bricks; p.res.steel -= b.steel; p.res.energy -= b.energy
  p.buildings[id] = (p.buildings[id] || 0) + 1
  return true
}

function collect(p) {
  if (p.taxReserve > 0) { p.money += p.taxReserve; p.created += p.taxReserve; p.taxReserve = 0 }
}

/** Создание юнита по рецепту (новая механика) */
function recruit(p, unit) {
  const r = RECIPE[unit]
  for (const [k, v] of Object.entries(r)) if ((p.res[k] || 0) < v) return false
  for (const [k, v] of Object.entries(r)) p.res[k] -= v
  p.units[unit] += 1
  return true
}

/** СТОИМОСТЬ АКТИВОВ — ключевая метрика */
function assets(p) {
  const resValue = Object.entries(p.res).reduce((s, [k, v]) => s + v * (PRICE[k] || 0), 0)
  const buildValue = Object.entries(p.buildings).reduce((s, [id, n]) => s + B[id].money * n, 0)
  const terrValue = p.terr * 5000          // территория окупается налогами за партию
  return { cash: p.money, resValue, buildValue, terrValue, total: p.money + resValue + buildValue + terrValue }
}

// ─────────────────────────────────────────────────────────────
function run(label, plan, minutes) {
  const p = newPlayer()
  const marks = []
  for (let t = 1; t <= minutes; t++) {
    tick(p)
    plan(t, p)
    if ([30, 60, 90].includes(t)) {
      const a = assets(p)
      marks.push({ t, ...a, terr: p.terr, bld: Object.values(p.buildings).reduce((x, y) => x + y, 0),
                   units: Math.floor(Object.values(p.units).reduce((x, y) => x + y, 0)) })
    }
  }
  const a = assets(p)
  const flow = p.created - p.destroyed
  console.log(`\n=== ${label} ===`)
  for (const m of marks) {
    console.log(`  ${String(m.t).padStart(2)} мин: деньги $${String(Math.round(m.cash)).padStart(7)} | ресурсы $${String(Math.round(m.resValue)).padStart(7)} | здания $${String(Math.round(m.buildValue)).padStart(7)} | АКТИВЫ $${String(Math.round(m.total)).padStart(8)} | терр ${String(m.terr).padStart(2)} зданий ${String(m.bld).padStart(2)} юнитов ${String(m.units).padStart(4)}`)
  }
  console.log(`  денежный поток за ${minutes} мин: ${flow >= 0 ? '+' : ''}$${Math.round(flow)}${p.starvation ? ` | дезертирство ${p.starvation} тиков` : ''}`)
  return a
}

console.log('═'.repeat(120))
console.log('ТРИ СТРАТЕГИИ С УЧЁТОМ СТОИМОСТИ АКТИВОВ — 90 МИНУТ')
console.log('═'.repeat(120))

// A. ПРОМЫШЛЕННИК — заводы, продаёт ресурсы
run('A. ПРОМЫШЛЕННИК (заводы, продажа ресурсов)', (t, p) => {
  collect(p)
  if (canBuild(p, 'concrete_mine')) return build(p, 'concrete_mine')
  if (canBuild(p, 'steel_factory'))  return build(p, 'steel_factory')
  if (canBuild(p, 'power_plant'))    return build(p, 'power_plant')
  if (canBuild(p, 'factory'))        return build(p, 'factory')
  const total = Object.values(p.buildings).reduce((a, b) => a + b, 0)
  if (total >= p.terr * 6 && p.money >= EXPAND_GEO) {
    p.money -= EXPAND_GEO; p.destroyed += EXPAND_GEO; p.terr++
  }
}, 90)

// B. ВОЕННЫЙ — казармы, военные заводы, захваты
run('B. ВОЕННЫЙ (армия, захваты)', (t, p) => {
  collect(p)
  // ВАЖНО: энергия стартует с 0, а завод деталей требует 150 энергии.
  // Без электростанции цепочка не запускается — строим её ПЕРВОЙ.
  if (!p.buildings.power_plant && canBuild(p, 'power_plant')) return build(p, 'power_plant')
  if ((p.buildings.barracks || 0) < 2 && canBuild(p, 'barracks')) return build(p, 'barracks')
  if (canBuild(p, 'factory'))           return build(p, 'factory')
  if (canBuild(p, 'military_factory'))  return build(p, 'military_factory')
  if (canBuild(p, 'strategic_factory')) return build(p, 'strategic_factory')
  // Набираем и захватываем
  if (p.units.soldier >= 20 && p.money >= CAPTURE_GEO) {
    p.money -= CAPTURE_GEO; p.destroyed += CAPTURE_GEO
    p.units.soldier -= 3; p.terr++
  }
}, 90)

// C. ПРЕДПРИНИМАТЕЛЬ — малый бизнес, деньги
run('C. ПРЕДПРИНИМАТЕЛЬ (малый бизнес)', (t, p) => {
  collect(p)
  if (canBuild(p, 'small_business')) return build(p, 'small_business')
  const total = Object.values(p.buildings).reduce((a, b) => a + b, 0)
  if (total >= p.terr * 6 && p.money >= EXPAND_GEO) {
    p.money -= EXPAND_GEO; p.destroyed += EXPAND_GEO; p.terr++
  }
}, 90)

// D. СМЕШАННАЯ
run('D. СМЕШАННАЯ (бизнес + промышленность)', (t, p) => {
  collect(p)
  if ((p.buildings.small_business || 0) < 3 && canBuild(p, 'small_business')) return build(p, 'small_business')
  if (canBuild(p, 'concrete_mine')) return build(p, 'concrete_mine')
  if (canBuild(p, 'steel_factory'))  return build(p, 'steel_factory')
  if (canBuild(p, 'factory'))        return build(p, 'factory')
  const total = Object.values(p.buildings).reduce((a, b) => a + b, 0)
  if (total >= p.terr * 6 && p.money >= EXPAND_GEO) {
    p.money -= EXPAND_GEO; p.destroyed += EXPAND_GEO; p.terr++
  }
}, 90)
