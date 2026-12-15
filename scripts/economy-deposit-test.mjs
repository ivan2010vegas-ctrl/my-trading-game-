// РЕШАЮЩАЯ ПРОВЕРКА: делает ли торговлю привязка заводов к месторождениям?
//
// Проблема: предприниматель сам строит concrete_mine и производит бетон.
// Поэтому ему не нужен промышленник — торговли нет.
//
// Гипотеза: если concrete_mine можно построить ТОЛЬКО на месторождении
// бетона, предприниматель окажется зависим от того, у кого это
// месторождение есть. Появится настоящая торговля.
//
// Сравниваем: A (заводы везде) против B (заводы на месторождениях).

const RES = ['bricks','steel','energy','details','bombs']
const TERR = { bricks: 20, steel: 10, energy: 15 }
const TAX_BASE = 25
const SB_BRICKS = 3
// ГИПОТЕЗА: если предприятие требует ДЕТАЛИ (редкий ресурс, который
// производит только factory), предприниматель станет зависим
// от промышленника. Проверяем: 0 = бетон, 1 = детали.
let SB_USES_DETAILS = 0
const SB_DETAILS = 1        // деталей на предприятие за тик
const DEPOSIT_SHARE = 0.35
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
// Какой ресурс нужен заводу (в режиме B)
const NEEDS_DEPOSIT = { concrete_mine: 'bricks', steel_factory: 'steel', power_plant: 'energy' }

const RECIPE = { soldier: { steel: 5, bricks: 2 }, tank: { steel: 120, bricks: 60, energy: 30 } }
const REQUIRES = { soldier: 'barracks', tank: 'strategic_factory' }
const UPKEEP = { soldier: 0.5, tank: 15 }

function mk() {
  const dep = ['bricks','steel','energy'][Math.floor(Math.random()*3)]
  return { money: 15000, reserve: 0,
    res: { bricks: 800, steel: 600, energy: 0, details: 0, bombs: 0 },
    terr: 1, terrList: [{ deposit: dep }], buildings: {}, units: { soldier: 0, tank: 0 },
    created: 0, destroyed: 0, collected: 0,
    prod: {}, cons: {}, trades: 0, moneyFromSales: 0, moneyOnBuys: 0 }
}

