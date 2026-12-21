// АУДИТ 2/3: БИРЖА, ВАЛЮТЫ, СЫРЬЁ, ЛОТЫ, ДИВИДЕНДЫ — «НЕ ПЕЧАТАЮТ ЛИ ДЕНЬГИ»
//
// Главный инвариант: ни одна операция не должна УВЕЛИЧИВАТЬ сумму денег
// у двух игроков. Деньги могут только переходить от одного к другому или
// сгорать в комиссии (2%). Если сумма выросла — деньги созданы из воздуха.
//
// Проверяется: IPO, покупка/продажа акций, выпуск/покупка/обмен валюты,
// покупка и продажа сырья, лоты ресурсов (залог → частичная покупка → отмена),
// дивиденды.
//
// Входы ждут лимит Supabase (429) — см. scripts/lib/supa.mjs.
// ЗАПУСК: node scripts/audit-market.mjs

import {
  mk, signIn, sleep, ADMIN_PASSWORD,
} from './lib/supa.mjs'

let pass = 0, fail = 0
const ok = (m) => { console.log('  ✅ ' + m); pass++ }
const bad = (m) => { console.log('  ❌ ' + m); fail++ }
const note = (m) => console.log('  ·  ' + m)
const step = (m) => console.log('\n' + '─'.repeat(64) + '\n' + m + '\n' + '─'.repeat(64))
const is = (cond, m, detail) => cond ? ok(m) : bad(m + (detail ? ' — ' + detail : ''))

