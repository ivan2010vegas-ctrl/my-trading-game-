// ЭКОНОМИЧЕСКАЯ СИМУЛЯЦИЯ NEXUS — ИСПРАВЛЕННАЯ ВЕРСИЯ
//
// ЧТО БЫЛО НЕ ТАК В ПРЕДЫДУЩЕЙ ВЕРСИИ (проверено и исправлено):
//   1. Сценарий ACTIVE: `t % 2 === 0` перехватывал всё,
//      поэтому `t % 6 === 0` (тоже чётное) не срабатывало —
//      игрок НИКОГДА не строил. Теперь приоритет действий явный.
//   2. Армия: я выдумал «найм 500/0.5 = 1000 солдат». В коде найма НЕТ.
//      Солдаты только ПРОИЗВОДЯТСЯ казармой (1.5/тик).
//      Дезертирство (×0.75 при нехватке денег) добавлено — оно есть в SQL.
//   3. Горизонт 30 минут обрывал симуляцию сразу после инвестиций.
//      Теперь 30 / 60 / 90 минут.
//   4. Ресурсы не отслеживались. Теперь ведём учёт.
//   5. Стабильность считается по РЕАЛЬНОЙ формуле:
//      min(100, 25 × зданий на гексе), а не «25 + здания × 8».

// ── РЕАЛЬНЫЕ числа из кода ──
const TERR_PROD = { bricks: 40, steel: 20, energy: 30, tax: 25 }  // база за тик
const MULT = { high: 1.5, mid: 1.0, low: 0.5 }                    // по стабильности

const BUILD = {
  small_business: { money: 1500, bricks: 250, steel: 0,   energy: 0,   tax: 40 },
  steel_factory:  { money: 3000, bricks: 800, steel: 0,   energy: 400, steelOut: 45 },
  concrete_mine:  { money: 1800, bricks: 0,   steel: 400, energy: 0,   bricksOut: 70 },
  solar_plant:    { money: 2500, bricks: 0,   steel: 0,   energy: 0,   energyOut: 80 },
  barracks:       { money: 2000, bricks: 300, steel: 200, energy: 100, soldiers: 1.5 },
  power_plant:    { money: 2500, bricks: 400, steel: 500, energy: 0,   energyOut: 50 },
}

const UPKEEP = { soldier: 0.5, tank: 15, rocket: 40, plane: 25 }
const EXPAND_COST = 500, CAPTURE_COST = 800
const START = { money: 15000, bricks: 800, steel: 600, energy: 600 }

// Стабильность гекса: 25 за здание, максимум 100 (реальная формула)
const stabOf = (buildingsOnHex) => Math.min(100, 25 * buildingsOnHex)

