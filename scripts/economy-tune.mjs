// УТОЧНЕНИЕ: поиск вокруг оптимума (бизнес на 2 деталях)
//
// Предыдущий поиск показал: 2 детали — лучший вариант (1.69×).
// Все дополнительные ограничения (месторождения, энергия, авиация)
// УХУДШАЮТ результат. Проверяем, можно ли улучшить дальше,
// меняя другие параметры.

const RES = ['bricks','steel','energy','details','bombs']
const TERR = { bricks: 20, steel: 10, energy: 15 }
const TAX_BASE = 25
const PRICE = { bricks: 3, steel: 8, energy: 4, details: 25, bombs: 40 }

const B = {
  small_business:  { money: 1500, bricks: 250, steel: 0,    energy: 0,   out: { money: 40 } },
  concrete_mine:   { money: 1800, bricks: 0,   steel: 400,  energy: 0,   out: { bricks: 70 } },
  steel_factory:   { money: 3000, bricks: 800, steel: 0,    energy: 400, out: { steel: 45 } },
  power_plant:     { money: 2500, bricks: 400, steel: 500,  energy: 0,   out: { energy: 50 } },
  factory:         { money: 2000, bricks: 400, steel: 0,    energy: 150, out: { details: 2 } },
  barracks:        { money: 2000, bricks: 300, steel: 200,  energy: 100, out: {} },
  strategic_factory:{money: 6000, bricks: 800, steel: 1000, energy: 500, out: {} },
}
const RECIPE = { soldier: { steel: 5, bricks: 2 }, tank: { steel: 120, bricks: 60, energy: 30 } }
const REQUIRES = { soldier: 'barracks', tank: 'strategic_factory' }
const UPKEEP = { soldier: 0.5, tank: 15 }

const CFG = { SB_DETAILS: 2, SB_INCOME: 40, FACTORY_RATE: 2 }

function mk() {
  return { money: 15000, reserve: 0,
    res: { bricks: 800, steel: 600, energy: 0, details: 0, bombs: 0 },
    terr: 1, terrList: [{ deposit: 'steel' }], buildings: {}, units: { soldier: 0, tank: 0 },
    created: 0, destroyed: 0, collected: 0, prod: {}, cons: {}, trades: 0, sales: 0 }
}
const stab = (p) => Math.min(100, 25 * (Object.values(p.buildings).reduce((a,b)=>a+b,0) / Math.max(1,p.terr)))
const nOf = (p, id) => p.buildings[id] || 0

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
      else {
        const rate = (id === 'factory') ? CFG.FACTORY_RATE : v
        p.res[k] += rate * n; p.prod[k] = (p.prod[k]||0) + rate * n
      }
    }
  }
  const sb = nOf(p, 'small_business')
  if (sb > 0 && CFG.SB_DETAILS > 0) {
    const need = sb * CFG.SB_DETAILS
    const use = Math.min(need, p.res.details || 0)
    p.res.details -= use; p.cons.details = (p.cons.details||0) + use
    p.reserve -= Math.round(sb * CFG.SB_INCOME * (1 - use / need))
  } else if (sb > 0) {
    p.reserve += 0  // без деталей доход уже добавлен выше
  }
  const up = p.units.soldier*UPKEEP.soldier + p.units.tank*UPKEEP.tank
  p.destroyed += Math.min(up, p.money); p.money -= up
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
  p.terrList.push({ deposit: Math.random() < 0.35 ? ['bricks','steel','energy'][Math.floor(Math.random()*3)] : null })
  return true
}
function trade(buyer, seller, res, qty) {
  const cost = qty * PRICE[res]
  if (buyer.money < cost || (seller.res[res]||0) < qty) return 0
  const fee = cost * 0.02
  buyer.money -= cost; seller.money += cost - fee; seller.sales += cost - fee
  buyer.res[res] += qty; seller.res[res] -= qty
  buyer.trades++; seller.trades++
  return qty
}
const assets = (p) => {
  const rv = RES.reduce((s,k) => s + (p.res[k]||0) * PRICE[k], 0)
  const bv = Object.entries(p.buildings).reduce((s,[id,n]) => s + B[id].money * n, 0)
  return p.money + rv + bv + p.terr * 5000
}

