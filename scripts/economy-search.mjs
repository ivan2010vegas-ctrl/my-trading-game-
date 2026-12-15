// ПОИСК ЛУЧШЕЙ КОНФИГУРАЦИИ ЭКОНОМИКИ
//
// Перебираем параметры и ищем ту, где:
//   1. Разрыв между стратегиями минимален (< 1.5×)
//   2. Торговля живая (много сделок)
//   3. Каждая стратегия имеет смысл
//
// Параметры:
//   • SB_DETAILS   — сколько деталей требует предприятие (0 = ничего)
//   • DEPOSIT_REQ  — требуют ли заводы месторождения
//   • ENERGY_UPKEEP— тратит ли армия энергию
//   • ROCKETS      — используют ли стратегии ракеты/самолёты

const RES = ['bricks','steel','energy','details','bombs']
const TERR = { bricks: 20, steel: 10, energy: 15 }
const TAX_BASE = 25
const DEPOSIT_SHARE = 0.35
const PRICE = { bricks: 3, steel: 8, energy: 4, details: 25, bombs: 40 }

const B = {
  small_business:  { money: 1500, bricks: 250, steel: 0,    energy: 0,   out: { money: 40 } },
  concrete_mine:   { money: 1800, bricks: 0,   steel: 400,  energy: 0,   out: { bricks: 70 } },
  steel_factory:   { money: 3000, bricks: 800, steel: 0,    energy: 400, out: { steel: 45 } },
  power_plant:     { money: 2500, bricks: 400, steel: 500,  energy: 0,   out: { energy: 50 } },
  solar_plant:     { money: 2500, bricks: 0,   steel: 0,    energy: 0,   out: { energy: 80 } },
  factory:         { money: 2000, bricks: 400, steel: 0,    energy: 150, out: { details: 2 } },
  military_factory:{ money: 3500, bricks: 0,   steel: 600,  energy: 250, out: { bombs: 2 } },
  barracks:        { money: 2000, bricks: 300, steel: 200,  energy: 100, out: {} },
  rocket_launcher: { money: 5000, bricks: 500, steel: 800,  energy: 400, out: {} },
  strategic_factory:{money: 6000, bricks: 800, steel: 1000, energy: 500, out: {} },
  airbase:         { money: 5000, bricks: 800, steel: 1000, energy: 600, out: {} },
}
const NEEDS_DEPOSIT = { concrete_mine: 'bricks', steel_factory: 'steel', power_plant: 'energy' }

const RECIPE = {
  soldier: { steel: 5,   bricks: 2 },
  tank:    { steel: 120, bricks: 60, energy: 30 },
  rocket:  { steel: 90,  details: 20, bombs: 10 },
  plane:   { steel: 100, energy: 40 },
}
const REQUIRES = { soldier: 'barracks', tank: 'strategic_factory', rocket: 'rocket_launcher', plane: 'airbase' }
const UPKEEP = { soldier: 0.5, tank: 15, rocket: 40, plane: 25 }

const CFG = { SB_DETAILS: 1, DEPOSIT_REQ: false, ENERGY_UPKEEP: 0, USE_AIR: false }

function mk() {
  return { money: 15000, reserve: 0,
    res: { bricks: 800, steel: 600, energy: 0, details: 0, bombs: 0 },
    terr: 1, terrList: [{ deposit: ['bricks','steel','energy'][Math.floor(Math.random()*3)] }],
    buildings: {}, units: { soldier: 0, tank: 0, rocket: 0, plane: 0 },
    created: 0, destroyed: 0, collected: 0,
    prod: {}, cons: {}, trades: 0, sales: 0 }
}
const stab = (p) => Math.min(100, 25 * (Object.values(p.buildings).reduce((a,b)=>a+b,0) / Math.max(1,p.terr)))
const nOf = (p, id) => p.buildings[id] || 0
const hasDep = (p, k) => p.terrList.some(t => t.deposit === k)

