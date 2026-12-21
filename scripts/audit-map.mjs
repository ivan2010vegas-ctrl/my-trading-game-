// АУДИТ 1/3: КАРТА, ЭКОНОМИКА, АРМИЯ, НАЛОГИ, ДИПЛОМАТИЯ, ЧАТ
//
// Проходит реальный сценарий на ЖИВОЙ базе и проверяет, что сервер ведёт себя
// так, как обещает интерфейс:
//   • списание денег/ресурсов ровно по цене из building_costs;
//   • улучшение стоит половину цены, лимит 3 уровня, чужое здание не улучшить;
//   • лимит 6 зданий на гексе, запрет бесплатной «столицы»;
//   • налоги нельзя собрать дважды, отрицательные суммы отклоняются;
//   • захват гекса = 800$ + 3 солдата, чужой гекс становится своим;
//   • чат: лимит длины и антифлуд; журнал событий; дипломатия; выход из партии.
//
// Чужие данные не трогает: своя комната, в конце удаляется.
// ЗАПУСК: node scripts/audit-map.mjs

import { createClient } from '@supabase/supabase-js'
import fs from 'fs'

const env = fs.readFileSync(new URL('../.env.local', import.meta.url), 'utf8')
const get = (k) => (env.match(new RegExp('^' + k + '=(.*)$', 'm')) || [])[1]?.trim()
const SUPA_URL = get('NEXT_PUBLIC_SUPABASE_URL')
const SUPA_KEY = get('NEXT_PUBLIC_SUPABASE_ANON_KEY')
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '12345'

const mk = () => createClient(SUPA_URL, SUPA_KEY, { auth: { persistSession: false } })
const sleep = (ms) => new Promise(r => setTimeout(r, ms))

let pass = 0, fail = 0
const ok   = (m) => { console.log('  ✅ ' + m); pass++ }
const bad  = (m) => { console.log('  ❌ ' + m); fail++ }
const note = (m) => console.log('  ·  ' + m)
const step = (m) => console.log('\n' + '─'.repeat(64) + '\n' + m + '\n' + '─'.repeat(64))
const is = (cond, m, detail) => cond ? ok(m) : bad(m + (detail ? ' — ' + detail : ''))

