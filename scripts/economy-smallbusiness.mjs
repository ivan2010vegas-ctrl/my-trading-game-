// ЭКОНОМИКА МАЛОГО БИЗНЕСА — четыре варианта
//
// ИСПРАВЛЕНО: сбор налогов теперь РУЧНОЙ, как в игре.
// В игре налог копится в tax_reserve, а игрок жмёт кнопку «собрать».
// Поэтому деньги НЕ доступны мгновенно, и это влияет на решения.
//
// ВАЖНО: ресурсы считаются ПО ОТДЕЛЬНОСТИ, а не одной массой.
// 60% по стали и 60% по деталям — совершенно разные ситуации.

// ─────────────────────────────────────────────────────────────
// РЕАЛЬНЫЕ числа из кода
// ─────────────────────────────────────────────────────────────
const SB_COST = 1500, SB_BRICKS = 250
const SB_INCOME_BASE = 40           // $/тик (сейчас фиксировано)
const TERR = { bricks: 20, steel: 10, energy: 15, tax: 25 }
let POP_GAIN_PER_HEX = 0.05         // население: +0.05 за гекс со стаб ≥ 50 (сейчас)
const POP_START = 10

const B = {
  small_business: { money: 1500, bricks: 250, steel: 0,   energy: 0,   out: { tax: 40 } },
  concrete_mine:  { money: 1800, bricks: 0,   steel: 400, energy: 0,   out: { bricks: 70 } },
  power_plant:    { money: 2500, bricks: 400, steel: 500, energy: 0,   out: { energy: 50 } },
  steel_factory:  { money: 3000, bricks: 800, steel: 0,   energy: 400, out: { steel: 45 } },
}

// ─────────────────────────────────────────────────────────────
// ЧЕТЫРЕ МОДЕЛИ ДОХОДА МАЛОГО БИЗНЕСА
// ─────────────────────────────────────────────────────────────
// Сколько покупателей нужно одному предприятию для полной загрузки.
// Параметр подбирается — см. анализ чувствительности ниже.
let DEMAND_PER_SHOP = 8

const SB_MODELS = {
  V1: {
    name: 'V1. Фиксированный $40 (сейчас)',
    income: (n, pop) => n * SB_INCOME_BASE,
    consumes: null,
  },
  V2: {
    name: 'V2. Убывающая отдача',
    // Каждое следующее предприятие даёт меньше: насыщение рынка
    income: (n, pop) => {
      let total = 0
      for (let i = 1; i <= n; i++) total += SB_INCOME_BASE / (1 + 0.25 * (i - 1))
      return total
    },
    consumes: null,
  },
  V3: {
    name: 'V3. Зависит от населения и спроса',
    // Доход ограничен числом покупателей: клиентов не может быть больше, чем людей
    income: (n, pop) => {
      if (n === 0) return 0
      const customersPerShop = pop / n          // покупателей на одно предприятие
      const eff = Math.min(1, customersPerShop / DEMAND_PER_SHOP)
      return n * SB_INCOME_BASE * eff
    },
    consumes: null,
  },
  V4: {
    name: 'V4. Потребляет ресурсы',
    // Предприятие снабжается бетоном; без снабжения доход падает
    income: (n, pop, res) => {
      const need = n * 3                        // 3 бетона на предприятие за тик
      const supplied = Math.min(1, (res.bricks || 0) / Math.max(1, need))
      return n * SB_INCOME_BASE * supplied
    },
    consumes: (n) => ({ bricks: n * 3 }),
  },
}