const main = async () => {
  console.log('='.repeat(64))
  console.log('АУДИТ БИРЖИ, СЫРЬЯ, ЛОТОВ И ДИВИДЕНДОВ')
  console.log('='.repeat(64))

  // ── 0. Игроки ──
  step('0. КОМНАТА, ИГРОКИ, БИРЖЕВЫЕ ПРОФИЛИ')
  const A = await signIn('A'), B = await signIn('B'), ADM = await signIn('админ')
  const { data: room, error: roomErr } = await A.rpc('create_game_room', { p_name: 'АУДИТ-БИРЖА-А', p_color: '#ff0000', p_gov: 'republic' })
  if (roomErr || !room?.ok) { bad('комната: ' + (roomErr?.message || '')); return }
  const sid = room.session.id, pA = room.player.id
  const jb = await B.rpc('join_game_room', { p_code: room.session.code, p_name: 'АУДИТ-БИРЖА-Б' })
  const pB = jb.data?.player?.id
  await A.rpc('start_game_session', { p_session_id: sid })
  is(!!pA && !!pB, 'комната на двоих создана')
  await A.rpc('market_register_map_profile', { p_player_id: pA })
  await B.rpc('market_register_map_profile', { p_player_id: pB })

  const money = async (c, p) => Number((await c.from('players').select('money,bricks_reserve').eq('id', p).maybeSingle()).data?.money || 0)
  const bricks = async (c, p) => Number((await c.from('players').select('bricks_reserve').eq('id', p).maybeSingle()).data?.bricks_reserve || 0)
  const snap = async () => { const a = await money(A, pA), b = await money(B, pB); return { a, b, sum: +(a + b).toFixed(2) } }

  const noPrinting = async (label, before, tolerance = 0.02) => {
    const after = await snap()
    const d = +(after.sum - before.sum).toFixed(2)
    if (d > tolerance) bad(`${label}: ДЕНЬГИ ИЗ ВОЗДУХА +$${d} (${before.sum} → ${after.sum})`)
    else if (d < -tolerance) note(`${label}: сгорело в комиссии $${Math.abs(d)} (норма)`)
    else ok(`${label}: масса денег не изменилась`)
    return after
  }

  // ── 1. IPO и акции ──
  step('1. АКЦИИ: IPO, ПОКУПКА, ПРОДАЖА')
  let s0 = await snap()
  const ipo = await A.rpc('market_create_stock', {
    p_name: 'AUDITX', p_price: 100, p_type: 'tech',
    p_with_div: false, p_div_pct: 0, p_div_rounds: null, p_div_infinite: false, p_actor_id: pA,
  })
  if (ipo.error || !ipo.data?.ok) { bad('IPO: ' + JSON.stringify(ipo.data || ipo.error)) }
  else {
    ok('акция выпущена')
    const s1 = await snap()
    is(+(s0.a - s1.a).toFixed(2) === 100, 'IPO списало ровно цену (100$)', `${s0.a} → ${s1.a}`)
    await noPrinting('IPO', s0)
    const stockId = ipo.data.stock_id
    const own = await A.rpc('market_buy_stock', { p_stock_id: stockId, p_qty: 1, p_pay_currency: 'USD', p_actor_id: pA })
    is(own.data?.reason === 'own_stock', 'свою акцию купить нельзя', JSON.stringify(own.data))

    s0 = await snap()
    const buy = await B.rpc('market_buy_stock', { p_stock_id: stockId, p_qty: 2, p_pay_currency: 'USD', p_actor_id: pB })
    if (buy.data?.ok) {
      const s1 = await snap()
      is(+(s0.b - s1.b).toFixed(2) === 200, 'B заплатил ровно 200$ (2×100)', `${s0.b} → ${s1.b}`)
      is(+(s1.a - s0.a).toFixed(2) === 196, 'эмитент получил 196$ (комиссия 2%)', `${s0.a} → ${s1.a}`)
      await noPrinting('покупка акции', s0)

      s0 = await snap()
      const sell = await B.rpc('market_sell_stock', { p_stock_id: stockId, p_qty: 2, p_actor_id: pB })
      if (sell.data?.ok) {
        ok(`B продал 2 акции за $${sell.data.payout}`)
        const s1 = await snap()
        is(+(s1.b - s0.b).toFixed(2) <= 200, 'выплата не больше уплаченного (нет бесплатной прибыли)')
        await noPrinting('продажа акции', s0)
      } else bad('продажа: ' + JSON.stringify(sell.data || sell.error))
    } else bad('покупка: ' + JSON.stringify(buy.data || buy.error))
  }

  // ── 2. Валюта ──
  step('2. ВАЛЮТА: ВЫПУСК, ПОКУПКА, ОБМЕН')
  s0 = await snap()
  const cur = await A.rpc('market_create_currency', {
    p_name: 'Аудит-коин', p_ticker: 'AUDT', p_emoji: '🧪', p_supply: 100, p_rate: 2, p_actor_id: pA,
  })
  if (cur.error || !cur.data?.ok) note('выпуск валюты: ' + JSON.stringify(cur.data || cur.error))
  else {
    ok('валюта выпущена (100 шт × 2$)')
    const s1 = await snap()
    is(+(s0.a - s1.a).toFixed(2) === 200, 'выпуск списал 200$ (supply × rate)', `${s0.a} → ${s1.a}`)
    await noPrinting('выпуск валюты', s0)

    s0 = await snap()
    const cb = await B.rpc('market_buy_currency', { p_currency_id: cur.data.currency_id, p_amount: 20, p_actor_id: pB })
    if (cb.data?.ok) {
      const s1 = await snap()
      is(+(s0.b - s1.b).toFixed(2) === 40, 'B заплатил 40$ (20×2)', `${s0.b} → ${s1.b}`)
      is(+(s1.a - s0.a).toFixed(2) === 39.2, 'эмитент получил 39.2$ (2%)', `${s0.a} → ${s1.a}`)
      await noPrinting('покупка валюты', s0)
    } else bad('покупка валюты: ' + JSON.stringify(cb.data || cb.error))

    s0 = await snap()
    const conv = await B.rpc('market_convert_currency', { p_from: 'AUDT', p_to: 'USD', p_amount: 10, p_actor_id: pB })
    if (conv.data?.ok) {
      const s1 = await snap()
      const got = +(s1.b - s0.b).toFixed(2)
      is(got > 0 && got <= 20, `обмен 10 AUDT дал $${got} (не больше номинала)`)
      await noPrinting('обмен валюты', s0)
    } else note('обмен: ' + JSON.stringify(conv.data || conv.error))

    const same = await B.rpc('market_convert_currency', { p_from: 'AUDT', p_to: 'AUDT', p_amount: 1, p_actor_id: pB })
    is(same.data?.reason === 'same_currency', 'обмен в ту же валюту отклонён')
  }

  // ── 3. Сырьё (реальные товары: cement, steel, gold…) ──
  step('3. СЫРЬЁ: ПОКУПКА И ПРОДАЖА')
  s0 = await snap()
  const cb = await B.rpc('commodity_trade', { p_commodity_id: 'cement', p_side: 'buy', p_qty: 2, p_pay_currency: 'USD', p_actor_id: pB })
  if (cb.data?.ok) {
    ok(`B купил 2 цемента за $${cb.data.cost ?? cb.data.total ?? '?'}`)
    const s1 = await snap()
    note(`деньги B: ${s0.b} → ${s1.b}`)
    await noPrinting('покупка сырья', s0)

    s0 = await snap()
    const cs = await B.rpc('commodity_trade', { p_commodity_id: 'cement', p_side: 'sell', p_qty: 2, p_pay_currency: 'USD', p_actor_id: pB })
    if (cs.data?.ok) {
      const s1 = await snap()
      note(`продажа 2 цемента вернула $${(s1.b - s0.b).toFixed(2)}`)
      await noPrinting('продажа сырья', s0)
    } else note('продажа сырья: ' + JSON.stringify(cs.data || cs.error))
  } else note('покупка сырья: ' + JSON.stringify(cb.data || cb.error))

  // ── 4. Лоты ресурсов: залог, частичная покупка, отмена ──
  step('4. РЫНОК РЕСУРСОВ: ЗАЛОГ → ПОКУПКА → ОТМЕНА')
  const aBricks0 = await bricks(A, pA)
  const lot = await A.rpc('create_lot', { p_resource: 'bricks', p_quantity: 50, p_price: 1 })
  if (lot.error || !lot.data?.ok) note('лот не создан: ' + JSON.stringify(lot.data || lot.error))
  else {
    ok('лот создан (50 🧱 по 1$)')
    const aBricks1 = await bricks(A, pA)
    is(+(aBricks0 - aBricks1).toFixed(2) === 50, 'кирпич ушёл в залог (−50)', `${aBricks0} → ${aBricks1}`)

    // id лота: create_lot не возвращает его, берём последний открытый
    const { data: lots } = await A.from('trade_lots').select('id,quantity,price_per_unit,seller_id')
      .eq('status', 'open').eq('seller_id', pA).order('created_at', { ascending: false }).limit(1)
    const lotId = lots?.[0]?.id
    is(!!lotId, 'лот виден в базе')

    if (lotId) {
      const own = await A.rpc('buy_lot', { p_lot_id: lotId, p_quantity: 1 })
      is(!!own.error, 'свой лот купить нельзя', own.error?.message)

      s0 = await snap()
      const bBricks0 = await bricks(B, pB)
      const bl = await B.rpc('buy_lot', { p_lot_id: lotId, p_quantity: 10 })
      if (bl.data?.ok) {
        ok(`B купил 10 🧱 за $${bl.data.total} (комиссия $${bl.data.fee})`)
        const s1 = await snap(), bBricks1 = await bricks(B, pB)
        is(+(s0.b - s1.b).toFixed(2) === 10, 'B заплатил ровно 10$', `${s0.b} → ${s1.b}`)
        is(+(s1.a - s0.a).toFixed(2) === +(bl.data.seller_received).toFixed(2), `A получил ${bl.data.seller_received}$ (минус комиссия)`)
        is(+(bBricks1 - bBricks0).toFixed(2) === 10, 'B получил 10 кирпичей')
        await noPrinting('покупка лота', s0, 0.05)

        const beforeCancel = await bricks(A, pA)
        const cancel = await A.rpc('cancel_lot', { p_lot_id: lotId })
        if (cancel.data?.ok) {
          const afterCancel = await bricks(A, pA)
          is(+(afterCancel - beforeCancel).toFixed(2) === 40, 'отмена вернула остаток залога (40 🧱)', `${beforeCancel} → ${afterCancel}`)
        } else note('отмена лота: ' + JSON.stringify(cancel.data || cancel.error))
      } else bad('покупка лота: ' + JSON.stringify(bl.data || bl.error))
    }
  }

  // ── 5. Дивиденды ──
  step('5. ДИВИДЕНДЫ (эмитент платит ровно столько, сколько распределено)')
  const div = await A.rpc('market_create_stock', {
    p_name: 'AUDITDIV', p_price: 100, p_type: 'tech',
    p_with_div: true, p_div_pct: 10, p_div_rounds: null, p_div_infinite: true, p_actor_id: pA,
  })
  if (div.error || !div.data?.ok) note('дивидендная акция: ' + JSON.stringify(div.data || div.error))
  else {
    const bd = await B.rpc('market_buy_stock', { p_stock_id: div.data.stock_id, p_qty: 1, p_pay_currency: 'USD', p_actor_id: pB })
    if (bd.data?.ok) {
      s0 = await snap()
      const rd = await A.rpc('run_dividends')
      note('run_dividends: ' + JSON.stringify(rd.data || rd.error))
      await noPrinting('дивиденды', s0)
    } else note('B не купил дивидендную акцию: ' + JSON.stringify(bd.data))
  }

  // ── Уборка комнаты ──
  step('УБОРКА')
  await ADM.rpc('admin_login', { p_password: ADMIN_PASSWORD })
  const del = await ADM.rpc('admin_delete_session', { p_session: sid })
  del.error ? bad('удаление комнаты: ' + del.error.message) : ok('тестовая комната удалена')
  await ADM.rpc('admin_logout')
  note('акции/валюта остаются — их уберёт supabase-cleanup-audit.sql')

  console.log('\n' + '='.repeat(64))
  console.log(`ИТОГО: ✅ ${pass}   ❌ ${fail}`)
  console.log('='.repeat(64))
  process.exit(fail === 0 ? 0 : 2)
}

main().catch(e => { console.error('\nСбой аудита:', e.message); process.exit(1) })
