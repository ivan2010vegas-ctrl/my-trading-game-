// ТОРГОВЛЯ МЕЖДУ ИГРОКАМИ + ВОЕННЫЕ РЕЦЕПТЫ
//
// Главная гипотеза: промышленник жизнеспособен ТОЛЬКО если военный
// покупает у него ресурсы. Проверяем это численно.
//
// Три игрока играют ОДНОВРЕМЕННО и торгуют:
//   A. Промышленник — производит, продаёт излишки
//   B. Военный      — покупает ресурсы на вооружение, захватывает
//   C. Предприниматель — малый бизнес, деньги
//
// Торговля = ПЕРЕМЕЩЕНИЕ денег (не создание!). Комиссия 2% сгорает.

const PRICE = { bricks: 3, steel: 8, energy: 4, details: 25, bombs: 40 }
const FEE = 0.02

const RECIPE = {
  soldier: { details: 2 },
  tank:    { steel: 40, details: 20, energy: 10 },
  rocket:  { steel: 30, details: 25, bombs: 5 },
  plane:   { steel: 35, details: 30, energy: 20 },
}
const UPKEEP = { soldier: 0.5, tank: 15, rocket: 40, plane: 25 }

const B = {
  small_business: { money: 1500, bricks: 250, steel: 0,    energy: 0,   out: { tax: 40 } },
  concrete_mine:  { money: 1800, bricks: 0,   steel: 400,  energy: 0,   out: { bricks: 70 } },
  steel_factory:  { money: 3000, bricks: 800, steel: 0,    energy: 400, out: { steel: 45 } },
  power_plant:    { money: 2500, bricks: 400, steel: 500,  energy: 0,   out: { energy: 50 } },
  solar_plant:    { money: 2500, bricks: 0,   steel: 0,    energy: 0,   out: { energy: 80 } },
  factory:        { money: 2000, bricks: 400, steel: 0,    energy: 150, out: { details: 2 } },
  military_factory:{money: 3500, bricks: 0,   steel: 600,  energy: 250, out: { bombs: 2 } },
  barracks:       { money: 2000, bricks: 300, steel: 200,  energy: 100, out: { soldiers: 1.5 } },
  strategic_factory:{money: 6000,bricks: 800, steel: 1000, energy: 500, out: { tanks: 0.4 } },
}
const TERR = { bricks: 40, steel: 20, energy: 30, tax: 25 }
const START = { money: 15000, bricks: 800, steel: 600, energy: 0, details: 0, bombs: 0 }

function mk(name) {
  return { name, money: START.money, res: { ...START, details: 0, bombs: 0 },
           terr: 1, buildings: {}, units: { soldier: 0, tank: 0, rocket: 0, plane: 0 },
           created: 0, destroyed: 0, taxReserve: 0, sold: 0, bought: 0, fees: 0 }
}

const stab = (p) => Math.min(100, 25 * (Object.values(p.buildings).reduce((a,b)=>a+b,0) / Math.max(1,p.terr)))

function tick(p) {
  const m = stab(p) >= 100 ? 1.5 : stab(p) >= 50 ? 1.0 : 0.5
  p.res.bricks += Math.round(TERR.bricks * m) * p.terr
  p.res.steel  += Math.round(TERR.steel  * m) * p.terr
  p.res.energy += Math.round(TERR.energy * m) * p.terr
  p.taxReserve += Math.round(TERR.tax    * m) * p.terr
  for (const [id, n] of Object.entries(p.buildings)) {
    for (const [k, v] of Object.entries(B[id].out)) {
      if (k === 'tax') p.taxReserve += v * n
      else if (k in p.res) p.res[k] += v * n
      else {
        // Имена в зданиях во множественном числе ('soldiers'),
        // а юниты — в единственном ('soldier'). Раньше это давало NaN.
        const unitKey = k.endsWith('s') ? k.slice(0, -1) : k
        p.units[unitKey] = (p.units[unitKey] || 0) + v * n
      }
    }
  }
  const up = p.units.soldier*UPKEEP.soldier + p.units.tank*UPKEEP.tank +
             p.units.rocket*UPKEEP.rocket + p.units.plane*UPKEEP.plane
  p.destroyed += Math.min(up, p.money)
  p.money -= up
  if (p.money < 0) { p.money = 0; for (const k of Object.keys(p.units)) p.units[k] = Math.floor(p.units[k]*0.75) }
}

const canBuild = (p, id) => {
  const b = B[id]
  const total = Object.values(p.buildings).reduce((a,c)=>a+c,0)
  return total < p.terr*6 && p.money >= b.money && p.res.bricks >= b.bricks &&
         p.res.steel >= b.steel && p.res.energy >= b.energy
}
function build(p, id) {
  if (!canBuild(p, id)) return false
  const b = B[id]
  p.money -= b.money; p.destroyed += b.money
  p.res.bricks -= b.bricks; p.res.steel -= b.steel; p.res.energy -= b.energy
  p.buildings[id] = (p.buildings[id]||0)+1
  return true
}
const collect = (p) => { if (p.taxReserve>0){ p.money+=p.taxReserve; p.created+=p.taxReserve; p.taxReserve=0 } }

