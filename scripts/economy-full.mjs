// ИТОГОВАЯ СИМУЛЯЦИЯ: V4 (бизнес потребляет ресурсы) + военные рецепты
//
// Что учтено:
//   • РУЧНОЙ сбор налогов (как в игре) — ограничение ликвидности
//   • Ресурсы считаются ПО ОТДЕЛЬНОСТИ, а не одной массой
//   • V4: малый бизнес требует 3 🧱/мин за предприятие
//   • Военные рецепты: юниты требуют ресурсы, казарма НЕ производит автоматически
//   • 4 стратегии, горизонты 30/60/90
//   • Активы = деньги + ресурсы + здания + территории

// ── Ресурсы ──
const RES = ['bricks', 'steel', 'energy', 'details', 'bombs']

// ── Здания ──
const B = {
  small_business:  { money: 1500, bricks: 250, steel: 0,    energy: 0,   out: { money: 40 } },
  concrete_mine:   { money: 1800, bricks: 0,   steel: 400,  energy: 0,   out: { bricks: 70 } },
  logging_camp:    { money: 2500, bricks: 0,   steel: 0,    energy: 0,   out: { bricks: 50 } },
  steel_factory:   { money: 3000, bricks: 800, steel: 0,    energy: 400, out: { steel: 45 } },
  power_plant:     { money: 2500, bricks: 400, steel: 500,  energy: 0,   out: { energy: 50 } },
  solar_plant:     { money: 2500, bricks: 0,   steel: 0,    energy: 0,   out: { energy: 80 } },
  factory:         { money: 2000, bricks: 400, steel: 0,    energy: 150, out: { details: 2 } },
  military_factory:{ money: 3500, bricks: 0,   steel: 600,  energy: 250, out: { bombs: 2 } },
  barracks:        { money: 2000, bricks: 300, steel: 200,  energy: 100, out: {} },
  strategic_factory:{money: 6000, bricks: 800, steel: 1000, energy: 500, out: {} },
}

// ── Производство с территории (по отдельности!) ──
const TERR = { bricks: 20, steel: 10, energy: 15 }
const TAX_BASE = 25
const POP_GAIN = 0.05

// ── V4: предприятие потребляет бетон ──
const SB_BRICKS_PER_TICK = 3

// ── Военные рецепты (вариант из задания) ──
const RECIPE = {
  soldier: { steel: 5,   bricks: 2 },
  tank:    { steel: 120, bricks: 60, energy: 30 },
  rocket:  { steel: 90,  details: 20, bombs: 10 },
  plane:   { steel: 100, energy: 40 },
}
const REQUIRES = { soldier: 'barracks', tank: 'strategic_factory' }
const UPKEEP = { soldier: 0.5, tank: 15 }

const PRICE = { bricks: 3, steel: 8, energy: 4, details: 25, bombs: 40 }
const START = { money: 15000, bricks: 800, steel: 600, energy: 0, details: 0, bombs: 0 }

function mk(name) {
  return {
    name, money: 15000, reserve: 0,
    res: { bricks: 800, steel: 600, energy: 0, details: 0, bombs: 0 },
    terr: 1, buildings: {}, units: { soldier: 0, tank: 0 },
    pop: 10, created: 0, destroyed: 0, collected: 0,
    // по каждому ресурсу отдельно
    prod: { bricks: 0, steel: 0, energy: 0, details: 0, bombs: 0 },
    cons: { bricks: 0, steel: 0, energy: 0, details: 0, bombs: 0 },
    unmet: { bricks: 0, steel: 0, energy: 0, details: 0, bombs: 0 },
  }
}

const stab = (p) => Math.min(100, 25 * (Object.values(p.buildings).reduce((a,b)=>a+b,0) / Math.max(1,p.terr)))
const nOf = (p, id) => p.buildings[id] || 0

