// ОКУПАЕМОСТЬ ЗДАНИЙ И ЗДАНИЯ-ИСТОЧНИКИ ДОХОДА
//
// Вопрос: может ли игрок ВЫРАСТИТЬ свой доход, или деньги только убывают?
// Это ключевой вопрос для «живой» экономики.
//
// Метод: для каждого здания считаем, сколько денег оно приносит
// и за сколько минут окупает свою стоимость.

const COST = {
  factory: 2000, small_business: 1500, power_plant: 2500,
  concrete_mine: 1800, steel_factory: 3000, steel_smelter: 3000,
  logging_camp: 2500, steel_smelter_money: 2500, solar_plant: 2500,
  military_factory: 3500, barracks: 2000, rocket_launcher: 5000,
  strategic_factory: 6000, fortification: 4000, strategic_point: 4000,
  airbase: 5000, pvo: 3000, road: 1200, port: 3000,
}

// Что здание производит за тик (из run_economy_tick)
// '—' = производит ресурс/юнит, а не деньги
const PRODUCES = {
  factory:            { money: 0,  res: 'details 2'   },
  small_business:     { money: 40, res: null          },  // ← ЕДИНСТВЕННОЕ, что даёт деньги
  power_plant:        { money: 0,  res: 'energy 50'   },
  concrete_mine:      { money: 0,  res: 'bricks 70'   },
  steel_factory:      { money: 0,  res: 'steel 45'    },
  steel_smelter:      { money: 0,  res: 'steel 45'    },
  logging_camp:       { money: 0,  res: 'bricks 50'   },
  steel_smelter_money:{ money: 0,  res: 'steel 60'    },
  solar_plant:        { money: 0,  res: 'energy 80'   },
  military_factory:   { money: 0,  res: 'bombs 2'     },
  barracks:           { money: 0,  res: 'soldiers 1.5'},
  rocket_launcher:    { money: 0,  res: 'rockets 0.15'},
  strategic_factory:  { money: 0,  res: 'tanks 0.4'   },
  airbase:            { money: 0,  res: 'planes 0.5'  },
  fortification:      { money: 0,  res: null          },
  strategic_point:    { money: 0,  res: null          },
  pvo:                { money: 0,  res: null          },
  road:               { money: 0,  res: null          },
  port:               { money: 0,  res: null          },
}

console.log('=== ОКУПАЕМОСТЬ ЗДАНИЙ В ДЕНЬГАХ ===\n')
console.log('здание                  цена   $/мин  окупаемость')
console.log('─'.repeat(62))

let paybackCount = 0
for (const [id, cost] of Object.entries(COST)) {
  const p = PRODUCES[id]
  if (!p) continue
  const income = p.money
  if (income > 0) {
    paybackCount++
    const mins = cost / income
    console.log(`${id.padEnd(24)} ${String(cost).padStart(5)}  ${String(income).padStart(5)}   ${mins.toFixed(1)} мин`)
  } else {
    console.log(`${id.padEnd(24)} ${String(cost).padStart(5)}      0   НИКОГДА (${p.res || 'ничего'})`)
  }
}

console.log('\n' + '='.repeat(62))
console.log('ВЫВОД')
console.log('='.repeat(62))
console.log(`
Зданий, которые приносят ДЕНЬГИ: ${paybackCount} из ${Object.keys(COST).length}
Это ${Object.keys(COST).length - paybackCount} зданий производят ресурсы,
которые НЕЛЬЗЯ продать за деньги — в игре нет такого механизма.

Следствие: вложив 3000 в сталелитейный завод, игрок НЕ вернёт эти деньги.
Он получит сталь — но сталь тратится только на постройку.
Значит, деньги убывают при любом строительстве.
`)

// ─────────────────────────────────────────────────────────────
// Сколько нужно, чтобы экономика была устойчивой
// ─────────────────────────────────────────────────────────────
console.log('\n=== СКОЛЬКО НУЖНО ДЛЯ УСТОЙЧИВОСТИ ===\n')

const scenarios = [
  { name: 'Новичок:     3 терр, 0 зданий, 0 солдат',  terr: 3, builds: 0,  soldiers: 0 },
  { name: 'Середняк:    5 терр, 3 здания, 20 солдат', terr: 5, builds: 3,  soldiers: 20 },
  { name: 'Развитый:   10 терр, 8 зданий, 50 солдат', terr: 10, builds: 8, soldiers: 50 },
  { name: 'Военный:     5 терр, 4 здания, 200 солдат', terr: 5, builds: 4,  soldiers: 200 },
]

console.log('сценарий                                  приход   расход    итог/мин')
console.log('─'.repeat(74))
for (const s of scenarios) {
  // Приход: налоги. Стабильность растёт от зданий
  const stab = Math.min(100, 25 + s.builds * 8)
  const taxPerTerr = stab >= 100 ? 37.5 : stab >= 50 ? 25 : 12.5
  const income = taxPerTerr * s.terr + (s.builds > 0 ? 40 * Math.floor(s.builds / 2) : 0)

  // Расход: содержание армии
  const upkeep = s.soldiers * 0.5

  const net = income - upkeep
  const mark = net > 10 ? '✅ растёт' : net < -10 ? '❌ тает' : '≈ баланс'
  console.log(`${s.name.padEnd(42)} ${income.toFixed(0).padStart(6)}   ${upkeep.toFixed(0).padStart(6)}   ${(net >= 0 ? '+' : '') + net.toFixed(0).padStart(6)}  ${mark}`)
}

console.log(`
ВЫВОД: даже с 200 солдатами содержание (100/мин) МЕНЬШЕ дохода
развитого игрока. Значит налоги покрывают армию.

НО есть скрытый расход, который я не учёл: АМОРТИЗАЦИЯ.
Игрок постоянно строит (1500–6000 за здание). Если он строит
одно здание в 3 минуты — это 500–2000/мин. Вот это и съедает всё.

Проверка в economy-sim.mjs подтвердила: застройщик потратил
$22 500 за 30 минут, а собрал налогов $9 800.
`)