// ─────────────────────────────────────────────────────────────
function run(modelKey, minutes) {
  const M = SB_MODELS[modelKey]
  const p = {
    money: 15000, moneyReserve: 0,
    res: { bricks: 800, steel: 600, energy: 0 },
    terr: 1, buildings: {}, pop: POP_START,
    created: 0, destroyed: 0, collectedTicks: 0,
  }

  const stab = () => Math.min(100, 25 * (Object.values(p.buildings).reduce((a,b)=>a+b,0) / Math.max(1,p.terr)))
  const nSB = () => p.buildings.small_business || 0

  const marks = []
  for (let t = 1; t <= minutes; t++) {
    const m = stab() >= 100 ? 1.5 : stab() >= 50 ? 1.0 : 0.5

    // Производство с территории (по отдельности!)
    p.res.bricks += Math.round(TERR.bricks * m) * p.terr
    p.res.steel  += Math.round(TERR.steel  * m) * p.terr
    p.res.energy += Math.round(TERR.energy * m) * p.terr
    p.moneyReserve += Math.round(TERR.tax * m) * p.terr
    if (stab() >= 50) p.pop += POP_GAIN_PER_HEX * p.terr

    // Доход малого бизнеса
    const n = nSB()
    if (n > 0) {
      p.moneyReserve += M.income(n, p.pop, p.res)
      const c = M.consumes?.(n)
      if (c) for (const [k, v] of Object.entries(c)) {
        p.res[k] = Math.max(0, p.res[k] - v)
      }
    }

    // ── РУЧНОЙ СБОР НАЛОГОВ ──
    // Игрок собирает, когда денег мало ИЛИ резерв накопился заметный.
    // Это создаёт ограничение ликвидности: нельзя потратить несобранное.
    const wantBuild = p.money < 2000
    if (p.moneyReserve > 0 && (wantBuild || p.moneyReserve > 3000)) {
      p.money += p.moneyReserve; p.created += p.moneyReserve
      p.moneyReserve = 0; p.collectedTicks++
    }

    // ── СТРОИТЕЛЬСТВО ──
    const total = Object.values(p.buildings).reduce((a,b)=>a+b,0)
    const canBuildSB = total < p.terr*6 && p.money >= SB_COST && p.res.bricks >= SB_BRICKS
    if (canBuildSB) {
      p.money -= SB_COST; p.destroyed += SB_COST; p.res.bricks -= SB_BRICKS
      p.buildings.small_business = (p.buildings.small_business||0)+1
    } else if (total >= p.terr*6 && p.money >= 500) {
      p.money -= 500; p.destroyed += 500; p.terr++
    }
  }

  const bld = nSB()
  const finalIncome = bld > 0 ? M.income(bld, p.pop, p.res) : 0
  return { model: M.name, money: p.money, reserve: p.moneyReserve, terr: p.terr,
           sb: bld, pop: Math.round(p.pop), income: finalIncome,
           created: p.created, destroyed: p.destroyed, collected: p.collectedTicks,
           res: { ...p.res } }
}

console.log('═'.repeat(100))
console.log('МАЛЫЙ БИЗНЕС: ЧЕТЫРЕ МОДЕЛИ ДОХОДА (90 минут, ручной сбор налогов)')
console.log('═'.repeat(100))

for (const v of ['V1','V2','V3','V4']) {
  const r = run(v, 90)
  console.log(`\n${r.model}`)
  console.log(`  деньги $${Math.round(r.money)} + несобрано $${Math.round(r.reserve)} | предприятий ${r.sb} | территорий ${r.terr} | население ${r.pop}`)
  console.log(`  доход при ${r.sb} предприятиях: $${Math.round(r.income)}/мин (было бы $${r.sb * 40} при фиксированном)`)
  console.log(`  собрано налогов: ${r.collected} раз | поток ${r.created - r.destroyed >= 0 ? '+' : ''}$${Math.round(r.created - r.destroyed)}`)
  console.log(`  ресурсы: бетон ${Math.round(r.res.bricks)} | сталь ${Math.round(r.res.steel)} | энергия ${Math.round(r.res.energy)}`)
}

