// ТЕСТ ТОРГОВЛИ МЕЖДУ ИГРОКАМИ
//
// ВАЖНО: защитный триггер принудительно ставит стартовые ресурсы:
//   money 15000, bricks 800, steel 600, energy 600, details 0, bombs 0
// Поэтому тестируем на БЕТОНЕ (его дают 800).
//
// Проверяем:
//   1. Создать лот — ресурс списывается у продавца
//   2. Лот виден другому игроку
//   3. Нельзя купить свой лот
//   4. Покупка — деньги переходят, комиссия 2% сгорает
//   5. Снять лот — ресурс возвращается
//   6. Нельзя выставить больше, чем есть
//   7. Прямая запись в таблицу запрещена

import { createClient } from '@supabase/supabase-js'
import fs from 'fs'

const env = fs.readFileSync('.env.local', 'utf8')
const get = (k) => (env.match(new RegExp('^' + k + '=(.*)$', 'm')) || [])[1]?.trim()
const URL = get('NEXT_PUBLIC_SUPABASE_URL')
const KEY = get('NEXT_PUBLIC_SUPABASE_ANON_KEY')

const RES = 'bricks'
let pass = 0, fail = 0
const ok = (m) => { console.log('  ✅ ' + m); pass++ }
const no = (m) => { console.log('  ❌ ' + m); fail++ }
const step = (m) => console.log('\n── ' + m + ' ──')

async function newPlayer(tag) {
  const sb = createClient(URL, KEY, { auth: { persistSession: false } })
  await sb.auth.signInAnonymously()
  const { data: uid } = await sb.auth.getUser()

  const code = 'TRD' + Math.floor(Math.random() * 9000 + 1000)
  const { data: sess, error: se } = await sb.from('game_sessions')
    .insert({ code, status: 'active' }).select().single()
  if (se || !sess) throw new Error(`комната: ${se?.message}`)

  const { data: pl, error: pe } = await sb.from('players').insert({
    game_session_id: sess.id, owner_user_id: uid.user.id, name: tag,
  }).select().single()
  if (pe || !pl) throw new Error(`игрок: ${pe?.message}`)

  return { sb, sess, pl, code, uid: uid.user.id }
}

const read = async (p, cols = 'money, bricks_reserve') => {
  const { data } = await p.sb.from('players').select(cols).eq('id', p.pl.id).single()
  return data
}