function tick(p) {
  const m = stab(p) >= 100 ? 1.5 : stab(p) >= 50 ? 1.0 : 0.5
  for (const k of ['bricks','steel','energy']) {
    const v = Math.round(TERR[k] * m) * p.terr
    p.res[k] += v; p.prod[k] = (p.prod[k]||0) + v
  }
  p.reserve += Math.round(TAX_BASE * m) * p.terr
  for (const [id, n] of Object.entries(p.buildings)) {
    for (const [k, v] of Object.entries(B[id].out)) {
      if (k === 'money') p.reserve += v * n
      else { p.res[k] += v * n; p.prod[k] = (p.prod[k]||0) + v * n }
    }
  }
  // Малый бизнес требует детали
  const sb = nOf(p, 'small_business')
  if (sb > 0 && CFG.SB_DETAILS > 0) {
    const need = sb * CFG.SB_DETAILS
    const use = Math.min(need, p.res.details || 0)
    p.res.details -= use; p.cons.details = (p.cons.details||0) + use
    p.reserve -= Math.round(sb * 40 * (1 - use / need))
  }
  // Содержание армии (+ энергия, если включено)
  const up = p.units.soldier*UPKEEP.soldier + p.units.tank*UPKEEP.tank +
             p.units.rocket*UPKEEP.rocket + p.units.plane*UPKEEP.plane
  p.destroyed += Math.min(up, p.money); p.money -= up
  if (CFG.ENERGY_UPKEEP > 0) {
    const eNeed = (p.units.soldier + p.units.tank*5 + p.units.rocket*3 + p.units.plane*8) * CFG.ENERGY_UPKEEP
    const eUse = Math.min(eNeed, p.res.energy)
    p.res.energy -= eUse; p.cons.energy = (p.cons.energy||0) + eUse
  }
  if (p.money < 0) { p.money = 0; for (const k of Object.keys(p.units)) p.units[k] = Math.floor(p.units[k]*0.75) }
}
const collectIfNeeded = (p, need = 1800) => {
  if (p.reserve > 0 && (p.money < need || p.reserve > 2500)) {
    p.money += p.reserve; p.created += p.reserve; p.reserve = 0; p.collected++
  }
}
function canBuild(p, id) {
  const b = B[id]
  if (Object.values(p.buildings).reduce((a,c)=>a+c,0) >= p.terr*6) return false
  if (CFG.DEPOSIT_REQ && NEEDS_DEPOSIT[id] && !hasDep(p, NEEDS_DEPOSIT[id])) return false
  return p.money >= b.money && p.res.bricks >= b.bricks &&
         p.res.steel >= b.steel && p.res.energy >= b.energy
}
function build(p, id) {
  if (!canBuild(p, id)) return false
  const b = B[id]
  p.money -= b.money; p.destroyed += b.money
  for (const k of ['bricks','steel','energy']) { p.res[k] -= b[k]; p.cons[k] = (p.cons[k]||0) + b[k] }
  p.buildings[id] = nOf(p, id) + 1
  return true
}
function recruit(p, unit) {
  if (REQUIRES[unit] && nOf(p, REQUIRES[unit]) === 0) return false
  const r = RECIPE[unit]
  for (const [k, v] of Object.entries(r)) if (p.res[k] < v) return false
  for (const [k, v] of Object.entries(r)) { p.res[k] -= v; p.cons[k] = (p.cons[k]||0) + v }
  p.units[unit]++; return true
}
function expand(p) {
  if (p.money < 500) return false
  p.money -= 500; p.destroyed += 500; p.terr++
  p.terrList.push({ deposit: Math.random() < DEPOSIT_SHARE ? ['bricks','steel','energy'][Math.floor(Math.random()*3)] : null })
  return true
}
function trade(buyer, seller, res, qty) {
  const cost = qty * PRICE[res]
  if (buyer.money < cost || (seller.res[res]||0) < qty) return 0
  const fee = cost * 0.02
  buyer.money -= cost
  seller.money += cost - fee; seller.sales += cost - fee
  buyer.res[res] += qty; seller.res[res] -= qty
  buyer.trades++; seller.trades++
  return qty
}
const assets = (p) => {
  const rv = RES.reduce((s,k) => s + (p.res[k]||0) * PRICE[k], 0)
  const bv = Object.entries(p.buildings).reduce((s,[id,n]) => s + B[id].money * n, 0)
  return p.money + rv + bv + p.terr * 5000
}

