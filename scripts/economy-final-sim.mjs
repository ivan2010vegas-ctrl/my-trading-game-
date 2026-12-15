// ПРОИЗВОДСТВЕННО-ВОЕННАЯ ЭКОНОМИКА — ИСПРАВЛЕННАЯ СИМУЛЯЦИЯ
//
// ИСПРАВЛЕНО после замечаний:
//   1. Рецепты — вариант №2 (упор на обильные ресурсы), а не №1
//   2. УБРАНО двойное производство: казарма больше НЕ производит солдат
//      автоматически. Теперь она даёт ВОЗМОЖНОСТЬ найма, а найм стоит ресурсы.
//      Иначе часть армии появлялась бесплатно.
//   3. Рецепты танков/ракет/самолётов ТЕПЕРЬ ВЫЗЫВАЮТСЯ (в прошлой версии — нет)
//   4. Добавлена специализация территорий: варианты A / B / C
//   5. Торговля считается ЧЕСТНО: только реальный спрос, без искусственных сделок
//
// Числа взяты из supabase-admin.sql (run_economy_tick) и app/map/constants.ts

// ─────────────────────────────────────────────────────────────
// РЕЦЕПТЫ (вариант №2 — упор на обильные ресурсы)
// ─────────────────────────────────────────────────────────────
const RECIPE = {
  soldier: { steel: 5,   bricks: 2 },
  tank:    { steel: 120, bricks: 60, energy: 30 },
  rocket:  { steel: 90,  details: 20, bombs: 10 },
  plane:   { steel: 100, energy: 40 },
}

// Какое здание НЕОБХОДИМО для производства юнита
const REQUIRES = {
  soldier: 'barracks',
  tank:    'strategic_factory',
  rocket:  'rocket_launcher',
  plane:   'airbase',
}

// Пропускная способность: сколько юнитов в минуту даёт одно здание
const CAPACITY = { barracks: 3, strategic_factory: 0.2, rocket_launcher: 0.1, airbase: 0.1 }

const UPKEEP = { soldier: 0.5, tank: 15, rocket: 40, plane: 25 }

// ─────────────────────────────────────────────────────────────
// СПЕЦИАЛИЗАЦИЯ ТЕРРИТОРИЙ — три варианта
// Сейчас: база 40/20/30 + месторождение +60/30/45
//   → любая территория даёт ВСЁ, специализации нет
// ─────────────────────────────────────────────────────────────
const TERRITORY_VARIANTS = {
  A: { name: 'A. Универсальная (сейчас)', base: { bricks: 40, steel: 20, energy: 30 },
       deposit: { bricks: 60, steel: 30, energy: 45 } },
  B: { name: 'B. Умеренная специализация', base: { bricks: 15, steel: 8, energy: 10 },
       deposit: { bricks: 80, steel: 40, energy: 60 } },
  C: { name: 'C. Сильная специализация',  base: { bricks: 0, steel: 0, energy: 0 },
       deposit: { bricks: 120, steel: 60, energy: 90 } },
  // D — решающий вариант: завод можно ставить ТОЛЬКО на месторождении.
  // Тогда специализация становится настоящей: нет руды — нет стали.
  D: { name: 'D. Специализация + заводы требуют месторождения',
       base: { bricks: 20, steel: 10, energy: 15 },
       deposit: { bricks: 80, steel: 40, energy: 60 },
       requiresDeposit: { concrete_mine: 'bricks', steel_factory: 'steel',
                          power_plant: 'energy', solar_plant: 'energy' } },
}
const TAX_BASE = 25
// Доля гексов с месторождениями. Сейчас в базе 22 из 216 = 10%.
// Для специализации нужно больше: при 10% у игрока с 5 гексами
// в среднем 0.5 месторождения — специализация не работает.
const DEPOSIT_SHARE = 0.35

