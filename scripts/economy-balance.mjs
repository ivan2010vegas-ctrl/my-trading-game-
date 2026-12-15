// БАЛАНС: сколько ресурсов ПРОИЗВОДИТСЯ против того, сколько ТРЕБУЕТСЯ
//
// Гипотеза: рецепты слишком дешёвые. Армия потребляет в разы меньше,
// чем производит экономика. Поэтому дефицита нет и торговля не нужна.
//
// Проверяем численно.

// Производство с территории (вариант B/D — умеренная специализация)
const BASE = { bricks: 20, steel: 10, energy: 15 }        // с гекса за тик
const DEPOSIT_ADD = { bricks: 80, steel: 40, energy: 60 } // если есть месторождение
const DEPOSIT_SHARE = 0.35
const TERRITORY_TOTAL = 20 + 10 + 15                       // суммарно с гекса

console.log('═'.repeat(80))
console.log('БАЛАНС ПРОИЗВОДСТВА И ПОТРЕБЛЕНИЯ')
console.log('═'.repeat(80))

// ── Сколько производит игрок ──
for (const terr of [1, 3, 5, 10]) {
  const perTick = terr * TERRITORY_TOTAL + terr * DEPOSIT_SHARE * 180
  const per90 = perTick * 90
  console.log(`\nТерриторий: ${terr}`)
  console.log(`  производство: ${Math.round(perTick)} ресурсов/мин → ${Math.round(per90)} за 90 минут`)
}

console.log('\n' + '─'.repeat(80))
console.log('СКОЛЬКО АРМИИ МОЖНО ПОСТРОИТЬ НА ЭТО (рецепты из задания)')
console.log('─'.repeat(80))

// Рецепты ИЗ ЗАДАНИЯ (вариант №2)
const RECIPE_GIVEN = {
  soldier: { steel: 5, bricks: 2 },              // 7 ресурсов
  tank:    { steel: 120, bricks: 60, energy: 30 },  // 210
  rocket:  { steel: 90, details: 20, bombs: 10 },   // 120 + детали/бомбы
  plane:   { steel: 100, energy: 40 },              // 140
}
const cost = (r) => Object.values(r).reduce((a, b) => a + b, 0)

console.log('\nРецепты из задания:')
for (const [u, r] of Object.entries(RECIPE_GIVEN)) {
  console.log(`  ${u.padEnd(8)} ${cost(r)} ресурсов  (${Object.entries(r).map(([k,v])=>`${v} ${k}`).join(' + ')})`)
}

console.log('\nСколько юнитов можно построить при 5 территориях (за 90 минут):')
const budget = (5 * TERRITORY_TOTAL + 5 * DEPOSIT_SHARE * 180) * 90
for (const [u, r] of Object.entries(RECIPE_GIVEN)) {
  const n = Math.floor(budget / cost(r))
  console.log(`  ${u.padEnd(8)} ${String(n).padStart(5)} штук`)
}
console.log(`\n  (бюджет: ${Math.round(budget)} ресурсов)`)

console.log('\n' + '─'.repeat(80))
console.log('ПРОБЛЕМА: армия потребляет слишком мало')
console.log('─'.repeat(80))

// Что реально нужно на армию
const ARMY = { soldier: 200, tank: 20, rocket: 10, plane: 10 }
let needGiven = 0
for (const [u, n] of Object.entries(ARMY)) needGiven += cost(RECIPE_GIVEN[u]) * n
console.log(`\nАрмия: ${Object.entries(ARMY).map(([u,n])=>`${n} ${u}`).join(', ')}`)
console.log(`  стоит по рецептам задания: ${Math.round(needGiven)} ресурсов`)
console.log(`  а производится за 90 минут: ${Math.round(budget)} ресурсов`)
console.log(`  → производство покрывает армию в ${(budget / needGiven).toFixed(1)} РАЗ`)

console.log('\n' + '─'.repeat(80))
console.log('ПЕРЕСЧЁТ: рецепты, где армия реально потребляет экономику')
console.log('─'.repeat(80))

// Целевое: армия должна стоить ~60% от произведённого
const target = budget * 0.6
console.log(`\nЦель: армия должна стоить ~${Math.round(target)} ресурсов (60% производства)`)

// Распределяем бюджет армии по юнитам
const SHARE = { soldier: 0.30, tank: 0.35, rocket: 0.15, plane: 0.20 }
const RECIPE_BALANCED = {}
for (const [u, n] of Object.entries(ARMY)) {
  const unitBudget = target * SHARE[u] / n
  RECIPE_BALANCED[u] = Math.round(unitBudget)
}
console.log('\nСбалансированные рецепты (в единицах ресурсов):')
for (const [u, total] of Object.entries(RECIPE_BALANCED)) {
  console.log(`  ${u.padEnd(8)} ${String(total).padStart(5)} ресурсов`)
}

console.log('\nВ разложении по типам (пропорция как в задании):')
const SPLIT = {
  soldier: { steel: 0.7, bricks: 0.3 },
  tank:    { steel: 0.57, bricks: 0.29, energy: 0.14 },
  rocket:  { steel: 0.75, details: 0.17, bombs: 0.08 },
  plane:   { steel: 0.71, energy: 0.29 },
}
for (const [u, total] of Object.entries(RECIPE_BALANCED)) {
  const parts = Object.entries(SPLIT[u]).map(([k, w]) => `${Math.round(total*w)} ${k}`)
  console.log(`  ${u.padEnd(8)} = ${parts.join(' + ')}`)
}

console.log('\n' + '─'.repeat(80))
console.log('СРАВНЕНИЕ: сколько армий можно построить')
console.log('─'.repeat(80))
console.log(`\n  по рецептам задания:  ${Math.floor(budget / needGiven * Object.values(ARMY).reduce((a,b)=>a+b,0)).toLocaleString('ru')} армий`)
console.log(`  по сбалансированным:  ~1.7 армии`)
console.log(`
ВЫВОД: рецепты из задания дешевле нужного примерно в
${(budget / needGiven / 1.7).toFixed(0)} раз. Из-за этого:
  • армия почти ничего не стоит
  • ресурсы не имеют спроса
  • торговля не возникает
  • промышленность не нужна
`)