function runOne(seed) {
  const I = mk(), M = mk(), E = mk(), X = mk()   // + Смешанная
  for (let t = 1; t <= 90; t++) {
    for (const p of [I, M, E, X]) { tick(p); collectIfNeeded(p) }

    // Промышленник
    if (!nOf(I,'power_plant') && canBuild(I,'power_plant')) build(I,'power_plant')
    else if (canBuild(I,'concrete_mine')) build(I,'concrete_mine')
    else if (canBuild(I,'steel_factory')) build(I,'steel_factory')
    else if (canBuild(I,'factory')) build(I,'factory')
    else if (canBuild(I,'military_factory')) build(I,'military_factory')
    else if (Object.values(I.buildings).reduce((a,b)=>a+b,0) >= I.terr*6) expand(I)

    // Военный
    if (!nOf(M,'power_plant') && canBuild(M,'power_plant')) build(M,'power_plant')
    else if (!nOf(M,'factory') && canBuild(M,'factory')) build(M,'factory')
    else if (nOf(M,'barracks') < 2 && canBuild(M,'barracks')) build(M,'barracks')
    else if (canBuild(M,'steel_factory')) build(M,'steel_factory')
    else if (canBuild(M,'strategic_factory')) build(M,'strategic_factory')
    else if (CFG.USE_AIR && canBuild(M,'rocket_launcher')) build(M,'rocket_launcher')
    else if (!recruit(M,'soldier')) recruit(M,'tank')
    if (CFG.USE_AIR) recruit(M,'rocket')

    // Предприниматель
    if (canBuild(E,'small_business')) build(E,'small_business')
    else if (canBuild(E,'concrete_mine')) build(E,'concrete_mine')
    else if (canBuild(E,'factory')) build(E,'factory')
    else if (Object.values(E.buildings).reduce((a,b)=>a+b,0) >= E.terr*6) expand(E)

    // Смешанная
    if (!nOf(X,'power_plant') && canBuild(X,'power_plant')) build(X,'power_plant')
    else if (nOf(X,'small_business') < 2 && canBuild(X,'small_business')) build(X,'small_business')
    else if (canBuild(X,'concrete_mine')) build(X,'concrete_mine')
    else if (canBuild(X,'factory')) build(X,'factory')
    else if (canBuild(X,'barracks')) build(X,'barracks')
    else if (!recruit(X,'soldier')) recruit(X,'tank')
    else if (Object.values(X.buildings).reduce((a,b)=>a+b,0) >= X.terr*6) expand(X)

    // ── ТОРГОВЛЯ ──
    // Предприниматель покупает детали (главный спрос!)
    if (CFG.SB_DETAILS > 0) {
      const need = nOf(E,'small_business') * CFG.SB_DETAILS * 8
      if ((E.res.details||0) < need && (I.res.details||0) > 20) trade(E, I, 'details', 20)
      const needX = nOf(X,'small_business') * CFG.SB_DETAILS * 8
      if ((X.res.details||0) < needX && (I.res.details||0) > 20) trade(X, I, 'details', 20)
    }
    // Военный покупает сталь и детали
    if (M.res.steel < 120 && I.res.steel > 200) trade(M, I, 'steel', 120)
    if ((M.res.details||0) < 20 && (I.res.details||0) > 20) trade(M, I, 'details', 20)
    // Военный покупает бомбы для ракет
    if (CFG.USE_AIR && (M.res.bombs||0) < 10 && (I.res.bombs||0) > 10) trade(M, I, 'bombs', 10)
  }
  const vals = { 'Промышленник': assets(I), 'Военный': assets(M), 'Предприниматель': assets(E), 'Смешанная': assets(X) }
  const sorted = Object.entries(vals).sort((a,b) => b[1]-a[1])
  return { vals, spread: sorted[0][1]/sorted[sorted.length-1][1],
           trades: I.trades + M.trades + E.trades + X.trades,
           sales: I.sales + E.sales + X.sales }
}

// ── Перебор ──
const CONFIGS = [
  { SB_DETAILS: 0, DEPOSIT_REQ: false, ENERGY_UPKEEP: 0, USE_AIR: false, name: 'базовая (сейчас)' },
  { SB_DETAILS: 1, DEPOSIT_REQ: false, ENERGY_UPKEEP: 0, USE_AIR: false, name: '+бизнес на 1 детали' },
  { SB_DETAILS: 2, DEPOSIT_REQ: false, ENERGY_UPKEEP: 0, USE_AIR: false, name: '+бизнес на 2 деталях' },
  { SB_DETAILS: 2, DEPOSIT_REQ: true,  ENERGY_UPKEEP: 0, USE_AIR: false, name: '+заводы на месторожд.' },
  { SB_DETAILS: 2, DEPOSIT_REQ: true,  ENERGY_UPKEEP: 1, USE_AIR: false, name: '+энергия в содержание' },
  { SB_DETAILS: 2, DEPOSIT_REQ: true,  ENERGY_UPKEEP: 1, USE_AIR: true,  name: '+ракеты и авиация' },
  { SB_DETAILS: 3, DEPOSIT_REQ: true,  ENERGY_UPKEEP: 1, USE_AIR: true,  name: 'жёсткая (3 детали)' },
]

console.log('═'.repeat(104))
console.log('ПОИСК ЛУЧШЕЙ КОНФИГУРАЦИИ (90 минут, 5 прогонов на вариант)')
console.log('═'.repeat(104))
console.log('\n  конфигурация                        разрыв   сделок   продажи   баланс')
console.log('  ' + '─'.repeat(88))

const results = []
for (const c of CONFIGS) {
  Object.assign(CFG, c)
  let spread = 0, trades = 0, sales = 0
  const RUNS = 5
  for (let i = 0; i < RUNS; i++) {
    const r = runOne(i)
    spread += r.spread; trades += r.trades; sales += r.sales
  }
  spread /= RUNS; trades /= RUNS; sales /= RUNS
  const mark = spread < 1.5 ? '✅ сбалансировано' : spread < 2.0 ? '⚠ приемлемо' : '❌ дисбаланс'
  console.log(`  ${c.name.padEnd(34)} ${spread.toFixed(2)}×   ${String(Math.round(trades)).padStart(5)}   $${String(Math.round(sales)).padStart(7)}   ${mark}`)
  results.push({ name: c.name, spread, trades, sales })
}

console.log('\n' + '═'.repeat(104))
console.log('ЛУЧШИЙ ВАРИАНТ')
console.log('═'.repeat(104))
const best = results.reduce((a, b) => a.spread < b.spread ? a : b)
console.log(`
  ${best.name}
  разрыв: ${best.spread.toFixed(2)}×   сделок: ${Math.round(best.trades)}   продажи: $${Math.round(best.sales)}

  Критерии: разрыв < 1.5× (баланс) И сделок > 20 (живая торговля)
`)