// ─────────────────────────────────────────────────────────────
console.log('\n' + '═'.repeat(100))
console.log('СРАВНЕНИЕ: насколько модель сдерживает масштабирование')
console.log('═'.repeat(100))
console.log('\n  модель                                    предприятий  доход $/мин   доход на 1 предприятие')
console.log('  ' + '─'.repeat(90))
for (const v of ['V1','V2','V3','V4']) {
  const r = run(v, 90)
  const per = r.sb > 0 ? r.income / r.sb : 0
  console.log(`  ${r.model.padEnd(42)} ${String(r.sb).padStart(6)}      ${String(Math.round(r.income)).padStart(6)}       ${per.toFixed(1).padStart(6)}`)
}
console.log(`
ЧТО ПОКАЗЫВАЕТ:
  V1 — доход на предприятие ВСЕГДА 40, можно строить бесконечно
  V2 — каждое следующее слабее, но всё ещё выгодно
  V3 — доход ограничен населением: больше 8 клиентов на точку не заработать
  V4 — без снабжения бетоном доход падает до нуля
`)

// ─────────────────────────────────────────────────────────────
console.log('\n' + '═'.repeat(100))
console.log('ПОДБОР ПАРАМЕТРА: сколько покупателей нужно одному предприятию (модель V3)')
console.log('═'.repeat(100))
console.log('\n  порог клиентов   предприятий   доход $/мин   $ на предприятие   итоговые деньги')
console.log('  ' + '─'.repeat(88))
for (const d of [1, 2, 3, 4, 6, 8, 12]) {
  DEMAND_PER_SHOP = d
  const r = run('V3', 90)
  const per = r.sb > 0 ? r.income / r.sb : 0
  console.log(`  ${String(d).padStart(8)}       ${String(r.sb).padStart(6)}      ${String(Math.round(r.income)).padStart(6)}       ${per.toFixed(1).padStart(6)}          $${Math.round(r.money)}`)
}
console.log(`
КАК ЧИТАТЬ:
  малый порог (1–2) — почти нет ограничения, доход близок к V1
  средний порог (3–4) — предприятие окупается, но масштаб ограничен населением
  большой порог (8+) — предприятия нерентабельны, строить невыгодно

ЦЕЛЬ: доход на предприятие должен быть заметно ниже 40 (чтобы ограничить
     масштаб), но выше ~15 (чтобы строительство оставалось выгодным).
`)

// ─────────────────────────────────────────────────────────────
console.log('\n' + '═'.repeat(100))
console.log('ГИПОТЕЗА: население растёт слишком медленно')
console.log('═'.repeat(100))
console.log(`
Сейчас население растёт на +0.05 за гекс в минуту.
При 5 территориях за 90 минут: 10 + 0.05 × 5 × 90 = 32 человека.

А предприятий можно построить 30 (по 6 на гекс × 5 гексов).
То есть НАСЕЛЕНИЯ НЕ ХВАТАЕТ даже на заполнение карты зданиями.

Проверяем: как меняется результат при разной скорости роста населения
при пороге 4 клиента на предприятие.
`)
console.log('\n  прирост/гекс/мин   население   предприятий   доход $/мин   $ на предпри.   деньги')
console.log('  ' + '─'.repeat(88))
DEMAND_PER_SHOP = 4
for (const g of [0.05, 0.2, 0.5, 1.0, 2.0]) {
  POP_GAIN_PER_HEX = g
  const r = run('V3', 90)
  const per = r.sb > 0 ? r.income / r.sb : 0
  console.log(`  ${String(g).padStart(10)}      ${String(r.pop).padStart(6)}      ${String(r.sb).padStart(6)}      ${String(Math.round(r.income)).padStart(6)}       ${per.toFixed(1).padStart(6)}      $${Math.round(r.money)}`)
}
console.log(`
КАК ЧИТАТЬ:
  при 0.05 (сейчас) — людей мало, предприятий мало, доход низкий
  при 0.5–1.0       — население растёт, предприятий больше, но каждое
                      всё ещё ограничено спросом
  при 2.0           — людей хватает, ограничение почти не работает

НАИЛУЧШИЙ ВАРИАНТ: рост 0.5–1.0 за гекс в минуту.
Тогда население становится ЦЕННЫМ ресурсом, а территории —
источником не только сырья, но и покупателей.
`)