/** Покупка ресурса у другого игрока. Деньги ПЕРЕХОДЯТ, не создаются. */
function trade(buyer, seller, res, qty) {
  const cost = qty * PRICE[res]
  if (buyer.money < cost) return 0
  if ((seller.res[res]||0) < qty) return 0
  const fee = cost * FEE
  buyer.money -= cost; buyer.bought += qty
  seller.money += cost - fee; seller.sold += qty; seller.fees += fee
  buyer.res[res] += qty; seller.res[res] -= qty
  return qty
}

function recruit(p, unit) {
  const r = RECIPE[unit]
  for (const [k,v] of Object.entries(r)) if ((p.res[k]||0) < v) return false
  for (const [k,v] of Object.entries(r)) p.res[k] -= v
  p.units[unit] += 1
  return true
}

function assets(p) {
  const rv = Object.entries(p.res).reduce((s,[k,v]) => s + v*(PRICE[k]||0), 0)
  const bv = Object.entries(p.buildings).reduce((s,[id,n]) => s + B[id].money*n, 0)
  return { cash: p.money, resValue: rv, buildValue: bv, total: p.money + rv + bv + p.terr*5000 }
}

// ── Симуляция трёх игроков с торговлей ──
const A = mk('Промышленник')
const Bp = mk('Военный')
const C = mk('Предприниматель')
const players = [A, Bp, C]

console.log('═'.repeat(110))
console.log('ТРИ ИГРОКА С ТОРГОВЛЕЙ — 90 МИНУТ')
console.log('═'.repeat(110))

for (let t = 1; t <= 90; t++) {
  for (const p of players) { tick(p); collect(p) }

  // A. Промышленник: заводы
  if (!A.buildings.power_plant && canBuild(A,'power_plant')) build(A,'power_plant')
  else if (canBuild(A,'concrete_mine')) build(A,'concrete_mine')
  else if (canBuild(A,'steel_factory')) build(A,'steel_factory')
  else if (canBuild(A,'factory')) build(A,'factory')
  else if (Object.values(A.buildings).reduce((a,b)=>a+b,0) >= A.terr*6 && A.money>=500) { A.money-=500;A.destroyed+=500;A.terr++ }

  // B. Военный: электростанция → казармы → заводы
  if (!Bp.buildings.power_plant && canBuild(Bp,'power_plant')) build(Bp,'power_plant')
  else if ((Bp.buildings.barracks||0)<2 && canBuild(Bp,'barracks')) build(Bp,'barracks')
  else if (canBuild(Bp,'factory')) build(Bp,'factory')
  else if (canBuild(Bp,'military_factory')) build(Bp,'military_factory')

  // B покупает недостающее у A
  if ((Bp.res.details||0) < 2)   trade(Bp, A, 'details', 20)
  if ((Bp.res.steel||0) < 60)    trade(Bp, A, 'steel', 60)
  if ((Bp.res.energy||0) < 40)   trade(Bp, A, 'energy', 40)

  // B набирает солдат и захватывает
  if (recruit(Bp,'soldier') && Bp.units.soldier >= 20 && Bp.money >= 800) {
    Bp.money -= 800; Bp.destroyed += 800; Bp.units.soldier -= 3; Bp.terr++
  }

  // C. Предприниматель: малый бизнес
  if (canBuild(C,'small_business')) build(C,'small_business')
  else if (Object.values(C.buildings).reduce((a,b)=>a+b,0) >= C.terr*6 && C.money>=500) { C.money-=500;C.destroyed+=500;C.terr++ }
  // C покупает ресурсы у A для стройки, если не хватает
  if (C.res.bricks < 300) trade(C, A, 'bricks', 200)

  if ([30,60,90].includes(t)) {
    console.log(`\n── ${t} минут ──`)
    for (const p of players) {
      const a = assets(p)
      const bld = Object.values(p.buildings).reduce((x,y)=>x+y,0)
      const un = Math.floor(Object.values(p.units).reduce((x,y)=>x+y,0))
      console.log(`  ${p.name.padEnd(16)} деньги $${String(Math.round(a.cash)).padStart(7)} | ресурсы $${String(Math.round(a.resValue)).padStart(7)} | здания $${String(Math.round(a.buildValue)).padStart(6)} | АКТИВЫ $${String(Math.round(a.total)).padStart(8)} | терр ${String(p.terr).padStart(2)} зд ${String(bld).padStart(2)} юнитов ${String(un).padStart(3)} | продал ${Math.round(p.sold)} купил ${Math.round(p.bought)}`)
    }
  }
}

console.log('\n' + '═'.repeat(110))
console.log('ИТОГ')
console.log('═'.repeat(110))
for (const p of players) {
  const a = assets(p)
  const flow = p.created - p.destroyed
  const total = String(Math.round(a.total)).padStart(8)
  const fl = (flow >= 0 ? '+' : '') + '$' + String(Math.round(flow)).padStart(7)
  console.log(`  ${p.name.padEnd(16)} АКТИВЫ $${total} | поток ${fl} | продал ${Math.round(p.sold)} ед. | купил ${Math.round(p.bought)} ед. | комиссий $${Math.round(p.fees)}`)
}
console.log(`
ЛЕГЕНДА: «продал/купил» — единицы ресурсов. Комиссия 2% сгорает.
Торговля ПЕРЕМЕЩАЕТ деньги, не создаёт их.
`)