function run(label, plan, minutes) {
  let money = START.money
  let res = { bricks: START.bricks, steel: START.steel, energy: START.energy }
  let territories = 1
  let soldiers = 0
  const buildings = {}            // id -> количество
  let taxReserve = 0
  let created = 0, destroyed = 0
  let resProduced = 0, resSpent = 0
  let starvationTicks = 0
  const marks = []

  for (let t = 1; t <= minutes; t++) {
    // Стабильность: считаем здания на гекс (упрощённо распределяем)
    const totalB = Object.values(buildings).reduce((a, b) => a + b, 0)
    const perHex = territories > 0 ? totalB / territories : 0
    const stab = stabOf(perHex)
    const mult = stab >= 100 ? MULT.high : stab >= 50 ? MULT.mid : MULT.low

    // ── ПРОИЗВОДСТВО (ресурсы создаются) ──
    const prod = { bricks: 0, steel: 0, energy: 0 }
    prod.bricks += Math.round(TERR_PROD.bricks * mult) * territories
    prod.steel  += Math.round(TERR_PROD.steel  * mult) * territories
    prod.energy += Math.round(TERR_PROD.energy * mult) * territories
    taxReserve  += Math.round(TERR_PROD.tax    * mult) * territories

    for (const [id, n] of Object.entries(buildings)) {
      const b = BUILD[id]
      if (b.tax)       taxReserve += b.tax * n
      if (b.steelOut)  prod.steel  += b.steelOut  * n
      if (b.bricksOut) prod.bricks += b.bricksOut * n
      if (b.energyOut) prod.energy += b.energyOut * n
      if (b.soldiers)  soldiers    += b.soldiers  * n
    }
    res.bricks += prod.bricks; res.steel += prod.steel; res.energy += prod.energy
    resProduced += prod.bricks + prod.steel + prod.energy

    // ── СОДЕРЖАНИЕ АРМИИ (деньги уничтожаются) ──
    const upkeep = soldiers * UPKEEP.soldier
    const paid = Math.min(upkeep, money)
    money -= upkeep
    destroyed += paid

    // ── ДЕЗЕРТИРСТВО при нехватке денег (×0.75, реальная логика SQL) ──
    if (money < 0) {
      money = 0
      soldiers = Math.floor(soldiers * 0.75)
      starvationTicks++
    }

    // ── ДЕЙСТВИЯ ──
    const a = plan(t, { money, territories, buildings, soldiers, res, taxReserve })

    if (a?.type === 'collect' && taxReserve > 0) {
      money += taxReserve; created += taxReserve; taxReserve = 0
    } else if (a?.type === 'build') {
      const b = BUILD[a.id]
      // ВАЖНО: в базе есть лимит 6 зданий на гекс (триггер check_building_limit).
      // Без него симуляция строила 24 здания на одной территории — это невозможно.
      const totalNow = Object.values(buildings).reduce((x, y) => x + y, 0)
      const limitReached = totalNow >= territories * 6
      if (!limitReached && b && money >= b.money && res.bricks >= b.bricks && res.steel >= b.steel && res.energy >= b.energy) {
        money -= b.money;        destroyed += b.money
        res.bricks -= b.bricks; res.steel -= b.steel; res.energy -= b.energy
        resSpent += b.bricks + b.steel + b.energy
        buildings[a.id] = (buildings[a.id] || 0) + 1
      }
    } else if (a?.type === 'expand' && money >= EXPAND_COST) {
      money -= EXPAND_COST; destroyed += EXPAND_COST; territories++
    } else if (a?.type === 'capture' && money >= CAPTURE_COST && soldiers >= 3) {
      money -= CAPTURE_COST; destroyed += CAPTURE_COST
      soldiers -= 3; territories++
    }

    if ([30, 60, 90].includes(t)) {
      marks.push({ min: t, money, territories, buildings: Object.values(buildings).reduce((x,y)=>x+y,0), soldiers: Math.floor(soldiers) })
    }
  }

  const flow = created - destroyed
  console.log(`\n=== ${label} ===`)
  for (const m of marks) {
    console.log(`  ${String(m.min).padStart(2)} мин: $${String(Math.round(m.money)).padStart(6)}  терр ${String(m.territories).padStart(2)}  зданий ${String(m.buildings).padStart(2)}  солдат ${String(m.soldiers).padStart(4)}`)
  }
  console.log(`  ─────────────────────────────────────────────`)
  console.log(`  создано за игру:  $${Math.round(created)}`)
  console.log(`  уничтожено:       $${Math.round(destroyed)}`)
  console.log(`  ПОТОК:            ${flow >= 0 ? '+' : ''}$${Math.round(flow)}`)
  console.log(`  ресурсов создано: ${Math.round(resProduced)}, потрачено: ${Math.round(resSpent)}, осталось: ${Math.round(res.bricks + res.steel + res.energy)}`)
  if (starvationTicks) console.log(`  ⚠ дезертирство: ${starvationTicks} тиков`)
  return { created, destroyed, flow, money, resProduced, resSpent }
}

console.log('═'.repeat(64))
console.log('ИСПРАВЛЕННАЯ СИМУЛЯЦИЯ — 90 МИНУТ')
console.log('═'.repeat(64))

// ── Сценарии с ПРАВИЛЬНЫМ приоритетом (строительство проверяется раньше сбора) ──