function tick(p) {
  const m = stab(p) >= 100 ? 1.5 : stab(p) >= 50 ? 1.0 : 0.5

  // Территория — каждый ресурс отдельно
  for (const k of ['bricks','steel','energy']) {
    const v = Math.round(TERR[k] * m) * p.terr
    p.res[k] += v; p.prod[k] += v
  }
  p.reserve += Math.round(TAX_BASE * m) * p.terr
  if (stab(p) >= 50) p.pop += POP_GAIN * p.terr

  // Здания
  for (const [id, n] of Object.entries(p.buildings)) {
    for (const [k, v] of Object.entries(B[id].out)) {
      if (k === 'money') { p.reserve += v * n }
      else { p.res[k] += v * n; p.prod[k] += v * n }
    }
  }

  // V4: предприятия потребляют бетон
  const sb = nOf(p, 'small_business')
  if (sb > 0) {
    const need = sb * SB_BRICKS_PER_TICK
    const use = Math.min(need, p.res.bricks)
    p.res.bricks -= use; p.cons.bricks += use
    // Без снабжения доход падает
    const supplied = need > 0 ? use / need : 1
    p.reserve -= Math.round(sb * 40 * (1 - supplied))
  }

  // Содержание армии
  const up = p.units.soldier*UPKEEP.soldier + p.units.tank*UPKEEP.tank
  p.destroyed += Math.min(up, p.money)
  p.money -= up
  if (p.money < 0) { p.money = 0; for (const k of Object.keys(p.units)) p.units[k] = Math.floor(p.units[k]*0.75) }
}

/** Ручной сбор налогов */
function collectIfNeeded(p, need = 1500) {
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
  for (const k of ['bricks','steel','energy']) { p.res[k] -= b[k]; p.cons[k] += b[k] }
  p.buildings[id] = nOf(p, id) + 1
  return true
}
function recruit(p, unit) {
  const bld = REQUIRES[unit]
  if (bld && nOf(p, bld) === 0) return false
  const r = RECIPE[unit]
  for (const [k, v] of Object.entries(r)) {
    if (p.res[k] < v) { p.unmet[k] += v; return false }
  }
  for (const [k, v] of Object.entries(r)) { p.res[k] -= v; p.cons[k] += v }
  p.units[unit]++
  return true
}
function expand(p) {
  if (p.money < 500) return false
  p.money -= 500; p.destroyed += 500; p.terr++
  return true
}
const assets = (p) => {
  const rv = RES.reduce((s,k) => s + p.res[k] * PRICE[k], 0)
  const bv = Object.entries(p.buildings).reduce((s,[id,n]) => s + B[id].money * n, 0)
  return { cash: p.money, resValue: rv, buildValue: bv, total: p.money + rv + bv + p.terr*5000 }
}

// ── Стратегии ──
const STRAT = {
  'ПРОМЫШЛЕННИК': (p) => {
    collectIfNeeded(p, 2000)
    if (!nOf(p,'power_plant') && canBuild(p,'power_plant')) return build(p,'power_plant')
    if (canBuild(p,'concrete_mine')) return build(p,'concrete_mine')
    if (canBuild(p,'steel_factory')) return build(p,'steel_factory')
    if (canBuild(p,'factory')) return build(p,'factory')
    if (Object.values(p.buildings).reduce((a,b)=>a+b,0) >= p.terr*6) return expand(p)
  },
  'ВОЕННЫЙ': (p) => {
    collectIfNeeded(p, 2000)
    if (!nOf(p,'power_plant') && canBuild(p,'power_plant')) return build(p,'power_plant')
    if (!nOf(p,'factory') && canBuild(p,'factory')) return build(p,'factory')
    if (nOf(p,'barracks') < 2 && canBuild(p,'barracks')) return build(p,'barracks')
    if (canBuild(p,'steel_factory')) return build(p,'steel_factory')
    if (canBuild(p,'strategic_factory')) return build(p,'strategic_factory')
    if (recruit(p,'soldier')) return
    if (recruit(p,'tank')) return
    if (p.units.soldier >= 20 && p.money >= 800) { p.money -= 800; p.destroyed += 800; p.units.soldier -= 3; p.terr++ }
  },
  'ПРЕДПРИНИМАТЕЛЬ': (p) => {
    collectIfNeeded(p, 2000)
    if (canBuild(p,'small_business')) return build(p,'small_business')
    if (canBuild(p,'concrete_mine')) return build(p,'concrete_mine')  // бетон для бизнеса
    if (Object.values(p.buildings).reduce((a,b)=>a+b,0) >= p.terr*6) return expand(p)
  },
  'СМЕШАННАЯ': (p) => {
    collectIfNeeded(p, 2000)
    if (!nOf(p,'power_plant') && canBuild(p,'power_plant')) return build(p,'power_plant')
    if (nOf(p,'small_business') < 3 && canBuild(p,'small_business')) return build(p,'small_business')
    if (canBuild(p,'concrete_mine')) return build(p,'concrete_mine')
    if (canBuild(p,'factory')) return build(p,'factory')
    if (canBuild(p,'barracks')) return build(p,'barracks')
    if (recruit(p,'soldier')) return
    if (Object.values(p.buildings).reduce((a,b)=>a+b,0) >= p.terr*6) return expand(p)
  },
}