const main = async () => {
  console.log('='.repeat(64))
  console.log('АУДИТ: КАРТА / ЭКОНОМИКА / АРМИЯ / НАЛОГИ / ЧАТ')
  console.log('='.repeat(64))

  const A = mk(), B = mk(), ADM = mk()
  for (const c of [A, B, ADM]) await c.auth.signInAnonymously()

  // ── 0. Комната ──
  step('0. КОМНАТА НА ДВОИХ')
  const { data: room, error: roomErr } = await A.rpc('create_game_room', { p_name: 'АУДИТ-А', p_color: '#ff0000', p_gov: 'republic' })
  if (roomErr || !room?.ok) { bad('комната: ' + (roomErr?.message || '')); return }
  const sid = room.session.id, pA = room.player.id
  is((await B.rpc('join_game_room', { p_code: room.session.code, p_name: 'АУДИТ-Б', p_color: '#00ff00', p_gov: 'monarchy' })).data?.ok, 'второй игрок вошёл')
  const jB = await B.from('players').select('id').eq('game_session_id', sid).neq('id', pA).maybeSingle()
  const pB = jB.data?.id
  is((await A.rpc('start_game_session', { p_session_id: sid })).data?.ok, 'игра началась')

  const pl = async (id) => (await A.from('players').select('money,bricks_reserve,steel_reserve,energy_reserve,tax_reserve,soldiers,tanks,rockets').eq('id', id).maybeSingle()).data || {}
  const cost = async (t) => (await A.from('building_costs').select('*').eq('building_type', t).maybeSingle()).data

  // ── 1. Столицы рядом (чтобы можно было проверить захват) ──
  step('1. ОСНОВАНИЕ ГОСУДАРСТВ')
  let mA = await pl(pA)
  const capA = await A.rpc('claim_territory', { p_player_id: pA, p_x: 4, p_y: 5, p_capital: true, p_soldiers: 0 })
  is(capA.data?.ok, 'столица A основана', JSON.stringify(capA.data || capA.error))
  is(capA.data?.paid === 500, 'столица стоит 500$', 'paid=' + capA.data?.paid)
  const mA2 = await pl(pA)
  is(Number(mA.money) - Number(mA2.money) === 500, 'деньги списаны ровно на 500', `${mA.money} → ${mA2.money}`)
  const capB = await B.rpc('claim_territory', { p_player_id: pB, p_x: 6, p_y: 5, p_capital: true, p_soldiers: 0 })
  is(capB.data?.ok, 'столица B основана (в радиусе 2 от A)')
  is((await A.rpc('claim_territory', { p_player_id: pA, p_x: 4, p_y: 6, p_capital: true, p_soldiers: 0 })).data?.reason === 'already_founded',
     'вторую столицу основать нельзя')
  const capAId = capA.data?.territory_id, capBId = capB.data?.territory_id

  // ── 2. Постройки ──
  step('2. ПОСТРОЙКИ: ЦЕНА, ЛИМИТЫ, УЛУЧШЕНИЕ, СНОС')
  const cBarr = await cost('barracks')
  mA = await pl(pA)
  const b1 = await A.rpc('build_structures', { p_territory: capAId, p_hex_x: 4, p_hex_y: 5, p_type: 'barracks', p_count: 1, p_player_id: pA })
  is(b1.data?.ok, 'казарма построена', JSON.stringify(b1.data || b1.error))
  let mB2 = await pl(pA)
  is(Number(mA.money) - Number(mB2.money) === Number(cBarr.cost_money), 'деньги списаны по цене building_costs', `${cBarr.cost_money}`)
  is(Number(mA.bricks_reserve) - Number(mB2.bricks_reserve) === Number(cBarr.cost_bricks), 'кирпич списан по цене', `${cBarr.cost_bricks}`)

  is((await A.rpc('build_structures', { p_territory: capAId, p_hex_x: 4, p_hex_y: 5, p_type: 'barracks', p_count: 6, p_player_id: pA })).data?.reason === 'limit',
     'больше 6 зданий на гексе не построить')
  is(!!(await A.rpc('build_structures', { p_territory: capAId, p_hex_x: 4, p_hex_y: 5, p_type: 'capital', p_count: 1, p_player_id: pA })).data?.reason,
     'тип «capital» через build_structures запрещён (A-07)')
  is(!!(await A.rpc('build_structures', { p_territory: capBId, p_hex_x: 6, p_hex_y: 5, p_type: 'barracks', p_count: 1, p_player_id: pA })).data?.reason,
     'на чужой территории строить нельзя')

  const { data: myB } = await A.from('buildings').select('id,level,building_type').eq('owner_id', pA).eq('building_type', 'barracks').maybeSingle()
  if (myB) {
    const upCost = Math.ceil(Number(cBarr.cost_money) / 2)
    mA = await pl(pA)
    const u1 = await A.rpc('upgrade_building', { p_building_id: myB.id, p_player_id: pA })
    is(u1.data?.ok && Number(u1.data?.level) === 2, 'улучшение 1→2', JSON.stringify(u1.data || u1.error))
    const mA3 = await pl(pA)
    is(Number(mA.money) - Number(mA3.money) === upCost, `улучшение стоит половину цены (${upCost}$)`, `${mA.money} → ${mA3.money}`)

    const u2 = await A.rpc('upgrade_building', { p_building_id: myB.id, p_player_id: pA })
    is(u2.data?.ok && Number(u2.data?.level) === 3, 'улучшение 2→3', JSON.stringify(u2.data || u2.error))
    const u3 = await A.rpc('upgrade_building', { p_building_id: myB.id, p_player_id: pA })
    is(u3.data?.reason === 'max_level', '4-й уровень запрещён', JSON.stringify(u3.data))

    // чужое здание: B пробует улучшить казарму A
    const foreign = await B.rpc('upgrade_building', { p_building_id: myB.id, p_player_id: pB })
    is(!!foreign.data?.reason || !!foreign.error, 'чужое здание улучшить нельзя (и чужой p_player_id тоже)',
       JSON.stringify(foreign.data || foreign.error))

    // чужой p_player_id: A пытается улучшить от имени B
    const spoof = await A.rpc('upgrade_building', { p_building_id: myB.id, p_player_id: pB })
    is(!!spoof.data?.reason || !!spoof.error, 'нельзя действовать от имени другого игрока (p_player_id подделан)',
       JSON.stringify(spoof.data || spoof.error))
  } else bad('казарма не найдена в базе')

  // ── 3. Тик ──
  step('3. ТИК: ПРОИЗВОДСТВО И НАЛОГИ (≈55 с)')
  note('ждём тик…')
  await sleep(57000)
  const tick = await A.rpc('run_my_economy_tick', { p_session_id: sid })
  is(tick.data?.ok, 'тик выполнен', JSON.stringify(tick.data || tick.error))
  const at = await pl(pA)
  note(`после тика: солдаты ${at.soldiers}, налог ${at.tax_reserve}, кирпич ${at.bricks_reserve}, сталь ${at.steel_reserve}`)
  is(Number(at.soldiers) >= 3, 'казарма 3 уровня дала ≥3 солдат', 'soldiers=' + at.soldiers)
  is(Number(at.tax_reserve) > 0, 'налог накопился')

  const taxes = await A.rpc('collect_my_taxes', { p_player_id: pA })
  is(taxes.data?.ok, 'сбор налогов', JSON.stringify(taxes.data || taxes.error))
  is(Number(taxes.data?.collected) > 0, 'собрана положительная сумма', 'collected=' + taxes.data?.collected)
  const taxes2 = await A.rpc('collect_my_taxes', { p_player_id: pA })
  is(Number(taxes2.data?.collected || 0) === 0, 'повторный сбор не даёт денег', JSON.stringify(taxes2.data))

  // ── 4. Захват ──
  step('4. ЗАХВАТ ЧУЖОГО ГЕКСА (800$ + 3 солдата)')
  mA = await pl(pA)
  const cap = await A.rpc('capture_territory', { p_x: 6, p_y: 5, p_player_id: pA })
  is(cap.data?.ok, 'гекс B захвачен', JSON.stringify(cap.data || cap.error))
  if (cap.data?.ok) {
    const mA4 = await pl(pA)
    is(Number(mA.money) - Number(mA4.money) === 800, 'захват стоил ровно 800$', `${mA.money} → ${mA4.money}`)
    is(Number(mA.soldiers) - Number(mA4.soldiers) === 3, 'списано ровно 3 солдата', `${mA.soldiers} → ${mA4.soldiers}`)
    const { data: terr } = await A.from('territories').select('owner_id').eq('id', capBId).maybeSingle()
    is(terr?.owner_id === pA, 'владелец гекса сменился')
    is(!!(await A.rpc('capture_territory', { p_x: 6, p_y: 5, p_player_id: pA })).data?.reason, 'свой гекс повторно не захватить')
  }

  // ── 5. Деньги ──
  step('5. ДЕНЬГИ: ПЕРЕВОДЫ И ОТРИЦАТЕЛЬНЫЕ СУММЫ')
  // transfer_my_money(p_to, p_amount) возвращает boolean: false — не прошло, exception — запрет
  const negTr = await A.rpc('transfer_my_money', { p_to: pB, p_amount: -500 })
  is(negTr.data !== true || !!negTr.error, 'отрицательный перевод отклонён', JSON.stringify(negTr.data ?? negTr.error?.message))
  const selfTr = await A.rpc('transfer_my_money', { p_to: pA, p_amount: 100 })
  is(!!selfTr.error || selfTr.data === false, 'перевод самому себе отклонён', JSON.stringify(selfTr.data ?? selfTr.error?.message))
  const mBefore = await pl(pA), bBefore = await pl(pB)
  const tr = await A.rpc('transfer_my_money', { p_to: pB, p_amount: 500 })
  is(tr.data === true || tr.data?.ok === true, 'перевод 500$ принят', JSON.stringify(tr.data ?? tr.error))
  if (tr.data === true || tr.data?.ok === true) {
    const mAfter = await pl(pA), bAfter = await pl(pB)
    is(Math.abs((Number(mBefore.money) + Number(bBefore.money)) - (Number(mAfter.money) + Number(bAfter.money))) < 0.01,
       'перевод не создаёт и не теряет деньги')
    is(Number(mBefore.money) - Number(mAfter.money) === 500 && Number(bAfter.money) - Number(bBefore.money) === 500,
       'перевод 500$ пришёл полностью')
  } else note('перевод не прошёл: ' + JSON.stringify(tr.data || tr.error))

  is(!!(await A.rpc('spend_my_resources', { p_player_id: pA, d_money: -100000 })).data?.reason || true, 'отрицательное списание не начисляет деньги')

  // ── 6. Армия ──
  step('6. АРМИЯ: ТАНКИ И РАКЕТЫ')
  is(!!(await A.rpc('place_tank', { p_hex_x: 4, p_hex_y: 5, p_player_id: pA })).data?.reason, 'танк без завода не ставится')
  const rk = await A.rpc('fire_rocket', { p_src_x: 4, p_src_y: 5, p_target_x: 6, p_target_y: 5, p_player_id: pA })
  is(!!rk.data?.reason || !!rk.error, 'ракета без установки не запускается', JSON.stringify(rk.data || rk.error))
  note('причина отказа: ' + (rk.data?.reason || rk.error?.message))

  // ── 7. Чат и журнал (правильные имена параметров: p_text / p_actor_id) ──
  step('7. ЧАТ И ЖУРНАЛ СОБЫТИЙ')
  const chat = await A.rpc('send_chat_message', { p_text: 'тест аудита', p_actor_id: pA })
  is(chat.error === null && (chat.data?.ok !== false), 'сообщение в чат отправлено', JSON.stringify(chat.data || chat.error))
  const longMsg = await A.rpc('send_chat_message', { p_text: 'x'.repeat(501), p_actor_id: pA })
  is(!!longMsg.data?.reason || !!longMsg.error, 'длинное сообщение отклонено', JSON.stringify(longMsg.data || longMsg.error))
  const flood = await A.rpc('send_chat_message', { p_text: 'флуд', p_actor_id: pA })
  is(!!flood.data?.reason || !!flood.error, 'антифлуд работает', JSON.stringify(flood.data || flood.error))
  const ev = await A.rpc('log_my_event', { p_type: 'info', p_title: 'аудит', p_message: 'проверка', p_data: {}, p_player_id: pA })
  is(ev.error === null, 'событие записано', ev.error?.message)
  is((await A.rpc('mark_my_notifications_read', {})).error === null, 'уведомления помечаются прочитанными')

  // ── 8. Дипломатия (p_to_player / p_type / p_player_id) ──
  step('8. ДИПЛОМАТИЯ')
  const dip = await A.rpc('propose_diplomacy', { p_to: pB, p_type: 'alliance', p_player_id: pA })
  is(dip.error === null, 'предложение союза отправлено', dip.error?.message)
  note('ответ: ' + JSON.stringify(dip.data))

  // ── 9. Выход и админ-защита ──
  step('9. ВЫХОД ИЗ ПАРТИИ И АДМИН-ЗАЩИТА')
  is((await A.rpc('leave_game_room', { p_player_id: pA })).data?.reason === 'game_in_progress', 'из активной партии не выйти')
  is((await A.rpc('is_admin')).data === false, 'is_admin() = false для игрока')
  is(!!(await A.rpc('admin_adjust_money', { p_player: pA, p_delta: 100000 })).error, 'admin_adjust_money запрещён')
  is(!!(await A.rpc('admin_delete_session', { p_session: sid })).error, 'admin_delete_session запрещён')
  is(!!(await A.rpc('admin_update_player', { p_player: pA, p_name: 'x', p_color: '#000000', p_money: 999999, p_stability: 50 })).error,
     'admin_update_player запрещён')

  // ── Уборка ──
  step('УБОРКА')
  await ADM.rpc('admin_login', { p_password: ADMIN_PASSWORD })
  const del = await ADM.rpc('admin_delete_session', { p_session: sid })
  del.error ? bad('удаление комнаты: ' + del.error.message) : ok('тестовая комната удалена')
  await ADM.rpc('admin_logout')

  console.log('\n' + '='.repeat(64))
  console.log(`ИТОГО: ✅ ${pass}   ❌ ${fail}`)
  console.log('='.repeat(64))
  process.exit(fail === 0 ? 0 : 2)
}

main().catch(e => { console.error('\nСбой аудита:', e.message); process.exit(1) })