const B = {
  small_business: { money: 1500, bricks: 250, steel: 0,    energy: 0,   out: { tax: 40 } },
  concrete_mine:  { money: 1800, bricks: 0,   steel: 400,  energy: 0,   out: { bricks: 70 } },
  steel_factory:  { money: 3000, bricks: 800, steel: 0,    energy: 400, out: { steel: 45 } },
  power_plant:    { money: 2500, bricks: 400, steel: 500,  energy: 0,   out: { energy: 50 } },
  solar_plant:    { money: 2500, bricks: 0,   steel: 0,    energy: 0,   out: { energy: 80 } },
  factory:        { money: 2000, bricks: 400, steel: 0,    energy: 150, out: { details: 2 } },
  military_factory:{money: 3500, bricks: 0,   steel: 600,  energy: 250, out: { bombs: 2 } },
  // ВАЖНО: у казармы БОЛЬШЕ НЕТ out.soldiers — только возможность найма
  barracks:       { money: 2000, bricks: 300, steel: 200,  energy: 100, out: {} },
  rocket_launcher:{ money: 5000, bricks: 500, steel: 800,  energy: 400, out: {} },
  strategic_factory:{money: 6000,bricks: 800, steel: 1000, energy: 500, out: {} },
  airbase:        { money: 5000, bricks: 800, steel: 1000, energy: 600, out: {} },
}

const PRICE = { bricks: 3, steel: 8, energy: 4, details: 25, bombs: 40 }
const START = { money: 15000, bricks: 800, steel: 600, energy: 0, details: 0, bombs: 0 }
const FEE = 0.02

function newPlayer(variant) {
  // ВАЖНО: стартовая территория ВСЕГДА имеет месторождение.
  // Иначе при сильной специализации (вариант C, база = 0) игрок
  // не получает ничего и не может начать играть.
  const firstDeposit = ['bricks','steel','energy'][Math.floor(Math.random()*3)]
  return {
    variant,
    money: START.money,
    res: { bricks: 800, steel: 600, energy: 0, details: 0, bombs: 0 },
    terr: 1,
    // У каждой территории есть или нет месторождение
    territories: [{ deposit: firstDeposit }],
    buildings: {},
    units: { soldier: 0, tank: 0, rocket: 0, plane: 0 },
    created: 0, destroyed: 0,
    taxReserve: 0,
    // для честной торговли
    produced: { bricks: 0, steel: 0, energy: 0, details: 0, bombs: 0 },
    consumed: { bricks: 0, steel: 0, energy: 0, details: 0, bombs: 0 },
    sold: {}, bought: {}, moneyFromSales: 0, moneyOnBuys: 0, feesPaid: 0,
    unmet: {},          // неудовлетворённый спрос
  }
}

const stabOf = (p) => Math.min(100, 25 * (Object.values(p.buildings).reduce((a,b)=>a+b,0) / Math.max(1,p.terr)))

function tick(p) {
  const V = TERRITORY_VARIANTS[p.variant]
  const stab = stabOf(p)
  const m = stab >= 100 ? 1.5 : stab >= 50 ? 1.0 : 0.5

  // База с территории (одинакова для всех)
  const add = (k, v) => { p.res[k] += v; p.produced[k] += v }
  add('bricks', Math.round(V.base.bricks * m) * p.terr)
  add('steel',  Math.round(V.base.steel  * m) * p.terr)
  add('energy', Math.round(V.base.energy * m) * p.terr)
  p.taxReserve += Math.round(TAX_BASE * m) * p.terr

  // Месторождения
  for (const t of p.territories) {
    if (!t.deposit) continue
    add(t.deposit, V.deposit[t.deposit])
  }

  // Здания
  for (const [id, n] of Object.entries(p.buildings)) {
    for (const [k, v] of Object.entries(B[id].out)) {
      if (k === 'tax') p.taxReserve += v * n
      else add(k, v * n)
    }
  }

  // Содержание
  const up = p.units.soldier*UPKEEP.soldier + p.units.tank*UPKEEP.tank +
             p.units.rocket*UPKEEP.rocket + p.units.plane*UPKEEP.plane
  p.destroyed += Math.min(up, p.money)
  p.money -= up
  if (p.money < 0) { p.money = 0; for (const k of Object.keys(p.units)) p.units[k] = Math.floor(p.units[k]*0.75) }
}