// ── Запуск ──
console.log('═'.repeat(112))
console.log('V4 (бизнес требует бетон) + ВОЕННЫЕ РЕЦЕПТЫ — 4 СТРАТЕГИИ')
console.log('═'.repeat(112))

const results = {}
for (const [name, fn] of Object.entries(STRAT)) {
  const p = mk(name)
  const marks = []
  for (let t = 1; t <= 90; t++) {
    tick(p); fn(p)
    if ([30,60,90].includes(t)) {
      const a = assets(p)
      marks.push({ t, ...a, terr: p.terr, bld: Object.values(p.buildings).reduce((x,y)=>x+y,0),
                   units: p.units.soldier + p.units.tank })
    }
  }
  results[name] = { p, marks }
  console.log(`\n██ ${name}`)
  for (const m of marks) {
    console.log(`  ${String(m.t).padStart(2)} мин: деньги $${String(Math.round(m.cash)).padStart(6)} | ресурсы $${String(Math.round(m.resValue)).padStart(7)} | здания $${String(Math.round(m.buildValue)).padStart(6)} | АКТИВЫ $${String(Math.round(m.total)).padStart(8)} | терр ${String(m.terr).padStart(2)} зд ${String(m.bld).padStart(2)} юнитов ${String(m.units).padStart(3)}`)
  }
  const a = assets(p)
  const liq = a.total > 0 ? (a.cash / a.total * 100) : 0
  console.log(`  ликвидность: ${liq.toFixed(1)}% | сборов налогов: ${p.collected} | поток ${p.created-p.destroyed>=0?'+':''}$${Math.round(p.created-p.destroyed)}`)
}

// ── Разбивка по ресурсам ──
console.log('\n' + '═'.repeat(112))
console.log('БАЛАНС ПО КАЖДОМУ РЕСУРСУ ОТДЕЛЬНО (90 минут)')
console.log('═'.repeat(112))
for (const [name, { p }] of Object.entries(results)) {
  console.log(`\n██ ${name}`)
  console.log('   ресурс    произведено   потреблено   остаток   дефицит(не хватило)')
  console.log('   ' + '─'.repeat(66))
  for (const k of RES) {
    const pr = Math.round(p.prod[k]), co = Math.round(p.cons[k]), left = Math.round(p.res[k])
    const un = Math.round(p.unmet[k])
    console.log(`   ${k.padEnd(10)} ${String(pr).padStart(10)}   ${String(co).padStart(10)}   ${String(left).padStart(8)}   ${un > 0 ? '⚠ ' + un : '—'}`)
  }
}

// ── Сводка ──
console.log('\n' + '═'.repeat(112))
console.log('СВОДКА: КТО ВЫИГРЫВАЕТ')
console.log('═'.repeat(112))
const sorted = Object.entries(results).map(([n,{p}]) => ({ n, a: assets(p), units: p.units.soldier + p.units.tank, terr: p.terr }))
  .sort((x,y) => y.a.total - x.a.total)
console.log('\n  место  стратегия           АКТИВЫ      ликвидность   территории   юниты')
console.log('  ' + '─'.repeat(80))
sorted.forEach((r, i) => {
  const liq = r.a.total > 0 ? (r.a.cash / r.a.total * 100) : 0
  console.log(`   ${i+1}     ${r.n.padEnd(18)} $${String(Math.round(r.a.total)).padStart(8)}     ${liq.toFixed(1).padStart(5)}%        ${String(r.terr).padStart(2)}        ${String(r.units).padStart(4)}`)
})
const spread = sorted[0].a.total / Math.max(1, sorted[sorted.length-1].a.total)
console.log(`\n  Разрыв между лучшей и худшей: ${spread.toFixed(2)}× ${spread < 1.5 ? '✅ сбалансировано' : spread < 2.5 ? '⚠ заметный' : '❌ сильный дисбаланс'}`)