function runOne() {
  const I = mk(), M = mk(), E = mk(), X = mk()
  for (let t = 1; t <= 90; t++) {
    for (const p of [I, M, E, X]) { tick(p); collectIfNeeded(p) }

    if (!nOf(I,'power_plant') && canBuild(I,'power_plant')) build(I,'power_plant')
    else if (canBuild(I,'concrete_mine')) build(I,'concrete_mine')
    else if (canBuild(I,'steel_factory')) build(I,'steel_factory')
    else if (canBuild(I,'factory')) build(I,'factory')
    else if (Object.values(I.buildings).reduce((a,b)=>a+b,0) >= I.terr*6) expand(I)

    if (!nOf(M,'power_plant') && canBuild(M,'power_plant')) build(M,'power_plant')
    else if (!nOf(M,'factory') && canBuild(M,'factory')) build(M,'factory')
    else if (nOf(M,'barracks') < 2 && canBuild(M,'barracks')) build(M,'barracks')
    else if (canBuild(M,'steel_factory')) build(M,'steel_factory')
    else if (canBuild(M,'strategic_factory')) build(M,'strategic_factory')
    else if (!recruit(M,'soldier')) recruit(M,'tank')

    if (canBuild(E,'small_business')) build(E,'small_business')
    else if (canBuild(E,'concrete_mine')) build(E,'concrete_mine')
    else if (canBuild(E,'factory')) build(E,'factory')
    else if (Object.values(E.buildings).reduce((a,b)=>a+b,0) >= E.terr*6) expand(E)

    if (!nOf(X,'power_plant') && canBuild(X,'power_plant')) build(X,'power_plant')
    else if (nOf(X,'small_business') < 2 && canBuild(X,'small_business')) build(X,'small_business')
    else if (canBuild(X,'concrete_mine')) build(X,'concrete_mine')
    else if (canBuild(X,'factory')) build(X,'factory')
    else if (canBuild(X,'barracks')) build(X,'barracks')
    else if (!recruit(X,'soldier')) recruit(X,'tank')
    else if (Object.values(X.buildings).reduce((a,b)=>a+b,0) >= X.terr*6) expand(X)

    // Торговля: предприниматель и смешанная покупают детали
    const needE = nOf(E,'small_business') * CFG.SB_DETAILS * 8
    if ((E.res.details||0) < needE && (I.res.details||0) > 20) trade(E, I, 'details', 20)
    const needX = nOf(X,'small_business') * CFG.SB_DETAILS * 8
    if ((X.res.details||0) < needX && (I.res.details||0) > 20) trade(X, I, 'details', 20)
    if (M.res.steel < 120 && I.res.steel > 200) trade(M, I, 'steel', 120)
    if ((M.res.details||0) < 20 && (I.res.details||0) > 20) trade(M, I, 'details', 20)
  }
  const vals = { 'Пром': assets(I), 'Воен': assets(M), 'Предпр': assets(E), 'Смеш': assets(X) }
  const s = Object.entries(vals).sort((a,b) => b[1]-a[1])
  return { spread: s[0][1]/s[s.length-1][1], trades: I.trades+M.trades+E.trades+X.trades, sales: I.sales, vals }
}

// ── Уточняющий поиск ──
const CASES = [
  { SB_DETAILS: 2, FACTORY_RATE: 2,  name: '2 детали, завод 2/мин' },
  { SB_DETAILS: 2, FACTORY_RATE: 3,  name: '2 детали, завод 3/мин' },
  { SB_DETAILS: 2, FACTORY_RATE: 4,  name: '2 детали, завод 4/мин' },
  { SB_DETAILS: 3, FACTORY_RATE: 4,  name: '3 детали, завод 4/мин' },
  { SB_DETAILS: 3, FACTORY_RATE: 5,  name: '3 детали, завод 5/мин' },
  { SB_DETAILS: 4, FACTORY_RATE: 6,  name: '4 детали, завод 6/мин' },
  { SB_DETAILS: 5, FACTORY_RATE: 8,  name: '5 деталей, завод 8/мин' },
]

console.log('═'.repeat(96))
console.log('УТОЧНЕНИЕ: баланс спроса и предложения деталей')
console.log('═'.repeat(96))
console.log('\n  конфигурация                    разрыв   сделок   продажи пром.   баланс')
console.log('  ' + '─'.repeat(82))

const out = []
for (const c of CASES) {
  Object.assign(CFG, c)
  let spread = 0, trades = 0, sales = 0
  const N = 8
  for (let i = 0; i < N; i++) { const r = runOne(); spread += r.spread; trades += r.trades; sales += r.sales }
  spread /= N; trades /= N; sales /= N
  const mark = spread < 1.4 ? '✅ отлично' : spread < 1.7 ? '✅ хорошо' : spread < 2.2 ? '⚠ приемлемо' : '❌ дисбаланс'
  console.log(`  ${c.name.padEnd(30)} ${spread.toFixed(2)}×   ${String(Math.round(trades)).padStart(5)}   $${String(Math.round(sales)).padStart(8)}   ${mark}`)
  out.push({ name: c.name, spread, trades, sales })
}

const best = out.reduce((a,b) => a.spread < b.spread ? a : b)
console.log('\n' + '═'.repeat(96))
console.log(`ЛУЧШЕЕ: ${best.name}  →  разрыв ${best.spread.toFixed(2)}×, ${Math.round(best.trades)} сделок, продажи $${Math.round(best.sales)}`)
console.log('═'.repeat(96))