const stab = (p) => Math.min(100, 25 * (Object.values(p.buildings).reduce((a,b)=>a+b,0) / Math.max(1,p.terr)))
const nOf = (p, id) => p.buildings[id] || 0
const hasDeposit = (p, kind) => p.terrList.some(t => t.deposit === kind)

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
  const sb = nOf(p, 'small_business')
  if (sb > 0) {
    if (SB_USES_DETAILS) {
      const need = sb * SB_DETAILS
      const use = Math.min(need, p.res.details || 0)
      p.res.details = (p.res.details || 0) - use; p.cons.details = (p.cons.details||0) + use
      p.reserve -= Math.round(sb * 40 * (1 - (need > 0 ? use/need : 1)))
    } else {
      const need = sb * SB_BRICKS
      const use = Math.min(need, p.res.bricks)
      p.res.bricks -= use; p.cons.bricks = (p.cons.bricks||0) + use
      p.reserve -= Math.round(sb * 40 * (1 - (need > 0 ? use/need : 1)))
    }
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
function canBuild(p, id, mode) {
  const b = B[id]
  if (Object.values(p.buildings).reduce((a,c)=>a+c,0) >= p.terr*6) return false
  if (mode === 'B' && NEEDS_DEPOSIT[id] && !hasDeposit(p, NEEDS_DEPOSIT[id])) return false
  return p.money >= b.money && p.res.bricks >= b.bricks &&
         p.res.steel >= b.steel && p.res.energy >= b.energy
}
function build(p, id, mode) {
  if (!canBuild(p, id, mode)) return false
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
  p.terrList.push({ deposit: Math.random() < DEPOSIT_SHARE
    ? ['bricks','steel','energy'][Math.floor(Math.random()*3)] : null })
  return true
}
/** Торговля: покупатель берёт ресурс у продавца по цене, комиссия 2% сгорает */
function trade(buyer, seller, res, qty) {
  const cost = qty * PRICE[res]
  if (buyer.money < cost || (seller.res[res]||0) < qty) return 0
  const fee = cost * 0.02
  buyer.money -= cost; buyer.moneyOnBuys += cost
  seller.money += cost - fee; seller.moneyFromSales += cost - fee
  buyer.res[res] += qty; seller.res[res] -= qty
  buyer.trades++; seller.trades++
  return qty
}

// ── Запуск ──
function run(mode) {
  const I = mk(), M = mk(), E = mk()   // Промышленник, Военный, Предприниматель
  for (let t = 1; t <= 90; t++) {
    for (const p of [I, M, E]) { tick(p); collectIfNeeded(p) }

    // Промышленник
    if (!nOf(I,'power_plant') && canBuild(I,'power_plant',mode)) build(I,'power_plant',mode)
    else if (canBuild(I,'concrete_mine',mode)) build(I,'concrete_mine',mode)
    else if (canBuild(I,'steel_factory',mode)) build(I,'steel_factory',mode)
    else if (canBuild(I,'factory',mode)) build(I,'factory',mode)
    else if (Object.values(I.buildings).reduce((a,b)=>a+b,0) >= I.terr*6) expand(I)

    // Военный
    if (!nOf(M,'power_plant') && canBuild(M,'power_plant',mode)) build(M,'power_plant',mode)
    else if (nOf(M,'barracks') < 2 && canBuild(M,'barracks',mode)) build(M,'barracks',mode)
    else if (canBuild(M,'steel_factory',mode)) build(M,'steel_factory',mode)
    else if (canBuild(M,'strategic_factory',mode)) build(M,'strategic_factory',mode)
    else if (!recruit(M,'soldier')) recruit(M,'tank')

    // Предприниматель
    if (canBuild(E,'small_business',mode)) build(E,'small_business',mode)
    else if (canBuild(E,'concrete_mine',mode)) build(E,'concrete_mine',mode)
    else if (Object.values(E.buildings).reduce((a,b)=>a+b,0) >= E.terr*6) expand(E)

    // ── ТОРГОВЛЯ ──
    // Военный покупает сталь, если не хватает на танк
    if (M.res.steel < 120 && I.res.steel > 200) trade(M, I, 'steel', 120)
    // Предприниматель покупает то, что нужно предприятиям
    if (SB_USES_DETAILS) {
      if ((E.res.details||0) < 30 && (I.res.details||0) > 30) trade(E, I, 'details', 30)
    } else {
      const sbNeed = nOf(E,'small_business') * SB_BRICKS * 10
      if (E.res.bricks < sbNeed && I.res.bricks > 500) trade(E, I, 'bricks', 500)
    }
    // Предприниматель, если сам производит бетон — продаёт излишки
    if (E.res.bricks > 3000 && I.res.bricks < 500) trade(I, E, 'bricks', 1000)
  }
  const assets = (p) => {
    const rv = RES.reduce((s,k) => s + (p.res[k]||0) * PRICE[k], 0)
    const bv = Object.entries(p.buildings).reduce((s,[id,n]) => s + B[id].money * n, 0)
    return p.money + rv + bv + p.terr * 5000
  }
  return { I: assets(I), M: assets(M), E: assets(E),
           Idata: I, Mdata: M, Edata: E }
}

const CASES = [
  { mode: 'A', details: 0, label: 'A. Бизнес на бетоне, заводы везде (сейчас)' },
  { mode: 'B', details: 0, label: 'B. Бизнес на бетоне, заводы на месторождениях' },
  { mode: 'A', details: 1, label: 'C. БИЗНЕС НА ДЕТАЛЯХ, заводы везде' },
  { mode: 'B', details: 1, label: 'D. БИЗНЕС НА ДЕТАЛЯХ, заводы на месторождениях' },
]

const summary = []
for (const c of CASES) {
  SB_USES_DETAILS = c.details
  const r = run(c.mode)
  console.log(`\n${'█'.repeat(3)} ${c.label}`)
  console.log(`    Промышленник    $${String(Math.round(r.I)).padStart(8)}`)
  console.log(`    Военный         $${String(Math.round(r.M)).padStart(8)}`)
  console.log(`    Предприниматель $${String(Math.round(r.E)).padStart(8)}`)
  const arr = [['Промышленник',r.I],['Военный',r.M],['Предприниматель',r.E]].sort((a,b)=>b[1]-a[1])
  const spread = arr[0][1]/arr[2][1]
  console.log(`    разрыв: ${spread.toFixed(2)}×`)
  console.log(`    сделок: пром ${r.Idata.trades}, воен ${r.Mdata.trades}, предпр ${r.Edata.trades}`)
  console.log(`    промышленник заработал на продажах: $${Math.round(r.Idata.moneyFromSales)}`)
  summary.push({ label: c.label, spread, trades: r.Idata.trades + r.Mdata.trades + r.Edata.trades,
                 sales: r.Idata.moneyFromSales })
}

console.log('\n' + '═'.repeat(80))
console.log('СВОДКА')
console.log('═'.repeat(80))
console.log('\n  вариант                                        разрыв   сделок   продажи пром.')
console.log('  ' + '─'.repeat(76))
for (const s of summary) {
  console.log(`  ${s.label.padEnd(46)} ${s.spread.toFixed(2)}×   ${String(s.trades).padStart(4)}    $${Math.round(s.sales)}`)
}

console.log(`
${'═'.repeat(80)}
ВЫВОД
${'═'.repeat(80)}

Если в режиме B торговля вырастет, а разрыв сократится —
значит, привязка заводов к месторождениям создаёт зависимость
и является правильным решением.

Если торговля останется нулевой — значит, предпринимателю
не нужен промышленник, и причина глубже.
`)