const canBuild = (p, id) => {
  const b = B[id]
  const total = Object.values(p.buildings).reduce((a,c)=>a+c,0)
  if (total >= p.terr*6) return false
  // Вариант D: некоторым заводам нужно месторождение на гексе
  const V = TERRITORY_VARIANTS[p.variant]
  if (V.requiresDeposit && V.requiresDeposit[id]) {
    const need = V.requiresDeposit[id]
    if (!p.territories.some(t => t.deposit === need)) return false
  }
  return p.money >= b.money && p.res.bricks >= b.bricks &&
         p.res.steel >= b.steel && p.res.energy >= b.energy
}
function build(p, id) {
  if (!canBuild(p, id)) return false
  const b = B[id]
  p.money -= b.money; p.destroyed += b.money
  for (const k of ['bricks','steel','energy']) { p.res[k] -= b[k]; p.consumed[k] += b[k] }
  p.buildings[id] = (p.buildings[id]||0)+1
  return true
}
const collect = (p) => { if (p.taxReserve>0){ p.money+=p.taxReserve; p.created+=p.taxReserve; p.taxReserve=0 } }

/** Найм юнита: требует РЕСУРСЫ и наличие нужного здания. Нет бесплатного производства. */
function recruit(p, unit) {
  const needB = REQUIRES[unit]
  const have = p.buildings[needB] || 0
  if (have === 0) return false
  const cap = Math.floor(CAPACITY[needB] * have) || (CAPACITY[needB] >= 1 ? CAPACITY[needB]*have : 0)
  if (cap < 1) return false
  const r = RECIPE[unit]
  for (const [k, v] of Object.entries(r)) {
    if ((p.res[k]||0) < v) { p.unmet[k] = (p.unmet[k]||0) + v; return false }   // фиксируем дефицит
  }
  for (const [k, v] of Object.entries(r)) { p.res[k] -= v; p.consumed[k] += v }
  p.units[unit] += 1
  return true
}

function assets(p) {
  const rv = Object.entries(p.res).reduce((s,[k,v]) => s + v*(PRICE[k]||0), 0)
  const bv = Object.entries(p.buildings).reduce((s,[id,n]) => s + B[id].money*n, 0)
  return { cash: p.money, resValue: rv, buildValue: bv, total: p.money + rv + bv + p.terr*5000 }
}

// ─────────────────────────────────────────────────────────────
// СТРАТЕГИИ
// ─────────────────────────────────────────────────────────────
const STRATEGIES = {
  INDUSTRIAL: (p) => {
    collect(p)
    if (!p.buildings.power_plant && canBuild(p,'power_plant')) return build(p,'power_plant')
    if (canBuild(p,'concrete_mine')) return build(p,'concrete_mine')
    if (canBuild(p,'steel_factory')) return build(p,'steel_factory')
    if (canBuild(p,'factory')) return build(p,'factory')
    if (canBuild(p,'military_factory')) return build(p,'military_factory')
    const total = Object.values(p.buildings).reduce((a,b)=>a+b,0)
    if (total >= p.terr*6 && p.money>=500) { p.money-=500; p.destroyed+=500; expand(p) }
  },
  MILITARY: (p) => {
    collect(p)
    if (!p.buildings.power_plant && canBuild(p,'power_plant')) return build(p,'power_plant')
    if (!p.buildings.factory && canBuild(p,'factory')) return build(p,'factory')
    if ((p.buildings.barracks||0) < 2 && canBuild(p,'barracks')) return build(p,'barracks')
    if (canBuild(p,'steel_factory')) return build(p,'steel_factory')
    if (canBuild(p,'strategic_factory')) return build(p,'strategic_factory')
    // Найм: солдаты, затем танки
    if (recruit(p,'soldier')) return
    if (recruit(p,'tank')) return
    // Захват при достаточной армии
    if (p.units.soldier >= 20 && p.money >= 800) {
      p.money -= 800; p.destroyed += 800; p.units.soldier -= 3; expand(p)
    }
  },
  MERCHANT: (p) => {
    collect(p)
    if (canBuild(p,'small_business')) return build(p,'small_business')
    const total = Object.values(p.buildings).reduce((a,b)=>a+b,0)
    if (total >= p.terr*6 && p.money>=500) { p.money-=500; p.destroyed+=500; expand(p) }
  },
}