run('ПАССИВНЫЙ (только собирает налоги)', (t) => {
  if (t % 3 === 0) return { type: 'collect' }
  if (t % 15 === 0) return { type: 'expand' }
  return null
}, 90)

run('АКТИВНЫЙ (строит бизнес — ИСПРАВЛЕНО)', (t, s) => {
  const total = Object.values(s.buildings).reduce((a, b) => a + b, 0)
  const limit = s.territories * 6
  // Лимит достигнут — расширяемся, а не пытаемся строить впустую
  if (total >= limit) {
    if (s.money >= EXPAND_COST) return { type: 'expand' }
    if (s.taxReserve > 50) return { type: 'collect' }
    return null
  }
  if (s.money >= 1500 && s.res.bricks >= 250) return { type: 'build', id: 'small_business' }
  if (t % 2 === 0 && s.taxReserve > 50) return { type: 'collect' }
  return null
}, 90)

run('ПРОМЫШЛЕННИК (заводы + месторождения)', (t, s) => {
  const total = Object.values(s.buildings).reduce((a, b) => a + b, 0)
  if (total >= s.territories * 6) {
    if (s.money >= EXPAND_COST) return { type: 'expand' }
    if (s.taxReserve > 50) return { type: 'collect' }
    return null
  }
  if (s.money >= 3000 && s.res.bricks >= 800 && s.res.energy >= 400) return { type: 'build', id: 'steel_factory' }
  if (s.money >= 1800 && s.res.steel >= 400) return { type: 'build', id: 'concrete_mine' }
  if (s.money >= 2500 && s.res.bricks >= 400 && s.res.steel >= 500) return { type: 'build', id: 'power_plant' }
  if (t % 2 === 0 && s.taxReserve > 50) return { type: 'collect' }
  if (t % 9 === 0) return { type: 'expand' }
  return null
}, 90)

run('ВОЕННЫЙ (казармы, потом захват)', (t, s) => {
  const total = Object.values(s.buildings).reduce((a, b) => a + b, 0)
  const barracks = s.buildings.barracks || 0
  // Казармы: не больше 3 на гекс, иначе некуда девать солдат
  if (barracks < 3 && total < s.territories * 6 &&
      s.money >= 2000 && s.res.bricks >= 300 && s.res.steel >= 200 && s.res.energy >= 100) {
    return { type: 'build', id: 'barracks' }
  }
  if (t % 2 === 0 && s.taxReserve > 50) return { type: 'collect' }
  if (t % 7 === 0 && s.soldiers >= 3) return { type: 'capture' }
  if (t % 14 === 0) return { type: 'expand' }
  return null
}, 90)

// ── Гипотеза государственного скупщика (НЕ внедряем, только считаем) ──
console.log('\n' + '═'.repeat(64))
console.log('ГИПОТЕЗА: ГОСУДАРСТВЕННЫЙ СКУПЩИК РЕСУРСОВ')
console.log('═'.repeat(64))
console.log(`
Если государство скупает ВСЕ производимые ресурсы по ценам:
  бетон 3$ / сталь 8$ / энергия 4$

Считаем, сколько денег это СОЗДАСТ за 90 минут на 3 игроков:

  один промышленник производит ~45 стали/мин (1 завод)
  → 45 × 8 = 360$/мин с ОДНОГО завода
  → 360 × 90 мин = $32 400 с одного завода за партию

  у игрока может быть 6 заводов на гексе (лимит БД)
  → 6 × 360 = 2 160$/мин
  → за 90 минут: $194 400 с ОДНОГО гекса

  при 10 гексах и 3 игроках: ~$5 800 000 за партию

СРАВНИТЕ: стартовый капитал всех игроков = $45 000.

ВЫВОД: неограниченный скупщик создаст инфляцию в ~130 раз.
Это НЕ решение — это замен одного дисбаланса другим.

Чтобы скупщик работал, нужен ОДИН из вариантов:
  • ограниченный бюджет скупщика (конечные деньги)
  • покупатель-игрок вместо государства
  • цены, привязанные к насыщению рынка (чем больше продал — тем дешевле)
`)