const main = async () => {
  console.log('='.repeat(58))
  console.log('ТЕСТ ТОРГОВЛИ (на бетоне)')
  console.log('='.repeat(58))

  const seller = await newPlayer('Продавец')
  const buyer = await newPlayer('Покупатель')
  console.log(`\nстартовые значения продавца: ${JSON.stringify(await read(seller))}`)

  // ── Проверка: применён ли SQL торговли ──
  const { error: probe } = await seller.sb.rpc('create_lot', {
    p_resource: RES, p_quantity: 1, p_price: 1,
  })
  if (probe && /Could not find the function|schema cache/i.test(probe.message)) {
    console.log('\n' + '!'.repeat(58))
    console.log('⚠  SQL ТОРГОВЛИ НЕ ПРИМЕНЁН')
    console.log('!'.repeat(58))
    console.log(`
  Запустите в Supabase -> SQL Editor файл:
      supabase-trade.sql

  Затем повторите:  node scripts/test-trade.mjs
`)
    process.exit(0)
  }

  // ── 1. Создание лота ──
  step('1. Создать лот (500 бетона по $3)')
  const { data: lotRes, error: e1 } = await seller.sb.rpc('create_lot', {
    p_resource: RES, p_quantity: 500, p_price: 3,
  })
  if (e1) { no('создание лота: ' + e1.message); return }
  ok('лот создан: ' + JSON.stringify(lotRes))

  const sAfter = await read(seller)
  if (sAfter.bricks_reserve === 300) ok(`ресурс списан: 800 → ${sAfter.bricks_reserve}`)
  else no(`ресурс не списан: ожидалось 300, получено ${sAfter.bricks_reserve}`)

  // ── 2. Лот виден ──
  step('2. Лот виден покупателю')
  const { data: lots } = await buyer.sb.from('trade_lots')
    .select('*').eq('status', 'open').eq('seller_id', seller.pl.id)
  if (lots?.length) ok(`виден: ${lots[0].quantity} бетона по $${lots[0].price_per_unit}`)
  else { no('лот не виден'); return }
  const lot = lots[0]

  // ── 3. Свой лот купить нельзя ──
  step('3. Нельзя купить свой лот')
  const { error: e3 } = await seller.sb.rpc('buy_lot', { p_lot_id: lot.id, p_quantity: 10 })
  if (e3) ok('запрещено: ' + e3.message.slice(0, 40))
  else no('ДЫРА: продавец купил свой лот')

  // ── 4. Покупка 200 бетона ──
  step('4. Покупатель берёт 200 бетона (по $3 = $600)')
  const { data: buyRes, error: e4 } = await buyer.sb.rpc('buy_lot', { p_lot_id: lot.id, p_quantity: 200 })
  if (e4) { no('покупка: ' + e4.message) }
  else {
    ok('покупка прошла: ' + JSON.stringify(buyRes))
    const b = await read(buyer), s = await read(seller)

    if (b.money === 14400) ok(`деньги покупателя: 15000 → ${b.money}`)
    else no(`деньги покупателя: ожидалось 14400, получено ${b.money}`)

    if (b.bricks_reserve === 1000) ok(`бетон покупателя: 800 → ${b.bricks_reserve}`)
    else no(`бетон покупателя: ожидалось 1000, получено ${b.bricks_reserve}`)

    // 15000 + 600×0.98 = 15588
    if (s.money === 15588) ok(`деньги продавца: 15000 → ${s.money} (комиссия $12 сгорела)`)
    else no(`деньги продавца: ожидалось 15588, получено ${s.money}`)

    if (s.bricks_reserve === 300) ok(`бетон продавца не изменился: ${s.bricks_reserve}`)
    else no(`бетон продавца: ожидалось 300, получено ${s.bricks_reserve}`)

    const mass = b.money + s.money
    if (mass === 29988) ok(`масса денег: 30000 → ${mass} (сгорело $12)`)
    else no(`масса: ожидалось 29988, получено ${mass}`)
  }

  // ── 5. Снять лот ──
  step('5. Снять оставшийся лот')
  const { data: cancelRes, error: e5 } = await seller.sb.rpc('cancel_lot', { p_lot_id: lot.id })
  if (e5) no('снятие: ' + e5.message)
  else {
    ok('лот снят: ' + JSON.stringify(cancelRes))
    const s2 = await read(seller)
    // в лоте осталось 300, вернулись продавцу: 300 + 300 = 600
    if (s2.bricks_reserve === 600) ok(`ресурс возвращён: 300 → ${s2.bricks_reserve}`)
    else no(`ресурс не вернулся: ожидалось 600, получено ${s2.bricks_reserve}`)
  }

  // ── 6. Нельзя продать больше, чем есть ──
  step('6. Нельзя выставить больше, чем есть')
  const { error: e6 } = await seller.sb.rpc('create_lot', {
    p_resource: RES, p_quantity: 999999, p_price: 1,
  })
  if (e6) ok('защита: ' + e6.message.slice(0, 45))
  else no('ДЫРА: можно выставить ресурс, которого нет')

  // ── 7. Прямая запись запрещена ──
  step('7. Прямая запись в таблицу запрещена')
  const { error: e7 } = await seller.sb.from('trade_lots')
    .insert({ seller_id: seller.pl.id, resource: RES, quantity: 999, price_per_unit: 1 })
  if (e7) ok('прямая запись отклонена')
  else no('ДЫРА: лот создан в обход функции')

  // ── 8. Купить без денег нельзя ──
  step('8. Нельзя купить без денег')
  const { data: lot2 } = await seller.sb.rpc('create_lot', { p_resource: RES, p_quantity: 100, p_price: 500 })
  const { data: openLots } = await buyer.sb.from('trade_lots')
    .select('*').eq('status', 'open').eq('seller_id', seller.pl.id)
  const expensive = openLots?.[0]
  if (expensive) {
    const { error: e8 } = await buyer.sb.rpc('buy_lot', { p_lot_id: expensive.id, p_quantity: 100 })
    if (e8) ok('покупка отклонена: ' + e8.message.slice(0, 40))
    else no('ДЫРА: куплено без достаточных денег')
  }

  console.log('\n' + '='.repeat(58))
  console.log(`РЕЗУЛЬТАТ: пройдено ${pass}, провалено ${fail}`)
  console.log(fail === 0 && pass > 0 ? '🎉 ТОРГОВЛЯ РАБОТАЕТ' : '⚠ ЕСТЬ ПРОБЛЕМЫ')
  console.log('='.repeat(58))
  process.exit(0)
}

main().catch(e => { console.error('Ошибка теста:', e.message); process.exit(1) })