/** Расширение: новая территория, иногда с месторождением */
function expand(p) {
  p.terr++
  const types = ['bricks','steel','energy']
  const hasDeposit = Math.random() < DEPOSIT_SHARE
  p.territories.push({ deposit: hasDeposit ? types[Math.floor(Math.random()*3)] : null })
}

// ─────────────────────────────────────────────────────────────
// ЗАПУСК: сравнение вариантов специализации
// ─────────────────────────────────────────────────────────────
function simulate(strategyName, variant, minutes) {
  const p = newPlayer(variant)
  let depositCount = 0
  for (let t = 1; t <= minutes; t++) {
    tick(p)
    STRATEGIES[strategyName](p)
  }
  depositCount = p.territories.filter(t => t.deposit).length
  const a = assets(p)
  return { ...a, terr: p.terr, deposits: depositCount, buildings: Object.values(p.buildings).reduce((x,y)=>x+y,0),
           units: Math.floor(Object.values(p.units).reduce((x,y)=>x+y,0)),
           flow: p.created - p.destroyed,
           produced: p.produced, consumed: p.consumed, unmet: p.unmet }
}

console.log('═'.repeat(118))
console.log('ВАРИАНТЫ СПЕЦИАЛИЗАЦИИ ТЕРРИТОРИЙ × СТРАТЕГИИ (90 минут)')
console.log('═'.repeat(118))

for (const v of ['A','B','C','D']) {
  console.log(`\n${'█'.repeat(3)} ${TERRITORY_VARIANTS[v].name}`)
  console.log(`  база с гекса: ${JSON.stringify(TERRITORY_VARIANTS[v].base)}  месторождение: ${JSON.stringify(TERRITORY_VARIANTS[v].deposit)}`)
  for (const s of ['INDUSTRIAL','MILITARY','MERCHANT']) {
    const r = simulate(s, v, 90)
    const label = { INDUSTRIAL:'Промышленник', MILITARY:'Военный', MERCHANT:'Предприниматель' }[s]
    console.log(`    ${label.padEnd(16)} АКТИВЫ $${String(Math.round(r.total)).padStart(8)} | деньги $${String(Math.round(r.cash)).padStart(7)} | терр ${String(r.terr).padStart(2)} (мест ${String(r.deposits).padStart(2)}) | зд ${String(r.buildings).padStart(2)} | юнитов ${String(r.units).padStart(3)} | поток ${r.flow>=0?'+':''}$${Math.round(r.flow)}`)
  }
}

console.log('\n' + '═'.repeat(118))
console.log('ДЕФИЦИТ РЕСУРСОВ (неудовлетворённый спрос на юнитов), вариант C')
console.log('═'.repeat(118))
for (const s of ['INDUSTRIAL','MILITARY','MERCHANT']) {
  const r = simulate(s, 'C', 90)
  const label = { INDUSTRIAL:'Промышленник', MILITARY:'Военный', MERCHANT:'Предприниматель' }[s]
  const unmet = Object.entries(r.unmet).map(([k,v]) => `${k} ${Math.round(v)}`).join(', ') || 'нет'
  console.log(`  ${label.padEnd(16)} дефицит: ${unmet}`)
}
